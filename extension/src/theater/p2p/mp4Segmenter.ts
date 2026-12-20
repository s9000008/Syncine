import { createFile } from 'mp4box';
import { LocalStreamMseInitMeta, MseTrackDescriptor, SubtitleCue } from '../../types/protocol';
import { DEFAULT_BUFFER_AHEAD_SEC } from './bufferController';
import { generateTransferId, resolveProgressiveMseMime } from './chunkProtocol';
import { isEbmlHeader } from './mkvDemuxer';
import { createMkvBufferedStreamSession } from './mkvTransmuxer';

/**
 * Syncine 3.0.0 模式 2A：房主端按需零重編碼分段器 (MP4 -> fMP4 via mp4box / WebM Sliding Slice)
 *
 * 設計重點：
 * - 100% 本地靜態打包純 JS (零 WASM、零 eval、零畫質重編碼)
 * - 針對標準 .mp4：以 mp4box 增量讀取並產出 Init Segment + GOP fMP4 Segments，支援關鍵幀隨機 Seek
 * - 針對 .webm：以 256KB 滑動區塊按需推進，配合觀眾端信用視窗節流
 * - 若檔案無法以 MSE 解碼，回拋 ERR_MSE_CONTAINER_UNSUPPORTED 供介面引導切換「全量預載傳檔」或「模式 1 畫面串流」
 */

const FILE_READ_SLICE_BYTES = 1024 * 1024; // 每次自本機磁碟增量讀取 1 MB
const WEBM_SEGMENT_BYTES = 256 * 1024; // WebM 每次分段 256 KB

export interface EmittedMediaSegment {
  trackId: number;
  segmentIndex: number;
  data: Uint8Array;
  isInit: boolean;
  isLast: boolean;
}

export interface HostBufferedStreamSession {
  readonly transferId: number;
  readonly meta: LocalStreamMseInitMeta;
  readonly initSegments: ReadonlyMap<number, Uint8Array>;
  pullNextSegments(maxSegments?: number): Promise<{ segments: EmittedMediaSegment[]; eof: boolean }>;
  seekTo(targetTimeSec: number): Promise<void>;
  dispose(): void;
}

function isMediaSourceCodecSupported(mimeCodec: string): boolean {
  if (typeof MediaSource === 'undefined' || typeof MediaSource.isTypeSupported !== 'function') {
    return true;
  }
  try {
    return MediaSource.isTypeSupported(mimeCodec);
  } catch {
    return false;
  }
}

async function createWebmSession(file: File, transferId: number, mseMime: string): Promise<HostBufferedStreamSession> {
  let byteOffset = 0;
  let segmentIndex = 0;
  let disposed = false;

  const meta: LocalStreamMseInitMeta = {
    transferId,
    fileName: file.name,
    fileSize: file.size,
    durationSec: 0,
    tracks: [{ trackId: 1, kind: 'muxed', mimeCodec: mseMime }],
    targetBufferAheadSec: DEFAULT_BUFFER_AHEAD_SEC
  };

  // 首塊作為初始化分段
  const firstEnd = Math.min(file.size, WEBM_SEGMENT_BYTES);
  const firstBuf = new Uint8Array(await file.slice(0, firstEnd).arrayBuffer());
  byteOffset = firstEnd;
  const initSegments = new Map<number, Uint8Array>([[1, firstBuf]]);

  return {
    transferId,
    meta,
    initSegments,
    async pullNextSegments(maxSegments: number = 3) {
      if (disposed || byteOffset >= file.size) {
        return { segments: [], eof: true };
      }
      const segments: EmittedMediaSegment[] = [];
      for (let i = 0; i < maxSegments && byteOffset < file.size; i++) {
        const end = Math.min(file.size, byteOffset + WEBM_SEGMENT_BYTES);
        const buf = new Uint8Array(await file.slice(byteOffset, end).arrayBuffer());
        byteOffset = end;
        segmentIndex += 1;
        segments.push({
          trackId: 1,
          segmentIndex,
          data: buf,
          isInit: false,
          isLast: byteOffset >= file.size
        });
      }
      return { segments, eof: byteOffset >= file.size };
    },
    async seekTo() {
      // WebM 順序序列模式保留目前串流，若需完全重頭可重新初始化
    },
    dispose() {
      disposed = true;
    }
  };
}

async function createMp4BoxSession(file: File, transferId: number): Promise<HostBufferedStreamSession> {
  const mp4boxFile: any = createFile();
  let fileOffset = 0;
  let disposed = false;
  let readyResolved = false;
  let readyInfo: any = null;
  const queuedSegments: EmittedMediaSegment[] = [];
  const trackSegmentCounters = new Map<number, number>();
  let eofReached = false;

  const readyPromise = new Promise<any>((resolve, reject) => {
    mp4boxFile.onReady = (info: any) => {
      readyResolved = true;
      readyInfo = info;
      resolve(info);
    };
    mp4boxFile.onError = (_module: string, msg: string) => {
      if (!readyResolved) {
        reject(new Error(msg || 'ERR_MSE_CONTAINER_UNSUPPORTED'));
      }
    };
  });

  // 漸進讀取直到 mp4box 解析出 moov（相容 moov 在檔頭與檔尾的標準 MP4）
  let safetyIterations = 0;
  const maxInitReads = Math.max(8, Math.ceil(file.size / FILE_READ_SLICE_BYTES) + 4);
  while (!readyResolved && fileOffset < file.size && safetyIterations < maxInitReads) {
    safetyIterations += 1;
    const end = Math.min(file.size, fileOffset + FILE_READ_SLICE_BYTES);
    const ab: any = await file.slice(fileOffset, end).arrayBuffer();
    ab.fileStart = fileOffset;
    const nextOffset = mp4boxFile.appendBuffer(ab);
    if (typeof nextOffset === 'number' && Number.isFinite(nextOffset) && nextOffset > fileOffset) {
      fileOffset = nextOffset;
    } else if (typeof nextOffset === 'number' && Number.isFinite(nextOffset) && nextOffset !== fileOffset) {
      fileOffset = nextOffset;
    } else {
      fileOffset = end;
    }
    if (readyResolved) break;
  }

  if (!readyResolved) {
    try {
      mp4boxFile.flush();
    } catch {
      // ignore
    }
  }

  const info = readyInfo || (await Promise.race([
    readyPromise,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 800))
  ]));

  if (!info || (!info.videoTracks?.length && !info.audioTracks?.length)) {
    throw new Error('ERR_MSE_CONTAINER_UNSUPPORTED');
  }

  const selectedTracks: MseTrackDescriptor[] = [];
  const videoTrack = (info.videoTracks || []).find((tr: any) =>
    isMediaSourceCodecSupported(`video/mp4; codecs="${tr.codec}"`)
  );
  const audioTrack = (info.audioTracks || []).find((tr: any) =>
    isMediaSourceCodecSupported(`audio/mp4; codecs="${tr.codec}"`)
  );

  if (videoTrack) {
    selectedTracks.push({
      trackId: videoTrack.id,
      kind: 'video',
      mimeCodec: `video/mp4; codecs="${videoTrack.codec}"`
    });
    mp4boxFile.setSegmentOptions(videoTrack.id, null, { nbSamples: 60 });
  }
  if (audioTrack) {
    selectedTracks.push({
      trackId: audioTrack.id,
      kind: 'audio',
      mimeCodec: `audio/mp4; codecs="${audioTrack.codec}"`
    });
    mp4boxFile.setSegmentOptions(audioTrack.id, null, { nbSamples: 90 });
  }

  if (selectedTracks.length === 0) {
    if ((info.videoTracks || []).length > 0) {
      throw new Error('ERR_MSE_VIDEO_CODEC_UNSUPPORTED');
    }
    throw new Error('ERR_MSE_CONTAINER_UNSUPPORTED');
  }
  const audioUnsupported = (info.audioTracks || []).length > 0 && !audioTrack;

  const initSegments = new Map<number, Uint8Array>();
  const initSegList: any[] = mp4boxFile.initializeSegmentation() || [];
  for (const seg of initSegList) {
    if (seg?.id !== undefined && seg?.buffer) {
      initSegments.set(seg.id, new Uint8Array(seg.buffer));
    }
  }

  if (initSegments.size === 0) {
    throw new Error('ERR_MSE_CONTAINER_UNSUPPORTED');
  }

  mp4boxFile.onSegment = (id: number, _user: any, buffer: ArrayBuffer, sampleNum: number, isLast: boolean) => {
    if (disposed) return;
    const prev = trackSegmentCounters.get(id) || 0;
    const nextIdx = prev + 1;
    trackSegmentCounters.set(id, nextIdx);
    queuedSegments.push({
      trackId: id,
      segmentIndex: nextIdx,
      data: new Uint8Array(buffer),
      isInit: false,
      isLast: Boolean(isLast)
    });
    try {
      mp4boxFile.releaseUsedSamples(id, sampleNum);
    } catch {
      // ignore release errors
    }
  };

  // 從 0 秒關鍵幀開始準備切片位置
  const seek0 = mp4boxFile.seek(0, true);
  if (seek0 && typeof seek0.offset === 'number' && Number.isFinite(seek0.offset)) {
    fileOffset = seek0.offset;
  } else {
    fileOffset = 0;
  }
  mp4boxFile.start();

  const durationSec =
    info.duration && info.timescale ? Math.round((info.duration / info.timescale) * 100) / 100 : 0;

  const meta: LocalStreamMseInitMeta = {
    transferId,
    fileName: file.name,
    fileSize: file.size,
    durationSec,
    tracks: selectedTracks,
    targetBufferAheadSec: DEFAULT_BUFFER_AHEAD_SEC,
    audioUnsupported: audioUnsupported || undefined
  };

  return {
    transferId,
    meta,
    initSegments,
    async pullNextSegments(maxSegments: number = 4) {
      if (disposed) return { segments: [], eof: true };

      // 若待送佇列不足，自本機檔案再讀取適量區塊餵入 mp4box
      let reads = 0;
      while (queuedSegments.length < maxSegments && fileOffset < file.size && reads < 6) {
        reads += 1;
        const end = Math.min(file.size, fileOffset + FILE_READ_SLICE_BYTES);
        const ab: any = await file.slice(fileOffset, end).arrayBuffer();
        ab.fileStart = fileOffset;
        const nextOffset = mp4boxFile.appendBuffer(ab);
        if (typeof nextOffset === 'number' && Number.isFinite(nextOffset) && nextOffset > fileOffset) {
          fileOffset = nextOffset;
        } else {
          fileOffset = end;
        }
      }

      if (fileOffset >= file.size && !eofReached) {
        eofReached = true;
        try {
          mp4boxFile.flush();
        } catch {
          // ignore
        }
      }

      const out = queuedSegments.splice(0, maxSegments);
      return {
        segments: out,
        eof: eofReached && queuedSegments.length === 0
      };
    },
    async seekTo(targetTimeSec: number) {
      if (disposed) return;
      queuedSegments.length = 0;
      eofReached = false;
      const clamped = Math.max(0, Number.isFinite(targetTimeSec) ? targetTimeSec : 0);
      const seekRes = mp4boxFile.seek(clamped, true);
      if (seekRes && typeof seekRes.offset === 'number' && Number.isFinite(seekRes.offset)) {
        fileOffset = seekRes.offset;
      }
      mp4boxFile.start();
    },
    dispose() {
      disposed = true;
      queuedSegments.length = 0;
      try {
        mp4boxFile.stop();
      } catch {
        // ignore
      }
    }
  };
}

export interface HostBufferedStreamOptions {
  onEmbeddedSubtitleCues?: (cues: SubtitleCue[]) => void;
}

/**
 * 依據本地檔案格式建立按需分段串流會話（支援標準 MP4/M4V/MOV、WebM 與 MKV 即時無損重封裝）
 */
export async function createHostBufferedStreamSession(
  file: File,
  options: HostBufferedStreamOptions = {}
): Promise<HostBufferedStreamSession> {
  const transferId = generateTransferId();
  const lowerName = (file.name || '').toLowerCase();
  const lowerMime = (file.type || '').toLowerCase();

  // 1. WebM 原生漸進分段
  const webmMime = resolveProgressiveMseMime(lowerMime, lowerName);
  if (webmMime) {
    return createWebmSession(file, transferId, webmMime);
  }

  // 2. MKV (Matroska) 純 TS EBML 增量解析＋無損重封裝 fMP4 / WebM
  if (lowerMime.includes('matroska') || lowerName.endsWith('.mkv')) {
    return createMkvBufferedStreamSession(file, transferId, {
      onEmbeddedSubtitleCues: options.onEmbeddedSubtitleCues
    });
  }

  // 3. MP4 / M4V / MOV 經由 mp4box 零重編碼轉 fMP4 滑動分段
  if (
    lowerMime.includes('mp4') ||
    lowerMime.includes('quicktime') ||
    lowerName.endsWith('.mp4') ||
    lowerName.endsWith('.m4v') ||
    lowerName.endsWith('.mov')
  ) {
    return createMp4BoxSession(file, transferId);
  }

  // 4. 檔頭魔數嗅探：副檔名缺失或誤標時仍識別 EBML (MKV/WebM)
  if (file.size >= 4) {
    try {
      const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
      if (isEbmlHeader(head)) {
        return createMkvBufferedStreamSession(file, transferId, {
          onEmbeddedSubtitleCues: options.onEmbeddedSubtitleCues
        });
      }
    } catch {
      // ignore sniff failure
    }
  }

  throw new Error('ERR_MSE_CONTAINER_UNSUPPORTED');
}
