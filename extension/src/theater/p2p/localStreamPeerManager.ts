import { Peer, DataConnection, MediaConnection } from 'peerjs';
import {
  CustomIceServerConfig,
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
import { MediaQualityOptions, applyQualityToPeerConnection, replaceTracksOnPeerConnection } from './mediaStreamEngine';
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

export interface LocalStreamManagerCallbacks {
  onStatusChange?: (status: P2PStatus, errorCode?: string | null) => void;
  onPendingRequestsChange?: (requests: JoinRequest[]) => void;
  onMemberCountChange?: (count: number) => void;
  onGuestApproved?: (info: {
    roomId: string;
    streamMode: LocalStreamMode;
    allowGuestControl: boolean;
    memberCount: number;
  }) => void;
  onModeChanged?: (streamMode: LocalStreamMode) => void;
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
  onGuestFileReady?: (objectUrl: string, backend: ReceiverStorageBackend, isComplete: boolean) => void;
  onRoomClosed?: (reason: string) => void;
}

/**
 * Syncine 3.0.0 獨立放映室專用雙模式 WebRTC P2P 引擎
 *
 * 職責：
 * - 完全獨立於既有 2.x Offscreen Document（零耦合、零跨進程序列化損耗）
 * - 模式 1 (MEDIA_STREAM)：PeerJS MediaConnection 星狀推流 + 動態碼率 + DataChannel 字幕/時間軸同步
 * - 模式 2 (FILE_TRANSFER)：DataChannel 二進位 64KB 分塊直傳（背壓流控 + OPFS/MSE）+ 權威定序同步
 */
export class LocalStreamPeerManager {
  private readonly callbacks: LocalStreamManagerCallbacks;
  private peer: Peer | null = null;
  private role: 'HOST' | 'GUEST' | null = null;
  private roomId: string = '';
  private streamMode: LocalStreamMode = 'MEDIA_STREAM';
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
  private roomSeqState: SyncSequenceState = { stateSeq: 0 };

  // Guest 專屬狀態
  private guestDataConn: DataConnection | null = null;
  private guestMediaCall: MediaConnection | null = null;
  private guestReceiver: LocalFileStorageReceiver | null = null;
  private guestActiveTransferId: number = 0;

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
    allowGuestControl?: boolean;
    customTurn?: CustomIceServerConfig | null;
  }): Promise<string> {
    await this.close(false);
    this.isClosing = false;
    this.role = 'HOST';
    this.streamMode = options.streamMode;
    this.allowGuestControl = Boolean(options.allowGuestControl);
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

      peer.on('error', (err: any) => {
        clearTimeout(openTimeout);
        const type = String(err?.type || '');
        if (this.status === 'CONNECTING') {
          const code = type === 'unavailable-id' ? 'ERR_P2P_SIGNAL_FAILED' : 'ERR_P2P_SIGNAL_FAILED';
          this.setStatus('DISCONNECTED', code);
          reject(new Error(code));
        } else if (!this.isClosing && this.activeDataConns.size === 0) {
          this.setStatus('DISCONNECTED', 'ERR_P2P_CONNECTION_LOST');
        }
      });
    });
  }

  private handleHostIncomingConnection(conn: DataConnection): void {
    const peerId = conn.peer;

    conn.on('data', (raw: unknown) => {
      if (raw instanceof ArrayBuffer || raw instanceof Uint8Array) {
        // 房主端不接收來自觀眾的檔案分塊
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

    conn.on('close', () => {
      this.cleanupHostPeer(peerId);
    });

    conn.on('error', () => {
      this.cleanupHostPeer(peerId);
    });
  }

  private cleanupHostPeer(peerId: string): void {
    let changedPending = false;
    if (this.pendingRequests.delete(peerId)) {
      changedPending = true;
    }
    const wasActive = this.activeDataConns.delete(peerId);
    this.activeTransferTokens.delete(peerId);
    this.hostTransferStats.delete(peerId);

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
      status: 'IDLE'
    });
    this.emitHostTransfers();

    const approvalMsg: LocalStreamDataMessage = {
      type: 'LS_JOIN_APPROVED',
      roomId: this.roomId,
      streamMode: this.streamMode,
      allowGuestControl: this.allowGuestControl,
      memberCount: 1 + this.activeDataConns.size,
      hasSubtitle: Boolean(this.hostSubtitle),
      fileMeta: this.streamMode === 'FILE_TRANSFER' && this.hostFileMeta ? this.hostFileMeta : undefined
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
    } else if (this.streamMode === 'FILE_TRANSFER' && this.hostFileMeta) {
      try {
        conn.send({ type: 'LS_FILE_OFFER', meta: this.hostFileMeta } satisfies LocalStreamDataMessage);
      } catch {
        // ignore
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
        if (this.streamMode === 'FILE_TRANSFER' && this.hostFile && this.hostFileMeta) {
          if (msg.transferId === this.hostFileMeta.transferId) {
            void this.streamFileToGuest(peerId, this.hostFile, this.hostFileMeta, msg.resumeFromChunk || 0);
          }
        }
        break;
      }
      case 'LS_SYNC_STATE': {
        if (!this.allowGuestControl) return;
        const validated = validateSyncData(msg.data, false);
        if (!validated) return;
        const seqRes = applySyncSequence({
          state: this.roomSeqState,
          action: validated.action,
          isUnicastInit: false,
          senderId: peerId,
          incomingSeq: validated.seq,
          now: Date.now()
        });
        if (!seqRes.forward) return;
        this.roomSeqState = seqRes.nextState;
        const stamped: SyncData = { ...validated, seq: seqRes.seq };
        // 回傳權威序號給發起方
        const senderConn = this.activeDataConns.get(peerId);
        if (senderConn?.open && seqRes.shouldAck && validated.action !== 'HEARTBEAT') {
          senderConn.send({
            type: 'LS_SYNC_SEQ_ACK',
            seq: seqRes.seq,
            action: validated.action,
            currentTime: validated.currentTime,
            paused: validated.paused
          } satisfies LocalStreamDataMessage);
        }
        // 轉發給其他觀眾並通知房主播放器
        this.broadcastControlToAll({ type: 'LS_SYNC_STATE', data: stamped }, peerId);
        this.callbacks.onSyncStateReceived?.(stamped);
        break;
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
      const call = this.peer.call(peerId, stream);
      this.activeMediaCalls.set(peerId, call);
      const applyLater = () => {
        void applyQualityToPeerConnection(call.peerConnection, this.qualityOptions);
      };
      setTimeout(applyLater, 400);
      setTimeout(applyLater, 1500);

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
      totalChunks: calculateTotalChunks(file.size, DEFAULT_CHUNK_SIZE)
    };
    this.hostFileMeta = meta;

    if (this.role === 'HOST' && this.streamMode === 'FILE_TRANSFER') {
      this.offerFileToAllGuests();
    }
    return meta;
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
        conn.send({ type: 'LS_FILE_OFFER', meta: this.hostFileMeta } satisfies LocalStreamDataMessage);
      } catch {
        // ignore
      }
    }
    this.emitHostTransfers();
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
      if (this.hostMediaStream) {
        for (const peerId of this.activeDataConns.keys()) {
          this.callGuestWithMediaStream(peerId, this.hostMediaStream);
        }
      }
    } else {
      this.closeAllMediaCalls();
      if (this.hostFileMeta) {
        this.offerFileToAllGuests();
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

  public setAllowGuestControl(allow: boolean): void {
    if (this.role !== 'HOST') return;
    this.allowGuestControl = Boolean(allow);
    this.broadcastControlToAll({ type: 'LS_TOGGLE_PERMISSION', allowGuestControl: this.allowGuestControl });
  }

  public sendSyncState(rawSync: SyncData): void {
    const isHost = this.role === 'HOST';
    const validated = validateSyncData(rawSync, isHost);
    if (!validated) return;

    if (isHost) {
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
    } else if (this.guestDataConn?.open && this.allowGuestControl) {
      try {
        this.guestDataConn.send({ type: 'LS_SYNC_STATE', data: validated } satisfies LocalStreamDataMessage);
      } catch {
        // ignore
      }
    }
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
  // 觀眾加入房間 (Guest Join Room)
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
          void this.handleGuestIncomingData(raw);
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

      // 模式 1：接聽房主推播的 MediaConnection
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

  private async handleGuestIncomingData(raw: unknown): Promise<void> {
    // 二進位分塊（模式 2 檔案傳輸）
    if (raw instanceof ArrayBuffer || raw instanceof Uint8Array || ArrayBuffer.isView(raw)) {
      const buffer =
        raw instanceof ArrayBuffer
          ? raw
          : new Uint8Array((raw as ArrayBufferView).buffer, (raw as ArrayBufferView).byteOffset, (raw as ArrayBufferView).byteLength);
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
        this.allowGuestControl = msg.allowGuestControl;
        this.setStatus('CONNECTED', null);
        this.callbacks.onMemberCountChange?.(msg.memberCount);
        this.callbacks.onGuestApproved?.({
          roomId: msg.roomId,
          streamMode: msg.streamMode,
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
          await this.disposeGuestReceiver();
        }
        this.callbacks.onModeChanged?.(msg.streamMode);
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
      case 'LS_FILE_OFFER': {
        await this.startGuestFileReceive(msg.meta);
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
          await this.disposeGuestReceiver();
          this.setStatus(this.status, msg.reason || 'ERR_FILE_TRANSFER_FAILED');
        }
        break;
      }
      case 'LS_SYNC_STATE': {
        const validated = validateSyncData(msg.data, true);
        if (validated) {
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

  private async startGuestFileReceive(meta: LocalStreamFileMeta): Promise<void> {
    await this.disposeGuestReceiver();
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

  private async disposeGuestReceiver(): Promise<void> {
    this.guestActiveTransferId = 0;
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

    await this.disposeGuestReceiver();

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
