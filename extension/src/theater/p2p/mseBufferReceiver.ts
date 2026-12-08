import { LocalStreamMseInitMeta } from '../../types/protocol';
import { BUFFER_EVICT_BEHIND_SEC, computeEvictionRange } from './bufferController';

export interface MseReceiverCallbacks {
  onMediaSourceUrlReady?: (objectUrl: string) => void;
  onError?: (code: string, detail?: string) => void;
}

interface TrackBufferState {
  sourceBuffer: SourceBuffer;
  queue: Uint8Array[];
  initSegment: Uint8Array | null;
  pendingRemove: { start: number; end: number } | null;
}

/**
 * Syncine 3.0.0 模式 2A 觀眾端 MSE 多軌滑動緩衝接收器
 *
 * 職責：
 * - 依據房主 LS_MSE_INIT 建立 MediaSource 與各軌 SourceBuffer（video + audio 或 muxed webm）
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
  private disposed = false;
  private eosRequested = false;

  constructor(meta: LocalStreamMseInitMeta, callbacks: MseReceiverCallbacks = {}) {
    this.meta = meta;
    this.callbacks = callbacks;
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
      const onOpen = () => {
        ms.removeEventListener('sourceopen', onOpen);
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
              throw new Error('ERR_MSE_CONTAINER_UNSUPPORTED');
            }
            const sb = ms.addSourceBuffer(tr.mimeCodec);
            if (tr.kind === 'muxed') {
              sb.mode = 'sequence';
            }
            const state: TrackBufferState = {
              sourceBuffer: sb,
              queue: [],
              initSegment: null,
              pendingRemove: null
            };
            sb.addEventListener('updateend', () => {
              this.pumpTrack(tr.trackId);
            });
            sb.addEventListener('error', () => {
              this.callbacks.onError?.('ERR_MSE_CONTAINER_UNSUPPORTED', 'SourceBuffer decode error');
            });
            this.tracks.set(tr.trackId, state);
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

      setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('ERR_MSE_CONTAINER_UNSUPPORTED'));
        }
      }, 3500);
    });
  }

  public appendSegment(trackId: number, data: Uint8Array, isInit: boolean): void {
    if (this.disposed) return;
    const tr = this.tracks.get(trackId);
    if (!tr) return;

    if (isInit) {
      tr.initSegment = data;
    }
    tr.queue.push(data);
    this.pumpTrack(trackId);
  }

  private pumpTrack(trackId: number): void {
    if (this.disposed) return;
    const tr = this.tracks.get(trackId);
    if (!tr || tr.sourceBuffer.updating) return;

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
        tr.sourceBuffer.appendBuffer(next.buffer as ArrayBuffer);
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
      if (tr.sourceBuffer.updating || tr.queue.length > 0) return;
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
