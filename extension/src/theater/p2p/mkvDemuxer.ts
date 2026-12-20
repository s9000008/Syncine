/**
 * Syncine 3.0.0 模式 2A：純 TypeScript 增量式 Matroska / EBML 解析器 (Zero WASM, Zero eval)
 *
 * 設計重點：
 * - 透過 File.slice() 按需增量讀取，絕不將數 GB MKV 整檔載入記憶體
 * - 完整解析 EBML Header、Segment Info、Tracks（CodecID / CodecPrivate / Video / Audio / Subtitle）
 * - 支援 SeekHead 遠端定位檔尾 Cues 關鍵幀索引表，實現大檔 O(1) 隨機 Seek
 * - 完整支援 Matroska SimpleBlock / BlockGroup 與 4 種 Lacing（None / Xiph / Fixed-size / EBML）
 */

export const EBML_ID = 0x1a45dfa3;
export const SEGMENT_ID = 0x18538067;
export const SEEK_HEAD_ID = 0x114d9b74;
export const INFO_ID = 0x1549a966;
export const TRACKS_ID = 0x1654ae6b;
export const CUES_ID = 0x1c53bb6b;
export const CLUSTER_ID = 0x1f43b675;

const ID_DOCTYPE = 0x4282;
const ID_SEEK = 0x4dbb;
const ID_SEEK_ID = 0x53ab;
const ID_SEEK_POS = 0x53ac;

const ID_TIMESTAMP_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;

const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_TYPE = 0x83;
const ID_CODEC_ID = 0x86;
const ID_CODEC_PRIVATE = 0x63a2;
const ID_DEFAULT_DURATION = 0x23e383;
const ID_CODEC_DELAY = 0x56aa;
const ID_LANGUAGE = 0x22b59c;
const ID_TRACK_NAME = 0x536e;
const ID_VIDEO = 0xe0;
const ID_PIXEL_WIDTH = 0xb0;
const ID_PIXEL_HEIGHT = 0xba;
const ID_AUDIO = 0xe1;
const ID_SAMPLING_FREQ = 0xb5;
const ID_CHANNELS = 0x9f;
const ID_BIT_DEPTH = 0x6264;

const ID_CUE_POINT = 0xbb;
const ID_CUE_TIME = 0xb3;
const ID_CUE_TRACK_POSITIONS = 0xb7;
const ID_CUE_TRACK = 0xf7;
const ID_CUE_CLUSTER_POSITION = 0xf1;

const ID_CLUSTER_TIMESTAMP = 0xe7;
const ID_SIMPLE_BLOCK = 0xa3;
const ID_BLOCK_GROUP = 0xa0;
const ID_BLOCK = 0xa1;
const ID_BLOCK_DURATION = 0x9b;

const MAX_HEADER_SCAN_BYTES = 8 * 1024 * 1024; // 最多掃描前 8MB 尋找 Tracks / 首個 Cluster
const MAX_CUES_READ_BYTES = 4 * 1024 * 1024;
const MAX_CLUSTER_BYTES = 64 * 1024 * 1024;

export interface MkvTrackInfo {
  trackNumber: number;
  trackType: number; // 1=video, 2=audio, 17=subtitle
  codecId: string;
  codecPrivate: Uint8Array | null;
  defaultDurationNs: number;
  codecDelayNs: number;
  language?: string;
  name?: string;
  video?: {
    pixelWidth: number;
    pixelHeight: number;
  };
  audio?: {
    samplingFrequency: number;
    channels: number;
    bitDepth: number;
  };
}

export interface MkvCuePoint {
  timeSec: number;
  clusterPosition: number; // 相對於 segmentDataOffset
  trackNumber?: number;
}

export interface MkvHeaderInfo {
  docType: string;
  segmentDataOffset: number;
  firstClusterOffset: number;
  timestampScaleNs: number;
  durationSec: number;
  tracks: MkvTrackInfo[];
  cues: MkvCuePoint[];
  rawInfoBytes: Uint8Array | null;
  rawTracksBytes: Uint8Array | null;
}

export interface MkvFrame {
  trackNumber: number;
  timestampMs: number;
  durationMs?: number;
  isKeyframe: boolean;
  data: Uint8Array;
}

export interface MkvClusterResult {
  clusterOffset: number;
  nextOffset: number;
  clusterTimestampMs: number;
  frames: MkvFrame[];
  rawClusterBytes: Uint8Array;
}

export interface VintResult {
  value: number;
  length: number;
  isUnknownSize?: boolean;
}

export function isEbmlHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  );
}

/**
 * 讀取 EBML Element ID（保留前導標記位元，長度 1..4 bytes）
 */
export function readVintId(buf: Uint8Array, offset: number): VintResult | null {
  if (offset >= buf.byteLength) return null;
  const first = buf[offset];
  if (first === 0) return null;

  let length = 1;
  let mask = 0x80;
  while (length <= 4 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 4 || offset + length > buf.byteLength) return null;

  let value = 0;
  for (let i = 0; i < length; i++) {
    value = value * 256 + buf[offset + i];
  }
  return { value, length };
}

/**
 * 讀取 EBML Element Data Size（剝除前導標記位元，長度 1..8 bytes）
 */
export function readVintSize(buf: Uint8Array, offset: number): VintResult | null {
  if (offset >= buf.byteLength) return null;
  const first = buf[offset];
  if (first === 0) return null;

  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > buf.byteLength) return null;

  const firstVal = first & (mask - 1);
  let value = firstVal;
  let allOnes = firstVal === mask - 1;
  for (let i = 1; i < length; i++) {
    const b = buf[offset + i];
    if (b !== 0xff) allOnes = false;
    value = value * 256 + b;
  }

  return { value: allOnes ? -1 : value, length, isUnknownSize: allOnes };
}

/**
 * 讀取無符號 VINT（用於 SimpleBlock TrackNumber 與 EBML Lacing）
 */
export function readVintUint(buf: Uint8Array, offset: number): VintResult | null {
  return readVintSize(buf, offset);
}

/**
 * 讀取有符號 VINT（用於 EBML Lacing 差值）
 */
function readVintSigned(buf: Uint8Array, offset: number): VintResult | null {
  const res = readVintSize(buf, offset);
  if (!res) return null;
  const bias = Math.pow(2, 7 * res.length - 1) - 1;
  return { value: res.value - bias, length: res.length };
}

export function readUintBE(buf: Uint8Array, offset: number, length: number): number {
  let val = 0;
  for (let i = 0; i < length && offset + i < buf.byteLength; i++) {
    val = val * 256 + buf[offset + i];
  }
  return val;
}

export function readFloatBE(buf: Uint8Array, offset: number, length: number): number {
  const view = new DataView(buf.buffer, buf.byteOffset + offset, length);
  if (length === 4) return view.getFloat32(0, false);
  if (length === 8) return view.getFloat64(0, false);
  return 0;
}

function readAscii(buf: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length && offset + i < buf.byteLength; i++) {
    const c = buf[offset + i];
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out;
}

function parseSeekHead(buf: Uint8Array, start: number, end: number): Map<number, number> {
  const map = new Map<number, number>();
  let pos = start;
  while (pos < end) {
    const id = readVintId(buf, pos);
    if (!id) break;
    const size = readVintSize(buf, pos + id.length);
    if (!size || size.isUnknownSize) break;
    const dataStart = pos + id.length + size.length;
    const dataEnd = Math.min(end, dataStart + size.value);
    if (id.value === ID_SEEK) {
      let seekId = 0;
      let seekPos = -1;
      let p = dataStart;
      while (p < dataEnd) {
        const cid = readVintId(buf, p);
        if (!cid) break;
        const csz = readVintSize(buf, p + cid.length);
        if (!csz || csz.isUnknownSize) break;
        const cs = p + cid.length + csz.length;
        const ce = Math.min(dataEnd, cs + csz.value);
        if (cid.value === ID_SEEK_ID) {
          seekId = readUintBE(buf, cs, ce - cs);
        } else if (cid.value === ID_SEEK_POS) {
          seekPos = readUintBE(buf, cs, ce - cs);
        }
        p = ce;
      }
      if (seekId > 0 && seekPos >= 0 && !map.has(seekId)) {
        map.set(seekId, seekPos);
      }
    }
    pos = dataEnd;
  }
  return map;
}

function parseInfo(buf: Uint8Array, start: number, end: number): { timestampScaleNs: number; durationTicks: number } {
  let timestampScaleNs = 1_000_000;
  let durationTicks = 0;
  let pos = start;
  while (pos < end) {
    const id = readVintId(buf, pos);
    if (!id) break;
    const size = readVintSize(buf, pos + id.length);
    if (!size || size.isUnknownSize) break;
    const ds = pos + id.length + size.length;
    const de = Math.min(end, ds + size.value);
    if (id.value === ID_TIMESTAMP_SCALE) {
      timestampScaleNs = readUintBE(buf, ds, de - ds) || 1_000_000;
    } else if (id.value === ID_DURATION) {
      durationTicks = readFloatBE(buf, ds, de - ds);
    }
    pos = de;
  }
  return { timestampScaleNs, durationTicks };
}

function parseTracks(buf: Uint8Array, start: number, end: number): MkvTrackInfo[] {
  const tracks: MkvTrackInfo[] = [];
  let pos = start;
  while (pos < end) {
    const id = readVintId(buf, pos);
    if (!id) break;
    const size = readVintSize(buf, pos + id.length);
    if (!size || size.isUnknownSize) break;
    const ds = pos + id.length + size.length;
    const de = Math.min(end, ds + size.value);

    if (id.value === ID_TRACK_ENTRY) {
      const track: MkvTrackInfo = {
        trackNumber: 0,
        trackType: 0,
        codecId: '',
        codecPrivate: null,
        defaultDurationNs: 0,
        codecDelayNs: 0
      };
      let p = ds;
      while (p < de) {
        const cid = readVintId(buf, p);
        if (!cid) break;
        const csz = readVintSize(buf, p + cid.length);
        if (!csz || csz.isUnknownSize) break;
        const cs = p + cid.length + csz.length;
        const ce = Math.min(de, cs + csz.value);

        switch (cid.value) {
          case ID_TRACK_NUMBER:
            track.trackNumber = readUintBE(buf, cs, ce - cs);
            break;
          case ID_TRACK_TYPE:
            track.trackType = readUintBE(buf, cs, ce - cs);
            break;
          case ID_CODEC_ID:
            track.codecId = readAscii(buf, cs, ce - cs);
            break;
          case ID_CODEC_PRIVATE:
            track.codecPrivate = buf.slice(cs, ce);
            break;
          case ID_DEFAULT_DURATION:
            track.defaultDurationNs = readUintBE(buf, cs, ce - cs);
            break;
          case ID_CODEC_DELAY:
            track.codecDelayNs = readUintBE(buf, cs, ce - cs);
            break;
          case ID_LANGUAGE:
            track.language = readAscii(buf, cs, ce - cs);
            break;
          case ID_TRACK_NAME:
            track.name = new TextDecoder('utf-8').decode(buf.subarray(cs, ce));
            break;
          case ID_VIDEO: {
            let pixelWidth = 0;
            let pixelHeight = 0;
            let vp = cs;
            while (vp < ce) {
              const vid = readVintId(buf, vp);
              if (!vid) break;
              const vsz = readVintSize(buf, vp + vid.length);
              if (!vsz || vsz.isUnknownSize) break;
              const vs = vp + vid.length + vsz.length;
              const ve = Math.min(ce, vs + vsz.value);
              if (vid.value === ID_PIXEL_WIDTH) pixelWidth = readUintBE(buf, vs, ve - vs);
              else if (vid.value === ID_PIXEL_HEIGHT) pixelHeight = readUintBE(buf, vs, ve - vs);
              vp = ve;
            }
            track.video = { pixelWidth, pixelHeight };
            break;
          }
          case ID_AUDIO: {
            let samplingFrequency = 48000;
            let channels = 2;
            let bitDepth = 16;
            let ap = cs;
            while (ap < ce) {
              const aid = readVintId(buf, ap);
              if (!aid) break;
              const asz = readVintSize(buf, ap + aid.length);
              if (!asz || asz.isUnknownSize) break;
              const as = ap + aid.length + asz.length;
              const ae = Math.min(ce, as + asz.value);
              if (aid.value === ID_SAMPLING_FREQ) samplingFrequency = readFloatBE(buf, as, ae - as) || 48000;
              else if (aid.value === ID_CHANNELS) channels = readUintBE(buf, as, ae - as) || 2;
              else if (aid.value === ID_BIT_DEPTH) bitDepth = readUintBE(buf, as, ae - as) || 16;
              ap = ae;
            }
            track.audio = { samplingFrequency, channels, bitDepth };
            break;
          }
        }
        p = ce;
      }
      if (track.trackNumber > 0) {
        tracks.push(track);
      }
    }
    pos = de;
  }
  return tracks;
}

function parseCues(buf: Uint8Array, start: number, end: number, timestampScaleNs: number): MkvCuePoint[] {
  const cues: MkvCuePoint[] = [];
  let pos = start;
  while (pos < end) {
    const id = readVintId(buf, pos);
    if (!id) break;
    const size = readVintSize(buf, pos + id.length);
    if (!size || size.isUnknownSize) break;
    const ds = pos + id.length + size.length;
    const de = Math.min(end, ds + size.value);

    if (id.value === ID_CUE_POINT) {
      let cueTime = -1;
      const trackPositions: Array<{ trackNumber?: number; clusterPos: number }> = [];
      let p = ds;
      while (p < de) {
        const cid = readVintId(buf, p);
        if (!cid) break;
        const csz = readVintSize(buf, p + cid.length);
        if (!csz || csz.isUnknownSize) break;
        const cs = p + cid.length + csz.length;
        const ce = Math.min(de, cs + csz.value);
        if (cid.value === ID_CUE_TIME) {
          cueTime = readUintBE(buf, cs, ce - cs);
        } else if (cid.value === ID_CUE_TRACK_POSITIONS) {
          let tpTrack: number | undefined;
          let tpClusterPos = -1;
          let tp = cs;
          while (tp < ce) {
            const tid = readVintId(buf, tp);
            if (!tid) break;
            const tsz = readVintSize(buf, tp + tid.length);
            if (!tsz || tsz.isUnknownSize) break;
            const ts = tp + tid.length + tsz.length;
            const te = Math.min(ce, ts + tsz.value);
            if (tid.value === ID_CUE_TRACK) tpTrack = readUintBE(buf, ts, te - ts);
            else if (tid.value === ID_CUE_CLUSTER_POSITION) {
              tpClusterPos = readUintBE(buf, ts, te - ts);
            }
            tp = te;
          }
          if (tpClusterPos >= 0) {
            trackPositions.push({ trackNumber: tpTrack, clusterPos: tpClusterPos });
          }
        }
        p = ce;
      }
      if (cueTime >= 0 && trackPositions.length > 0) {
        const timeSec = (cueTime * timestampScaleNs) / 1e9;
        for (const tp of trackPositions) {
          cues.push({
            timeSec,
            clusterPosition: tp.clusterPos,
            trackNumber: tp.trackNumber
          });
        }
      }
    }
    pos = de;
  }
  cues.sort((a, b) => a.timeSec - b.timeSec);
  return cues;
}

/**
 * 解析單一 SimpleBlock 或 Block，展開所有 Lacing 訊框
 */
export function parseBlockFrames(
  buf: Uint8Array,
  start: number,
  end: number,
  clusterTimestampMs: number,
  timestampScaleNs: number,
  isSimpleBlock: boolean,
  blockDurationMs?: number,
  trackDefaultDurationMsMap?: Map<number, number> | number
): MkvFrame[] {
  const trackVint = readVintUint(buf, start);
  if (!trackVint) return [];
  const headerPos = start + trackVint.length;
  if (headerPos + 3 > end) return [];

  const relTicks = (buf[headerPos] << 8) | buf[headerPos + 1];
  const signedRelTicks = relTicks >= 0x8000 ? relTicks - 0x10000 : relTicks;
  const flags = buf[headerPos + 2];
  const isKeyframe = isSimpleBlock ? Boolean(flags & 0x80) : true;
  const lacing = (flags >> 1) & 0x03;

  const baseTimestampMs = clusterTimestampMs + (signedRelTicks * timestampScaleNs) / 1e6;
  let payloadPos = headerPos + 3;

  if (lacing === 0) {
    if (payloadPos >= end) return [];
    return [
      {
        trackNumber: trackVint.value,
        timestampMs: baseTimestampMs,
        durationMs: blockDurationMs,
        isKeyframe,
        data: buf.slice(payloadPos, end)
      }
    ];
  }

  if (payloadPos >= end) return [];
  const frameCount = buf[payloadPos] + 1;
  payloadPos += 1;
  const frameSizes: number[] = [];

  if (lacing === 1) {
    // Xiph lacing
    let consumed = 0;
    for (let i = 0; i < frameCount - 1; i++) {
      let sz = 0;
      while (payloadPos < end) {
        const b = buf[payloadPos++];
        sz += b;
        if (b < 255) break;
      }
      frameSizes.push(sz);
      consumed += sz;
    }
    const lastSize = end - payloadPos - consumed;
    if (lastSize < 0) return [];
    frameSizes.push(lastSize);
  } else if (lacing === 2) {
    // Fixed-size lacing
    const remaining = end - payloadPos;
    const each = Math.floor(remaining / frameCount);
    if (each <= 0) return [];
    for (let i = 0; i < frameCount; i++) frameSizes.push(each);
  } else if (lacing === 3) {
    // EBML lacing
    const firstSz = readVintUint(buf, payloadPos);
    if (!firstSz) return [];
    payloadPos += firstSz.length;
    let prevSize = firstSz.value;
    frameSizes.push(prevSize);
    let consumed = prevSize;
    for (let i = 1; i < frameCount - 1; i++) {
      const delta = readVintSigned(buf, payloadPos);
      if (!delta) return [];
      payloadPos += delta.length;
      prevSize += delta.value;
      if (prevSize < 0) return [];
      frameSizes.push(prevSize);
      consumed += prevSize;
    }
    const lastSize = end - payloadPos - consumed;
    if (lastSize < 0) return [];
    frameSizes.push(lastSize);
  }

  const frames: MkvFrame[] = [];
  const trackDefaultDurMs =
    typeof trackDefaultDurationMsMap === 'number'
      ? trackDefaultDurationMsMap
      : trackDefaultDurationMsMap?.get(trackVint.value);
  const perFrameDur =
    blockDurationMs !== undefined
      ? blockDurationMs / frameCount
      : trackDefaultDurMs !== undefined && trackDefaultDurMs > 0
        ? trackDefaultDurMs
        : undefined;
  let offset = payloadPos;
  for (let i = 0; i < frameSizes.length; i++) {
    const sz = frameSizes[i];
    if (offset + sz > end) break;
    frames.push({
      trackNumber: trackVint.value,
      timestampMs: perFrameDur !== undefined ? baseTimestampMs + i * perFrameDur : baseTimestampMs,
      durationMs: perFrameDur,
      isKeyframe: isKeyframe && i === 0,
      data: buf.slice(offset, offset + sz)
    });
    offset += sz;
  }
  return frames;
}

/**
 * 解析單一完整 Cluster 位元組區塊
 */
export function parseClusterBuffer(
  clusterBytes: Uint8Array,
  clusterOffset: number,
  nextOffset: number,
  timestampScaleNs: number,
  trackDefaultDurationMsMap?: Map<number, number>
): MkvClusterResult {
  const id = readVintId(clusterBytes, 0);
  const size = id ? readVintSize(clusterBytes, id.length) : null;
  let pos = id && size ? id.length + size.length : 0;
  const end = clusterBytes.byteLength;

  let clusterTimestampMs = 0;
  const frames: MkvFrame[] = [];

  while (pos < end) {
    const cid = readVintId(clusterBytes, pos);
    if (!cid) break;
    const csz = readVintSize(clusterBytes, pos + cid.length);
    if (!csz || csz.isUnknownSize) break;
    const ds = pos + cid.length + csz.length;
    const de = Math.min(end, ds + csz.value);

    if (cid.value === ID_CLUSTER_TIMESTAMP) {
      const ticks = readUintBE(clusterBytes, ds, de - ds);
      clusterTimestampMs = (ticks * timestampScaleNs) / 1e6;
    } else if (cid.value === ID_SIMPLE_BLOCK) {
      const parsed = parseBlockFrames(
        clusterBytes,
        ds,
        de,
        clusterTimestampMs,
        timestampScaleNs,
        true,
        undefined,
        trackDefaultDurationMsMap
      );
      for (const f of parsed) frames.push(f);
    } else if (cid.value === ID_BLOCK_GROUP) {
      let blockStart = -1;
      let blockEnd = -1;
      let durationMs: number | undefined;
      let bp = ds;
      while (bp < de) {
        const bid = readVintId(clusterBytes, bp);
        if (!bid) break;
        const bsz = readVintSize(clusterBytes, bp + bid.length);
        if (!bsz || bsz.isUnknownSize) break;
        const bs = bp + bid.length + bsz.length;
        const be = Math.min(de, bs + bsz.value);
        if (bid.value === ID_BLOCK) {
          blockStart = bs;
          blockEnd = be;
        } else if (bid.value === ID_BLOCK_DURATION) {
          durationMs = (readUintBE(clusterBytes, bs, be - bs) * timestampScaleNs) / 1e6;
        }
        bp = be;
      }
      if (blockStart >= 0 && blockEnd > blockStart) {
        const parsed = parseBlockFrames(
          clusterBytes,
          blockStart,
          blockEnd,
          clusterTimestampMs,
          timestampScaleNs,
          false,
          durationMs,
          trackDefaultDurationMsMap
        );
        for (const f of parsed) frames.push(f);
      }
    }
    pos = de;
  }

  return {
    clusterOffset,
    nextOffset,
    clusterTimestampMs,
    frames,
    rawClusterBytes: clusterBytes
  };
}

export class MkvFileDemuxer {
  private readonly file: Blob;
  private header: MkvHeaderInfo | null = null;
  private cursorOffset: number = 0;
  private trackDefaultDurationMsMap: Map<number, number> = new Map();

  constructor(file: Blob) {
    this.file = file;
  }

  public getHeader(): MkvHeaderInfo | null {
    return this.header;
  }

  private async readSlice(start: number, length: number): Promise<Uint8Array> {
    const safeStart = Math.max(0, Math.min(this.file.size, start));
    const safeEnd = Math.max(safeStart, Math.min(this.file.size, safeStart + length));
    if (safeEnd <= safeStart) return new Uint8Array(0);
    return new Uint8Array(await this.file.slice(safeStart, safeEnd).arrayBuffer());
  }

  public async parseHeader(): Promise<MkvHeaderInfo> {
    const initialLen = Math.min(this.file.size, MAX_HEADER_SCAN_BYTES);
    const initialBuf = await this.readSlice(0, Math.min(initialLen, 1024 * 1024));
    if (!isEbmlHeader(initialBuf)) {
      throw new Error('ERR_MSE_CONTAINER_UNSUPPORTED');
    }

    let docType = 'matroska';
    let pos = 0;

    // 1. 解析 EBML Header
    const ebmlId = readVintId(initialBuf, pos);
    const ebmlSize = ebmlId ? readVintSize(initialBuf, pos + ebmlId.length) : null;
    if (!ebmlId || !ebmlSize || ebmlId.value !== EBML_ID || ebmlSize.isUnknownSize) {
      throw new Error('ERR_MSE_CONTAINER_UNSUPPORTED');
    }
    const ebmlDataStart = pos + ebmlId.length + ebmlSize.length;
    const ebmlEnd = ebmlDataStart + ebmlSize.value;
    let ep = ebmlDataStart;
    while (ep < ebmlEnd && ep < initialBuf.byteLength) {
      const cid = readVintId(initialBuf, ep);
      if (!cid) break;
      const csz = readVintSize(initialBuf, ep + cid.length);
      if (!csz || csz.isUnknownSize) break;
      const cs = ep + cid.length + csz.length;
      const ce = Math.min(ebmlEnd, cs + csz.value);
      if (cid.value === ID_DOCTYPE) {
        docType = readAscii(initialBuf, cs, ce - cs) || 'matroska';
      }
      ep = ce;
    }

    // 2. 解析 Segment Header
    pos = ebmlEnd;
    const segId = readVintId(initialBuf, pos);
    const segSize = segId ? readVintSize(initialBuf, pos + segId.length) : null;
    if (!segId || !segSize || segId.value !== SEGMENT_ID) {
      throw new Error('ERR_MSE_CONTAINER_UNSUPPORTED');
    }
    const segmentDataOffset = pos + segId.length + segSize.length;

    // 若首個 1MB 不夠找到 Tracks/首個 Cluster，自動擴大掃描至 MAX_HEADER_SCAN_BYTES
    let scanBuf = initialBuf;
    let scanPos = segmentDataOffset;

    let timestampScaleNs = 1_000_000;
    let durationTicks = 0;
    let tracks: MkvTrackInfo[] = [];
    let cues: MkvCuePoint[] = [];
    let seekPositions = new Map<number, number>();
    let firstClusterOffset = -1;
    let rawInfoBytes: Uint8Array | null = null;
    let rawTracksBytes: Uint8Array | null = null;

    const ensureBytes = async (neededEnd: number) => {
      if (neededEnd <= scanBuf.byteLength) return true;
      if (neededEnd > MAX_HEADER_SCAN_BYTES || neededEnd > this.file.size) return false;
      const nextLen = Math.min(this.file.size, Math.min(MAX_HEADER_SCAN_BYTES, Math.max(neededEnd, scanBuf.byteLength * 2)));
      scanBuf = await this.readSlice(0, nextLen);
      return neededEnd <= scanBuf.byteLength;
    };

    while (scanPos < this.file.size && scanPos < MAX_HEADER_SCAN_BYTES) {
      if (!(await ensureBytes(scanPos + 16))) break;
      const id = readVintId(scanBuf, scanPos);
      if (!id) break;
      const size = readVintSize(scanBuf, scanPos + id.length);
      if (!size) break;

      if (id.value === CLUSTER_ID) {
        firstClusterOffset = scanPos;
        break;
      }

      if (size.isUnknownSize) break;
      const dataStart = scanPos + id.length + size.length;
      const dataEnd = dataStart + size.value;

      if (id.value === SEEK_HEAD_ID) {
        if (await ensureBytes(dataEnd)) {
          const found = parseSeekHead(scanBuf, dataStart, dataEnd);
          for (const [k, v] of found.entries()) {
            if (!seekPositions.has(k)) seekPositions.set(k, v);
          }
        }
      } else if (id.value === INFO_ID) {
        if (await ensureBytes(dataEnd)) {
          rawInfoBytes = scanBuf.slice(scanPos, dataEnd);
          const info = parseInfo(scanBuf, dataStart, dataEnd);
          timestampScaleNs = info.timestampScaleNs;
          durationTicks = info.durationTicks;
        }
      } else if (id.value === TRACKS_ID) {
        if (await ensureBytes(dataEnd)) {
          rawTracksBytes = scanBuf.slice(scanPos, dataEnd);
          tracks = parseTracks(scanBuf, dataStart, dataEnd);
        }
      } else if (id.value === CUES_ID) {
        if (await ensureBytes(dataEnd)) {
          cues = parseCues(scanBuf, dataStart, dataEnd, timestampScaleNs);
        }
      }

      scanPos = dataEnd;
    }

    // 若 SeekHead 有紀錄檔尾的 Tracks / Info / Cues，精準按位移讀取
    if (tracks.length === 0 && seekPositions.has(TRACKS_ID)) {
      const absPos = segmentDataOffset + seekPositions.get(TRACKS_ID)!;
      const head = await this.readSlice(absPos, 16);
      const id = readVintId(head, 0);
      const sz = id ? readVintSize(head, id.length) : null;
      if (id && sz && id.value === TRACKS_ID && !sz.isUnknownSize && sz.value <= MAX_CUES_READ_BYTES) {
        const full = await this.readSlice(absPos, id.length + sz.length + sz.value);
        rawTracksBytes = full;
        tracks = parseTracks(full, id.length + sz.length, full.byteLength);
      }
    }

    if (cues.length === 0 && seekPositions.has(CUES_ID)) {
      const absPos = segmentDataOffset + seekPositions.get(CUES_ID)!;
      const head = await this.readSlice(absPos, 16);
      const id = readVintId(head, 0);
      const sz = id ? readVintSize(head, id.length) : null;
      if (id && sz && id.value === CUES_ID && !sz.isUnknownSize && sz.value <= MAX_CUES_READ_BYTES) {
        const full = await this.readSlice(absPos, id.length + sz.length + sz.value);
        cues = parseCues(full, id.length + sz.length, full.byteLength, timestampScaleNs);
      }
    }

    if (tracks.length === 0 || firstClusterOffset < 0) {
      throw new Error('ERR_MSE_CONTAINER_UNSUPPORTED');
    }

    const durationSec = durationTicks > 0 ? Math.round(((durationTicks * timestampScaleNs) / 1e9) * 100) / 100 : 0;

    this.trackDefaultDurationMsMap.clear();
    for (const tr of tracks) {
      if (tr.defaultDurationNs > 0) {
        this.trackDefaultDurationMsMap.set(tr.trackNumber, tr.defaultDurationNs / 1e6);
      } else if (tr.trackType === 2) {
        const upperCid = (tr.codecId || '').toUpperCase();
        const sampleRate = tr.audio?.samplingFrequency || 48000;
        if (upperCid.startsWith('A_AAC')) {
          this.trackDefaultDurationMsMap.set(tr.trackNumber, (1024 / sampleRate) * 1000);
        } else if (upperCid === 'A_MPEG/L3') {
          this.trackDefaultDurationMsMap.set(tr.trackNumber, (1152 / sampleRate) * 1000);
        }
      }
    }

    this.header = {
      docType,
      segmentDataOffset,
      firstClusterOffset,
      timestampScaleNs,
      durationSec,
      tracks,
      cues,
      rawInfoBytes,
      rawTracksBytes
    };
    this.cursorOffset = firstClusterOffset;
    return this.header;
  }

  /**
   * 增量讀取下一個 Cluster（自動跳過 Void / Cues / Tags 等非 Cluster 頂層元素）
   */
  public async readNextCluster(): Promise<MkvClusterResult | null> {
    if (!this.header) {
      await this.parseHeader();
    }
    const header = this.header!;

    while (this.cursorOffset < this.file.size) {
      const probe = await this.readSlice(this.cursorOffset, 16);
      if (probe.byteLength < 2) return null;

      const id = readVintId(probe, 0);
      if (!id) return null;
      const size = readVintSize(probe, id.length);
      if (!size) return null;

      const headerLen = id.length + size.length;

      if (id.value !== CLUSTER_ID) {
        if (size.isUnknownSize) return null;
        this.cursorOffset += headerLen + size.value;
        continue;
      }

      const clusterStart = this.cursorOffset;
      let clusterTotalLen: number;

      if (!size.isUnknownSize && size.value > 0 && size.value <= MAX_CLUSTER_BYTES) {
        clusterTotalLen = headerLen + size.value;
      } else {
        // 未知長度 Cluster：往後掃描尋找下一個 Cluster 或 Cues 邊界
        clusterTotalLen = await this.findUnknownClusterLength(clusterStart, headerLen);
        if (clusterTotalLen <= headerLen) return null;
      }

      const clusterBytes = await this.readSlice(clusterStart, clusterTotalLen);
      const nextOffset = Math.min(this.file.size, clusterStart + clusterBytes.byteLength);
      this.cursorOffset = nextOffset;

      return parseClusterBuffer(
        clusterBytes,
        clusterStart,
        nextOffset,
        header.timestampScaleNs,
        this.trackDefaultDurationMsMap
      );
    }

    return null;
  }

  private async findUnknownClusterLength(clusterStart: number, headerLen: number): Promise<number> {
    const step = 512 * 1024;
    let scanOffset = clusterStart + headerLen;
    while (scanOffset < this.file.size && scanOffset - clusterStart < MAX_CLUSTER_BYTES) {
      const chunk = await this.readSlice(scanOffset, step + 4);
      for (let i = 0; i <= chunk.byteLength - 4; i++) {
        if (
          (chunk[i] === 0x1f && chunk[i + 1] === 0x43 && chunk[i + 2] === 0xb6 && chunk[i + 3] === 0x75) ||
          (chunk[i] === 0x1c && chunk[i + 1] === 0x53 && chunk[i + 2] === 0xbb && chunk[i + 3] === 0x6b)
        ) {
          return scanOffset + i - clusterStart;
        }
      }
      if (chunk.byteLength < step) break;
      scanOffset += step;
    }
    return Math.min(this.file.size - clusterStart, MAX_CLUSTER_BYTES);
  }

  /**
   * 透過 Cues 索引表 O(1) 定位至 <= targetTimeSec 的最近視訊關鍵幀 Cluster
   */
  public seekTo(targetTimeSec: number, preferredTrackNumber?: number): number {
    if (!this.header) return 0;
    const clamped = Math.max(0, Number.isFinite(targetTimeSec) ? targetTimeSec : 0);

    if (clamped <= 0.1 || this.header.cues.length === 0) {
      this.cursorOffset = this.header.firstClusterOffset;
      return 0;
    }

    const targetTrack =
      preferredTrackNumber ?? this.header.tracks.find((tr) => tr.trackType === 1)?.trackNumber;
    const filteredCues =
      targetTrack !== undefined
        ? this.header.cues.filter((c) => c.trackNumber === targetTrack)
        : [];
    const cues = filteredCues.length > 0 ? filteredCues : this.header.cues;

    let lo = 0;
    let hi = cues.length - 1;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (cues[mid].timeSec <= clamped) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    const targetPos = this.header.segmentDataOffset + cues[best].clusterPosition;
    if (targetPos >= this.header.firstClusterOffset && targetPos < this.file.size) {
      this.cursorOffset = targetPos;
      return cues[best].timeSec;
    }

    this.cursorOffset = this.header.firstClusterOffset;
    return 0;
  }
}
