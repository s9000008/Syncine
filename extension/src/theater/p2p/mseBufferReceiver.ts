import { LocalStreamMseInitMeta } from '../../types/protocol';
import { BUFFER_EVICT_BEHIND_SEC, computeEvictionRange } from './bufferController';

export interface MseReceiverCallbacks {
  onMediaSourceUrlReady?: (objectUrl: string) => void;
  onError?: (code: string, detail?: string) => void;
}

interface TrackBufferState {
  sourceBuffer: SourceBuffer | null;
  queue: Uint8Array[];
  initSegment: Uint8Array | null;
  pendingRemove: { start: number; end: number } | null;
}

/**
 * Syncine 3.0.0 模式 2A 觀眾端 MSE 多軌滑動緩衝接收器
 *
 * 職責：
 * - 依據房主 LS_MSE_INIT 建立 MediaSource 與各軌 SourceBuffer（video + audio 或 muxed webm）
 * - 支援 Pre-Open 緩衝佇列：在 sourceopen 尚未觸發前安全暫存 Init Segment 與 Media Segments，杜絕非同步競態丟包
 * - 有序寫入 Init Segment 與 Media Segments，不阻塞主執行緒
 * - 依據當前播放時間自動回收 30 秒以前之已播緩衝（防止長片爆記憶體）
 * - 支援隨機 Seek 前清空殘留緩衝並重新注入 Init Segment
 */
export class MseBufferReceiver {
  private readonly meta: LocalStreamMseInitMeta;
  private readonly callbacks: MseReceiverCallbacks;
  private mediaSource: MediaSource | null = null;
  private objectUrl: string | null = null;
  private readonly tracks = new Map<number, TrackBufferState>();
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private eosRequested = false;

  constructor(meta: LocalStreamMseInitMeta, callbacks: MseReceiverCallbacks = {}) {
    this.meta = meta;
    this.callbacks = callbacks;
    // 在建構子即預先建立每條軌道的 Pre-Open 緩衝佇列，確保 sourceopen 完成前抵達的 Init/Media 封包零遺失
    for (const tr of meta.tracks) {
      this.tracks.set(tr.trackId, {
        sourceBuffer: null,
        queue: [],
        initSegment: null,
        pendingRemove: null
      });
    }
  }

  public init(): Promise<void> {
    if (typeof MediaSource === 'undefined') {
      return Promise.reject(new Error('ERR_MSE_CONTAINER_UNSUPPORTED'));
    }

    return new Promise<void>((resolve, reject) => {
      const ms = new MediaSource();
      this.mediaSource = ms;
      const url = URL.createObjectURL(ms);
      this.objectUrl = url;

      let settled = false;
      const clearOpenTimer = () => {
        if (this.openTimer !== null) {
          clearTimeout(this.openTimer);
          this.openTimer = null;
        }
      };

      const onOpen = () => {
        ms.removeEventListener('sourceopen', onOpen);
        clearOpenTimer();
        if (this.disposed) return;

        try {
          if (this.meta.durationSec > 0 && Number.isFinite(this.meta.durationSec)) {
            try {
              ms.duration = this.meta.durationSec;
            } catch {
              // ignore duration set before init
            }
          }

          for (const tr of this.meta.tracks) {
            if (!MediaSource.isTypeSupported(tr.mimeCodec)) {
              const errCode =
                tr.kind === 'video' ? 'ERR_MSE_VIDEO_CODEC_UNSUPPORTED' : 'ERR_MSE_CONTAINER_UNSUPPORTED';
              throw new Error(errCode);
            }
            const sb = ms.addSourceBuffer(tr.mimeCodec);
            if (tr.kind === 'muxed') {
              sb.mode = 'sequence';
            }
            let state = this.tracks.get(tr.trackId);
            if (!state) {
              state = {
                sourceBuffer: sb,
                queue: [],
                initSegment: null,
                pendingRemove: null
              };
              this.tracks.set(tr.trackId, state);
            } else {
              state.sourceBuffer = sb;
            }
            sb.addEventListener('updateend', () => {
              this.pumpTrack(tr.trackId);
            });
            sb.addEventListener('error', () => {
              this.callbacks.onError?.('ERR_MSE_CONTAINER_UNSUPPORTED', 'SourceBuffer decode error');
            });
          }

          // 立即沖刷 sourceopen 前暫存於 Pre-Open 佇列的 Init Segment 與 Media Segments
          for (const tr of this.meta.tracks) {
            this.pumpTrack(tr.trackId);
          }

          settled = true;
          resolve();
        } catch (err: any) {
          settled = true;
          reject(new Error(err?.message || 'ERR_MSE_CONTAINER_UNSUPPORTED'));
        }
      };

      ms.addEventListener('sourceopen', onOpen);
      // 交給 <video src={url}> 以觸發 sourceopen
      this.callbacks.onMediaSourceUrlReady?.(url);

      // 放寬至 10,000 ms，避免背景分頁切換延遲造成誤判
      this.openTimer = setTimeout(() => {
        this.openTimer = null;
        if (!settled) {
          settled = true;
          reject(new Error('ERR_MSE_CONTAINER_UNSUPPORTED'));
        }
      }, 10_000);
    });
  }

  public appendSegment(trackId: number, data: Uint8Array, isInit: boolean): void {
    if (this.disposed) return;
    const tr = this.tracks.get(trackId);
    if (!tr) return;

    if (isInit) {
      tr.initSegment = data;
      // 若尚未 sourceopen，確保 Init Segment 永遠排在該軌佇列首位
      if (!tr.sourceBuffer) {
        tr.queue.unshift(data);
        return;
      }
    }
    tr.queue.push(data);
    this.pumpTrack(trackId);
  }

  private pumpTrack(trackId: number): void {
    if (this.disposed) return;
    const tr = this.tracks.get(trackId);
    if (!tr || !tr.sourceBuffer || tr.sourceBuffer.updating) return;

    if (tr.pendingRemove) {
      const range = tr.pendingRemove;
      tr.pendingRemove = null;
      try {
        tr.sourceBuffer.remove(range.start, range.end);
        return;
      } catch {
        // ignore remove errors when buffer empty
      }
    }

    if (tr.queue.length > 0) {
      const next = tr.queue.shift()!;
      try {
        const buf =
          next.byteOffset === 0 && next.byteLength === next.buffer.byteLength
            ? (next.buffer as ArrayBuffer)
            : next.slice().buffer;
        tr.sourceBuffer.appendBuffer(buf);
        return;
      } catch (err: any) {
        if (err?.name === 'QuotaExceededError') {
          this.callbacks.onError?.('ERR_STORAGE_QUOTA_EXCEEDED', 'MSE QuotaExceededError');
        } else {
          this.callbacks.onError?.('ERR_MSE_CONTAINER_UNSUPPORTED', err?.message || 'appendBuffer failed');
        }
      }
    }

    if (this.eosRequested) {
      this.tryEndOfStream();
    }
  }

  public evictOldBuffer(currentTime: number): void {
    if (this.disposed || !Number.isFinite(currentTime)) return;
    for (const [trackId, tr] of this.tracks.entries()) {
      if (!tr.sourceBuffer) continue;
      try {
        const buffered = tr.sourceBuffer.buffered;
        if (!buffered || buffered.length === 0) continue;
        const start = buffered.start(0);
        const range = computeEvictionRange(start, currentTime, BUFFER_EVICT_BEHIND_SEC);
        if (range) {
          tr.pendingRemove = range;
          this.pumpTrack(trackId);
        }
      } catch {
        // ignore detached buffer
      }
    }
  }

  public prepareForSeek(): void {
    if (this.disposed) return;
    this.eosRequested = false;
    for (const [trackId, tr] of this.tracks.entries()) {
      tr.queue.length = 0;
      if (!tr.sourceBuffer) {
        if (tr.initSegment) {
          tr.queue.push(tr.initSegment);
        }
        continue;
      }
      try {
        if (tr.sourceBuffer.updating) {
          tr.sourceBuffer.abort();
        }
        const buffered = tr.sourceBuffer.buffered;
        if (buffered && buffered.length > 0) {
          tr.pendingRemove = { start: 0, end: buffered.end(buffered.length - 1) + 1 };
        }
        if (tr.initSegment) {
          tr.queue.push(tr.initSegment);
        }
        this.pumpTrack(trackId);
      } catch {
        // ignore abort race
      }
    }
  }

  public markEndOfStream(): void {
    this.eosRequested = true;
    this.tryEndOfStream();
  }

  private tryEndOfStream(): void {
    if (this.disposed || !this.mediaSource || this.mediaSource.readyState !== 'open') return;
    for (const tr of this.tracks.values()) {
      if (!tr.sourceBuffer || tr.sourceBuffer.updating || tr.queue.length > 0) return;
    }
    try {
      this.mediaSource.endOfStream();
    } catch {
      // ignore duplicate EOS
    }
  }

  public getBufferWindow(currentTime: number): { bufferedStart: number; bufferedEnd: number; bufferAheadSec: number } {
    if (this.disposed || this.tracks.size === 0) {
      return { bufferedStart: 0, bufferedEnd: 0, bufferAheadSec: 0 };
    }

    let minEnd = Infinity;
    let maxStart = 0;
    let hasAnyRange = false;

    for (const tr of this.tracks.values()) {
      if (!tr.sourceBuffer) {
        minEnd = 0;
        continue;
      }
      try {
        const buffered = tr.sourceBuffer.buffered;
        if (!buffered || buffered.length === 0) {
          minEnd = 0;
          continue;
        }
        hasAnyRange = true;
        // 尋找包含 currentTime（或緊接其後）的緩衝區段
        let matchedEnd = buffered.end(buffered.length - 1);
        let matchedStart = buffered.start(0);
        for (let i = 0; i < buffered.length; i++) {
          const s = buffered.start(i);
          const e = buffered.end(i);
          if (currentTime >= s - 1 && currentTime <= e + 1) {
            matchedStart = s;
            matchedEnd = e;
            break;
          }
        }
        minEnd = Math.min(minEnd, matchedEnd);
        maxStart = Math.max(maxStart, matchedStart);
      } catch {
        minEnd = 0;
      }
    }

    const bufferedEnd = hasAnyRange && Number.isFinite(minEnd) ? minEnd : 0;
    const bufferAheadSec = Math.max(0, Math.round((bufferedEnd - Math.max(0, currentTime)) * 10) / 10);
    return {
      bufferedStart: maxStart,
      bufferedEnd,
      bufferAheadSec
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.openTimer !== null) {
      clearTimeout(this.openTimer);
      this.openTimer = null;
    }
    this.tracks.clear();
    this.mediaSource = null;
    if (this.objectUrl) {
      try {
        URL.revokeObjectURL(this.objectUrl);
      } catch {
        // ignore
      }
      this.objectUrl = null;
    }
  }
}
