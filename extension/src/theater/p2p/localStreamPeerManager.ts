import { Peer, DataConnection, MediaConnection } from 'peerjs';
import {
  CustomIceServerConfig,
  FileTransferStrategy,
  JoinRequest,
  LocalStreamDataMessage,
  LocalStreamFileMeta,
  LocalStreamMode,
  P2PStatus,
  SubtitleCue,
  SyncData,
  SyncSeqAckMsg,
  SyncSequenceState,
  applySyncSequence,
  validateSyncData
} from '../../types/protocol';
import {
  BACKPRESSURE_HIGH_WATER_MARK,
  BACKPRESSURE_LOW_WATER_MARK,
  DEFAULT_CHUNK_SIZE,
  calculateTotalChunks,
  computeTransferProgress,
  decodeFileChunk,
  encodeFileChunk,
  generateTransferId,
  shouldPauseForBackpressure,
  shouldResumeFromBackpressure
} from './chunkProtocol';
import {
  DEFAULT_BUFFER_AHEAD_SEC,
  MseSegmentReassembler,
  decodeMseSegmentPacket,
  evaluateBufferWindow,
  isMseSegmentPacket,
  splitMseSegmentIntoPackets
} from './bufferController';
import { HostBufferedStreamSession, createHostBufferedStreamSession } from './mp4Segmenter';
import { MseBufferReceiver } from './mseBufferReceiver';
import {
  MediaQualityOptions,
  applyMediaTrackHints,
  applyQualityToPeerConnection,
  preferStableVideoCodec,
  replaceTracksOnPeerConnection
} from './mediaStreamEngine';
import { LocalFileStorageReceiver, ReceiverStorageBackend } from './storageReceiver';
import { PeerTransferSnapshot } from '../localStreamBridge';

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' }
];

const MAX_PENDING_REQUESTS = 30;
const PENDING_REQUEST_TTL_MS = 30_000;
const LOCAL_STREAM_PEER_PREFIX = 'syncine-ls-';

function generateSecureRoomCode(length: number = 6): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = '';
  const buffer = new Uint8Array(1);
  while (result.length < length) {
    crypto.getRandomValues(buffer);
    const val = buffer[0];
    if (val < 252) {
      result += chars[val % chars.length];
    }
  }
  return result;
}

function buildIceServers(customTurn?: CustomIceServerConfig | null): RTCIceServer[] {
  const servers: RTCIceServer[] = [...DEFAULT_STUN_SERVERS];
  if (customTurn?.urls && customTurn.urls.trim()) {
    const entry: RTCIceServer = { urls: customTurn.urls.trim() };
    if (customTurn.username) entry.username = customTurn.username;
    if (customTurn.credential) entry.credential = customTurn.credential;
    servers.push(entry);
  }
  return servers;
}

interface HostPeerBufferedState {
  session: HostBufferedStreamSession;
  token: number;
  pausedByWindow: boolean;
  pumping: boolean;
  eof: boolean;
  currentTime: number;
  bufferedEnd: number;
  targetAheadSec: number;
  bytesSent: number;
  startedAt: number;
}

export interface LocalStreamManagerCallbacks {
  onStatusChange?: (status: P2PStatus, errorCode?: string | null) => void;
  onPendingRequestsChange?: (requests: JoinRequest[]) => void;
  onMemberCountChange?: (count: number) => void;
  onGuestApproved?: (info: {
    roomId: string;
    streamMode: LocalStreamMode;
    fileTransferStrategy: FileTransferStrategy;
    allowGuestControl: boolean;
    memberCount: number;
  }) => void;
  onModeChanged?: (streamMode: LocalStreamMode) => void;
  onStrategyChanged?: (strategy: FileTransferStrategy) => void;
  onPermissionUpdated?: (allowGuestControl: boolean) => void;
  onRemoteStreamReceived?: (stream: MediaStream) => void;
  onSubtitleReceived?: (payload: { title: string; cues: SubtitleCue[]; offsetSec: number } | null) => void;
  onSubtitleTimecodeReceived?: (payload: {
    currentTime: number;
    paused: boolean;
    playbackRate: number;
    timestamp: number;
  }) => void;
  onSyncStateReceived?: (data: SyncData) => void;
  onSyncSeqAckReceived?: (ack: SyncSeqAckMsg) => void;
  onHostTransfersUpdated?: (transfers: PeerTransferSnapshot[]) => void;
  onGuestTransferProgress?: (percent: number, bytesPerSecond: number, backend: ReceiverStorageBackend) => void;
  onGuestBufferStatus?: (bufferAheadSec: number, targetAheadSec: number) => void;
  onGuestFileReady?: (objectUrl: string, backend: ReceiverStorageBackend, isComplete: boolean) => void;
  onAudioUnsupportedDetected?: (unsupported: boolean) => void;
  onEmbeddedSubtitleExtracted?: (cues: SubtitleCue[]) => void;
  onRoomClosed?: (reason: string) => void;
}

/**
 * Syncine 3.0.0 獨立放映室專用雙模式 WebRTC P2P 引擎
 *
 * - 模式 1 (MEDIA_STREAM)：PeerJS MediaConnection 星狀推流 + 動態碼率 + DataChannel 字幕同步
 * - 模式 2 (FILE_TRANSFER)：
 *   - 預設策略 BUFFERED_STREAM：mp4box 零重編碼按需分段 / WebM 滑動切片 + 25s 信用視窗流控 + 30s 舊緩衝回收 + 關鍵幀隨機 Seek
 *   - 保留策略 FULL_DOWNLOAD：64KB 分塊背壓完整預載至 OPFS/Blob 後原畫質同步播放
 */
export class LocalStreamPeerManager {
  private readonly callbacks: LocalStreamManagerCallbacks;
  private peer: Peer | null = null;
  private role: 'HOST' | 'GUEST' | null = null;
  private roomId: string = '';
  private streamMode: LocalStreamMode = 'MEDIA_STREAM';
  private fileTransferStrategy: FileTransferStrategy = 'BUFFERED_STREAM';
  private allowGuestControl: boolean = false;
  private status: P2PStatus = 'DISCONNECTED';
  private isClosing: boolean = false;

  // Host 專屬狀態
  private pendingRequests: Map<string, { conn: DataConnection; receivedAt: number; guestName: string }> = new Map();
  private activeDataConns: Map<string, DataConnection> = new Map();
  private activeMediaCalls: Map<string, MediaConnection> = new Map();
  private hostMediaStream: MediaStream | null = null;
  private hostFile: File | null = null;
  private hostFileMeta: LocalStreamFileMeta | null = null;
  private hostSubtitle: { title: string; cues: SubtitleCue[]; offsetSec: number } | null = null;
  private qualityOptions: MediaQualityOptions = { maxBitrateMbps: 5, maxResolution: '1080p' };
  private activeTransferTokens: Map<string, number> = new Map();
  private hostTransferStats: Map<string, PeerTransferSnapshot> = new Map();
  private hostBufferedPeers: Map<string, HostPeerBufferedState> = new Map();
  private roomSeqState: SyncSequenceState = { stateSeq: 0 };

  // Guest 專屬狀態
  private guestDataConn: DataConnection | null = null;
  private guestMediaCall: MediaConnection | null = null;
  private guestReceiver: LocalFileStorageReceiver | null = null;
  private guestMseReceiver: MseBufferReceiver | null = null;
  private guestMseReassembler: MseSegmentReassembler = new MseSegmentReassembler();
  private guestActiveTransferId: number = 0;
  private guestTargetBufferAheadSec: number = DEFAULT_BUFFER_AHEAD_SEC;
  private guestIncomingChain: Promise<void> = Promise.resolve();
  private guestLastSeekRequest: { targetTimeSec: number; requestedAt: number } | null = null;

  // 定期清理與校準
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;

  constructor(callbacks: LocalStreamManagerCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public getRoomId(): string {
    return this.roomId;
  }

  public getRole(): 'HOST' | 'GUEST' | null {
    return this.role;
  }

  public getStreamMode(): LocalStreamMode {
    return this.streamMode;
  }

  public getFileTransferStrategy(): FileTransferStrategy {
    return this.fileTransferStrategy;
  }

  public getConnectedMemberCount(): number {
    if (this.role === 'HOST') {
      return 1 + this.activeDataConns.size;
    }
    return this.guestDataConn?.open ? 2 : 1;
  }

  private setStatus(next: P2PStatus, errorCode?: string | null): void {
    this.status = next;
    this.callbacks.onStatusChange?.(next, errorCode);
  }

  private startMaintenanceTimer(): void {
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
    this.maintenanceTimer = setInterval(() => {
      if (this.role !== 'HOST') return;
      const now = Date.now();
      let pruned = false;
      for (const [peerId, entry] of this.pendingRequests.entries()) {
        if (now - entry.receivedAt > PENDING_REQUEST_TTL_MS || !entry.conn.open) {
          try {
            entry.conn.close();
          } catch {
            // ignore
          }
          this.pendingRequests.delete(peerId);
          pruned = true;
        }
      }
      if (pruned) {
        this.emitPendingRequests();
      }
      this.broadcastMemberCount();
    }, 10_000);
  }

  private emitPendingRequests(): void {
    const list: JoinRequest[] = [];
    for (const [peerId, entry] of this.pendingRequests.entries()) {
      list.push({
        requestId: peerId,
        guestName: entry.guestName,
        guestShortId: peerId.slice(-4).toUpperCase(),
        timestamp: entry.receivedAt
      });
    }
    this.callbacks.onPendingRequestsChange?.(list);
  }

  private broadcastMemberCount(): void {
    const count = 1 + this.activeDataConns.size;
    this.callbacks.onMemberCountChange?.(count);
    this.broadcastControlToAll({ type: 'LS_MEMBER_COUNT_UPDATE', count });
  }

  private emitHostTransfers(): void {
    this.callbacks.onHostTransfersUpdated?.(Array.from(this.hostTransferStats.values()));
  }

  // ======================================================
  // 房主建房 (Host Create Room)
  // ======================================================
  public async createRoom(options: {
    streamMode: LocalStreamMode;
    fileTransferStrategy?: FileTransferStrategy;
    allowGuestControl?: boolean;
    customTurn?: CustomIceServerConfig | null;
  }): Promise<string> {
    await this.close(false);
    this.isClosing = false;
    this.role = 'HOST';
    this.streamMode = options.streamMode;
    this.fileTransferStrategy = options.fileTransferStrategy || 'BUFFERED_STREAM';
    // 本地放映室目前僅提供房主控制，鎖定不開放觀眾端操作
    this.allowGuestControl = false;
    this.roomSeqState = { stateSeq: 0 };
    this.roomId = generateSecureRoomCode(6);
    this.setStatus('CONNECTING', null);

    const peerId = `${LOCAL_STREAM_PEER_PREFIX}${this.roomId}`;

    return new Promise<string>((resolve, reject) => {
      const peer = new Peer(peerId, {
        config: {
          iceServers: buildIceServers(options.customTurn),
          iceCandidatePoolSize: 10
        }
      });
      this.peer = peer;

      const openTimeout = setTimeout(() => {
        if (this.status === 'CONNECTING') {
          this.setStatus('DISCONNECTED', 'ERR_P2P_SIGNAL_FAILED');
          reject(new Error('ERR_P2P_SIGNAL_FAILED'));
        }
      }, 12_000);

      peer.on('open', () => {
        clearTimeout(openTimeout);
        this.setStatus('CONNECTED', null);
        this.callbacks.onMemberCountChange?.(1);
        this.startMaintenanceTimer();
        resolve(this.roomId);
      });

      peer.on('connection', (conn) => {
        this.handleHostIncomingConnection(conn);
      });

      peer.on('error', () => {
        clearTimeout(openTimeout);
        if (this.status === 'CONNECTING') {
          this.setStatus('DISCONNECTED', 'ERR_P2P_SIGNAL_FAILED');
          reject(new Error('ERR_P2P_SIGNAL_FAILED'));
        } else if (!this.isClosing && this.activeDataConns.size === 0) {
          this.setStatus('DISCONNECTED', 'ERR_P2P_CONNECTION_LOST');
        }
      });
    });
  }

  private handleHostIncomingConnection(conn: DataConnection): void {
    const peerId = conn.peer;

    conn.on('data', (raw: unknown) => {
      if (raw instanceof ArrayBuffer || raw instanceof Uint8Array || ArrayBuffer.isView(raw)) {
        return;
      }
      if (!raw || typeof raw !== 'object' || !('type' in raw)) return;
      const msg = raw as LocalStreamDataMessage;

      if (msg.type === 'LS_JOIN_REQUEST') {
        if (this.activeDataConns.has(peerId)) return;
        if (this.pendingRequests.size >= MAX_PENDING_REQUESTS) {
          try {
            conn.send({ type: 'LS_JOIN_REJECTED', reason: 'ERR_ROOM_FULL' } satisfies LocalStreamDataMessage);
            conn.close();
          } catch {
            // ignore
          }
          return;
        }
        this.pendingRequests.set(peerId, {
          conn,
          receivedAt: Date.now(),
          guestName: typeof msg.guestName === 'string' && msg.guestName.trim() ? msg.guestName.slice(0, 40) : peerId.slice(-4)
        });
        this.emitPendingRequests();
        return;
      }

      if (!this.activeDataConns.has(peerId)) return;

      this.handleHostApprovedGuestMessage(peerId, msg);
    });

    conn.on('close', () => this.cleanupHostPeer(peerId));
    conn.on('error', () => this.cleanupHostPeer(peerId));
  }

  private disposeHostBufferedPeer(peerId: string): void {
    const st = this.hostBufferedPeers.get(peerId);
    if (st) {
      st.token += 1;
      st.session.dispose();
      this.hostBufferedPeers.delete(peerId);
    }
  }

  private disposeAllHostBufferedPeers(): void {
    for (const peerId of Array.from(this.hostBufferedPeers.keys())) {
      this.disposeHostBufferedPeer(peerId);
    }
  }

  private cleanupHostPeer(peerId: string): void {
    let changedPending = false;
    if (this.pendingRequests.delete(peerId)) {
      changedPending = true;
    }
    const wasActive = this.activeDataConns.delete(peerId);
    this.activeTransferTokens.delete(peerId);
    this.hostTransferStats.delete(peerId);
    this.disposeHostBufferedPeer(peerId);

    const mediaCall = this.activeMediaCalls.get(peerId);
    if (mediaCall) {
      try {
        mediaCall.close();
      } catch {
        // ignore
      }
      this.activeMediaCalls.delete(peerId);
    }

    if (changedPending) this.emitPendingRequests();
    if (wasActive) {
      this.broadcastMemberCount();
      this.emitHostTransfers();
    }
  }

  public approveJoinRequest(requestId: string): void {
    if (this.role !== 'HOST') return;
    const entry = this.pendingRequests.get(requestId);
    if (!entry) return;

    this.pendingRequests.delete(requestId);
    this.emitPendingRequests();

    const conn = entry.conn;
    if (!conn.open) return;

    this.activeDataConns.set(requestId, conn);
    this.hostTransferStats.set(requestId, {
      peerId: requestId,
      shortId: requestId.slice(-4).toUpperCase(),
      percent: 0,
      bytesPerSecond: 0,
      bufferAheadSec: 0,
      status: 'IDLE'
    });
    this.emitHostTransfers();

    const approvalMsg: LocalStreamDataMessage = {
      type: 'LS_JOIN_APPROVED',
      roomId: this.roomId,
      streamMode: this.streamMode,
      fileTransferStrategy: this.fileTransferStrategy,
      allowGuestControl: this.allowGuestControl,
      memberCount: 1 + this.activeDataConns.size,
      hasSubtitle: Boolean(this.hostSubtitle),
      fileMeta:
        this.streamMode === 'FILE_TRANSFER' && this.fileTransferStrategy === 'FULL_DOWNLOAD' && this.hostFileMeta
          ? this.hostFileMeta
          : undefined
    };
    try {
      conn.send(approvalMsg);
    } catch {
      this.cleanupHostPeer(requestId);
      return;
    }

    if (this.hostSubtitle) {
      try {
        conn.send({
          type: 'LS_SUBTITLE_SYNC',
          title: this.hostSubtitle.title,
          cues: this.hostSubtitle.cues,
          offsetSec: this.hostSubtitle.offsetSec
        } satisfies LocalStreamDataMessage);
      } catch {
        // ignore
      }
    }

    if (this.streamMode === 'MEDIA_STREAM' && this.hostMediaStream) {
      this.callGuestWithMediaStream(requestId, this.hostMediaStream);
    } else if (this.streamMode === 'FILE_TRANSFER' && this.hostFile) {
      if (this.fileTransferStrategy === 'BUFFERED_STREAM') {
        void this.startBufferedStreamForPeer(requestId, this.hostFile);
      } else if (this.hostFileMeta) {
        try {
          conn.send({ type: 'LS_FILE_OFFER', meta: this.hostFileMeta } satisfies LocalStreamDataMessage);
        } catch {
          // ignore
        }
      }
    }

    this.broadcastMemberCount();
  }

  public rejectJoinRequest(requestId: string): void {
    const entry = this.pendingRequests.get(requestId);
    if (!entry) return;
    this.pendingRequests.delete(requestId);
    this.emitPendingRequests();
    try {
      entry.conn.send({ type: 'LS_JOIN_REJECTED', reason: 'ERR_AUDIT_REJECTED' } satisfies LocalStreamDataMessage);
      setTimeout(() => entry.conn.close(), 120);
    } catch {
      // ignore
    }
  }

  public approveAllRequests(): void {
    for (const reqId of Array.from(this.pendingRequests.keys())) {
      this.approveJoinRequest(reqId);
    }
  }

  private handleHostApprovedGuestMessage(peerId: string, msg: LocalStreamDataMessage): void {
    switch (msg.type) {
      case 'LS_GUEST_LEFT': {
        this.cleanupHostPeer(peerId);
        break;
      }
      case 'LS_FILE_ACCEPT': {
        if (
          this.streamMode === 'FILE_TRANSFER' &&
          this.fileTransferStrategy === 'FULL_DOWNLOAD' &&
          this.hostFile &&
          this.hostFileMeta &&
          msg.transferId === this.hostFileMeta.transferId
        ) {
          void this.streamFileToGuest(peerId, this.hostFile, this.hostFileMeta, msg.resumeFromChunk || 0);
        }
        break;
      }
      case 'LS_BUFFER_CREDIT': {
        this.handleHostBufferCredit(peerId, msg);
        break;
      }
      case 'LS_BUFFER_SEEK': {
        void this.handleHostBufferSeek(peerId, msg.transferId, msg.targetTimeSec);
        break;
      }
      case 'LS_SYNC_STATE': {
        // 本地放映室僅由房主單向權威控制，拒絕所有觀眾端狀態變更
        return;
      }
    }
  }

  // ======================================================
  // 模式 2A：房主滑動緩衝視窗串流引擎 (BUFFERED_STREAM - 預設)
  // ======================================================

  private async startBufferedStreamForPeer(peerId: string, file: File): Promise<void> {
    const conn = this.activeDataConns.get(peerId);
    if (!conn || !conn.open) return;

    this.disposeHostBufferedPeer(peerId);

    this.hostTransferStats.set(peerId, {
      peerId,
      shortId: peerId.slice(-4).toUpperCase(),
      percent: 0,
      bytesPerSecond: 0,
      bufferAheadSec: 0,
      status: 'BUFFERING'
    });
    this.emitHostTransfers();

    let session: HostBufferedStreamSession;
    try {
      session = await createHostBufferedStreamSession(file, {
        onEmbeddedSubtitleCues: (cues) => {
          // 僅當房主尚未手動載入外掛字幕時，自動套用 MKV 內嵌文字字幕並同步給觀眾
          if (!this.hostSubtitle && cues.length > 0) {
            this.callbacks.onEmbeddedSubtitleExtracted?.(cues);
            this.broadcastControlToAll({
              type: 'LS_SUBTITLE_SYNC',
              title: `${file.name} (MKV)`,
              cues,
              offsetSec: 0
            });
          }
        }
      });
    } catch (err: any) {
      const code = err?.message || 'ERR_MSE_CONTAINER_UNSUPPORTED';
      this.setStatus(this.status, code);
      this.hostTransferStats.set(peerId, {
        peerId,
        shortId: peerId.slice(-4).toUpperCase(),
        percent: 0,
        bytesPerSecond: 0,
        bufferAheadSec: 0,
        status: 'ERROR'
      });
      this.emitHostTransfers();
      return;
    }

    if (session.meta.audioUnsupported) {
      this.callbacks.onAudioUnsupportedDetected?.(true);
    }

    if (this.isClosing || !conn.open || this.fileTransferStrategy !== 'BUFFERED_STREAM' || this.streamMode !== 'FILE_TRANSFER') {
      session.dispose();
      return;
    }

    const token = Date.now();
    const peerState: HostPeerBufferedState = {
      session,
      token,
      pausedByWindow: false,
      pumping: false,
      eof: false,
      currentTime: 0,
      bufferedEnd: 0,
      targetAheadSec: session.meta.targetBufferAheadSec || DEFAULT_BUFFER_AHEAD_SEC,
      bytesSent: 0,
      startedAt: Date.now()
    };
    this.hostBufferedPeers.set(peerId, peerState);

    // 1. 傳送 MSE 軌資訊
    try {
      conn.send({ type: 'LS_MSE_INIT', meta: session.meta } satisfies LocalStreamDataMessage);
    } catch {
      this.disposeHostBufferedPeer(peerId);
      return;
    }

    // 2. 立即推送所有軌的 Initialization Segments
    const dc = (conn as any).dataChannel as RTCDataChannel | undefined;
    const isAborted = () => this.isClosing || this.hostBufferedPeers.get(peerId)?.token !== token || !conn.open;
    for (const [trackId, initBytes] of session.initSegments.entries()) {
      if (isAborted()) return;
      const packets = splitMseSegmentIntoPackets({
        transferId: session.transferId,
        trackId,
        segmentIndex: 0,
        isInit: true,
        data: initBytes
      });
      for (const pkt of packets) {
        if (isAborted()) return;
        await this.waitForDataChannelDrain(dc, isAborted);
        if (isAborted()) return;
        conn.send(pkt);
        peerState.bytesSent += pkt.byteLength;
      }
    }

    // 3. 推送初期起播緩衝（約 4–6 段後即依觀眾 LS_BUFFER_CREDIT 視窗動態流控）
    void this.pumpBufferedPeer(peerId, 4);
  }

  private handleHostBufferCredit(
    peerId: string,
    msg: Extract<LocalStreamDataMessage, { type: 'LS_BUFFER_CREDIT' }>
  ): void {
    const st = this.hostBufferedPeers.get(peerId);
    if (!st || st.session.transferId !== msg.transferId) return;

    st.currentTime = msg.currentTime;
    st.bufferedEnd = msg.bufferedEnd;
    st.targetAheadSec = msg.targetAheadSec || DEFAULT_BUFFER_AHEAD_SEC;

    const evalRes = evaluateBufferWindow({
      currentTime: msg.currentTime,
      bufferedEnd: msg.bufferedEnd,
      currentlyPaused: st.pausedByWindow,
      targetAheadSec: st.targetAheadSec
    });
    st.pausedByWindow = evalRes.isPausedByWindow;

    const elapsedMs = Math.max(1, Date.now() - st.startedAt);
    const bps = Math.round((st.bytesSent / elapsedMs) * 1000);
    const pct =
      st.session.meta.durationSec > 0
        ? Math.min(100, Math.round((st.bufferedEnd / st.session.meta.durationSec) * 100))
        : Math.min(100, Math.round((evalRes.bufferAheadSec / st.targetAheadSec) * 100));

    this.hostTransferStats.set(peerId, {
      peerId,
      shortId: peerId.slice(-4).toUpperCase(),
      percent: pct,
      bytesPerSecond: bps,
      bufferAheadSec: evalRes.bufferAheadSec,
      status: st.eof || evalRes.isPausedByWindow ? 'READY' : 'BUFFERING'
    });
    this.emitHostTransfers();

    if (evalRes.shouldSend && !st.eof && !st.pumping) {
      void this.pumpBufferedPeer(peerId, 3);
    }
  }

  private async handleHostBufferSeek(peerId: string, transferId: number, targetTimeSec: number): Promise<void> {
    const st = this.hostBufferedPeers.get(peerId);
    if (!st || st.session.transferId !== transferId) return;

    // 遞增 token 立即中止舊的 pump 迴圈，避免與 Seek 撞車
    st.token = Date.now() + Math.random();
    st.pumping = false;
    st.eof = false;
    st.pausedByWindow = false;
    st.currentTime = targetTimeSec;
    st.bufferedEnd = targetTimeSec;
    await st.session.seekTo(targetTimeSec);
    // 提高 Seek 後初始推送量（8 段約 10–15 秒緩衝），確保覆蓋目標時間點之後的關鍵幀區段
    void this.pumpBufferedPeer(peerId, 8);
  }

  private async pumpBufferedPeer(peerId: string, batchSegments: number = 3): Promise<void> {
    const st = this.hostBufferedPeers.get(peerId);
    const conn = this.activeDataConns.get(peerId);
    if (!st || !conn || !conn.open || st.pumping || st.eof || st.pausedByWindow) return;

    st.pumping = true;
    const token = st.token;
    const dc = (conn as any).dataChannel as RTCDataChannel | undefined;
    const isAborted = () => this.isClosing || this.hostBufferedPeers.get(peerId)?.token !== token || !conn.open;

    try {
      const { segments, eof } = await st.session.pullNextSegments(batchSegments);
      if (isAborted()) return;

      for (const seg of segments) {
        if (isAborted() || st.pausedByWindow) break;
        const packets = splitMseSegmentIntoPackets({
          transferId: st.session.transferId,
          trackId: seg.trackId,
          segmentIndex: seg.segmentIndex,
          isInit: seg.isInit,
          data: seg.data
        });
        for (const pkt of packets) {
          if (isAborted()) return;
          await this.waitForDataChannelDrain(dc, isAborted);
          if (isAborted()) return;
          conn.send(pkt);
          st.bytesSent += pkt.byteLength;
        }
      }

      if (eof && !isAborted()) {
        st.eof = true;
        conn.send({ type: 'LS_MSE_EOS', transferId: st.session.transferId } satisfies LocalStreamDataMessage);
        const existing = this.hostTransferStats.get(peerId);
        if (existing) {
          this.hostTransferStats.set(peerId, { ...existing, percent: 100, status: 'READY' });
          this.emitHostTransfers();
        }
      }
    } catch {
      if (!isAborted()) {
        this.setStatus(this.status, 'ERR_FILE_TRANSFER_FAILED');
      }
    } finally {
      if (st.token === token) {
        st.pumping = false;
      }
    }
  }

  // ======================================================
  // 房主雙模式資源與控制 API
  // ======================================================

  public async setHostMediaStream(stream: MediaStream | null): Promise<void> {
    this.hostMediaStream = stream;
    if (this.role !== 'HOST' || this.streamMode !== 'MEDIA_STREAM') return;

    if (!stream) {
      this.closeAllMediaCalls();
      return;
    }

    for (const peerId of this.activeDataConns.keys()) {
      const existingCall = this.activeMediaCalls.get(peerId);
      if (existingCall && existingCall.peerConnection) {
        await replaceTracksOnPeerConnection(existingCall.peerConnection, stream);
        await applyQualityToPeerConnection(existingCall.peerConnection, this.qualityOptions);
      } else {
        this.callGuestWithMediaStream(peerId, stream);
      }
    }
  }

  public async updateQualityOptions(options: Partial<MediaQualityOptions>): Promise<void> {
    this.qualityOptions = { ...this.qualityOptions, ...options };
    for (const call of this.activeMediaCalls.values()) {
      await applyQualityToPeerConnection(call.peerConnection, this.qualityOptions);
    }
  }

  private callGuestWithMediaStream(peerId: string, stream: MediaStream): void {
    if (!this.peer || (this.peer as any).destroyed) return;
    const oldCall = this.activeMediaCalls.get(peerId);
    if (oldCall) {
      try {
        oldCall.close();
      } catch {
        // ignore
      }
    }

    try {
      applyMediaTrackHints(stream);
      const call = this.peer.call(peerId, stream);
      this.activeMediaCalls.set(peerId, call);
      const pc = call.peerConnection;
      if (pc) {
        preferStableVideoCodec(pc);
        const onStateChange = () => {
          if (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
            void applyQualityToPeerConnection(pc, this.qualityOptions);
          }
        };
        pc.addEventListener('connectionstatechange', onStateChange);
        pc.addEventListener('iceconnectionstatechange', onStateChange);
      }
      setTimeout(() => {
        void applyQualityToPeerConnection(call.peerConnection, this.qualityOptions);
      }, 600);

      call.on('close', () => {
        if (this.activeMediaCalls.get(peerId) === call) {
          this.activeMediaCalls.delete(peerId);
        }
      });
    } catch {
      this.setStatus(this.status, 'ERR_MEDIA_CAPTURE_FAILED');
    }
  }

  private closeAllMediaCalls(): void {
    for (const call of this.activeMediaCalls.values()) {
      try {
        call.close();
      } catch {
        // ignore
      }
    }
    this.activeMediaCalls.clear();
  }

  public setHostFile(file: File | null): LocalStreamFileMeta | null {
    this.hostFile = file;
    this.cancelAllFileTransfers();
    this.disposeAllHostBufferedPeers();

    if (!file) {
      this.hostFileMeta = null;
      return null;
    }

    const meta: LocalStreamFileMeta = {
      transferId: generateTransferId(),
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || 'video/mp4',
      chunkSize: DEFAULT_CHUNK_SIZE,
      totalChunks: calculateTotalChunks(file.size, DEFAULT_CHUNK_SIZE),
      strategy: this.fileTransferStrategy
    };
    this.hostFileMeta = meta;

    if (this.role === 'HOST' && this.streamMode === 'FILE_TRANSFER') {
      this.dispatchCurrentFileToAllGuests();
    }
    return meta;
  }

  public dispatchCurrentFileToAllGuests(): void {
    if (this.role !== 'HOST' || !this.hostFile) return;
    if (this.fileTransferStrategy === 'BUFFERED_STREAM') {
      for (const peerId of this.activeDataConns.keys()) {
        void this.startBufferedStreamForPeer(peerId, this.hostFile);
      }
    } else {
      this.offerFileToAllGuests();
    }
  }

  public offerFileToAllGuests(): void {
    if (this.role !== 'HOST' || !this.hostFileMeta) return;
    for (const [peerId, conn] of this.activeDataConns.entries()) {
      if (!conn.open) continue;
      this.hostTransferStats.set(peerId, {
        peerId,
        shortId: peerId.slice(-4).toUpperCase(),
        percent: 0,
        bytesPerSecond: 0,
        status: 'IDLE'
      });
      try {
        conn.send({
          type: 'LS_FILE_OFFER',
          meta: { ...this.hostFileMeta, strategy: 'FULL_DOWNLOAD' }
        } satisfies LocalStreamDataMessage);
      } catch {
        // ignore
      }
    }
    this.emitHostTransfers();
  }

  public async switchFileTransferStrategy(nextStrategy: FileTransferStrategy): Promise<void> {
    if (this.fileTransferStrategy === nextStrategy) return;
    this.fileTransferStrategy = nextStrategy;
    this.cancelAllFileTransfers();
    this.disposeAllHostBufferedPeers();
    this.callbacks.onStrategyChanged?.(nextStrategy);

    if (this.role === 'HOST') {
      this.broadcastControlToAll({ type: 'LS_STRATEGY_CHANGED', strategy: nextStrategy });
      if (this.streamMode === 'FILE_TRANSFER' && this.hostFile) {
        this.dispatchCurrentFileToAllGuests();
      }
    }
  }

  private cancelAllFileTransfers(): void {
    for (const [peerId, token] of this.activeTransferTokens.entries()) {
      this.activeTransferTokens.set(peerId, token + 1);
    }
  }

  private async waitForDataChannelDrain(dc: RTCDataChannel | undefined, isAborted: () => boolean): Promise<void> {
    if (!dc) return;
    if (!shouldPauseForBackpressure(dc.bufferedAmount, BACKPRESSURE_HIGH_WATER_MARK)) return;

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        try {
          dc.removeEventListener('bufferedamountlow', onLow);
        } catch {
          // ignore
        }
        resolve();
      };

      const onLow = () => done();
      try {
        dc.bufferedAmountLowThreshold = BACKPRESSURE_LOW_WATER_MARK;
        dc.addEventListener('bufferedamountlow', onLow);
      } catch {
        // ignore
      }

      const poll = setInterval(() => {
        if (isAborted() || dc.readyState !== 'open' || shouldResumeFromBackpressure(dc.bufferedAmount, BACKPRESSURE_LOW_WATER_MARK)) {
          done();
        }
      }, 25);
    });
  }

  private async streamFileToGuest(
    peerId: string,
    file: File,
    meta: LocalStreamFileMeta,
    startChunkIndex: number = 0
  ): Promise<void> {
    const conn = this.activeDataConns.get(peerId);
    if (!conn || !conn.open) return;

    const nextToken = (this.activeTransferTokens.get(peerId) || 0) + 1;
    this.activeTransferTokens.set(peerId, nextToken);
    const isAborted = () => this.isClosing || this.activeTransferTokens.get(peerId) !== nextToken || !conn.open;

    const dc = (conn as any).dataChannel as RTCDataChannel | undefined;
    const startedAt = Date.now();
    let bytesSent = startChunkIndex * meta.chunkSize;
    let lastEmitAt = 0;

    this.hostTransferStats.set(peerId, {
      peerId,
      shortId: peerId.slice(-4).toUpperCase(),
      percent: 0,
      bytesPerSecond: 0,
      status: 'TRANSFERRING'
    });
    this.emitHostTransfers();

    try {
      for (let idx = startChunkIndex; idx < meta.totalChunks; idx++) {
        if (isAborted()) return;

        await this.waitForDataChannelDrain(dc, isAborted);
        if (isAborted()) return;

        const offset = idx * meta.chunkSize;
        const end = Math.min(file.size, offset + meta.chunkSize);
        const sliceBuffer = await file.slice(offset, end).arrayBuffer();
        if (isAborted()) return;

        const packet = encodeFileChunk(meta.transferId, idx, new Uint8Array(sliceBuffer));
        conn.send(packet);
        bytesSent += sliceBuffer.byteLength;

        const now = Date.now();
        if (now - lastEmitAt >= 200 || idx === meta.totalChunks - 1) {
          lastEmitAt = now;
          const stats = computeTransferProgress(idx + 1, meta.totalChunks, bytesSent, file.size, now - startedAt);
          this.hostTransferStats.set(peerId, {
            peerId,
            shortId: peerId.slice(-4).toUpperCase(),
            percent: stats.percent,
            bytesPerSecond: stats.bytesPerSecond,
            status: idx === meta.totalChunks - 1 ? 'READY' : 'TRANSFERRING'
          });
          this.emitHostTransfers();
        }
      }

      if (!isAborted()) {
        conn.send({
          type: 'LS_FILE_COMPLETE',
          transferId: meta.transferId,
          totalChunks: meta.totalChunks
        } satisfies LocalStreamDataMessage);
      }
    } catch {
      if (!isAborted()) {
        this.hostTransferStats.set(peerId, {
          peerId,
          shortId: peerId.slice(-4).toUpperCase(),
          percent: 0,
          bytesPerSecond: 0,
          status: 'ERROR'
        });
        this.emitHostTransfers();
        try {
          conn.send({
            type: 'LS_FILE_ABORT',
            transferId: meta.transferId,
            reason: 'ERR_FILE_TRANSFER_FAILED'
          } satisfies LocalStreamDataMessage);
        } catch {
          // ignore
        }
      }
    }
  }

  public async switchStreamMode(nextMode: LocalStreamMode): Promise<void> {
    if (this.role !== 'HOST' || this.streamMode === nextMode) return;
    this.streamMode = nextMode;
    this.broadcastControlToAll({ type: 'LS_MODE_CHANGED', streamMode: nextMode });
    this.callbacks.onModeChanged?.(nextMode);

    if (nextMode === 'MEDIA_STREAM') {
      this.cancelAllFileTransfers();
      this.disposeAllHostBufferedPeers();
      if (this.hostMediaStream) {
        for (const peerId of this.activeDataConns.keys()) {
          this.callGuestWithMediaStream(peerId, this.hostMediaStream);
        }
      }
    } else {
      this.closeAllMediaCalls();
      if (this.hostFile) {
        this.dispatchCurrentFileToAllGuests();
      }
    }
  }

  public setHostSubtitle(subtitle: { title: string; cues: SubtitleCue[]; offsetSec: number } | null): void {
    this.hostSubtitle = subtitle;
    if (this.role !== 'HOST') return;
    if (subtitle) {
      this.broadcastControlToAll({
        type: 'LS_SUBTITLE_SYNC',
        title: subtitle.title,
        cues: subtitle.cues,
        offsetSec: subtitle.offsetSec
      });
    } else {
      this.broadcastControlToAll({ type: 'LS_SUBTITLE_CLEAR' });
    }
  }

  public broadcastSubtitleTimecode(currentTime: number, paused: boolean, playbackRate: number): void {
    if (this.role !== 'HOST' || this.activeDataConns.size === 0) return;
    this.broadcastControlToAll({
      type: 'LS_SUBTITLE_TIMECODE',
      currentTime,
      paused,
      playbackRate,
      timestamp: Date.now()
    });
  }

  public setAllowGuestControl(_allow: boolean): void {
    if (this.role !== 'HOST') return;
    // 本地放映室鎖定僅房主控制
    this.allowGuestControl = false;
    this.broadcastControlToAll({ type: 'LS_TOGGLE_PERMISSION', allowGuestControl: false });
  }

  public sendSyncState(rawSync: SyncData): void {
    const isHost = this.role === 'HOST';
    if (!isHost) return;
    const validated = validateSyncData(rawSync, true);
    if (!validated) return;

    const seqRes = applySyncSequence({
      state: this.roomSeqState,
      action: validated.action,
      isUnicastInit: false,
      senderId: 'HOST',
      incomingSeq: validated.seq,
      now: Date.now()
    });
    if (!seqRes.forward) return;
    this.roomSeqState = seqRes.nextState;
    const stamped: SyncData = { ...validated, seq: seqRes.seq };
    if (seqRes.shouldAck && validated.action !== 'HEARTBEAT') {
      this.callbacks.onSyncSeqAckReceived?.({
        seq: seqRes.seq,
        action: validated.action,
        currentTime: validated.currentTime,
        paused: validated.paused
      });
    }
    this.broadcastControlToAll({ type: 'LS_SYNC_STATE', data: stamped });
  }

  private broadcastControlToAll(msg: LocalStreamDataMessage, excludePeerId?: string): void {
    for (const [peerId, conn] of this.activeDataConns.entries()) {
      if (excludePeerId && peerId === excludePeerId) continue;
      if (!conn.open) continue;
      try {
        conn.send(msg);
      } catch {
        // ignore
      }
    }
  }

  // ======================================================
  // 觀眾加入房間與滑動緩衝回報 (Guest Join & Buffer Credit)
  // ======================================================

  public async joinRoom(options: {
    roomId: string;
    guestName?: string;
    customTurn?: CustomIceServerConfig | null;
  }): Promise<void> {
    await this.close(false);
    this.isClosing = false;
    this.role = 'GUEST';
    this.roomId = options.roomId.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    this.setStatus('CONNECTING', null);

    const hostPeerId = `${LOCAL_STREAM_PEER_PREFIX}${this.roomId}`;

    return new Promise<void>((resolve, reject) => {
      const peer = new Peer({
        config: {
          iceServers: buildIceServers(options.customTurn),
          iceCandidatePoolSize: 10
        }
      });
      this.peer = peer;

      let settled = false;
      const fail = (code: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        this.setStatus('DISCONNECTED', code);
        reject(new Error(code));
      };

      const connectTimer = setTimeout(() => {
        fail('ERR_P2P_TIMEOUT');
      }, 15_000);

      peer.on('open', () => {
        const conn = peer.connect(hostPeerId, { reliable: true });
        this.guestDataConn = conn;

        conn.on('open', () => {
          clearTimeout(connectTimer);
          settled = true;
          conn.send({
            type: 'LS_JOIN_REQUEST',
            guestName: options.guestName || 'Guest',
            timestamp: Date.now()
          } satisfies LocalStreamDataMessage);
          resolve();
        });

        conn.on('data', (raw: unknown) => {
          // 嚴格串列化觀眾端接收管線，杜絕 LS_MSE_INIT 與緊隨之 Init/Media 二進位封包並發搶跑丟包
          this.guestIncomingChain = this.guestIncomingChain
            .then(() => this.handleGuestIncomingData(raw))
            .catch(() => {
              // 單一封包處理異常不中斷後續接收佇列
            });
        });

        conn.on('close', () => {
          if (!this.isClosing) {
            this.setStatus('DISCONNECTED', 'ERR_P2P_CONNECTION_LOST');
          }
        });

        conn.on('error', () => {
          if (!settled) {
            fail('ERR_P2P_TIMEOUT');
          }
        });
      });

      peer.on('call', (call) => {
        if (this.guestMediaCall && this.guestMediaCall !== call) {
          try {
            this.guestMediaCall.close();
          } catch {
            // ignore
          }
        }
        this.guestMediaCall = call;
        call.answer();
        call.on('stream', (remoteStream) => {
          this.callbacks.onRemoteStreamReceived?.(remoteStream);
        });
      });

      peer.on('error', (err: any) => {
        if (!settled) {
          const code = err?.type === 'peer-unavailable' ? 'ERR_ROOM_NOT_FOUND' : 'ERR_P2P_SIGNAL_FAILED';
          fail(code);
        }
      });
    });
  }

  /**
   * 觀眾端每 500ms 調用：回收 30s 前舊緩衝、計算目前前置緩衝秒數並回報房主 LS_BUFFER_CREDIT
   */
  public reportGuestBufferStatus(currentTime: number, paused: boolean): void {
    if (
      this.role !== 'GUEST' ||
      this.streamMode !== 'FILE_TRANSFER' ||
      this.fileTransferStrategy !== 'BUFFERED_STREAM' ||
      !this.guestMseReceiver ||
      !this.guestDataConn?.open ||
      !this.guestActiveTransferId
    ) {
      return;
    }

    this.guestMseReceiver.evictOldBuffer(currentTime);
    const win = this.guestMseReceiver.getBufferWindow(currentTime);
    this.callbacks.onGuestBufferStatus?.(win.bufferAheadSec, this.guestTargetBufferAheadSec);

    try {
      this.guestDataConn.send({
        type: 'LS_BUFFER_CREDIT',
        transferId: this.guestActiveTransferId,
        currentTime,
        bufferedEnd: win.bufferedEnd,
        targetAheadSec: this.guestTargetBufferAheadSec,
        paused
      } satisfies LocalStreamDataMessage);
    } catch {
      // ignore send failure
    }
  }

  /**
   * 當跳轉目標超出觀眾目前已緩衝範圍時，通知房主從該時間點關鍵幀重新分段推送
   */
  public requestGuestBufferedSeekIfNeeded(targetTimeSec: number): void {
    if (
      this.role !== 'GUEST' ||
      this.streamMode !== 'FILE_TRANSFER' ||
      this.fileTransferStrategy !== 'BUFFERED_STREAM' ||
      !this.guestMseReceiver ||
      !this.guestDataConn?.open ||
      !this.guestActiveTransferId
    ) {
      return;
    }

    const win = this.guestMseReceiver.getBufferWindow(targetTimeSec);
    const isAlreadyBuffered = targetTimeSec >= win.bufferedStart - 0.5 && targetTimeSec <= win.bufferedEnd - 1;
    if (isAlreadyBuffered) return;

    // 避免在緩衝抵達前對同一目標時間點重複觸發 LS_BUFFER_SEEK 風暴
    const now = Date.now();
    if (
      this.guestLastSeekRequest &&
      Math.abs(this.guestLastSeekRequest.targetTimeSec - targetTimeSec) < 1.5 &&
      now - this.guestLastSeekRequest.requestedAt < 1500
    ) {
      return;
    }
    this.guestLastSeekRequest = { targetTimeSec, requestedAt: now };

    this.guestMseReassembler.clear();
    this.guestMseReceiver.prepareForSeek();
    try {
      this.guestDataConn.send({
        type: 'LS_BUFFER_SEEK',
        transferId: this.guestActiveTransferId,
        targetTimeSec
      } satisfies LocalStreamDataMessage);
    } catch {
      // ignore
    }
  }

  private async handleGuestIncomingData(raw: unknown): Promise<void> {
    if (raw instanceof ArrayBuffer || raw instanceof Uint8Array || ArrayBuffer.isView(raw)) {
      const buffer =
        raw instanceof ArrayBuffer
          ? new Uint8Array(raw)
          : new Uint8Array((raw as ArrayBufferView).buffer, (raw as ArrayBufferView).byteOffset, (raw as ArrayBufferView).byteLength);

      // 模式 2A：16-byte MSE 滑動緩衝分段封包
      if (isMseSegmentPacket(buffer)) {
        const pkt = decodeMseSegmentPacket(buffer);
        if (!pkt || pkt.transferId !== this.guestActiveTransferId || !this.guestMseReceiver) return;
        const assembled = this.guestMseReassembler.push(pkt);
        if (assembled) {
          this.guestMseReceiver.appendSegment(assembled.trackId, assembled.data, assembled.isInit);
        }
        return;
      }

      // 模式 2B：8-byte 全量傳檔分塊封包
      const decoded = decodeFileChunk(buffer);
      if (!decoded || decoded.transferId !== this.guestActiveTransferId || !this.guestReceiver) {
        return;
      }
      this.guestReceiver.appendChunk(decoded.chunkIndex, decoded.payload);
      return;
    }

    if (!raw || typeof raw !== 'object' || !('type' in raw)) return;
    const msg = raw as LocalStreamDataMessage;

    switch (msg.type) {
      case 'LS_JOIN_APPROVED': {
        this.streamMode = msg.streamMode;
        this.fileTransferStrategy = msg.fileTransferStrategy || 'BUFFERED_STREAM';
        this.allowGuestControl = msg.allowGuestControl;
        this.setStatus('CONNECTED', null);
        this.callbacks.onMemberCountChange?.(msg.memberCount);
        this.callbacks.onGuestApproved?.({
          roomId: msg.roomId,
          streamMode: msg.streamMode,
          fileTransferStrategy: this.fileTransferStrategy,
          allowGuestControl: msg.allowGuestControl,
          memberCount: msg.memberCount
        });
        break;
      }
      case 'LS_JOIN_REJECTED': {
        this.setStatus('DISCONNECTED', msg.reason || 'ERR_AUDIT_REJECTED');
        await this.close(false);
        break;
      }
      case 'LS_MODE_CHANGED': {
        this.streamMode = msg.streamMode;
        if (msg.streamMode === 'MEDIA_STREAM') {
          await this.disposeGuestReceivers();
        }
        this.callbacks.onModeChanged?.(msg.streamMode);
        break;
      }
      case 'LS_STRATEGY_CHANGED': {
        this.fileTransferStrategy = msg.strategy;
        await this.disposeGuestReceivers();
        this.callbacks.onStrategyChanged?.(msg.strategy);
        break;
      }
      case 'LS_SUBTITLE_SYNC': {
        this.callbacks.onSubtitleReceived?.({
          title: msg.title,
          cues: msg.cues,
          offsetSec: msg.offsetSec
        });
        break;
      }
      case 'LS_SUBTITLE_CLEAR': {
        this.callbacks.onSubtitleReceived?.(null);
        break;
      }
      case 'LS_SUBTITLE_TIMECODE': {
        this.callbacks.onSubtitleTimecodeReceived?.({
          currentTime: msg.currentTime,
          paused: msg.paused,
          playbackRate: msg.playbackRate,
          timestamp: msg.timestamp
        });
        break;
      }
      case 'LS_MSE_INIT': {
        await this.startGuestMseReceive(msg.meta);
        break;
      }
      case 'LS_MSE_EOS': {
        if (this.guestMseReceiver && msg.transferId === this.guestActiveTransferId) {
          this.guestMseReceiver.markEndOfStream();
        }
        break;
      }
      case 'LS_FILE_OFFER': {
        await this.startGuestFullFileReceive(msg.meta);
        break;
      }
      case 'LS_FILE_COMPLETE': {
        if (this.guestReceiver && msg.transferId === this.guestActiveTransferId) {
          await this.guestReceiver.finalize();
        }
        break;
      }
      case 'LS_FILE_ABORT': {
        if (msg.transferId === this.guestActiveTransferId) {
          await this.disposeGuestReceivers();
          this.setStatus(this.status, msg.reason || 'ERR_FILE_TRANSFER_FAILED');
        }
        break;
      }
      case 'LS_SYNC_STATE': {
        const validated = validateSyncData(msg.data, true);
        if (validated) {
          if (validated.action === 'SEEK') {
            this.requestGuestBufferedSeekIfNeeded(validated.currentTime);
          }
          this.callbacks.onSyncStateReceived?.(validated);
        }
        break;
      }
      case 'LS_SYNC_SEQ_ACK': {
        this.callbacks.onSyncSeqAckReceived?.({
          seq: msg.seq,
          action: msg.action,
          currentTime: msg.currentTime,
          paused: msg.paused
        });
        break;
      }
      case 'LS_TOGGLE_PERMISSION': {
        this.allowGuestControl = msg.allowGuestControl;
        this.callbacks.onPermissionUpdated?.(msg.allowGuestControl);
        break;
      }
      case 'LS_MEMBER_COUNT_UPDATE': {
        this.callbacks.onMemberCountChange?.(msg.count);
        break;
      }
      case 'LS_ROOM_CLOSED': {
        const reason = msg.reason || 'HOST_LEFT';
        await this.close(false);
        this.callbacks.onRoomClosed?.(reason);
        break;
      }
    }
  }

  private async startGuestMseReceive(meta: Extract<LocalStreamDataMessage, { type: 'LS_MSE_INIT' }>['meta']): Promise<void> {
    await this.disposeGuestReceivers();
    this.fileTransferStrategy = 'BUFFERED_STREAM';
    this.guestActiveTransferId = meta.transferId;
    this.guestTargetBufferAheadSec = meta.targetBufferAheadSec || DEFAULT_BUFFER_AHEAD_SEC;
    if (meta.audioUnsupported) {
      this.callbacks.onAudioUnsupportedDetected?.(true);
    }

    const mse = new MseBufferReceiver(meta, {
      onMediaSourceUrlReady: (url) => {
        this.callbacks.onGuestFileReady?.(url, 'MSE_PROGRESSIVE', false);
      },
      onError: (code) => {
        this.setStatus(this.status, code);
      }
    });
    // 同步完成 receiver 註冊，讓緊跟抵達的 Init/Media Segments 立即進入 Pre-Open 佇列而不被丟棄
    this.guestMseReceiver = mse;

    void mse
      .init()
      .then(() => {
        if (this.guestMseReceiver === mse && !this.isClosing) {
          this.reportGuestBufferStatus(0, true);
        }
      })
      .catch((err: any) => {
        if (this.guestMseReceiver === mse && !this.isClosing) {
          this.setStatus(this.status, err?.message || 'ERR_MSE_CONTAINER_UNSUPPORTED');
        }
      });
  }

  private async startGuestFullFileReceive(meta: LocalStreamFileMeta): Promise<void> {
    await this.disposeGuestReceivers();
    this.fileTransferStrategy = 'FULL_DOWNLOAD';
    this.guestActiveTransferId = meta.transferId;

    const receiver = new LocalFileStorageReceiver(meta, {
      onProgress: (stats, backend) => {
        this.callbacks.onGuestTransferProgress?.(stats.percent, stats.bytesPerSecond, backend);
      },
      onPlayableUrlReady: (url, backend, isComplete) => {
        this.callbacks.onGuestFileReady?.(url, backend, isComplete);
      },
      onError: (code) => {
        this.setStatus(this.status, code);
      }
    });
    this.guestReceiver = receiver;
    await receiver.init();

    if (this.guestDataConn?.open) {
      this.guestDataConn.send({
        type: 'LS_FILE_ACCEPT',
        transferId: meta.transferId,
        resumeFromChunk: 0
      } satisfies LocalStreamDataMessage);
    }
  }

  private async disposeGuestReceivers(): Promise<void> {
    this.guestActiveTransferId = 0;
    this.guestLastSeekRequest = null;
    this.guestMseReassembler.clear();
    if (this.guestMseReceiver) {
      const oldMse = this.guestMseReceiver;
      this.guestMseReceiver = null;
      oldMse.dispose();
    }
    if (this.guestReceiver) {
      const old = this.guestReceiver;
      this.guestReceiver = null;
      await old.dispose();
    }
  }

  // ======================================================
  // 優雅離房與資源清理
  // ======================================================

  public async close(notifyPeers: boolean = true): Promise<void> {
    this.isClosing = true;

    if (this.maintenanceTimer) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }

    this.cancelAllFileTransfers();
    this.disposeAllHostBufferedPeers();

    if (notifyPeers) {
      if (this.role === 'HOST') {
        this.broadcastControlToAll({ type: 'LS_ROOM_CLOSED', reason: 'HOST_LEFT' });
        for (const entry of this.pendingRequests.values()) {
          try {
            entry.conn.send({ type: 'LS_ROOM_CLOSED', reason: 'HOST_LEFT' } satisfies LocalStreamDataMessage);
          } catch {
            // ignore
          }
        }
      } else if (this.role === 'GUEST' && this.guestDataConn?.open) {
        try {
          this.guestDataConn.send({ type: 'LS_GUEST_LEFT' } satisfies LocalStreamDataMessage);
        } catch {
          // ignore
        }
      }
      await new Promise((r) => setTimeout(r, 80));
    }

    this.closeAllMediaCalls();
    if (this.guestMediaCall) {
      try {
        this.guestMediaCall.close();
      } catch {
        // ignore
      }
      this.guestMediaCall = null;
    }

    for (const conn of this.activeDataConns.values()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.activeDataConns.clear();

    for (const entry of this.pendingRequests.values()) {
      try {
        entry.conn.close();
      } catch {
        // ignore
      }
    }
    this.pendingRequests.clear();
    this.hostTransferStats.clear();

    if (this.guestDataConn) {
      try {
        this.guestDataConn.close();
      } catch {
        // ignore
      }
      this.guestDataConn = null;
    }

    await this.disposeGuestReceivers();

    const oldPeer = this.peer;
    this.peer = null;
    if (oldPeer) {
      try {
        oldPeer.destroy();
      } catch {
        // ignore
      }
    }

    this.role = null;
    this.roomId = '';
    this.setStatus('DISCONNECTED', null);
    this.emitPendingRequests();
    this.emitHostTransfers();
  }
}
