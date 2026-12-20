import { LocalStreamMseInitMeta, MseTrackDescriptor, SubtitleCue } from '../../types/protocol';
import { sanitizeSubtitleText } from '../subtitleParser';
import { DEFAULT_BUFFER_AHEAD_SEC } from './bufferController';
import {
  MkvClusterResult,
  MkvFileDemuxer,
  MkvFrame,
  MkvHeaderInfo,
  MkvTrackInfo
} from './mkvDemuxer';
import type { EmittedMediaSegment, HostBufferedStreamSession } from './mp4Segmenter';

/**
 * Syncine 3.0.0 模式 2A：純 TypeScript MKV 即時無損重封裝引擎 (Zero WASM, Zero Re-encoding)
 *
 * 職責：
 * - 將 Matroska (.mkv) 內之 H.264 / HEVC / AV1 + AAC / MP3 / Opus 即時重封裝為標準 ISO-BMFF fMP4
 *   (ftyp + moov Init Segment 與 GOP moof + mdat Media Segments)
 * - 將 Matroska (.mkv) 內之 VP8 / VP9 + Opus / Vorbis 無損改寫 EBML DocType 為 webm 輸出
 * - 視訊編碼不受硬解支援（如 H.264 10-bit Hi10P）時精準回拋 ERR_MSE_VIDEO_CODEC_UNSUPPORTED
 * - 音訊編碼不受支援（如 AC3 / DTS）時允許純視訊軌 MSE 緩衝起播，並標記 meta.audioUnsupported = true
 * - 自動抽取 MKV 內嵌文字字幕軌（S_TEXT/UTF8、S_TEXT/ASS）並經 sanitizeSubtitleText XSS 淨化
 */

const VIDEO_TIMESCALE = 90_000;
const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350
];

export interface MkvSessionOptions {
  isTypeSupported?: (mimeCodec: string) => boolean;
  onEmbeddedSubtitleCues?: (cues: SubtitleCue[]) => void;
}

function defaultIsTypeSupported(mimeCodec: string): boolean {
  if (typeof MediaSource === 'undefined' || typeof MediaSource.isTypeSupported !== 'function') {
    return true;
  }
  try {
    return MediaSource.isTypeSupported(mimeCodec);
  } catch {
    return false;
  }
}

function hex2(n: number): string {
  return (n & 0xff).toString(16).padStart(2, '0');
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function writeUint32BE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function writeUint16BE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >>> 8) & 0xff;
  buf[offset + 1] = val & 0xff;
}

function writeUint64BE(buf: Uint8Array, offset: number, val: number): void {
  const safe = Math.max(0, Math.floor(val));
  const hi = Math.floor(safe / 0x100000000);
  const lo = safe >>> 0;
  writeUint32BE(buf, offset, hi);
  writeUint32BE(buf, offset + 4, lo);
}

function writeInt32BE(buf: Uint8Array, offset: number, val: number): void {
  const view = new DataView(buf.buffer, buf.byteOffset + offset, 4);
  view.setInt32(0, Math.round(val), false);
}

function box(type: string, ...children: Uint8Array[]): Uint8Array {
  let payloadLen = 0;
  for (const c of children) payloadLen += c.byteLength;
  const out = new Uint8Array(8 + payloadLen);
  writeUint32BE(out, 0, out.byteLength);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  let pos = 8;
  for (const c of children) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

function fullBox(type: string, version: number, flags: number, ...children: Uint8Array[]): Uint8Array {
  const header = new Uint8Array(4);
  header[0] = version & 0xff;
  header[1] = (flags >>> 16) & 0xff;
  header[2] = (flags >>> 8) & 0xff;
  header[3] = flags & 0xff;
  return box(type, header, ...children);
}

function buildAudioSpecificConfig(sampleRate: number, channels: number): Uint8Array {
  let freqIdx = AAC_SAMPLE_RATES.indexOf(Math.round(sampleRate));
  if (freqIdx < 0) freqIdx = 3; // 48000 Hz fallback
  const aot = 2; // AAC-LC
  const ch = Math.max(1, Math.min(7, channels || 2));
  const b0 = ((aot & 0x1f) << 3) | ((freqIdx >> 1) & 0x07);
  const b1 = ((freqIdx & 0x01) << 7) | ((ch & 0x0f) << 3);
  return new Uint8Array([b0, b1]);
}

function buildEsdsBox(objectTypeIndication: number, codecConfig: Uint8Array | null): Uint8Array {
  const decSpecificInfo =
    codecConfig && codecConfig.byteLength > 0
      ? concatBytes([new Uint8Array([0x05, codecConfig.byteLength]), codecConfig])
      : new Uint8Array(0);

  // DecoderConfigDescriptor (tag 0x04)
  const decConfigPayload = concatBytes([
    new Uint8Array([
      objectTypeIndication & 0xff,
      0x15, // streamType=5 (audio), upstream=0, reserved=1
      0x00,
      0x00,
      0x00, // bufferSizeDB
      0x00,
      0x01,
      0xf4,
      0x00, // maxBitrate (128000)
      0x00,
      0x01,
      0xf4,
      0x00 // avgBitrate
    ]),
    decSpecificInfo
  ]);
  const decConfigDesc = concatBytes([new Uint8Array([0x04, decConfigPayload.byteLength]), decConfigPayload]);

  // SLConfigDescriptor (tag 0x06)
  const slConfigDesc = new Uint8Array([0x06, 0x01, 0x02]);

  // ES_Descriptor (tag 0x03)
  const esPayload = concatBytes([new Uint8Array([0x00, 0x01, 0x00]), decConfigDesc, slConfigDesc]);
  const esDesc = concatBytes([new Uint8Array([0x03, esPayload.byteLength]), esPayload]);

  return fullBox('esds', 0, 0, esDesc);
}

function buildDopsBoxFromOpusHead(opusHead: Uint8Array | null, channels: number, sampleRate: number): Uint8Array {
  // ISO-BMFF dOps box: version(0), OutputChannelCount, PreSkip(BE16), InputSampleRate(BE32), OutputGain(BE16), ChannelMappingFamily
  const payload = new Uint8Array(11);
  payload[0] = 0; // Version
  if (opusHead && opusHead.byteLength >= 19) {
    const view = new DataView(opusHead.buffer, opusHead.byteOffset, opusHead.byteLength);
    payload[1] = opusHead[9] || channels || 2;
    const preSkip = view.getUint16(10, true);
    const inputRate = view.getUint32(12, true) || sampleRate || 48000;
    const outputGain = view.getInt16(16, true);
    writeUint16BE(payload, 2, preSkip);
    writeUint32BE(payload, 4, inputRate);
    writeUint16BE(payload, 8, outputGain & 0xffff);
    payload[10] = opusHead[18] || 0;
  } else {
    payload[1] = channels || 2;
    writeUint16BE(payload, 2, 312);
    writeUint32BE(payload, 4, sampleRate || 48000);
    writeUint16BE(payload, 8, 0);
    payload[10] = 0;
  }
  return box('dOps', payload);
}

export interface ResolvedMkvCodec {
  kind: 'video' | 'audio';
  mimeCodec: string;
  sampleEntryType: string;
  timescale: number;
  codecBox: Uint8Array | null;
  supported: boolean;
}

/**
 * 解析 MKV 軌道對應之 ISO-BMFF fMP4 MIME 與 Box 資訊，並透過 isTypeSupported 驗證硬解相容性
 */
export function resolveMkvTrackForFmp4(
  track: MkvTrackInfo,
  isTypeSupported: (mimeCodec: string) => boolean = defaultIsTypeSupported
): ResolvedMkvCodec | null {
  const cid = (track.codecId || '').toUpperCase();

  if (track.trackType === 1) {
    // Video
    if (cid === 'V_MPEG4/ISO/AVC') {
      const cp = track.codecPrivate;
      if (!cp || cp.byteLength < 4) return null;
      const profileIdc = cp[1];
      const profileCompat = cp[2];
      const levelIdc = cp[3];
      const mimeCodec = `video/mp4; codecs="avc1.${hex2(profileIdc)}${hex2(profileCompat)}${hex2(levelIdc)}"`;
      // 10-bit Hi10P (profile 110 / 0x6e) 與其他 profile 由瀏覽器真實 isTypeSupported 判定
      const supported = isTypeSupported(mimeCodec);
      return {
        kind: 'video',
        mimeCodec,
        sampleEntryType: 'avc1',
        timescale: VIDEO_TIMESCALE,
        codecBox: box('avcC', cp),
        supported
      };
    }

    if (cid === 'V_MPEGH/ISO/HEVC') {
      const cp = track.codecPrivate;
      if (!cp || cp.byteLength < 13) return null;
      const profileIdc = cp[1] & 0x1f;
      const levelIdc = cp[12];
      const candidates = [
        `video/mp4; codecs="hvc1.${profileIdc}.6.L${levelIdc}.B0"`,
        `video/mp4; codecs="hev1.${profileIdc}.6.L${levelIdc}.B0"`
      ];
      let chosen = candidates[0];
      let supported = false;
      for (const c of candidates) {
        if (isTypeSupported(c)) {
          chosen = c;
          supported = true;
          break;
        }
      }
      return {
        kind: 'video',
        mimeCodec: chosen,
        sampleEntryType: chosen.includes('hev1') ? 'hev1' : 'hvc1',
        timescale: VIDEO_TIMESCALE,
        codecBox: box('hvcC', cp),
        supported
      };
    }

    if (cid === 'V_AV1') {
      const cp = track.codecPrivate;
      const profile = cp && cp.byteLength >= 2 ? (cp[1] >> 5) & 0x07 : 0;
      const level = cp && cp.byteLength >= 2 ? cp[1] & 0x1f : 4;
      const bitDepth = cp && cp.byteLength >= 3 && (cp[2] & 0x40) ? '10' : '08';
      const mimeCodec = `video/mp4; codecs="av01.${profile}.${String(level).padStart(2, '0')}M.${bitDepth}"`;
      return {
        kind: 'video',
        mimeCodec,
        sampleEntryType: 'av01',
        timescale: VIDEO_TIMESCALE,
        codecBox: cp ? box('av1C', cp) : null,
        supported: isTypeSupported(mimeCodec)
      };
    }

    return null;
  }

  if (track.trackType === 2) {
    const sampleRate = Math.round(track.audio?.samplingFrequency || 48000);
    const channels = track.audio?.channels || 2;

    if (cid.startsWith('A_AAC')) {
      const asc =
        track.codecPrivate && track.codecPrivate.byteLength >= 2
          ? track.codecPrivate
          : buildAudioSpecificConfig(sampleRate, channels);
      const aot = (asc[0] >> 3) & 0x1f;
      const mimeCodec = `audio/mp4; codecs="mp4a.40.${aot || 2}"`;
      return {
        kind: 'audio',
        mimeCodec,
        sampleEntryType: 'mp4a',
        timescale: sampleRate,
        codecBox: buildEsdsBox(0x40, asc),
        supported: isTypeSupported(mimeCodec)
      };
    }

    if (cid === 'A_MPEG/L3') {
      const mimeCodec = 'audio/mp4; codecs="mp4a.40.34"';
      return {
        kind: 'audio',
        mimeCodec,
        sampleEntryType: 'mp4a',
        timescale: sampleRate,
        codecBox: buildEsdsBox(0x6b, null),
        supported: isTypeSupported(mimeCodec)
      };
    }

    if (cid === 'A_OPUS') {
      const mimeCodec = 'audio/mp4; codecs="opus"';
      return {
        kind: 'audio',
        mimeCodec,
        sampleEntryType: 'Opus',
        timescale: 48000,
        codecBox: buildDopsBoxFromOpusHead(track.codecPrivate, channels, sampleRate),
        supported: isTypeSupported(mimeCodec)
      };
    }

    return null;
  }

  return null;
}

/**
 * 建置單軌 ISO-BMFF fMP4 Initialization Segment (ftyp + moov/mvex)
 */
export function buildFmp4InitSegment(track: MkvTrackInfo, resolved: ResolvedMkvCodec, mp4TrackId: number): Uint8Array {
  // ftyp
  const ftypPayload = new Uint8Array(24);
  ftypPayload.set([0x69, 0x73, 0x6f, 0x6d], 0); // isom
  writeUint32BE(ftypPayload, 4, 0x200);
  ftypPayload.set([0x69, 0x73, 0x6f, 0x6d], 8); // isom
  ftypPayload.set([0x69, 0x73, 0x6f, 0x36], 12); // iso6
  ftypPayload.set([0x6d, 0x70, 0x34, 0x31], 16); // mp41
  ftypPayload.set([0x64, 0x61, 0x73, 0x68], 20); // dash
  const ftyp = box('ftyp', ftypPayload);

  // mvhd (version 0)
  const mvhdPayload = new Uint8Array(96);
  writeUint32BE(mvhdPayload, 8, 1000); // timescale = 1000
  writeUint32BE(mvhdPayload, 12, 0); // duration = 0 (fragmented)
  writeUint32BE(mvhdPayload, 16, 0x00010000); // rate 1.0
  writeUint16BE(mvhdPayload, 20, 0x0100); // volume 1.0
  // unity matrix
  writeUint32BE(mvhdPayload, 32, 0x00010000);
  writeUint32BE(mvhdPayload, 48, 0x00010000);
  writeUint32BE(mvhdPayload, 64, 0x40000000);
  writeUint32BE(mvhdPayload, 92, mp4TrackId + 1); // next_track_ID
  const mvhd = fullBox('mvhd', 0, 0, mvhdPayload);

  // tkhd (version 0, flags = 3)
  const width = track.video?.pixelWidth || 1920;
  const height = track.video?.pixelHeight || 1080;
  const tkhdPayload = new Uint8Array(80);
  writeUint32BE(tkhdPayload, 8, mp4TrackId);
  writeUint32BE(tkhdPayload, 16, 0); // duration = 0
  if (resolved.kind === 'audio') {
    writeUint16BE(tkhdPayload, 32, 0x0100);
  }
  writeUint32BE(tkhdPayload, 36, 0x00010000);
  writeUint32BE(tkhdPayload, 52, 0x00010000);
  writeUint32BE(tkhdPayload, 68, 0x40000000);
  if (resolved.kind === 'video') {
    writeUint32BE(tkhdPayload, 72, (width & 0xffff) << 16);
    writeUint32BE(tkhdPayload, 76, (height & 0xffff) << 16);
  }
  const tkhd = fullBox('tkhd', 0, 0x000003, tkhdPayload);

  // mdhd (version 0)
  const mdhdPayload = new Uint8Array(20);
  writeUint32BE(mdhdPayload, 8, resolved.timescale);
  writeUint32BE(mdhdPayload, 12, 0); // duration = 0
  writeUint16BE(mdhdPayload, 16, 0x55c4); // 'und'
  const mdhd = fullBox('mdhd', 0, 0, mdhdPayload);

  // hdlr
  const handlerType = resolved.kind === 'video' ? 'vide' : 'soun';
  const handlerName = resolved.kind === 'video' ? 'VideoHandler\0' : 'SoundHandler\0';
  const hdlrPayload = new Uint8Array(20 + handlerName.length);
  for (let i = 0; i < 4; i++) hdlrPayload[4 + i] = handlerType.charCodeAt(i);
  for (let i = 0; i < handlerName.length; i++) hdlrPayload[20 + i] = handlerName.charCodeAt(i);
  const hdlr = fullBox('hdlr', 0, 0, hdlrPayload);

  // vmhd / smhd
  const mediaHeader =
    resolved.kind === 'video' ? fullBox('vmhd', 0, 1, new Uint8Array(8)) : fullBox('smhd', 0, 0, new Uint8Array(4));

  // dinf -> dref -> url
  const drefPayload = new Uint8Array(4);
  writeUint32BE(drefPayload, 0, 1);
  const dinf = box('dinf', fullBox('dref', 0, 0, drefPayload, fullBox('url ', 0, 1)));

  // stsd sample entry
  let sampleEntry: Uint8Array;
  if (resolved.kind === 'video') {
    const entryHead = new Uint8Array(78);
    writeUint16BE(entryHead, 6, 1); // data_reference_index
    writeUint16BE(entryHead, 24, width);
    writeUint16BE(entryHead, 26, height);
    writeUint32BE(entryHead, 28, 0x00480000); // horizresolution 72 dpi
    writeUint32BE(entryHead, 32, 0x00480000); // vertresolution 72 dpi
    writeUint16BE(entryHead, 40, 1); // frame_count
    writeUint16BE(entryHead, 74, 0x0018); // depth
    writeUint16BE(entryHead, 76, 0xffff); // pre_defined = -1
    sampleEntry = resolved.codecBox
      ? box(resolved.sampleEntryType, entryHead, resolved.codecBox)
      : box(resolved.sampleEntryType, entryHead);
  } else {
    const channels = track.audio?.channels || 2;
    const sampleRate = resolved.timescale;
    const entryHead = new Uint8Array(28);
    writeUint16BE(entryHead, 6, 1); // data_reference_index
    writeUint16BE(entryHead, 16, channels);
    writeUint16BE(entryHead, 18, track.audio?.bitDepth || 16);
    writeUint32BE(entryHead, 24, (sampleRate & 0xffff) << 16);
    sampleEntry = resolved.codecBox
      ? box(resolved.sampleEntryType, entryHead, resolved.codecBox)
      : box(resolved.sampleEntryType, entryHead);
  }

  const stsdCount = new Uint8Array(4);
  writeUint32BE(stsdCount, 0, 1);
  const stsd = fullBox('stsd', 0, 0, stsdCount, sampleEntry);
  const emptyTable = new Uint8Array(4);
  const emptyStsz = new Uint8Array(8);
  const stbl = box(
    'stbl',
    stsd,
    fullBox('stts', 0, 0, emptyTable),
    fullBox('stsc', 0, 0, emptyTable),
    fullBox('stsz', 0, 0, emptyStsz),
    fullBox('stco', 0, 0, emptyTable)
  );

  const minf = box('minf', mediaHeader, dinf, stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  const trak = box('trak', tkhd, mdia);

  // mvex -> trex
  const trexPayload = new Uint8Array(20);
  writeUint32BE(trexPayload, 0, mp4TrackId);
  writeUint32BE(trexPayload, 4, 1); // default_sample_description_index
  const mvex = box('mvex', fullBox('trex', 0, 0, trexPayload));

  const moov = box('moov', mvhd, trak, mvex);
  return concatBytes([ftyp, moov]);
}

function buildFmp4MediaSegmentInternal(params: {
  mp4TrackId: number;
  sequenceNumber: number;
  timescale: number;
  defaultDurationTicks: number;
  isVideo: boolean;
  frames: MkvFrame[];
  expectedStartDtsTicks?: number;
}): { data: Uint8Array; endDtsTicks: number } {
  const { mp4TrackId, sequenceNumber, timescale, defaultDurationTicks, isVideo, frames, expectedStartDtsTicks } =
    params;
  if (frames.length === 0) return { data: new Uint8Array(0), endDtsTicks: expectedStartDtsTicks ?? 0 };

  const fallbackDur = Math.max(1, Math.round(defaultDurationTicks));
  const sampleCount = frames.length;

  // 計算 PTS ticks 與 DTS ticks（音訊採精確固定幀樣本數杜絕 Lacing 膨脹；視訊處理 H.264 B-Frame/B-Pyramid 重排）
  const ptsTicks = frames.map((f) => Math.max(0, Math.round((f.timestampMs / 1000) * timescale)));
  let dtsTicks: number[];
  if (isVideo && frames.length > 1) {
    let hasReordering = false;
    for (let i = 1; i < ptsTicks.length; i++) {
      if (ptsTicks[i] < ptsTicks[i - 1]) {
        hasReordering = true;
        break;
      }
    }
    dtsTicks = hasReordering ? [...ptsTicks].sort((a, b) => a - b) : [...ptsTicks];
  } else {
    dtsTicks = [...ptsTicks];
  }

  let baseMediaDecodeTime = dtsTicks[0];
  if (expectedStartDtsTicks !== undefined) {
    const isContinuationCluster = isVideo && !frames[0].isKeyframe;
    const maxSnapDelta = isVideo ? fallbackDur * 16 : fallbackDur * 4;
    if (isContinuationCluster || Math.abs(dtsTicks[0] - expectedStartDtsTicks) <= maxSnapDelta) {
      baseMediaDecodeTime = expectedStartDtsTicks;
    }
  }

  // mfhd
  const mfhdPayload = new Uint8Array(4);
  writeUint32BE(mfhdPayload, 0, sequenceNumber);
  const mfhd = fullBox('mfhd', 0, 0, mfhdPayload);

  // tfhd (flags = 0x020000 default-base-is-moof)
  const tfhdPayload = new Uint8Array(4);
  writeUint32BE(tfhdPayload, 0, mp4TrackId);
  const tfhd = fullBox('tfhd', 0, 0x020000, tfhdPayload);

  // tfdt (version 1, 64-bit baseMediaDecodeTime)
  const tfdtPayload = new Uint8Array(8);
  writeUint64BE(tfdtPayload, 0, baseMediaDecodeTime);
  const tfdt = fullBox('tfdt', 1, 0, tfdtPayload);

  // trun (version 1: signed ctsOffset; flags = 0x000f01: data-offset + duration + size + flags + cts-offset)
  const trunPayload = new Uint8Array(8 + sampleCount * 16);
  writeUint32BE(trunPayload, 0, sampleCount);
  // data_offset 先佔位，待 moof 總長度確定後回填
  let pos = 8;
  let curDts = baseMediaDecodeTime;
  for (let i = 0; i < sampleCount; i++) {
    let dur: number;
    let ctsOffset: number;

    if (!isVideo) {
      // 音訊軌固定採用精確幀樣本數（如 44.1kHz AAC = 1024 ticks）與 ctsOffset = 0，消除 Lacing 時間軸膨脹與重疊
      dur = fallbackDur;
      ctsOffset = 0;
    } else {
      if (i < sampleCount - 1) {
        const diff = dtsTicks[i + 1] - curDts;
        // 若因跨 Cluster B-Pyramid 造成 diff <= 0 或異常大，採用精準單幀 fallbackDur 維持嚴格單調 DTS
        dur = diff > 0 && diff <= fallbackDur * 4 ? diff : fallbackDur;
      } else if (frames[i].durationMs && frames[i].durationMs! > 0) {
        dur = Math.max(1, Math.round((frames[i].durationMs! / 1000) * timescale));
      } else {
        dur = fallbackDur;
      }
      ctsOffset = ptsTicks[i] - curDts;
    }

    const size = frames[i].data.byteLength;
    const flags = isVideo ? (frames[i].isKeyframe ? 0x02000000 : 0x01010000) : 0x02000000;

    writeUint32BE(trunPayload, pos, dur);
    writeUint32BE(trunPayload, pos + 4, size);
    writeUint32BE(trunPayload, pos + 8, flags);
    writeInt32BE(trunPayload, pos + 12, ctsOffset);
    pos += 16;
    curDts += dur;
  }

  const trun = fullBox('trun', 1, 0x000f01, trunPayload);
  const traf = box('traf', tfhd, tfdt, trun);
  const moof = box('moof', mfhd, traf);

  // 回填 trun.data_offset（位於 moof 內部 trun payload offset 4）
  const dataOffset = moof.byteLength + 8;
  const trunOffsetInMoof = moof.byteLength - trun.byteLength;
  writeUint32BE(moof, trunOffsetInMoof + 12 + 4, dataOffset);

  const mdat = box('mdat', ...frames.map((f) => f.data));
  return {
    data: concatBytes([moof, mdat]),
    endDtsTicks: curDts
  };
}

/**
 * 建置單軌 ISO-BMFF fMP4 Media Segment (moof + mdat)
 */
export function buildFmp4MediaSegment(params: {
  mp4TrackId: number;
  sequenceNumber: number;
  timescale: number;
  defaultDurationTicks: number;
  isVideo: boolean;
  frames: MkvFrame[];
  expectedStartDtsTicks?: number;
}): Uint8Array {
  return buildFmp4MediaSegmentInternal(params).data;
}

/**
 * 針對 VP8/VP9 + Opus/Vorbis 的 MKV，將 EBML Header DocType 無損改寫為 "webm" 並組裝 Init Segment
 */
function buildWebmCompatInitSegment(header: MkvHeaderInfo): Uint8Array {
  // 標準 WebM EBML Header (DocType = "webm", version 4, readVersion 2)
  const ebmlHeader = new Uint8Array([
    0x1a, 0x45, 0xdf, 0xa3, // EBML ID
    0x9f, // size = 31
    0x42, 0x86, 0x81, 0x01, // EBMLVersion = 1
    0x42, 0xf7, 0x81, 0x01, // EBMLReadVersion = 1
    0x42, 0xf2, 0x81, 0x04, // EBMLMaxIDLength = 4
    0x42, 0xf3, 0x81, 0x08, // EBMLMaxSizeLength = 8
    0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d, // DocType = "webm"
    0x42, 0x87, 0x81, 0x04, // DocTypeVersion = 4
    0x42, 0x85, 0x81, 0x02 // DocTypeReadVersion = 2
  ]);
  // Segment (unknown size)
  const segmentHeader = new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  const parts: Uint8Array[] = [ebmlHeader, segmentHeader];
  if (header.rawInfoBytes) parts.push(header.rawInfoBytes);
  if (header.rawTracksBytes) parts.push(header.rawTracksBytes);
  return concatBytes(parts);
}

/**
 * 從 MKV 內嵌文字字幕幀抽取並淨化為 SubtitleCue（防 XSS）
 */
export function extractEmbeddedSubtitleCue(frame: MkvFrame, codecId: string): SubtitleCue | null {
  const raw = new TextDecoder('utf-8').decode(frame.data);
  if (!raw || !raw.trim()) return null;

  let textBody = raw;
  const upperCid = (codecId || '').toUpperCase();
  if (upperCid.includes('ASS') || upperCid.includes('SSA')) {
    // Matroska ASS Block 格式：ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text（8 個逗號後為台詞）
    let cursor = 0;
    let commas = 0;
    while (commas < 8) {
      const idx = raw.indexOf(',', cursor);
      if (idx === -1) break;
      cursor = idx + 1;
      commas += 1;
    }
    if (commas === 8) {
      textBody = raw.slice(cursor);
    }
  }

  const sanitized = sanitizeSubtitleText(textBody);
  if (!sanitized) return null;

  const startSec = Math.max(0, Math.round(frame.timestampMs) / 1000);
  const durSec = frame.durationMs && frame.durationMs > 0 ? frame.durationMs / 1000 : 3.0;
  const endSec = Math.round((startSec + durSec) * 1000) / 1000;
  if (endSec <= startSec) return null;

  return { start: startSec, end: endSec, text: sanitized };
}

/**
 * 建立 MKV 按需即時重封裝滑動串流會話（相容 HostBufferedStreamSession 契約）
 */
export async function createMkvBufferedStreamSession(
  file: File,
  transferId: number,
  options: MkvSessionOptions = {}
): Promise<HostBufferedStreamSession> {
  const isTypeSupported = options.isTypeSupported || defaultIsTypeSupported;
  const demuxer = new MkvFileDemuxer(file);
  const header = await demuxer.parseHeader();

  const videoTracks = header.tracks.filter((tr) => tr.trackType === 1);
  const audioTracks = header.tracks.filter((tr) => tr.trackType === 2);
  const subtitleTracks = header.tracks.filter((tr) => {
    const c = (tr.codecId || '').toUpperCase();
    return tr.trackType === 17 && (c === 'S_TEXT/UTF8' || c === 'S_TEXT/ASS' || c === 'S_TEXT/SSA');
  });
  const primarySubTrack = subtitleTracks[0] || null;
  const extractedSubCues: SubtitleCue[] = [];
  const seenSubKeys = new Set<string>();

  const collectSubtitlesFromCluster = (cluster: MkvClusterResult) => {
    if (!primarySubTrack || !options.onEmbeddedSubtitleCues) return;
    let added = false;
    for (const f of cluster.frames) {
      if (f.trackNumber !== primarySubTrack.trackNumber) continue;
      const cue = extractEmbeddedSubtitleCue(f, primarySubTrack.codecId);
      if (!cue) continue;
      const key = `${cue.start}:${cue.end}:${cue.text}`;
      if (!seenSubKeys.has(key)) {
        seenSubKeys.add(key);
        extractedSubCues.push(cue);
        added = true;
      }
    }
    if (added) {
      extractedSubCues.sort((a, b) => a.start - b.start || a.end - b.end);
      options.onEmbeddedSubtitleCues([...extractedSubCues]);
    }
  };

  // 路徑 A：WebM 相容編碼 (VP8 / VP9 + Opus / Vorbis)
  const vpVideo = videoTracks.find((tr) => tr.codecId === 'V_VP9' || tr.codecId === 'V_VP8');
  if (vpVideo) {
    const vCodec = vpVideo.codecId === 'V_VP9' ? 'vp9' : 'vp8';
    const webmAudio = audioTracks.find((tr) => tr.codecId === 'A_OPUS' || tr.codecId === 'A_VORBIS');
    const aCodec = webmAudio ? (webmAudio.codecId === 'A_OPUS' ? 'opus' : 'vorbis') : null;
    const hasUnsupportedAudio = audioTracks.length > 0 && !webmAudio;
    const mimeCodec = aCodec ? `video/webm; codecs="${vCodec}, ${aCodec}"` : `video/webm; codecs="${vCodec}"`;

    if (isTypeSupported(mimeCodec) && header.rawInfoBytes && header.rawTracksBytes) {
      let disposed = false;
      let segIndex = 0;
      const initBytes = buildWebmCompatInitSegment(header);
      const initSegments = new Map<number, Uint8Array>([[1, initBytes]]);
      const meta: LocalStreamMseInitMeta = {
        transferId,
        fileName: file.name,
        fileSize: file.size,
        durationSec: header.durationSec,
        tracks: [{ trackId: 1, kind: 'muxed', mimeCodec }],
        targetBufferAheadSec: DEFAULT_BUFFER_AHEAD_SEC,
        audioUnsupported: hasUnsupportedAudio || undefined
      };

      return {
        transferId,
        meta,
        initSegments,
        async pullNextSegments(maxSegments: number = 3) {
          if (disposed) return { segments: [], eof: true };
          const segments: EmittedMediaSegment[] = [];
          let eof = false;
          for (let i = 0; i < maxSegments; i++) {
            const cluster = await demuxer.readNextCluster();
            if (!cluster) {
              eof = true;
              break;
            }
            collectSubtitlesFromCluster(cluster);
            segIndex += 1;
            segments.push({
              trackId: 1,
              segmentIndex: segIndex,
              data: cluster.rawClusterBytes,
              isInit: false,
              isLast: false
            });
          }
          if (eof && segments.length > 0) {
            segments[segments.length - 1].isLast = true;
          }
          return { segments, eof };
        },
        async seekTo(targetTimeSec: number) {
          if (disposed) return;
          demuxer.seekTo(targetTimeSec, vpVideo.trackNumber);
        },
        dispose() {
          disposed = true;
        }
      };
    }
  }

  // 路徑 B：ISO-BMFF fMP4 無損重封裝 (H.264 / HEVC / AV1 + AAC / MP3 / Opus)
  let selectedVideo: { track: MkvTrackInfo; resolved: ResolvedMkvCodec; mp4Id: number } | null = null;
  let foundUnsupportedVideo = false;

  for (const vt of videoTracks) {
    const res = resolveMkvTrackForFmp4(vt, isTypeSupported);
    if (res && res.supported) {
      selectedVideo = { track: vt, resolved: res, mp4Id: 1 };
      break;
    } else {
      foundUnsupportedVideo = true;
    }
  }

  let selectedAudio: { track: MkvTrackInfo; resolved: ResolvedMkvCodec; mp4Id: number } | null = null;
  for (const at of audioTracks) {
    const res = resolveMkvTrackForFmp4(at, isTypeSupported);
    if (res && res.supported) {
      selectedAudio = { track: at, resolved: res, mp4Id: 2 };
      break;
    }
  }

  // 若影片有視訊軌但全部不被瀏覽器 MSE 硬解支援（例如 10-bit Hi10P H.264），精準拋出視訊編碼錯誤
  if (videoTracks.length > 0 && !selectedVideo && foundUnsupportedVideo) {
    throw new Error('ERR_MSE_VIDEO_CODEC_UNSUPPORTED');
  }

  if (!selectedVideo && !selectedAudio) {
    throw new Error('ERR_MSE_CONTAINER_UNSUPPORTED');
  }

  const audioUnsupported = audioTracks.length > 0 && !selectedAudio;
  const descriptors: MseTrackDescriptor[] = [];
  const initSegments = new Map<number, Uint8Array>();

  if (selectedVideo) {
    descriptors.push({
      trackId: selectedVideo.mp4Id,
      kind: 'video',
      mimeCodec: selectedVideo.resolved.mimeCodec
    });
    initSegments.set(
      selectedVideo.mp4Id,
      buildFmp4InitSegment(selectedVideo.track, selectedVideo.resolved, selectedVideo.mp4Id)
    );
  }

  if (selectedAudio) {
    descriptors.push({
      trackId: selectedAudio.mp4Id,
      kind: 'audio',
      mimeCodec: selectedAudio.resolved.mimeCodec
    });
    initSegments.set(
      selectedAudio.mp4Id,
      buildFmp4InitSegment(selectedAudio.track, selectedAudio.resolved, selectedAudio.mp4Id)
    );
  }

  const meta: LocalStreamMseInitMeta = {
    transferId,
    fileName: file.name,
    fileSize: file.size,
    durationSec: header.durationSec,
    tracks: descriptors,
    targetBufferAheadSec: DEFAULT_BUFFER_AHEAD_SEC,
    audioUnsupported: audioUnsupported || undefined
  };

  let disposed = false;
  let videoSeq = 0;
  let audioSeq = 0;
  let nextExpectedVideoDts: number | undefined;
  let nextExpectedAudioDts: number | undefined;

  const videoDefaultDurTicks = selectedVideo
    ? selectedVideo.track.defaultDurationNs > 0
      ? Math.round((selectedVideo.track.defaultDurationNs / 1e9) * selectedVideo.resolved.timescale)
      : Math.round(selectedVideo.resolved.timescale / 24)
    : 3750;

  const audioDefaultDurTicks = selectedAudio
    ? selectedAudio.track.defaultDurationNs > 0
      ? Math.round((selectedAudio.track.defaultDurationNs / 1e9) * selectedAudio.resolved.timescale)
      : selectedAudio.track.codecId.toUpperCase() === 'A_MPEG/L3'
        ? 1152
        : selectedAudio.track.codecId.toUpperCase() === 'A_OPUS'
          ? 960
          : 1024
    : 1024;

  return {
    transferId,
    meta,
    initSegments,
    async pullNextSegments(maxSegments: number = 4) {
      if (disposed) return { segments: [], eof: true };
      const segments: EmittedMediaSegment[] = [];
      let eof = false;

      // 每次 Cluster 通常對應 1 個視訊 GOP（+ 對應音訊），依 maxSegments 控制輸出量
      const maxClusters = Math.max(1, Math.ceil(maxSegments / Math.max(1, descriptors.length)));
      for (let c = 0; c < maxClusters; c++) {
        const cluster = await demuxer.readNextCluster();
        if (!cluster) {
          eof = true;
          break;
        }
        collectSubtitlesFromCluster(cluster);

        if (selectedVideo) {
          const vFrames = cluster.frames.filter((f) => f.trackNumber === selectedVideo!.track.trackNumber);
          if (vFrames.length > 0) {
            videoSeq += 1;
            const built = buildFmp4MediaSegmentInternal({
              mp4TrackId: selectedVideo.mp4Id,
              sequenceNumber: videoSeq,
              timescale: selectedVideo.resolved.timescale,
              defaultDurationTicks: videoDefaultDurTicks,
              isVideo: true,
              frames: vFrames,
              expectedStartDtsTicks: nextExpectedVideoDts
            });
            nextExpectedVideoDts = built.endDtsTicks;
            segments.push({
              trackId: selectedVideo.mp4Id,
              segmentIndex: videoSeq,
              data: built.data,
              isInit: false,
              isLast: false
            });
          }
        }

        if (selectedAudio) {
          const aFrames = cluster.frames.filter((f) => f.trackNumber === selectedAudio!.track.trackNumber);
          if (aFrames.length > 0) {
            audioSeq += 1;
            const built = buildFmp4MediaSegmentInternal({
              mp4TrackId: selectedAudio.mp4Id,
              sequenceNumber: audioSeq,
              timescale: selectedAudio.resolved.timescale,
              defaultDurationTicks: audioDefaultDurTicks,
              isVideo: false,
              frames: aFrames,
              expectedStartDtsTicks: nextExpectedAudioDts
            });
            nextExpectedAudioDts = built.endDtsTicks;
            segments.push({
              trackId: selectedAudio.mp4Id,
              segmentIndex: audioSeq,
              data: built.data,
              isInit: false,
              isLast: false
            });
          }
        }
      }

      if (eof && segments.length > 0) {
        segments[segments.length - 1].isLast = true;
      }
      return { segments, eof };
    },
    async seekTo(targetTimeSec: number) {
      if (disposed) return;
      nextExpectedVideoDts = undefined;
      nextExpectedAudioDts = undefined;
      demuxer.seekTo(targetTimeSec, selectedVideo?.track.trackNumber);
    },
    dispose() {
      disposed = true;
    }
  };
}
