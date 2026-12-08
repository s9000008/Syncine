import { DEFAULT_CHUNK_SIZE } from './chunkProtocol';

/**
 * Syncine 3.0.0 模式 2A：滑動緩衝視窗流控與 MSE 分段封包協定 (Pure Module)
 *
 * 核心特性：
 * - 信用額度遲滯控制 (Hysteresis Sliding Window)：
 *   預設目標前置緩衝 25 秒，超過 25 秒暫停房主推流；落至 15 秒以下自動恢復。
 * - 已播緩衝自動回收：保留當前播放時間前 30 秒，其餘舊區段交由 SourceBuffer.remove 回收防記憶體膨脹。
 * - 16-byte Big-Endian MSE 分段封包：支援任意大 GOP 分段拆分為 <=64KB DataChannel 訊框並精準重組。
 */

export const DEFAULT_BUFFER_AHEAD_SEC = 25;
export const BUFFER_RESUME_THRESHOLD_SEC = 15;
export const BUFFER_EVICT_BEHIND_SEC = 30;

export const MSE_PACKET_MAGIC = 0x534d; // 'SM'
export const MSE_PACKET_HEADER_BYTES = 16;

const FLAG_IS_INIT = 0x01;
const FLAG_IS_FINAL_PART = 0x02;

export interface BufferWindowEvaluation {
  bufferAheadSec: number;
  shouldSend: boolean;
  isPausedByWindow: boolean;
}

export function evaluateBufferWindow(input: {
  currentTime: number;
  bufferedEnd: number;
  currentlyPaused: boolean;
  targetAheadSec?: number;
  resumeThresholdSec?: number;
}): BufferWindowEvaluation {
  const targetAheadSec = input.targetAheadSec ?? DEFAULT_BUFFER_AHEAD_SEC;
  const resumeThresholdSec = Math.min(targetAheadSec, input.resumeThresholdSec ?? BUFFER_RESUME_THRESHOLD_SEC);
  const currentTime = Number.isFinite(input.currentTime) && input.currentTime >= 0 ? input.currentTime : 0;
  const bufferedEnd = Number.isFinite(input.bufferedEnd) && input.bufferedEnd >= 0 ? input.bufferedEnd : 0;
  const bufferAheadSec = Math.max(0, Math.round((bufferedEnd - currentTime) * 100) / 100);

  let isPausedByWindow = input.currentlyPaused;
  if (!input.currentlyPaused && bufferAheadSec >= targetAheadSec) {
    isPausedByWindow = true;
  } else if (input.currentlyPaused && bufferAheadSec <= resumeThresholdSec) {
    isPausedByWindow = false;
  }

  return {
    bufferAheadSec,
    shouldSend: !isPausedByWindow,
    isPausedByWindow
  };
}

export function computeEvictionRange(
  bufferedStart: number,
  currentTime: number,
  keepBehindSec: number = BUFFER_EVICT_BEHIND_SEC
): { start: number; end: number } | null {
  if (!Number.isFinite(bufferedStart) || !Number.isFinite(currentTime)) return null;
  const evictEnd = Math.floor(currentTime - keepBehindSec);
  if (evictEnd > bufferedStart + 2 && evictEnd > 0) {
    return { start: 0, end: evictEnd };
  }
  return null;
}

export interface DecodedMsePacket {
  transferId: number;
  trackId: number;
  segmentIndex: number;
  partIndex: number;
  totalParts: number;
  isInit: boolean;
  isFinalPart: boolean;
  payload: Uint8Array;
}

export function isMseSegmentPacket(raw: ArrayBuffer | Uint8Array): boolean {
  const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw;
  if (!bytes || bytes.byteLength < MSE_PACKET_HEADER_BYTES) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, 2);
  return view.getUint16(0, false) === MSE_PACKET_MAGIC;
}

export function splitMseSegmentIntoPackets(params: {
  transferId: number;
  trackId: number;
  segmentIndex: number;
  isInit: boolean;
  data: Uint8Array;
  maxPartBytes?: number;
}): ArrayBuffer[] {
  const maxPartBytes = Math.max(1024, params.maxPartBytes ?? DEFAULT_CHUNK_SIZE);
  const totalBytes = params.data.byteLength;
  const totalParts = Math.max(1, Math.ceil(totalBytes / maxPartBytes));
  const packets: ArrayBuffer[] = [];

  for (let partIndex = 0; partIndex < totalParts; partIndex++) {
    const start = partIndex * maxPartBytes;
    const end = Math.min(totalBytes, start + maxPartBytes);
    const slice = params.data.subarray(start, end);

    const buf = new ArrayBuffer(MSE_PACKET_HEADER_BYTES + slice.byteLength);
    const view = new DataView(buf);
    const isFinalPart = partIndex === totalParts - 1;
    const flags = (params.isInit ? FLAG_IS_INIT : 0) | (isFinalPart ? FLAG_IS_FINAL_PART : 0);

    view.setUint16(0, MSE_PACKET_MAGIC, false);
    view.setUint8(2, flags);
    view.setUint8(3, params.trackId & 0xff);
    view.setUint32(4, params.transferId >>> 0, false);
    view.setUint32(8, params.segmentIndex >>> 0, false);
    view.setUint16(12, partIndex & 0xffff, false);
    view.setUint16(14, totalParts & 0xffff, false);

    new Uint8Array(buf, MSE_PACKET_HEADER_BYTES).set(slice);
    packets.push(buf);
  }

  return packets;
}

export function decodeMseSegmentPacket(raw: ArrayBuffer | Uint8Array): DecodedMsePacket | null {
  const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw;
  if (!bytes || bytes.byteLength < MSE_PACKET_HEADER_BYTES) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, MSE_PACKET_HEADER_BYTES);
  if (view.getUint16(0, false) !== MSE_PACKET_MAGIC) return null;

  const flags = view.getUint8(2);
  const trackId = view.getUint8(3);
  const transferId = view.getUint32(4, false);
  const segmentIndex = view.getUint32(8, false);
  const partIndex = view.getUint16(12, false);
  const totalParts = view.getUint16(14, false);
  if (totalParts === 0 || partIndex >= totalParts) return null;

  return {
    transferId,
    trackId,
    segmentIndex,
    partIndex,
    totalParts,
    isInit: Boolean(flags & FLAG_IS_INIT),
    isFinalPart: Boolean(flags & FLAG_IS_FINAL_PART),
    payload: bytes.slice(MSE_PACKET_HEADER_BYTES)
  };
}

export interface AssembledMseSegment {
  transferId: number;
  trackId: number;
  segmentIndex: number;
  isInit: boolean;
  data: Uint8Array;
}

/**
 * 觀眾端多包分段重組器：收集同一 (transferId, trackId, segmentIndex) 的全部 64KB 片段後輸出完整 fMP4/WebM 分段
 */
export class MseSegmentReassembler {
  private readonly pending = new Map<
    string,
    { totalParts: number; receivedCount: number; parts: (Uint8Array | null)[]; isInit: boolean }
  >();

  public push(packet: DecodedMsePacket): AssembledMseSegment | null {
    if (packet.totalParts === 1) {
      return {
        transferId: packet.transferId,
        trackId: packet.trackId,
        segmentIndex: packet.segmentIndex,
        isInit: packet.isInit,
        data: packet.payload
      };
    }

    const key = `${packet.transferId}:${packet.trackId}:${packet.segmentIndex}:${packet.isInit ? 1 : 0}`;
    let entry = this.pending.get(key);
    if (!entry) {
      entry = {
        totalParts: packet.totalParts,
        receivedCount: 0,
        parts: new Array(packet.totalParts).fill(null),
        isInit: packet.isInit
      };
      this.pending.set(key, entry);
    }

    if (entry.parts[packet.partIndex] === null) {
      entry.parts[packet.partIndex] = packet.payload;
      entry.receivedCount += 1;
    }

    if (entry.receivedCount < entry.totalParts) {
      return null;
    }

    this.pending.delete(key);
    let totalLen = 0;
    for (const part of entry.parts) {
      totalLen += part ? part.byteLength : 0;
    }
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const part of entry.parts) {
      if (!part) continue;
      merged.set(part, offset);
      offset += part.byteLength;
    }

    return {
      transferId: packet.transferId,
      trackId: packet.trackId,
      segmentIndex: packet.segmentIndex,
      isInit: entry.isInit,
      data: merged
    };
  }

  public clear(): void {
    this.pending.clear();
  }
}
