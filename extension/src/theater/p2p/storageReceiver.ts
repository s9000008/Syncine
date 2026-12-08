import { LocalStreamFileMeta } from '../../types/protocol';
import {
  TransferProgressStats,
  computeTransferProgress,
  resolveProgressiveMseMime
} from './chunkProtocol';

export type ReceiverStorageBackend = 'MSE_PROGRESSIVE' | 'OPFS' | 'BLOB_MEMORY';

export interface StorageReceiverCallbacks {
  onProgress?: (stats: TransferProgressStats, backend: ReceiverStorageBackend) => void;
  onPlayableUrlReady?: (url: string, backend: ReceiverStorageBackend, isComplete: boolean) => void;
  onError?: (code: string, message: string) => void;
}

/**
 * Syncine 3.0.0 模式 2 觀眾端雙軌接收與安全暫存引擎
 *
 * - 軌道 2A (MSE_PROGRESSIVE)：針對支援漸進播放之 WebM，邊收邊餵入 MediaSource 即時起播
 * - 軌道 2B (OPFS)：優先將一般 MP4/MKV 大檔寫入 Origin Private File System（不佔系統 RAM），離房自動刪檔
 * - 軌道 2C (BLOB_MEMORY)：環境不支援 OPFS 時之安全記憶體降級
 */
export class LocalFileStorageReceiver {
  private readonly meta: LocalStreamFileMeta;
  private readonly callbacks: StorageReceiverCallbacks;
  private backend: ReceiverStorageBackend = 'BLOB_MEMORY';
  private startedAt: number = Date.now();
  private receivedChunks: number = 0;
  private bytesTransferred: number = 0;
  private disposed: boolean = false;
  private objectUrl: string | null = null;

  // OPFS 狀態
  private opfsFileName: string | null = null;
  private opfsWritable: any = null;
  private opfsFileHandle: any = null;
  private writeQueue: Promise<void> = Promise.resolve();

  // Blob 降級緩衝
  private memoryChunks: (Uint8Array | null)[] = [];

  // MSE 漸進狀態
  private mediaSource: MediaSource | null = null;
  private sourceBuffer: SourceBuffer | null = null;
  private msePendingQueue: Uint8Array[] = [];
  private mseAppending: boolean = false;
  private mseEndPending: boolean = false;
  private mseReadyNotified: boolean = false;

  constructor(meta: LocalStreamFileMeta, callbacks: StorageReceiverCallbacks = {}) {
    this.meta = meta;
    this.callbacks = callbacks;
  }

  public getBackend(): ReceiverStorageBackend {
    return this.backend;
  }

  public async init(): Promise<ReceiverStorageBackend> {
    this.startedAt = Date.now();
    this.receivedChunks = 0;
    this.bytesTransferred = 0;

    // 1. 優先檢查是否可啟用 MSE 漸進串流（WebM）
    const mseMime = resolveProgressiveMseMime(this.meta.mimeType, this.meta.fileName);
    if (mseMime) {
      try {
        await this.initMseBackend(mseMime);
        this.backend = 'MSE_PROGRESSIVE';
        return this.backend;
      } catch {
        this.cleanupMse();
      }
    }

    // 2. 優先使用 OPFS 磁碟沙盒（不佔爆系統 RAM）
    if (typeof navigator !== 'undefined' && typeof (navigator.storage as any)?.getDirectory === 'function') {
      try {
        const rootDir = await (navigator.storage as any).getDirectory();
        this.opfsFileName = `syncine_ls_${this.meta.transferId}_${Date.now()}.tmp`;
        this.opfsFileHandle = await rootDir.getFileHandle(this.opfsFileName, { create: true });
        if (typeof this.opfsFileHandle.createWritable === 'function') {
          this.opfsWritable = await this.opfsFileHandle.createWritable();
          this.backend = 'OPFS';
          return this.backend;
        }
      } catch {
        this.opfsWritable = null;
        this.opfsFileHandle = null;
        this.opfsFileName = null;
      }
    }

    // 3. 安全降級至記憶體分塊陣列
    this.memoryChunks = new Array(Math.max(0, this.meta.totalChunks)).fill(null);
    this.backend = 'BLOB_MEMORY';
    return this.backend;
  }

  private initMseBackend(mimeCodec: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ms = new MediaSource();
      this.mediaSource = ms;
      const url = URL.createObjectURL(ms);
      this.objectUrl = url;

      const onOpen = () => {
        ms.removeEventListener('sourceopen', onOpen);
        try {
          const sb = ms.addSourceBuffer(mimeCodec);
          sb.mode = 'sequence';
          sb.addEventListener('updateend', () => {
            this.mseAppending = false;
            this.flushMseQueue();
          });
          this.sourceBuffer = sb;
          resolve();
        } catch (err) {
          reject(err);
        }
      };

      ms.addEventListener('sourceopen', onOpen);
      // 立即將 MediaSource URL 交給 <video> 才會觸發 sourceopen
      this.mseReadyNotified = true;
      this.callbacks.onPlayableUrlReady?.(url, 'MSE_PROGRESSIVE', false);
      // 容錯：若 2500ms 內未開通 sourceopen，退回 OPFS / Blob
      setTimeout(() => {
        if (ms.readyState === 'closed') {
          reject(new Error('MSE sourceopen timeout'));
        }
      }, 2500);
    });
  }

  private flushMseQueue(): void {
    if (this.disposed || !this.sourceBuffer || this.mseAppending || this.sourceBuffer.updating) return;
    if (this.msePendingQueue.length > 0) {
      const next = this.msePendingQueue.shift()!;
      this.mseAppending = true;
      try {
        this.sourceBuffer.appendBuffer(next.buffer as ArrayBuffer);
      } catch (err: any) {
        this.mseAppending = false;
        this.callbacks.onError?.('ERR_STORAGE_QUOTA_EXCEEDED', err?.message || 'MSE appendBuffer failed');
      }
      return;
    }

    if (this.mseEndPending && this.mediaSource && this.mediaSource.readyState === 'open') {
      try {
        this.mediaSource.endOfStream();
      } catch {
        // ignore duplicate endOfStream
      }
      this.mseEndPending = false;
    }
  }

  public appendChunk(chunkIndex: number, payload: Uint8Array): void {
    if (this.disposed) return;

    this.receivedChunks += 1;
    this.bytesTransferred += payload.byteLength;

    if (this.backend === 'MSE_PROGRESSIVE') {
      this.msePendingQueue.push(payload);
      this.flushMseQueue();
    } else if (this.backend === 'OPFS' && this.opfsWritable) {
      const offset = chunkIndex * this.meta.chunkSize;
      const copy = new Uint8Array(payload);
      this.writeQueue = this.writeQueue
        .then(async () => {
          if (this.disposed || !this.opfsWritable) return;
          await this.opfsWritable.write({ type: 'write', position: offset, data: copy });
        })
        .catch((err) => {
          this.callbacks.onError?.('ERR_STORAGE_QUOTA_EXCEEDED', err?.message || 'OPFS write failed');
        });
    } else {
      if (chunkIndex >= 0 && chunkIndex < this.memoryChunks.length) {
        this.memoryChunks[chunkIndex] = payload;
      } else {
        this.memoryChunks.push(payload);
      }
    }

    const stats = computeTransferProgress(
      this.receivedChunks,
      this.meta.totalChunks,
      this.bytesTransferred,
      this.meta.fileSize,
      Date.now() - this.startedAt
    );
    this.callbacks.onProgress?.(stats, this.backend);
  }

  public async finalize(): Promise<string | null> {
    if (this.disposed) return null;

    if (this.backend === 'MSE_PROGRESSIVE') {
      this.mseEndPending = true;
      this.flushMseQueue();
      if (this.objectUrl && !this.mseReadyNotified) {
        this.callbacks.onPlayableUrlReady?.(this.objectUrl, 'MSE_PROGRESSIVE', true);
      }
      return this.objectUrl;
    }

    if (this.backend === 'OPFS' && this.opfsWritable && this.opfsFileHandle) {
      await this.writeQueue;
      await this.opfsWritable.close();
      this.opfsWritable = null;
      const file: File = await this.opfsFileHandle.getFile();
      const typedBlob = new Blob([file], { type: this.meta.mimeType || 'video/mp4' });
      this.revokeObjectUrl();
      this.objectUrl = URL.createObjectURL(typedBlob);
      this.callbacks.onPlayableUrlReady?.(this.objectUrl, 'OPFS', true);
      return this.objectUrl;
    }

    const validParts = this.memoryChunks.filter((p): p is Uint8Array => p !== null);
    const blob = new Blob(validParts as BlobPart[], { type: this.meta.mimeType || 'video/mp4' });
    this.memoryChunks = [];
    this.revokeObjectUrl();
    this.objectUrl = URL.createObjectURL(blob);
    this.callbacks.onPlayableUrlReady?.(this.objectUrl, 'BLOB_MEMORY', true);
    return this.objectUrl;
  }

  private cleanupMse(): void {
    this.msePendingQueue = [];
    this.sourceBuffer = null;
    this.mediaSource = null;
  }

  private revokeObjectUrl(): void {
    if (this.objectUrl) {
      try {
        URL.revokeObjectURL(this.objectUrl);
      } catch {
        // ignore
      }
      this.objectUrl = null;
    }
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.cleanupMse();
    this.memoryChunks = [];
    this.revokeObjectUrl();

    if (this.opfsWritable) {
      try {
        await this.opfsWritable.abort();
      } catch {
        // ignore
      }
      this.opfsWritable = null;
    }

    if (this.opfsFileName && typeof navigator !== 'undefined' && typeof (navigator.storage as any)?.getDirectory === 'function') {
      try {
        const rootDir = await (navigator.storage as any).getDirectory();
        await rootDir.removeEntry(this.opfsFileName);
      } catch {
        // ignore missing file
      }
      this.opfsFileName = null;
      this.opfsFileHandle = null;
    }
  }
}
