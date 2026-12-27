import { Peer, DataConnection } from 'peerjs';
import {
  P2PStatus,
  ExtensionMessage,
  JoinRequest,
  P2PCandidatePairSummary,
  P2PDiagnosticData,
  SyncSequenceState,
  applySyncSequence,
  validateSyncData
} from '../types/protocol';
import { IceCandidateKind, P2PLogger } from '../utils/p2pLogger';
import { sanitizeLog } from '../utils/sanitize';
import { APP_VERSION } from '../version';

export const P2P_APPROVAL_TIMEOUT_SEC = 30;

console.log('[Syncine Offscreen] WebRTC Offscreen Document (PeerJS Engine) 已啟動');

const PEER_CONFIG = {
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun3.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' }
    ],
    iceCandidatePoolSize: 10
  }
};

/**
 * 密碼學安全隨機字元產生器 (消除模數偏差 Modulus Bias)
 */
function generateSecureRoomCode(length: number = 6): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = '';
  const buffer = new Uint8Array(1);
  while (result.length < length) {
    crypto.getRandomValues(buffer);
    const val = buffer[0];
    if (val < 252) { // 256 - (256 % 36) = 252
      result += chars[val % chars.length];
    }
  }
  return result;
}

export class PeerJSWebRTCManager {
  private role: 'HOST' | 'GUEST' | null = null;
  private lastRole: 'HOST' | 'GUEST' | null = null;
  private roomId: string = '';
  private lastRoomId: string = '';
  private userId: string = '';
  private status: P2PStatus = 'DISCONNECTED';
  private peer: Peer | null = null;
  private allowGuestControl: boolean = false;
  private isLeavingGracefully: boolean = false;

  // 房主專屬：待審核入房申請佇列 (Key: conn.peer / requestId) 與本機接收時間戳 (不信任遠端時間戳)
  private pendingRequests: Map<string, DataConnection> = new Map();
  private pendingReceivedAt: Map<string, number> = new Map();
  // 房主專屬：已批准之成員 ID 集合 (防止 DataChannel 未開啟前發送遺失)
  private approvedRequestIds: Set<string> = new Set();
  // 房主專屬：已批准的活躍連線清單 (Key: conn.peer)
  private activeConnections: Map<string, DataConnection> = new Map();
  private dataListenerBoundIds: Set<string> = new Set();
  private hostCurrentUrl?: string;
  // 房主專屬：房間權威單調狀態序號與最近主動操作紀錄 (共用 shared/syncSequencer.ts，規格 4.2.3)
  private roomStateSeq: number = 0;
  private lastActiveActionAt?: number;
  private lastActiveActionSenderId?: string;
  private hostReconnectAttempts: number = 0;
  private hostReconnectTimer: ReturnType<typeof setTimeout> | null = null;

  // 診斷日誌與重試追蹤
  private logger = P2PLogger.getInstance();
  private retryCount: number = 0;
  private trackedPeerConnections: Set<RTCPeerConnection> = new Set();

  // 觀眾專屬：與房主的直連通道
  private guestConnection: DataConnection | null = null;
  private guestKnownMemberCount: number = 2;
  private guestPollTimer?: ReturnType<typeof setInterval>;

  // 30 秒定期心跳檢測計時器 (全模式通用校準)
  private heartbeat30sTimer: ReturnType<typeof setInterval> | null = null;

  constructor(autoStartHeartbeat = true) {
    if (autoStartHeartbeat) {
      this.start30sHeartbeat();
    }
  }

  private parseCandidateType(candidateStr?: string): IceCandidateKind | null {
    if (!candidateStr || typeof candidateStr !== 'string') return null;
    const match = candidateStr.match(/\btyp\s+(host|srflx|prflx|relay)\b/i);
    return match ? (match[1].toLowerCase() as IceCandidateKind) : null;
  }

  private recordRemoteCandidateOnce(
    pc: RTCPeerConnection,
    candidateLine: string,
    source: 'sdp' | 'trickle'
  ): void {
    const type = this.parseCandidateType(candidateLine);
    if (!type) return;
    let seen = (pc as any).__syncineRemoteCandKeys as Set<string> | undefined;
    if (!seen) {
      seen = new Set<string>();
      (pc as any).__syncineRemoteCandKeys = seen;
    }
    const normalizedKey = candidateLine.trim().replace(/^a=/, '').slice(0, 120);
    if (seen.has(normalizedKey)) return;
    seen.add(normalizedKey);
    this.logger.recordRemoteCandidate(type, source);
  }

  private extractRemoteCandidatesFromSdp(pc: RTCPeerConnection, sdp?: string): void {
    if (!sdp || typeof sdp !== 'string') return;
    const lines = sdp.split(/\r?\n/);
    for (const line of lines) {
      if (line.startsWith('a=candidate:') || line.startsWith('candidate:')) {
        this.recordRemoteCandidateOnce(pc, line, 'sdp');
      }
    }
  }

  public async capturePcStats(
    pc: RTCPeerConnection,
    timeoutMs: number = 300
  ): Promise<P2PCandidatePairSummary | undefined> {
    if (!pc || typeof pc.getStats !== 'function') return undefined;
    try {
      const stats = await Promise.race<RTCStatsReport | null>([
        pc.getStats().catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs))
      ]);
      if (!stats) return undefined;

      const localCandidates = new Map<string, any>();
      const remoteCandidates = new Map<string, any>();
      const candidatePairs: any[] = [];
      let selectedPairId: string | undefined;
      const remoteTypeCounts = { host: 0, srflx: 0, prflx: 0, relay: 0 };

      const entries: any[] = [];
      if (typeof (stats as any).forEach === 'function') {
        (stats as any).forEach((report: any) => {
          if (report) entries.push(report);
        });
      } else if (typeof (stats as any).values === 'function') {
        for (const report of (stats as any).values()) {
          if (report) entries.push(report);
        }
      }

      for (const report of entries) {
        if (report.type === 'local-candidate' && report.id) {
          localCandidates.set(report.id, report);
        } else if (report.type === 'remote-candidate' && report.id) {
          remoteCandidates.set(report.id, report);
          const rType = String(report.candidateType || '').toLowerCase();
          if (rType === 'host' || rType === 'srflx' || rType === 'prflx' || rType === 'relay') {
            remoteTypeCounts[rType] += 1;
          }
        } else if (report.type === 'candidate-pair') {
          candidatePairs.push(report);
        } else if (report.type === 'transport' && typeof report.selectedCandidatePairId === 'string') {
          selectedPairId = report.selectedCandidatePairId;
        }
      }

      this.logger.reconcileRemoteCandidatesFromStats(remoteTypeCounts);
      if (candidatePairs.length === 0) return undefined;

      const picked =
        (selectedPairId ? candidatePairs.find((p) => p.id === selectedPairId) : undefined) ||
        candidatePairs.find((p) => p.selected === true) ||
        candidatePairs.find((p) => p.nominated === true && p.state === 'succeeded') ||
        candidatePairs.find((p) => p.state === 'succeeded') ||
        candidatePairs.find((p) => p.nominated === true) ||
        candidatePairs.reduce((best, curr) => {
          const bestScore = (Number(best?.requestsSent) || 0) + (Number(best?.responsesReceived) || 0);
          const currScore = (Number(curr?.requestsSent) || 0) + (Number(curr?.responsesReceived) || 0);
          return currScore > bestScore ? curr : best;
        }, candidatePairs[0]);

      if (!picked) return undefined;
      const localCand = picked.localCandidateId ? localCandidates.get(picked.localCandidateId) : undefined;
      const remoteCand = picked.remoteCandidateId ? remoteCandidates.get(picked.remoteCandidateId) : undefined;

      const rttSec =
        typeof picked.currentRoundTripTime === 'number' && Number.isFinite(picked.currentRoundTripTime)
          ? picked.currentRoundTripTime
          : undefined;

      const summary: P2PCandidatePairSummary = {
        state: typeof picked.state === 'string' ? picked.state : 'unknown',
        nominated: typeof picked.nominated === 'boolean' ? picked.nominated : undefined,
        localType: typeof localCand?.candidateType === 'string' ? localCand.candidateType : undefined,
        localProtocol: typeof localCand?.protocol === 'string' ? localCand.protocol : undefined,
        remoteType: typeof remoteCand?.candidateType === 'string' ? remoteCand.candidateType : undefined,
        remoteProtocol: typeof remoteCand?.protocol === 'string' ? remoteCand.protocol : undefined,
        currentRoundTripTimeMs: typeof rttSec === 'number' ? Math.round(rttSec * 1000) : undefined,
        requestsSent: typeof picked.requestsSent === 'number' ? picked.requestsSent : undefined,
        responsesReceived: typeof picked.responsesReceived === 'number' ? picked.responsesReceived : undefined
      };

      this.logger.setSelectedPairSummary(summary);
      return summary;
    } catch {
      return undefined;
    }
  }

  public async captureActiveStatsBeforeSnapshot(timeoutMs: number = 300): Promise<void> {
    const pcs = new Set<RTCPeerConnection>(this.trackedPeerConnections);
    const collectFromConn = (conn?: DataConnection | null) => {
      const pc = (conn as any)?.peerConnection as RTCPeerConnection | undefined;
      if (pc) pcs.add(pc);
    };
    collectFromConn(this.guestConnection);
    this.activeConnections.forEach((conn) => collectFromConn(conn));
    this.pendingRequests.forEach((conn) => collectFromConn(conn));

    if (pcs.size === 0) return;
    await Promise.all(Array.from(pcs).map((pc) => this.capturePcStats(pc, timeoutMs).catch(() => undefined)));
  }

  private attachIceLogger(conn: DataConnection) {
    try {
      const bindPc = (): boolean => {
        const pc = (conn as any)?.peerConnection as RTCPeerConnection | undefined;
        if (!pc) return false;
        if ((pc as any).__syncineIceLogged) return true;
        (pc as any).__syncineIceLogged = true;
        this.trackedPeerConnections.add(pc);

        // 初始化當下四項 WebRTC 狀態並掃描既有的遠端 SDP
        this.logger.updateIceStateSummary({
          signalingState: pc.signalingState,
          iceGatheringState: pc.iceGatheringState,
          iceConnectionState: pc.iceConnectionState,
          connectionState: pc.connectionState
        });
        if (pc.remoteDescription?.sdp) {
          this.extractRemoteCandidatesFromSdp(pc, pc.remoteDescription.sdp);
        }

        // 1. 本機 ICE Candidate 收集（支援 host / srflx / prflx / relay）
        pc.addEventListener('icecandidate', (event: RTCPeerConnectionIceEvent) => {
          const cand = event.candidate?.candidate;
          if (!cand) return;
          const type = this.parseCandidateType(cand) || 'host';
          this.logger.record('STUN_GATHER', `ICE 候選者 (${type})`, 'INFO', { type, direction: 'local' });
        });

        // 2. 四項 WebRTC 狀態機變遷
        pc.addEventListener('signalingstatechange', () => {
          const state = pc.signalingState;
          this.logger.updateIceStateSummary({ signalingState: state });
          this.logger.record('ICE_STATE', `signaling=${state}`, 'INFO', { signalingState: state });
          if (pc.remoteDescription?.sdp) {
            this.extractRemoteCandidatesFromSdp(pc, pc.remoteDescription.sdp);
          }
        });

        pc.addEventListener('icegatheringstatechange', () => {
          const state = pc.iceGatheringState;
          this.logger.updateIceStateSummary({ iceGatheringState: state });
          this.logger.record('ICE_STATE', `iceGathering=${state}`, 'INFO', { iceGatheringState: state });
        });

        pc.addEventListener('iceconnectionstatechange', () => {
          const state = pc.iceConnectionState;
          this.logger.updateIceStateSummary({ iceConnectionState: state });
          const level = state === 'failed' || state === 'disconnected' ? 'WARN' : 'INFO';
          this.logger.record('ICE_STATE', `iceConnection=${state}`, level, { iceConnectionState: state });
          if (state === 'connected' || state === 'completed' || state === 'disconnected' || state === 'failed') {
            void this.capturePcStats(pc);
          }
        });

        pc.addEventListener('connectionstatechange', () => {
          const state = pc.connectionState;
          this.logger.updateIceStateSummary({ connectionState: state });
          const level = state === 'failed' || state === 'disconnected' ? 'WARN' : 'INFO';
          this.logger.record('ICE_STATE', `connection=${state}`, level, { connectionState: state });
          if (state === 'connected' || state === 'disconnected' || state === 'failed') {
            void this.capturePcStats(pc);
          }
        });

        // 3. 攔截遠端 Trickle ICE Candidate（非侵入式包裝 addIceCandidate）
        if (typeof pc.addIceCandidate === 'function' && !(pc as any).__syncineAddIceWrapped) {
          (pc as any).__syncineAddIceWrapped = true;
          const originalAddIceCandidate = pc.addIceCandidate.bind(pc);
          (pc as any).addIceCandidate = (candidate?: RTCIceCandidateInit | null, ...rest: any[]) => {
            try {
              const candStr = candidate && typeof candidate === 'object' ? candidate.candidate : undefined;
              if (candStr) {
                this.recordRemoteCandidateOnce(pc, candStr, 'trickle');
              }
            } catch {}
            return (originalAddIceCandidate as any)(candidate, ...rest);
          };
        }

        // 4. STUN / ICE 錯誤事件（嚴格禁止記錄本機 address IP）
        pc.addEventListener('icecandidateerror', (event: any) => {
          const errorCode = typeof event?.errorCode === 'number' ? event.errorCode : 0;
          const url = typeof event?.url === 'string' ? event.url : undefined;
          this.logger.recordStunCandidateError(errorCode, url);
        });

        return true;
      };

      const retryDelays = [0, 30, 100, 300];
      for (const delay of retryDelays) {
        if (delay === 0) {
          if (bindPc()) break;
        } else {
          setTimeout(() => {
            bindPc();
          }, delay);
        }
      }
    } catch {}
  }

  public getDiagnosticData(errorCode?: string): P2PDiagnosticData {
    const version = (typeof chrome !== 'undefined' && chrome?.runtime?.getManifest?.()?.version)
      ? `v${chrome.runtime.getManifest().version}`
      : APP_VERSION;
    const effectiveRoomId = this.roomId || this.lastRoomId;
    const effectiveRole = this.role || this.lastRole || undefined;
    const report = this.logger.generateMarkdownReport({
      version,
      roomId: effectiveRoomId,
      role: effectiveRole,
      status: this.status,
      retryCount: this.retryCount,
      errorCode
    });
    const githubUrl = this.logger.generateGitHubIssueUrl({
      errorCode,
      markdownReport: report
    });
    return {
      version,
      roomId: effectiveRoomId,
      role: effectiveRole,
      status: this.status,
      retryCount: this.retryCount,
      candidatesSummary: this.logger.getCandidatesSummary(),
      remoteCandidatesSummary: this.logger.getRemoteCandidatesSummary(),
      iceStateSummary: this.logger.getIceStateSummary(),
      selectedPairSummary: this.logger.getSelectedPairSummary(),
      stunErrors: this.logger.getStunErrorsSummary(),
      recentLogs: this.logger.getRecentLogs(30),
      markdownReport: report,
      githubIssueUrl: githubUrl
    };
  }

  public updatePermission(allowGuestControl: boolean) {
    this.allowGuestControl = allowGuestControl;
    console.log(`[Syncine P2P Host] 更新觀眾控制權限: ${allowGuestControl}`);
  }

  private hasOpenActiveConnections(): boolean {
    for (const conn of this.activeConnections.values()) {
      if (conn.open) return true;
    }
    return false;
  }

  private clearHostReconnectTimer(): void {
    if (this.hostReconnectTimer) {
      clearTimeout(this.hostReconnectTimer);
      this.hostReconnectTimer = null;
    }
  }

  /**
   * 房主信令暫態異常退避重連（上限 3 次，退避 1s / 2s / 4s，保留活躍 DataChannel 不誤殺）
   */
  private scheduleHostReconnect(peer: Peer, reason: string): boolean {
    if (this.peer !== peer || this.isLeavingGracefully) return false;
    if ((peer as any).destroyed || typeof (peer as any).reconnect !== 'function') return false;
    if (this.hostReconnectTimer) return true;
    if (this.hostReconnectAttempts >= 3) return false;

    this.hostReconnectAttempts += 1;
    const attempt = this.hostReconnectAttempts;
    const delayMs = attempt === 1 ? 1000 : attempt === 2 ? 2000 : 4000;
    console.warn(`[Syncine P2P Host] P2P 信令異常 (${reason})，排程第 ${attempt}/3 次重連 (${delayMs}ms) 並保留現有 DataChannel`);
    this.logger.record('RETRY', `房主信令斷開，嘗試 reconnect (${reason})`, 'WARN', {
      attempt,
      delayMs,
      openPeers: this.activeConnections.size
    });
    this.hostReconnectTimer = setTimeout(() => {
      this.hostReconnectTimer = null;
      if (this.peer !== peer || this.isLeavingGracefully || (peer as any).destroyed) return;
      if (!(peer as any).disconnected) return;
      try {
        (peer as any).reconnect();
      } catch (e) {
        console.warn('[Syncine P2P Host] peer.reconnect() 失敗:', e);
        if (!this.hasOpenActiveConnections() && this.hostReconnectAttempts >= 3) {
          this.handleUnexpectedDisconnect('ERR_P2P_CONNECTION_LOST', '房主 P2P 信令重連失敗，已自動退出房間');
        }
      }
    }, delayMs);
    return true;
  }

  private getSequenceState(): SyncSequenceState {
    return {
      stateSeq: this.roomStateSeq,
      lastActiveActionAt: this.lastActiveActionAt,
      lastActiveActionSenderId: this.lastActiveActionSenderId
    };
  }

  private commitSequenceState(nextState: SyncSequenceState): void {
    this.roomStateSeq = nextState.stateSeq;
    this.lastActiveActionAt = nextState.lastActiveActionAt;
    this.lastActiveActionSenderId = nextState.lastActiveActionSenderId;
  }

  // ----------------------------------------------------
  // 30 秒定期心跳與人數動態校準
  // ----------------------------------------------------
  private start30sHeartbeat() {
    if (this.heartbeat30sTimer) clearInterval(this.heartbeat30sTimer);
    this.heartbeat30sTimer = setInterval(() => {
      if (this.role === 'HOST') {
        if (!this.peer || (this.peer as any).destroyed) {
          this.handleUnexpectedDisconnect('ERR_P2P_CONNECTION_LOST', '30s 巡檢偵測到房主 P2P 節點已銷毀，自動退出房間');
          return;
        }
        if ((this.peer as any).disconnected) {
          if (!this.scheduleHostReconnect(this.peer, 'heartbeat-30s') && !this.hasOpenActiveConnections()) {
            this.handleUnexpectedDisconnect('ERR_P2P_CONNECTION_LOST', '30s 巡檢偵測到房主 P2P 信令已斷線且無活躍通道，自動退出房間');
            return;
          }
        }
        // 1. 探測並剔除已關閉的非活躍連線
        this.activeConnections.forEach((conn, peerId) => {
          if (!conn.open) {
            console.log(`[Syncine 30s Heartbeat] 偵測到成員 ${peerId} 通道已失效，自動剔除`);
            try {
              conn.close();
            } catch (e) {}
            this.activeConnections.delete(peerId);
            this.approvedRequestIds.delete(peerId);
            this.dataListenerBoundIds.delete(peerId);
          }
        });

        // 1.1 清理超過 30 秒未批准的過期懸掛申請 (一律以房主本機接收時間 pendingReceivedAt 判斷，防範遠端偽造未來時間戳)
        const now = Date.now();
        let pendingCleaned = false;
        this.pendingRequests.forEach((conn, reqId) => {
          const receivedAt = this.pendingReceivedAt.get(reqId) ?? now;
          if (!conn.open && now - receivedAt > 30000) {
            console.log(`[Syncine 30s Heartbeat] 清理過期未連通入房申請: ${sanitizeLog(reqId)}`);
            try { conn.close(); } catch {}
            this.pendingRequests.delete(reqId);
            this.pendingReceivedAt.delete(reqId);
            pendingCleaned = true;
          }
        });
        if (pendingCleaned) {
          this.notifyJoinRequestsChanged();
        }

        const activeCount = this.getConnectedPeerCount();
        console.log(`[Syncine 30s Heartbeat] 房主發起全房人數校準，當前在線人數: ${activeCount} 人`);

        // 2. 廣播最新人數給所有在線觀眾
        this.activeConnections.forEach((conn) => {
          if (conn.open) {
            conn.send({
              type: 'MEMBER_COUNT_UPDATE',
              count: activeCount
            });
          }
        });

        // 3. 通知 Background 更新本機狀態
        this.updateStatus(this.status);
      }
    }, 30000);
  }

  private updateStatus(newStatus: P2PStatus, diagnostic?: P2PDiagnosticData) {
    this.status = newStatus;
    const peerCount = this.getConnectedPeerCount();
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({
        type: 'OFFSCREEN_P2P_STATUS',
        payload: {
          status: this.status,
          peerCount,
          ...(diagnostic ? { diagnostic } : {})
        }
      } as ExtensionMessage).catch(() => {});
    }
  }

  public getConnectedPeerCount(): number {
    if (this.role === 'HOST') {
      let openCount = 1; // 房主本人
      this.activeConnections.forEach((conn) => {
        if (conn.open) openCount++;
      });
      return openCount;
    } else if (this.role === 'GUEST') {
      return this.guestConnection && this.guestConnection.open ? Math.max(2, this.guestKnownMemberCount) : 1;
    }
    return 1;
  }

  // 通知 Background 待審核清單變更
  private notifyJoinRequestsChanged() {
    const list: JoinRequest[] = [];
    this.pendingRequests.forEach((conn, requestId) => {
      const shortId = requestId.slice(-4);
      const safeName = sanitizeLog(conn.metadata?.guestName, 32) || shortId;
      list.push({
        requestId,
        guestName: safeName,
        guestShortId: shortId,
        timestamp: this.pendingReceivedAt.get(requestId) ?? Date.now()
      });
    });

    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({
        type: 'CS_JOIN_REQUESTS_UPDATED',
        payload: { pendingRequests: list }
      } as ExtensionMessage).catch(() => {});
    }
  }

  // ----------------------------------------------------
  // 1. 房主建房 (統一 6 碼邀請碼，可邀請多人，無人數上限)
  // ----------------------------------------------------
  public createRoom(
    userId: string,
    idRetryCount: number = 0,
    allowGuestControl: boolean = false,
    hostCurrentUrl?: string
  ): Promise<{ roomId: string }> {
    return new Promise((resolve, reject) => {
      if (idRetryCount === 0) {
        this.logger.reset();
      }
      this.close(false);
      this.isLeavingGracefully = false;
      this.allowGuestControl = Boolean(allowGuestControl);
      this.hostCurrentUrl = hostCurrentUrl;
      this.roomStateSeq = 0;
      this.lastActiveActionAt = undefined;
      this.lastActiveActionSenderId = undefined;
      this.hostReconnectAttempts = 0;
      this.userId = userId;
      this.role = 'HOST';
      this.lastRole = 'HOST';

      // 產生 6 碼英數字代碼 (密碼學安全隨機亂數 CSPRNG)
      const roomId = generateSecureRoomCode(6);
      this.roomId = roomId;
      this.lastRoomId = roomId;
      this.logger.record('INIT', '建立房間', 'INFO', { roomId });

      console.log(`[Syncine P2P Host] 正在向信令網路註冊房間 ID: ${roomId}...`);
      const peerId = `syncine-${roomId}`;
      const peer = new Peer(peerId, PEER_CONFIG);
      this.peer = peer;
      let isHostRoomOpened = false;

      peer.on('open', (id) => {
        const wasAlreadyOpened = isHostRoomOpened;
        isHostRoomOpened = true;
        this.clearHostReconnectTimer();
        this.hostReconnectAttempts = 0;
        if (wasAlreadyOpened) {
          this.logger.record('SIGNALING', '房主信令重連成功', 'INFO', { peerId: id });
          return;
        }
        console.log(`[Syncine P2P Host] 🎉 房間建立成功！房間代碼: ${roomId} (PeerID: ${id})`);
        this.logger.record('SIGNALING', '信令註冊就緒', 'INFO', { peerId: id });
        this.updateStatus('CONNECTED');
        resolve({ roomId });
      });

      peer.on('disconnected', () => {
        if (isHostRoomOpened && this.peer === peer && !this.isLeavingGracefully) {
          if (this.scheduleHostReconnect(peer, 'disconnected')) {
            return;
          }
          if (this.hasOpenActiveConnections()) {
            console.warn('[Syncine P2P Host] 信令重連未果但仍有活躍 DataChannel，維持現有觀影連線不拆房');
            this.logger.record('SIGNALING', '信令離線但保留活躍 DataChannel', 'WARN');
            return;
          }
          console.warn('[Syncine P2P Host] P2P 信令連線已斷開且無活躍通道，自動關閉並退出房間');
          this.handleUnexpectedDisconnect('ERR_P2P_CONNECTION_LOST', '房主 P2P 信令連線中斷，已自動退出房間');
        }
      });

      peer.on('close', () => {
        if (isHostRoomOpened && this.peer === peer) {
          console.warn('[Syncine P2P Host] P2P 節點已關閉，自動退出房間');
          this.handleUnexpectedDisconnect('ERR_P2P_CONNECTION_LOST', '房主 P2P 節點已關閉，已自動退出房間');
        }
      });

      peer.on('connection', (conn: DataConnection) => {
        const requestId = conn.peer;
        const shortId = requestId.slice(-4);
        const guestName = conn.metadata?.guestName || shortId;
        console.log(`[Syncine P2P Host] 收到新成員入房申請: ${guestName} (${requestId})`);
        this.logger.record('AUDIT', '收到入房申請', 'INFO', { requestId });
        this.attachIceLogger(conn);

        if (!this.pendingRequests.has(requestId) && !this.activeConnections.has(requestId) && this.pendingRequests.size >= 30) {
          console.warn(`[Syncine P2P Host] 待審核申請佇列已滿 (30)，自動拒絕超額請求: ${requestId}`);
          try { conn.close(); } catch (_) {}
          return;
        }

        this.pendingRequests.set(requestId, conn);
        this.pendingReceivedAt.set(requestId, Date.now());
        this.notifyJoinRequestsChanged();

        // 綁定連線狀態事件
        conn.on('open', () => {
          console.log(`[Syncine P2P Host] 與成員 ${requestId} 之 DataChannel 已成功 open (open=${conn.open})`);
          this.logger.record('DATA_CHANNEL', 'DataChannel 已建立', 'INFO', { requestId });
          // 若房主已預先核准，立即補發核准訊息
          if (this.approvedRequestIds.has(requestId)) {
            this.sendApprovalSignal(conn, requestId);
          }
        });

        conn.on('data', (data: any) => {
          // 若觀眾端送來狀態查詢請求且房主已批准，立即回送批准
          if (data?.type === 'GUEST_POLL_APPROVAL') {
            if (this.approvedRequestIds.has(requestId)) {
              console.log(`[Syncine P2P Host] 收到成員 ${requestId} 之核准狀態查詢，回送 JOIN_APPROVED`);
              this.sendApprovalSignal(conn, requestId);
            }
          } else if (data?.type === 'GUEST_LEFT') {
            this.handleGuestGracefulLeave(requestId, conn);
          }
        });

        conn.on('close', () => {
          console.log(`[Syncine P2P Host] 成員連線關閉: ${sanitizeLog(requestId)}`);
          this.pendingRequests.delete(requestId);
          this.pendingReceivedAt.delete(requestId);
          this.activeConnections.delete(requestId);
          this.approvedRequestIds.delete(requestId);
          this.dataListenerBoundIds.delete(requestId);
          this.notifyJoinRequestsChanged();
          this.updateStatus(this.status);
        });

        conn.on('error', (err) => {
          console.error(`[Syncine P2P Host] 成員 ${requestId} 連線異常:`, err);
          this.logger.record('ERROR', '觀眾連線異常', 'ERROR', { requestId, error: err.message });
        });
      });

      peer.on('error', (err) => {
        console.error('[Syncine P2P Host] 信令伺服器錯誤:', err);
        this.logger.record('ERROR', `信令錯誤 (${err.type || 'unknown'})`, 'ERROR', { type: err.type, error: err.message });
        if (!isHostRoomOpened && err.type === 'unavailable-id' && idRetryCount < 5) {
          this.createRoom(userId, idRetryCount + 1, allowGuestControl, hostCurrentUrl).then(resolve).catch(reject);
        } else if (isHostRoomOpened && this.peer === peer) {
          const isTransientSignalingError =
            err.type === 'network' ||
            err.type === 'server-error' ||
            err.type === 'socket-error' ||
            err.type === 'disconnected';
          if (isTransientSignalingError) {
            if (this.scheduleHostReconnect(peer, err.type)) {
              return;
            }
            if (this.hasOpenActiveConnections()) {
              this.logger.record('SIGNALING', `房主信令波動 (${err.type})，保留活躍 DataChannel`, 'WARN');
              return;
            }
          }
          this.handleUnexpectedDisconnect('ERR_P2P_CONNECTION_LOST', `房主 P2P 連線異常 (${err.type || 'unknown'})`);
        } else {
          reject(new Error(err.message || 'ERR_P2P_SIGNAL_FAILED'));
        }
      });
    });
  }

  // 房主專屬：處理觀眾主動優雅退房，立即移除連線並校準全房人數
  private handleGuestGracefulLeave(requestId: string, conn: DataConnection) {
    console.log(`[Syncine P2P Host] 成員 ${sanitizeLog(requestId)} 主動離開房間，即時移除並更新人數`);
    this.pendingRequests.delete(requestId);
    this.pendingReceivedAt.delete(requestId);
    this.activeConnections.delete(requestId);
    this.approvedRequestIds.delete(requestId);
    this.dataListenerBoundIds.delete(requestId);
    try {
      conn.close();
    } catch {}
    const activeCount = this.getConnectedPeerCount();
    this.activeConnections.forEach((otherConn) => {
      if (otherConn.open) {
        try {
          otherConn.send({ type: 'MEMBER_COUNT_UPDATE', count: activeCount });
        } catch {}
      }
    });
    this.notifyJoinRequestsChanged();
    this.updateStatus(this.status);
  }

  // 房主專屬：安全發送核准信號 (保證在通道 open 狀態下送達)
  private sendApprovalSignal(conn: DataConnection, requestId: string) {
    if (!conn.open) {
      console.warn(`[Syncine P2P Host] conn 尚未 open，暫緩發送核准信號: ${requestId}`);
      return;
    }
    try {
      conn.send({
        type: 'JOIN_APPROVED',
        hostCurrentUrl: this.hostCurrentUrl,
        allowGuestControl: this.allowGuestControl,
        memberCount: this.getConnectedPeerCount()
      });
      console.log(`[Syncine P2P Host] 🎉 成功送達 JOIN_APPROVED 給成員: ${requestId}`);
    } catch (e) {
      console.error('[Syncine P2P Host] 發送 JOIN_APPROVED 失敗:', e);
    }
  }

  // ----------------------------------------------------
  // 2. 房主審核處理 (批准 / 拒絕)
  // ----------------------------------------------------
  public approveJoinRequest(requestId: string, hostCurrentUrl?: string) {
    if (hostCurrentUrl) {
      this.hostCurrentUrl = hostCurrentUrl;
    }
    this.approvedRequestIds.add(requestId);

    const conn = this.pendingRequests.get(requestId) || this.activeConnections.get(requestId);
    if (!conn) {
      console.warn(`[Syncine P2P Host] 找不到對應的審核申請: ${requestId}`);
      return;
    }

    this.pendingRequests.delete(requestId);
    this.pendingReceivedAt.delete(requestId);
    this.activeConnections.set(requestId, conn);

    // 綁定已批准連線的同步事件 (確保每個成員僅綁定一次，避免重複轉發)
    if (!this.dataListenerBoundIds.has(requestId)) {
      this.dataListenerBoundIds.add(requestId);
      conn.on('data', (data: any) => {
        try {
          if (data?.type === 'GUEST_POLL_APPROVAL') {
            this.sendApprovalSignal(conn, requestId);
            return;
          }

          // 0. 觀眾頁面就緒後請求初始時間軸狀態：單向轉交房主 Background，不轉廣播給其他觀眾
          if (data?.type === 'REQUEST_INIT_SYNC') {
            const now = Date.now();
            const lastReq = (conn as any).__lastInitSyncAt || 0;
            if (now - lastReq > 1000) {
              (conn as any).__lastInitSyncAt = now;
              chrome.runtime.sendMessage({
                type: 'OFFSCREEN_DATA_RECEIVED',
                payload: { type: 'REQUEST_INIT_SYNC', requesterPeerId: requestId }
              } as ExtensionMessage).catch(() => {});
            }
            return;
          }

          // 1. 嚴格阻絕特權指令：觀眾端嚴禁發起 REDIRECT_ROOM、TOGGLE_PERMISSION 或偽造 ROOM_CLOSED
          if (data?.type === 'REDIRECT_ROOM' || data?.type === 'TOGGLE_PERMISSION' || data?.type === 'ROOM_CLOSED') {
            console.warn(`[P2P Security Drop] 阻絕來自成員 ${sanitizeLog(requestId)} 的特權指令:`, sanitizeLog(data?.type));
            return;
          }

          if (data?.type === 'GUEST_LEFT') {
            this.handleGuestGracefulLeave(requestId, conn);
            return;
          }

          // 2. 播放動作權限與 Schema 檢查：若房主未開放觀眾控制或 Payload 違規（含 Guest 偽造 HEARTBEAT），直接丟棄
          if (data?.action) {
            if (!this.allowGuestControl) {
              console.warn(`[P2P Security Drop] 房主已關閉觀眾控制，丟棄來自 ${sanitizeLog(requestId)} 的 ${sanitizeLog(data.action)} 操作`);
              return;
            }
            const cleanData = validateSyncData(data, false);
            if (!cleanData) {
              console.warn(`[P2P Security Drop] 丟棄來自 ${sanitizeLog(requestId)} 的無效或越權 SYNC_STATE 封包`);
              return;
            }
            // 規格 4.2.3：透過共用權威定序引擎遞增 roomStateSeq 並標記 seq
            const seqResult = applySyncSequence({
              state: this.getSequenceState(),
              senderId: requestId,
              action: cleanData.action,
              incomingSeq: cleanData.seq,
              isUnicastInit: false
            });
            if (!seqResult.forward) {
              return;
            }
            this.commitSequenceState(seqResult.nextState);
            cleanData.seq = seqResult.seq;

            chrome.runtime.sendMessage({
              type: 'OFFSCREEN_DATA_RECEIVED',
              payload: cleanData
            } as ExtensionMessage).catch(() => {});
            this.broadcastExcept(requestId, cleanData);

            // 回傳權威序號 ACK 給發起方觀眾，防止觀眾被飛行中的舊心跳拉回或併發衝突未收斂
            if (seqResult.shouldAck && conn.open) {
              try {
                conn.send({
                  type: 'SYNC_SEQ_ACK',
                  seq: seqResult.seq,
                  action: cleanData.action,
                  currentTime: cleanData.currentTime,
                  paused: cleanData.paused
                });
              } catch {}
            }
            return;
          }
        } catch {}
      });
    }

    // 單次確定送達：已 open 立即發送，否則註冊 once('open') (由觀眾端 GUEST_POLL_APPROVAL 輪詢補位)
    if (conn.open) {
      this.sendApprovalSignal(conn, requestId);
    } else {
      conn.once('open', () => {
        this.sendApprovalSignal(conn, requestId);
      });
    }

    console.log(`[Syncine P2P Host] ✅ 已核准成員 ${sanitizeLog(requestId)} 入房！(目前人數: ${this.getConnectedPeerCount()} 人)`);
    this.notifyJoinRequestsChanged();
    this.updateStatus('CONNECTED');
  }

  public rejectJoinRequest(requestId: string) {
    const conn = this.pendingRequests.get(requestId);
    if (!conn) return;

    this.pendingRequests.delete(requestId);
    this.pendingReceivedAt.delete(requestId);
    this.approvedRequestIds.delete(requestId);
    try {
      conn.send({ type: 'JOIN_REJECTED' });
      setTimeout(() => conn.close(), 300);
    } catch {}

    console.log(`[Syncine P2P Host] ❌ 已拒絕成員 ${requestId} 的入房申請`);
    this.notifyJoinRequestsChanged();
  }

  // ----------------------------------------------------
  // 3. 觀眾加入房間 (只需同一組 6 碼代碼，送出申請等審核，支援 2 次退避重試)
  // ----------------------------------------------------
  public joinRoom(roomId: string, userId: string, retryCount: number = 0): Promise<{ roomId: string }> {
    return new Promise((resolve, reject) => {
      if (retryCount === 0) {
        this.logger.reset();
      }
      this.close(false);
      this.isLeavingGracefully = false;
      this.userId = userId;
      this.role = 'GUEST';
      this.lastRole = 'GUEST';
      this.roomId = roomId.toUpperCase();
      this.lastRoomId = this.roomId;
      this.retryCount = retryCount;
      this.updateStatus('CONNECTING');
      this.logger.record('INIT', '發起入房', 'INFO', { roomId: this.roomId, retryCount });

      const MAX_RETRIES = 2;
      const handleRetry = (reason: string, error: Error) => {
        void (async () => {
          await this.captureActiveStatsBeforeSnapshot();
          this.logger.record('RETRY', `重試 (${reason})`, 'WARN', { retryCount: retryCount + 1, error: error.message });
          if (retryCount < MAX_RETRIES) {
            const delayMs = retryCount === 0 ? 1500 : 3000;
            console.warn(`[Syncine P2P Guest] 握手/ICE 未就緒 (${reason})，正在啟動第 ${retryCount + 1}/${MAX_RETRIES} 次自動重試 (退避 ${delayMs}ms)...`);
            // 重試期間靜默釋放舊 Peer，嚴禁發出 OFFSCREEN_P2P_STATUS(DISCONNECTED) 以免 Background 誤殺 Offscreen Document 中斷重試
            this.close(false);
            setTimeout(() => {
              this.joinRoom(roomId, userId, retryCount + 1)
                .then(resolve)
                .catch(reject);
            }, delayMs);
          } else {
            console.error(`[Syncine P2P Guest] 重試已達上限 (${MAX_RETRIES} 次)，P2P 穿透失敗，建議改用官方伺服器中繼模式`);
            this.logger.record('ERROR', '重試達上限，穿透失敗', 'ERROR');
            this.close(false);
            reject(error);
          }
        })();
      };

      const peer = new Peer(PEER_CONFIG);
      this.peer = peer;
      let isSettled = false;
      let connectTimeoutTimer: ReturnType<typeof setTimeout> | null = null;

      peer.on('open', (id) => {
        const targetHostPeerId = `syncine-${this.roomId}`;
        console.log(`[Syncine P2P Guest] 正在向房主 ${targetHostPeerId} 送出入房申請 (嘗試: ${retryCount + 1})...`);
        this.logger.record('SIGNALING', '信令就緒，發起握手', 'INFO', { peerId: id, roomId: this.roomId });

        connectTimeoutTimer = setTimeout(() => {
          if (!isSettled) {
            isSettled = true;
            console.warn('[Syncine P2P Guest] WebRTC DataChannel 握手連線逾時 (10s)');
            handleRetry('握手逾時', new Error('ERR_P2P_TIMEOUT'));
          }
        }, 10000);

        const shortId = this.userId.slice(-4);
        const conn = peer.connect(targetHostPeerId, {
          reliable: true,
          metadata: {
            userId: this.userId,
            guestShortId: shortId,
            guestName: shortId,
            timestamp: Date.now()
          }
        });
        this.guestConnection = conn;
        this.attachIceLogger(conn);

        conn.on('open', () => {
          if (isSettled) return;
          isSettled = true;
          if (connectTimeoutTimer) {
            clearTimeout(connectTimeoutTimer);
            connectTimeoutTimer = null;
          }
          console.log('[Syncine P2P Guest] 通道已打通，等待房主確認核准中...');
          this.logger.record('DATA_CHANNEL', '通道打通，待審核', 'INFO');
          // 主動告知房主通道已就緒並查詢核准狀態
          try {
            conn.send({ type: 'GUEST_POLL_APPROVAL' });
          } catch (e) {}

          // 定時輪詢查詢核准狀態，直到收到 JOIN_APPROVED (30 秒審核超時)
          if (this.guestPollTimer) clearInterval(this.guestPollTimer);
          let pollSeconds = 0;
          this.guestPollTimer = setInterval(() => {
            pollSeconds++;
            if (this.status === 'CONNECTED') {
              if (this.guestPollTimer) clearInterval(this.guestPollTimer);
              return;
            }

            if (pollSeconds > P2P_APPROVAL_TIMEOUT_SEC) {
              if (this.guestPollTimer) clearInterval(this.guestPollTimer);
              console.warn(`[Syncine P2P Guest] 等待房主審核逾時 (${P2P_APPROVAL_TIMEOUT_SEC}s)`);
              this.logger.record('ERROR', `審核逾時 (${P2P_APPROVAL_TIMEOUT_SEC}s)`, 'ERROR', {
                code: 'ERR_P2P_APPROVAL_TIMEOUT'
              });
              void (async () => {
                await this.captureActiveStatsBeforeSnapshot();
                const diagnosticSnapshot = this.getDiagnosticData('ERR_P2P_APPROVAL_TIMEOUT');
                this.close(false);
                this.updateStatus('DISCONNECTED', diagnosticSnapshot);
                this.notifyJoinRequestsChanged();
                if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                  chrome.runtime.sendMessage({
                    type: 'CS_ROOM_STATE_CHANGED',
                    payload: null
                  } as ExtensionMessage).catch(() => {});
                  chrome.runtime.sendMessage({
                    type: 'CS_CONNECTION_STATUS_CHANGED',
                    payload: {
                      error: 'ERR_P2P_APPROVAL_TIMEOUT',
                      code: 'ERR_P2P_APPROVAL_TIMEOUT',
                      diagnostic: diagnosticSnapshot
                    }
                  } as ExtensionMessage).catch(() => {});
                }
              })();
              return;
            }

            if (conn.open) {
              try {
                conn.send({ type: 'GUEST_POLL_APPROVAL' });
              } catch (e) {}
            }
          }, 1000);

          resolve({ roomId: this.roomId });
        });

        conn.on('data', (data: any) => {
          if (data?.type === 'JOIN_APPROVED') {
            console.log('[Syncine P2P Guest] 🎉 收到房主 JOIN_APPROVED 核准通知！立即解鎖開播');
            this.logger.record('CONNECTED', '核准通過，直連就緒', 'INFO');
            if (typeof data.memberCount === 'number' && data.memberCount >= 2) {
              this.guestKnownMemberCount = data.memberCount;
            }
            if (this.guestPollTimer) clearInterval(this.guestPollTimer);
            this.updateStatus('CONNECTED');

            // 關鍵：直接通知 Background 更新房間狀態與初始觀眾控制權限，並自動導航至房主當前影片，解鎖轉圈狀態
            chrome.runtime.sendMessage({
              type: 'BG_P2P_GUEST_APPROVED',
              payload: {
                roomId: this.roomId,
                hostCurrentUrl: data.hostCurrentUrl,
                allowGuestControl: Boolean(data.allowGuestControl),
                memberCount: data.memberCount || 2
              }
            } as ExtensionMessage).catch(() => {});
          } else if (data?.type === 'ROOM_CLOSED') {
            console.log('[Syncine P2P Guest] 收到房主手動關閉房間通知 (ROOM_CLOSED)，自動平順退房');
            this.logger.record('DISCONNECTED', '房主手動關閉房間', 'INFO');
            if (this.guestPollTimer) clearInterval(this.guestPollTimer);
            this.close(false);
            chrome.runtime.sendMessage({
              type: 'CS_ROOM_STATE_CHANGED',
              payload: null
            } as ExtensionMessage).catch(() => {});
            chrome.runtime.sendMessage({
              type: 'CS_CONNECTION_STATUS_CHANGED',
              payload: { error: 'ERR_ROOM_CLOSED', code: 'ERR_ROOM_CLOSED' }
            } as ExtensionMessage).catch(() => {});
          } else if (data?.type === 'JOIN_REJECTED') {
            console.warn('[Syncine P2P Guest] 房主已婉拒您的加入申請');
            this.logger.record('AUDIT', '房主拒絕申請', 'WARN');
            if (this.guestPollTimer) clearInterval(this.guestPollTimer);
            this.close();
            chrome.runtime.sendMessage({
              type: 'CS_ROOM_STATE_CHANGED',
              payload: null
            } as ExtensionMessage).catch(() => {});
            chrome.runtime.sendMessage({
              type: 'CS_CONNECTION_STATUS_CHANGED',
              payload: { error: 'ERR_AUDIT_REJECTED', code: 'ERR_AUDIT_REJECTED' }
            } as ExtensionMessage).catch(() => {});
          } else if (data?.type === 'MEMBER_COUNT_UPDATE') {
            if (typeof data.count === 'number' && data.count >= 1) {
              this.guestKnownMemberCount = data.count;
            }
            console.log(`[Syncine P2P Guest] 收到 30 秒人數校準更新: ${data.count} 人`);
            chrome.runtime.sendMessage({
              type: 'OFFSCREEN_P2P_STATUS',
              payload: {
                status: this.status,
                peerCount: data.count
              }
            } as ExtensionMessage).catch(() => {});
          } else if (data?.action) {
            const cleanData = validateSyncData(data, true);
            if (!cleanData) return;
            chrome.runtime.sendMessage({
              type: 'OFFSCREEN_DATA_RECEIVED',
              payload: cleanData
            } as ExtensionMessage).catch(() => {});
          } else if (data?.type === 'SYNC_SEQ_ACK' && typeof data.seq === 'number') {
            chrome.runtime.sendMessage({
              type: 'OFFSCREEN_DATA_RECEIVED',
              payload: {
                type: 'SYNC_SEQ_ACK',
                seq: data.seq,
                action: data.action,
                currentTime: data.currentTime,
                paused: data.paused
              }
            } as ExtensionMessage).catch(() => {});
          } else if (data?.type === 'REDIRECT_ROOM' || data?.type === 'TOGGLE_PERMISSION') {
            chrome.runtime.sendMessage({
              type: 'OFFSCREEN_DATA_RECEIVED',
              payload: data
            } as ExtensionMessage).catch(() => {});
          }
        });

        conn.on('close', () => {
          console.log('[Syncine P2P Guest] 與房主的連線已斷開');
          if (this.guestPollTimer) clearInterval(this.guestPollTimer);
          if (this.guestConnection === conn) {
            this.handleUnexpectedDisconnect('ERR_P2P_CONNECTION_LOST', '與房主的 P2P 連線已中斷');
          } else {
            this.updateStatus('DISCONNECTED');
          }
        });

        conn.on('error', (err) => {
          console.error('[Syncine P2P Guest] 與房主連線異常:', err);
          this.logger.record('ERROR', 'DataChannel 異常', 'ERROR', { error: err.message });
          if (!isSettled) {
            isSettled = true;
            if (connectTimeoutTimer) {
              clearTimeout(connectTimeoutTimer);
              connectTimeoutTimer = null;
            }
            handleRetry('連線異常', new Error('ERR_P2P_SIGNAL_FAILED'));
          }
        });
      });

      peer.on('error', (err) => {
        console.error('[Syncine P2P Guest] 信令連線失敗:', err);
        this.logger.record('ERROR', `信令錯誤 (${err.type || 'unknown'})`, 'ERROR', { type: err.type, error: err.message });
        // 守衛：已建立連線並完成握手 (isSettled) 後，絕不誤殺活躍 DataChannel 或啟動幽靈重試
        if (isSettled) {
          if (this.guestConnection && this.guestConnection.open) {
            console.warn('[Syncine P2P Guest] 已連線狀態下信令伺服器波動，保留活躍 DataChannel');
            return;
          }
          if (this.peer === peer) {
            this.handleUnexpectedDisconnect('ERR_P2P_CONNECTION_LOST', `觀眾 P2P 連線異常 (${err.type || 'unknown'})`);
          }
          return;
        }
        isSettled = true;
        if (connectTimeoutTimer) {
          clearTimeout(connectTimeoutTimer);
          connectTimeoutTimer = null;
        }
        if (err.type === 'peer-unavailable') {
          this.close(false);
          reject(new Error('ERR_ROOM_NOT_FOUND'));
        } else {
          handleRetry(err.type || '信令錯誤', new Error(err.message || 'ERR_P2P_SIGNAL_FAILED'));
        }
      });
    });
  }

  // ----------------------------------------------------
  // 4. 資料廣播與轉發 (含房主權威單調定序與過期心跳靜默攔截，規格 4.2.3)
  // ----------------------------------------------------
  public sendData(data: any, targetPeerId?: string) {
    if (this.role === 'HOST') {
      let outbound = data;
      let shouldNotifyHostAck = false;

      // 房主換片廣播時同步更新 hostCurrentUrl，確保後續核准入房之觀眾收到最新影片網址
      if (data?.type === 'REDIRECT_ROOM' && typeof data.targetUrl === 'string' && data.targetUrl) {
        this.hostCurrentUrl = data.targetUrl;
      }

      if (data?.action) {
        const isUnicastInit = Boolean(targetPeerId);
        const seqResult = applySyncSequence({
          state: this.getSequenceState(),
          senderId: 'HOST',
          action: data.action,
          incomingSeq: data.seq,
          isUnicastInit
        });
        if (!seqResult.forward) {
          console.log(
            `[Syncine Offscreen Host] 丟棄過期心跳 (seq=${data.seq ?? 'legacy'} < roomStateSeq=${this.roomStateSeq})`
          );
          return;
        }
        this.commitSequenceState(seqResult.nextState);
        outbound = { ...data, seq: seqResult.seq };
        shouldNotifyHostAck = seqResult.shouldAck;

        if (isUnicastInit && targetPeerId) {
          const targetConn = this.activeConnections.get(targetPeerId);
          if (targetConn && targetConn.open) {
            targetConn.send(outbound);
          }
          return;
        }
      }

      let sentCount = 0;
      this.activeConnections.forEach((conn) => {
        if (conn.open) {
          conn.send(outbound);
          sentCount++;
        }
      });

      if (shouldNotifyHostAck && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_DATA_RECEIVED',
            payload: {
              type: 'SYNC_SEQ_ACK',
              seq: this.roomStateSeq,
              action: outbound.action,
              currentTime: outbound.currentTime,
              paused: outbound.paused
            }
          } as ExtensionMessage)
          .catch(() => {});
      }

      console.log(`[Syncine Offscreen Host] sendData (${outbound?.action || outbound?.type}, seq=${outbound?.seq ?? '-'}): 已發送至 ${sentCount} 個 Peer (連線池總數: ${this.activeConnections.size})`);
    } else if (this.role === 'GUEST') {
      if (this.guestConnection && this.guestConnection.open) {
        this.guestConnection.send(data);
        console.log(`[Syncine Offscreen Guest] sendData (${data?.action || data?.type}): 已發送至 Host`);
      } else {
        console.warn(`[Syncine Offscreen Guest] sendData 失敗: 與 Host 連線未開啟 (open=${this.guestConnection?.open})`);
      }
    }
  }

  private broadcastExcept(exceptPeerId: string, data: any) {
    this.activeConnections.forEach((conn, peerId) => {
      if (peerId !== exceptPeerId && conn.open) {
        conn.send(data);
      }
    });
  }

  private handleUnexpectedDisconnect(errorCode: string = 'ERR_P2P_CONNECTION_LOST', reason: string = 'P2P 連線中斷') {
    if (this.isLeavingGracefully) return;
    this.logger.record('DISCONNECTED', reason, 'WARN', { errorCode });
    void (async () => {
      await this.captureActiveStatsBeforeSnapshot();
      const diagnosticSnapshot = this.getDiagnosticData(errorCode);
      this.close(false);
      this.updateStatus('DISCONNECTED', diagnosticSnapshot);
      this.notifyJoinRequestsChanged();
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime
          .sendMessage({
            type: 'CS_ROOM_STATE_CHANGED',
            payload: null
          } as ExtensionMessage)
          .catch(() => {});
        chrome.runtime
          .sendMessage({
            type: 'CS_CONNECTION_STATUS_CHANGED',
            payload: { error: errorCode, code: errorCode, diagnostic: diagnosticSnapshot }
          } as ExtensionMessage)
          .catch(() => {});
      }
    })();
  }

  // ----------------------------------------------------
  // 5. 關閉與釋放資源 (支援優雅退房廣播與防自我誤報)
  // ----------------------------------------------------
  public async leaveRoomGracefully(): Promise<void> {
    this.isLeavingGracefully = true;
    let notifiedPeer = false;

    if (this.role === 'HOST') {
      const closeSignal = { type: 'ROOM_CLOSED', reason: 'HOST_LEFT' };
      this.activeConnections.forEach((conn) => {
        if (conn.open) {
          try {
            conn.send(closeSignal);
            notifiedPeer = true;
          } catch {}
        }
      });
      this.pendingRequests.forEach((conn) => {
        if (conn.open) {
          try {
            conn.send(closeSignal);
            notifiedPeer = true;
          } catch {}
        }
      });
      if (notifiedPeer) {
        this.logger.record('DISCONNECTED', '房主主動退房並通知所有觀眾', 'INFO');
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
    } else if (this.role === 'GUEST') {
      if (this.guestConnection && this.guestConnection.open) {
        try {
          this.guestConnection.send({ type: 'GUEST_LEFT' });
          notifiedPeer = true;
        } catch {}
      }
      if (notifiedPeer) {
        this.logger.record('DISCONNECTED', '觀眾主動退房並通知房主', 'INFO');
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
    }

    this.close(false);
  }

  public close(emitStatus: boolean = true) {
    this.clearHostReconnectTimer();
    if (this.guestPollTimer) {
      clearInterval(this.guestPollTimer);
      this.guestPollTimer = undefined;
    }

    const activeConns = Array.from(this.activeConnections.values());
    this.activeConnections.clear();
    this.approvedRequestIds.clear();
    this.dataListenerBoundIds.clear();
    activeConns.forEach((conn) => {
      try {
        conn.close();
      } catch (e) {}
    });

    const pendingConns = Array.from(this.pendingRequests.values());
    this.pendingRequests.clear();
    this.pendingReceivedAt.clear();
    pendingConns.forEach((conn) => {
      try {
        conn.close();
      } catch {}
    });

    // 先解除參照再呼叫 close()/destroy()，杜絕主動關閉觸發自身 conn.on('close') / peer.on('close') 誤報異常斷線
    const guestConn = this.guestConnection;
    this.guestConnection = null;
    if (guestConn) {
      try {
        guestConn.close();
      } catch (e) {}
    }

    const peerToDestroy = this.peer;
    this.peer = null;
    if (peerToDestroy) {
      try {
        peerToDestroy.destroy();
      } catch (e) {}
    }

    this.role = null;
    this.roomId = '';
    this.hostCurrentUrl = undefined;
    this.allowGuestControl = false;
    this.roomStateSeq = 0;
    this.lastActiveActionAt = undefined;
    this.lastActiveActionSenderId = undefined;
    this.hostReconnectAttempts = 0;
    this.guestKnownMemberCount = 2;
    this.trackedPeerConnections.clear();
    this.status = 'DISCONNECTED';
    if (emitStatus) {
      this.updateStatus('DISCONNECTED');
      this.notifyJoinRequestsChanged();
    }
  }
}

const isRuntimeContext = typeof chrome !== 'undefined' && Boolean(chrome?.runtime?.onMessage);
const manager = isRuntimeContext ? new PeerJSWebRTCManager(true) : null;

// 監聽來自 Background / Popup 的訊息
if (isRuntimeContext && manager) {
  chrome.runtime.onMessage.addListener((request: ExtensionMessage, _sender, sendResponse) => {
    const { type, payload } = request;

    switch (type) {
      case 'OFFSCREEN_PEER_CREATE_ROOM':
        manager
          .createRoom(payload.userId, 0, Boolean(payload?.allowGuestControl), payload?.currentUrl)
          .then((res) => sendResponse({ success: true, ...res }))
          .catch((err) =>
            sendResponse({
              success: false,
              error: err.message,
              diagnostic: manager.getDiagnosticData(err?.message || 'ERR_P2P_SIGNAL_FAILED')
            })
          );
        return true;

      case 'OFFSCREEN_PEER_JOIN_ROOM':
        manager
          .joinRoom(payload.roomId, payload.userId)
          .then((res) => sendResponse({ success: true, ...res }))
          .catch((err) =>
            sendResponse({
              success: false,
              error: err.message,
              diagnostic: manager.getDiagnosticData(err?.message || 'ERR_P2P_SIGNAL_FAILED')
            })
          );
        return true;

      case 'OFFSCREEN_APPROVE_JOIN_REQUEST':
        manager.approveJoinRequest(payload.requestId, payload.hostCurrentUrl);
        sendResponse({ success: true });
        return false;

      case 'OFFSCREEN_REJECT_JOIN_REQUEST':
        manager.rejectJoinRequest(payload.requestId);
        sendResponse({ success: true });
        return false;

      case 'OFFSCREEN_SEND_DATA':
        manager.sendData(payload, (request as any).targetPeerId);
        sendResponse({ success: true });
        return false;

      case 'OFFSCREEN_UPDATE_PERMISSION':
        manager.updatePermission(Boolean(payload?.allowGuestControl));
        sendResponse({ success: true });
        return false;

      case 'OFFSCREEN_CLOSE_P2P':
        void (async () => {
          await manager.captureActiveStatsBeforeSnapshot();
          const diagnostic = manager.getDiagnosticData();
          if (payload?.graceful) {
            await manager.leaveRoomGracefully().catch(() => {});
          } else {
            manager.close(false);
          }
          sendResponse({ success: true, diagnostic });
        })();
        return true;

      case 'OFFSCREEN_GET_DIAGNOSTIC':
        void (async () => {
          await manager.captureActiveStatsBeforeSnapshot();
          sendResponse({ success: true, data: manager.getDiagnosticData(payload?.errorCode) });
        })();
        return true;

      default:
        // 非 Offscreen 專屬訊息一律回傳 false，避免 MV3 掛起未回應通道導致 Content Script 拋出 Promise 錯誤
        return false;
    }
  });
}
