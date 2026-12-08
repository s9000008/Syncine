/**
 * Syncine 3.0.0 模式 2：P2P 資源直傳二進位分塊協定與背壓流控工具 (Pure Module)
 *
 * 封包結構（Big-Endian）：
 * - Byte 0..3: uint32 transferId (區分不同傳輸批次，防舊批次殘留封包污染)
 * - Byte 4..7: uint32 chunkIndex (0-based 分塊序號)
 * - Byte 8..N: 原始二進位資料酬載 (預設 64KB)
 */

export const CHUNK_HEADER_BYTES = 8;
export const DEFAULT_CHUNK_SIZE = 64 * 1024; // 64 KB
export const BACKPRESSURE_HIGH_WATER_MARK = 4 * 1024 * 1024; // 4 MB
export const BACKPRESSURE_LOW_WATER_MARK = 1 * 1024 * 1024; // 1 MB

export interface DecodedFileChunk {
  transferId: number;
  chunkIndex: number;
  payload: Uint8Array;
}

export interface TransferProgressStats {
  receivedChunks: number;
  totalChunks: number;
  bytesTransferred: number;
  totalBytes: number;
  percent: number;
  bytesPerSecond: number;
}

export function generateTransferId(): number {
  const arr = new Uint32Array(1);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(arr);
    return (arr[0] >>> 0) || 1;
  }
  return Math.max(1, Math.floor(Date.now() % 0xffffffff));
}

export function calculateTotalChunks(fileSize: number, chunkSize: number = DEFAULT_CHUNK_SIZE): number {
  if (!Number.isFinite(fileSize) || fileSize <= 0 || chunkSize <= 0) return 0;
  return Math.ceil(fileSize / chunkSize);
}

export function encodeFileChunk(transferId: number, chunkIndex: number, payload: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(CHUNK_HEADER_BYTES + payload.byteLength);
  const view = new DataView(buffer);
  view.setUint32(0, transferId >>> 0, false);
  view.setUint32(4, chunkIndex >>> 0, false);
  new Uint8Array(buffer, CHUNK_HEADER_BYTES).set(payload);
  return buffer;
}

export function decodeFileChunk(raw: ArrayBuffer | Uint8Array): DecodedFileChunk | null {
  let bytes: Uint8Array;
  if (raw instanceof ArrayBuffer) {
    bytes = new Uint8Array(raw);
  } else if (raw instanceof Uint8Array) {
    bytes = raw;
  } else {
    return null;
  }

  if (bytes.byteLength < CHUNK_HEADER_BYTES) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, CHUNK_HEADER_BYTES);
  const transferId = view.getUint32(0, false);
  const chunkIndex = view.getUint32(4, false);
  const payload = bytes.slice(CHUNK_HEADER_BYTES);

  return { transferId, chunkIndex, payload };
}

export function shouldPauseForBackpressure(
  bufferedAmount: number,
  highWaterMark: number = BACKPRESSURE_HIGH_WATER_MARK
): boolean {
  return Number.isFinite(bufferedAmount) && bufferedAmount >= highWaterMark;
}

export function shouldResumeFromBackpressure(
  bufferedAmount: number,
  lowWaterMark: number = BACKPRESSURE_LOW_WATER_MARK
): boolean {
  return !Number.isFinite(bufferedAmount) || bufferedAmount <= lowWaterMark;
}

export function computeTransferProgress(
  receivedChunks: number,
  totalChunks: number,
  bytesTransferred: number,
  totalBytes: number,
  elapsedMs: number
): TransferProgressStats {
  const safeTotal = Math.max(1, totalChunks);
  const clampedChunks = Math.max(0, Math.min(receivedChunks, safeTotal));
  const percent = totalChunks > 0 ? Math.min(100, Math.round((clampedChunks / safeTotal) * 1000) / 10) : 0;
  const bytesPerSecond = elapsedMs > 50 ? Math.round((bytesTransferred / elapsedMs) * 1000) : 0;

  return {
    receivedChunks: clampedChunks,
    totalChunks,
    bytesTransferred: Math.max(0, bytesTransferred),
    totalBytes: Math.max(0, totalBytes),
    percent,
    bytesPerSecond
  };
}

/**
 * 判斷瀏覽器 MediaSource (MSE) 是否支援對該 MIME 進行漸進串流起播
 */
export function resolveProgressiveMseMime(mimeType: string, fileName: string = ''): string | null {
  if (typeof MediaSource === 'undefined' || typeof MediaSource.isTypeSupported !== 'function') {
    return null;
  }
  const lowerMime = (mimeType || '').toLowerCase();
  const lowerName = (fileName || '').toLowerCase();

  // WebM 格式原生最適合 MSE 漸進追加
  if (lowerMime.includes('webm') || lowerName.endsWith('.webm')) {
    const candidates = [
      'video/webm; codecs="vp9, opus"',
      'video/webm; codecs="vp8, opus"',
      'video/webm; codecs="vp8, vorbis"',
      'video/webm'
    ];
    for (const c of candidates) {
      if (MediaSource.isTypeSupported(c)) return c;
    }
  }

  return null;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}
