import { ExtensionMessage, RoomStateInfo, SyncData } from '../../types/protocol';
import { sanitizeLog } from '../../utils/sanitize';
import { cacheP2PDiagnosticSnapshot, clearCachedP2PDiagnosticSnapshot } from './diagnostics';
import { closeOffscreenDocument, hasOffscreenDocument, sendOffscreenMessage } from './offscreenManager';
import { isSessionStale } from './session';
import {
  IRoomTransport,
  TransportCapabilities,
  TransportCreateRoomParams,
  TransportCreateRoomResult,
  TransportEventCallbacks,
  TransportHealthResult,
  TransportJoinRoomParams,
  TransportJoinRoomResult
} from './roomTransport';

/**
 * WebRTC P2P 傳輸層實作 (封裝 MV3 Offscreen Document 與 PeerJS 通道)
 */
export class P2PTransport implements IRoomTransport {
  public readonly kind = 'P2P' as const;
  public readonly capabilities: TransportCapabilities = {
    requiresJoinApproval: true,
    supportsReconnection: false,
    supportsHostTransfer: false
  };

  private callbacks: TransportEventCallbacks | null = null;

  public bindEvents(callbacks: TransportEventCallbacks): void {
    this.callbacks = callbacks;
  }

  public async createRoom(params: TransportCreateRoomParams): Promise<TransportCreateRoomResult> {
    clearCachedP2PDiagnosticSnapshot();
    try {
      const res = await sendOffscreenMessage({
        type: 'OFFSCREEN_PEER_CREATE_ROOM',
        payload: {
          userId: params.userId,
          allowGuestControl: params.allowGuestControl,
          currentUrl: params.currentUrl
        }
      } as ExtensionMessage);

      if (res?.success && res.roomId) {
        sendOffscreenMessage({
          type: 'OFFSCREEN_UPDATE_PERMISSION',
          payload: { allowGuestControl: params.allowGuestControl }
        } as ExtensionMessage).catch(() => {});
        return {
          success: true,
          roomId: res.roomId,
          allowGuestControl: params.allowGuestControl,
          mode: 'P2P',
          p2pStatus: 'CONNECTED'
        };
      }
      if (res?.diagnostic) {
        cacheP2PDiagnosticSnapshot(res.diagnostic);
      }
      const errCode = res?.error || 'ERR_P2P_SIGNAL_FAILED';
      return { success: false, error: errCode, code: errCode };
    } catch (err: any) {
      const errCode = err?.message || 'ERR_P2P_SIGNAL_FAILED';
      return { success: false, error: errCode, code: 'ERR_P2P_SIGNAL_FAILED' };
    }
  }

  public async joinRoom(params: TransportJoinRoomParams): Promise<TransportJoinRoomResult> {
    clearCachedP2PDiagnosticSnapshot();
    try {
      const res = await sendOffscreenMessage({
        type: 'OFFSCREEN_PEER_JOIN_ROOM',
        payload: { roomId: params.roomId, userId: params.userId }
      } as ExtensionMessage);

      if (res?.success && res.roomId) {
        return {
          success: true,
          roomId: res.roomId,
          isHost: false,
          allowGuestControl: false,
          mode: 'P2P',
          p2pStatus: 'CONNECTING',
          guestAwaitingApproval: true
        };
      }
      if (res?.diagnostic) {
        cacheP2PDiagnosticSnapshot(res.diagnostic);
      }
      const errCode = res?.error || 'ERR_P2P_SIGNAL_FAILED';
      return { success: false, error: errCode, code: errCode };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'ERR_P2P_SIGNAL_FAILED',
        code: 'ERR_P2P_SIGNAL_FAILED'
      };
    }
  }

  public sendSyncState(_roomId: string, syncData: SyncData, targetGuestSocketId?: string): void {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_SEND_DATA',
        payload: syncData,
        targetPeerId: targetGuestSocketId
      } as ExtensionMessage)
      .catch(() => {});
  }

  public sendRedirectRoom(_roomId: string, targetUrl: string, _allowUniversal: boolean): void {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_SEND_DATA',
        payload: {
          type: 'REDIRECT_ROOM',
          targetUrl
        }
      } as ExtensionMessage)
      .catch(() => {});
  }

  public sendTogglePermission(_roomId: string, allowGuestControl: boolean, isConnected: boolean): void {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_UPDATE_PERMISSION',
        payload: { allowGuestControl }
      } as ExtensionMessage)
      .catch(() => {});

    if (isConnected) {
      chrome.runtime
        .sendMessage({
          type: 'OFFSCREEN_SEND_DATA',
          payload: {
            type: 'TOGGLE_PERMISSION',
            allowGuestControl
          }
        } as ExtensionMessage)
        .catch(() => {});
    }
  }

  public sendRequestInitSync(_roomId: string): void {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_SEND_DATA',
        payload: { type: 'REQUEST_INIT_SYNC' }
      } as ExtensionMessage)
      .catch(() => {});
  }

  public async approveJoinRequest(requestId: string, hostCurrentUrl?: string): Promise<void> {
    await sendOffscreenMessage({
      type: 'OFFSCREEN_APPROVE_JOIN_REQUEST',
      payload: {
        requestId,
        hostCurrentUrl
      }
    } as ExtensionMessage);
  }

  public async rejectJoinRequest(requestId: string): Promise<void> {
    await sendOffscreenMessage({
      type: 'OFFSCREEN_REJECT_JOIN_REQUEST',
      payload: { requestId }
    } as ExtensionMessage);
  }

  public async disconnect(graceful: boolean): Promise<void> {
    const offscreenAlive = await hasOffscreenDocument();
    if (offscreenAlive && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      // 關閉前先向 Offscreen 回收最新診斷快照（若為優雅退房同時沖刷 ROOM_CLOSED / GUEST_LEFT）
      const closeOrSnapshotPromise = graceful
        ? chrome.runtime
            .sendMessage({
              type: 'OFFSCREEN_CLOSE_P2P',
              payload: { graceful: true }
            } as ExtensionMessage)
            .then((res: any) => {
              if (res?.diagnostic) {
                cacheP2PDiagnosticSnapshot(res.diagnostic);
              }
            })
            .catch(() => {})
        : chrome.runtime
            .sendMessage({
              type: 'OFFSCREEN_GET_DIAGNOSTIC',
              payload: {}
            } as ExtensionMessage)
            .then((res: any) => {
              if (res?.data) {
                cacheP2PDiagnosticSnapshot(res.data);
              }
            })
            .catch(() => {});
      const timeoutPromise = new Promise<void>((resolve) => setTimeout(resolve, graceful ? 450 : 350));
      await Promise.race([closeOrSnapshotPromise, timeoutPromise]);
    }
    await closeOffscreenDocument().catch(() => {});
  }

  public async checkHealth(room: RoomStateInfo, now: number = Date.now()): Promise<TransportHealthResult> {
    const canCheckOffscreen =
      typeof chrome !== 'undefined' &&
      (typeof (chrome.runtime as any)?.getContexts === 'function' ||
        Boolean((chrome as any)?.offscreen?.hasDocument));
    const offscreenAlive = canCheckOffscreen ? await hasOffscreenDocument() : true;
    const isDead =
      !offscreenAlive ||
      room.p2pStatus === 'DISCONNECTED' ||
      room.connectionStatus === 'DISCONNECTED' ||
      isSessionStale(room, now);
    if (isDead) {
      return { healthy: false, shouldTeardown: true };
    }
    return { healthy: true };
  }

  /**
   * 轉譯來自 Offscreen Document 的所有入站訊息為標準化 TransportEventCallbacks
   */
  public handleOffscreenMessage(type: ExtensionMessage['type'], payload: any): void {
    if (!this.callbacks) return;

    if (type === 'OFFSCREEN_DATA_RECEIVED') {
      if (!payload || typeof payload !== 'object') return;
      if (payload.action) {
        this.callbacks.onSyncState(payload);
      } else if (payload.type === 'REDIRECT_ROOM' && typeof payload.targetUrl === 'string') {
        this.callbacks.onRedirectRoom(payload.targetUrl);
      } else if (payload.type === 'TOGGLE_PERMISSION') {
        this.callbacks.onPermissionUpdated(Boolean(payload.allowGuestControl));
      } else if (payload.type === 'SYNC_SEQ_ACK' && typeof payload.seq === 'number') {
        this.callbacks.onSyncSeqAck(payload);
      } else if (payload.type === 'REQUEST_INIT_SYNC') {
        this.callbacks.onRequestCurrentState({
          targetGuestSocketId: payload.requesterPeerId,
          isReconnecting: false
        });
      } else {
        console.warn('[P2PTransport] 忽略未識別之 DataChannel 訊息類型:', sanitizeLog(payload.type));
      }
      return;
    }

    if (type === 'OFFSCREEN_P2P_STATUS') {
      if (payload?.diagnostic) {
        cacheP2PDiagnosticSnapshot(payload.diagnostic);
      }
      if (payload?.status === 'DISCONNECTED') {
        this.callbacks.onTerminalDisconnect('ERR_P2P_CONNECTION_LOST', false);
        return;
      }
      if (typeof payload?.peerCount === 'number' || payload?.status) {
        this.callbacks.onMemberCountUpdated(payload?.peerCount, payload?.status);
      }
      return;
    }

    if (type === 'CS_JOIN_REQUESTS_UPDATED') {
      this.callbacks.onJoinRequestsUpdated?.(payload?.pendingRequests || []);
      return;
    }

    if (type === 'BG_P2P_GUEST_APPROVED') {
      this.callbacks.onGuestApproved?.({
        roomId: payload?.roomId,
        hostCurrentUrl: payload?.hostCurrentUrl,
        allowGuestControl: payload?.allowGuestControl,
        memberCount: payload?.memberCount
      });
    }
  }
}
