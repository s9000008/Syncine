import {
  ConnectionMode,
  ConnectionStatus,
  JoinRequest,
  P2PStatus,
  RoomStateInfo,
  SyncData,
  SyncSeqAckMsg,
  getCanonicalVideoUrl,
  getVideoIdentifier,
  isNonVideoBrowsePage,
  validateSyncData
} from '../../types/protocol';
import { DEFAULT_SERVER_URL } from '../../config';
import { formatShareCode, parseConnectionCode } from '../../utils/connectionParser';
import { sanitizeLog } from '../../utils/sanitize';
import { recordDiagnosticEvent } from './diagnostics';
import { clearBadgeAndResetSession, syncKeepAliveAlarm } from './keepAlive';
import { clearPlaylistIntent } from './playlistIntent';
import {
  broadcastRoomState,
  broadcastToVideoTabs,
  isUrlAllowed,
  syncJoinRequestBadge,
  verifyAndRedirect
} from './redirector';
import {
  getCandidatesUnlocked,
  getRoomState,
  getUserId,
  isSessionStale,
  persistRoomSession,
  setRoomState,
  touchRoomPlaybackActivity,
  touchRoomSessionActivity
} from './session';
import { IRoomTransport, TransportEventCallbacks } from './roomTransport';

function sanitizeRoomInitialUrl(rawUrl?: string): string {
  const isBrowserInternalUrl =
    typeof rawUrl === 'string' &&
    (rawUrl.startsWith('chrome://') ||
      rawUrl.startsWith('about:') ||
      rawUrl.startsWith('edge://') ||
      rawUrl.startsWith('chrome-extension://') ||
      rawUrl.startsWith('moz-extension://'));
  return isBrowserInternalUrl ? '' : getCanonicalVideoUrl(rawUrl);
}

/**
 * 房間業務協調器 (Feature / Business Layer - Single Source of Truth)
 *
 * 設計原則 (BS-13)：
 * - 透過 IRoomTransport 介面與底層連線技術 (RelayTransport / P2PTransport) 完全解耦。
 * - 所有入站與出站房間業務邏輯（安全過濾、currentUrl 校準、Popup 廣播、權限控制、換片、清理）僅維護單一實作。
 * - 切換模式或建房／入房前一律自動清理對向傳輸層資源，杜絕跨模式殘留連線或孤兒 Offscreen Document。
 */
export class RoomCoordinator {
  private readonly relayTransport: IRoomTransport;
  private readonly p2pTransport: IRoomTransport;
  private pendingEarlyGuestApproval: {
    roomId: string;
    hostCurrentUrl?: string;
    allowGuestControl?: boolean;
    memberCount?: number;
    receivedAt: number;
  } | null = null;

  constructor(relayTransport: IRoomTransport, p2pTransport: IRoomTransport) {
    this.relayTransport = relayTransport;
    this.p2pTransport = p2pTransport;

    const relayCallbacks = this.createTransportCallbacks('RELAY');
    const p2pCallbacks = this.createTransportCallbacks('P2P');
    this.relayTransport.bindEvents(relayCallbacks);
    this.p2pTransport.bindEvents(p2pCallbacks);
  }

  public getTransportForMode(mode?: ConnectionMode): IRoomTransport {
    return mode === 'P2P' ? this.p2pTransport : this.relayTransport;
  }

  private getOppositeTransport(transport: IRoomTransport): IRoomTransport {
    return transport.kind === 'P2P' ? this.relayTransport : this.p2pTransport;
  }

  private isEventFromActiveTransport(sourceKind: 'RELAY' | 'P2P', room: RoomStateInfo | null): boolean {
    if (!room) return true;
    const expectedKind = room.mode === 'P2P' ? 'P2P' : 'RELAY';
    return sourceKind === expectedKind;
  }

  private createTransportCallbacks(sourceKind: 'RELAY' | 'P2P'): TransportEventCallbacks {
    return {
      onSyncState: (syncData, rawEnvelope) => this.handleInboundSyncState(sourceKind, syncData, rawEnvelope),
      onSyncSeqAck: (ack) => this.handleInboundSyncSeqAck(sourceKind, ack),
      onRedirectRoom: (targetUrl) => this.handleInboundRedirectRoom(sourceKind, targetUrl),
      onPermissionUpdated: (allowGuestControl) => this.handleInboundPermissionUpdated(sourceKind, allowGuestControl),
      onRequestCurrentState: (payload) => this.handleInboundRequestCurrentState(sourceKind, payload),
      onMemberCountUpdated: (count, p2pStatus) => this.handleInboundMemberCountUpdated(sourceKind, count, p2pStatus),
      onJoinRequestsUpdated: (requests) => this.handleInboundJoinRequestsUpdated(requests),
      onGuestApproved: (payload) => this.handleInboundGuestApproved(payload),
      onRejoinSuccess: (payload) => this.handleInboundRejoinSuccess(payload),
      onHostPrivilegeGranted: (resumeToken) => this.handleInboundHostPrivilegeGranted(resumeToken),
      onHostChanged: (newHostUserId) => this.handleInboundHostChanged(newHostUserId),
      onConnectionStatusChanged: (status) => this.handleInboundConnectionStatusChanged(sourceKind, status),
      onTerminalDisconnect: (code, notifyPopup) => this.handleTerminalDisconnect(sourceKind, code, notifyPopup)
    };
  }

  // ----------------------------------------------------
  // 出站業務操作 (Outbound Room Operations)
  // ----------------------------------------------------

  public async createRoom(payload: any): Promise<any> {
    const mode: ConnectionMode = payload?.mode || 'DEFAULT';
    const serverUrl = payload?.customServerUrl || DEFAULT_SERVER_URL;
    const cleanUrl = sanitizeRoomInitialUrl(payload?.currentUrl);
    const userId = getUserId();
    const candidatesUnlocked = getCandidatesUnlocked();
    const defaultAllowGuestControl = Boolean(payload?.allowGuestControl ?? payload?.defaultAllowGuestControl);

    const transport = this.getTransportForMode(mode);
    this.pendingEarlyGuestApproval = null;
    // 切換模式前強制清理對向傳輸層，避免殘留 Socket 或孤兒 Offscreen Document
    await this.getOppositeTransport(transport).disconnect(false);

    const res = await transport.createRoom({
      mode,
      serverUrl,
      userId,
      currentUrl: cleanUrl,
      isSelfHosted: mode === 'CUSTOM_IP' || Boolean(payload?.customServerUrl),
      allowUniversal: candidatesUnlocked,
      allowGuestControl: defaultAllowGuestControl,
      language: payload?.language
    });

    if (!res.success || !res.roomId) {
      const code = res.code || res.error || 'ERR_UNKNOWN';
      return { success: false, error: res.error || code, code };
    }

    const resolvedMode: ConnectionMode = res.mode || mode;
    const resolvedServerUrl = resolvedMode === 'P2P' ? 'P2P' : serverUrl;
    const compositeCode = formatShareCode(resolvedMode, res.roomId, resolvedServerUrl);
    const now = Date.now();

    const nextState: RoomStateInfo = {
      roomId: res.roomId,
      isHost: true,
      allowGuestControl: res.allowGuestControl ?? defaultAllowGuestControl,
      serverUrl: resolvedServerUrl,
      currentUrl: cleanUrl,
      mode: resolvedMode,
      p2pStatus: res.p2pStatus,
      connectionStatus: 'CONNECTED',
      connectedPeerCount: 1,
      pendingJoinRequests: transport.capabilities.requiresJoinApproval ? [] : undefined,
      compositeCode,
      resumeToken: res.resumeToken,
      lastActiveAt: now,
      lastPlaybackActivityAt: now,
      idleSince: now
    };

    setRoomState(nextState);
    persistRoomSession(nextState);
    syncKeepAliveAlarm(true);
    broadcastRoomState(nextState);

    return {
      success: true,
      compositeCode,
      roomId: res.roomId,
      roomState: nextState
    };
  }

  public async joinRoom(payload: any): Promise<any> {
    const rawInput = payload?.shareCode ? String(payload.shareCode).trim() : '';
    const fallbackMode: ConnectionMode = payload?.mode || 'P2P';
    const parsed = parseConnectionCode(rawInput, fallbackMode, DEFAULT_SERVER_URL);
    const { roomId, serverUrl, mode } = parsed;
    const userId = getUserId();

    if (!roomId) {
      return { success: false, error: 'ERR_INVALID_CODE', code: 'ERR_INVALID_CODE' };
    }

    const transport = this.getTransportForMode(mode);
    await this.getOppositeTransport(transport).disconnect(false);

    const existingState = getRoomState();
    const res = await transport.joinRoom({
      mode,
      serverUrl,
      roomId,
      userId,
      language: payload?.language,
      resumeToken: existingState?.roomId === roomId ? existingState.resumeToken : undefined
    });

    if (!res.success || !res.roomId) {
      const code = res.code || res.error || 'ERR_ROOM_NOT_FOUND';
      return { success: false, error: res.error || code, code };
    }

    const latestExisting = getRoomState();
    // P2P 競態保護：若在回調抵達前已收到核准訊號，避免覆蓋為 awaitingApproval: true
    if (
      transport.capabilities.requiresJoinApproval &&
      latestExisting &&
      latestExisting.roomId === res.roomId &&
      latestExisting.p2pStatus === 'CONNECTED'
    ) {
      syncKeepAliveAlarm(true);
      broadcastRoomState(latestExisting);
      return { success: true, roomId: res.roomId, roomState: latestExisting };
    }

    const actualMode: ConnectionMode = res.mode || mode;
    const resolvedServerUrl = actualMode === 'P2P' ? 'P2P' : serverUrl;
    const now = Date.now();
    const earlyApproval =
      transport.capabilities.requiresJoinApproval &&
      this.pendingEarlyGuestApproval &&
      this.pendingEarlyGuestApproval.roomId === res.roomId &&
      now - this.pendingEarlyGuestApproval.receivedAt < 15_000
        ? this.pendingEarlyGuestApproval
        : null;
    if (earlyApproval) {
      this.pendingEarlyGuestApproval = null;
    }

    let resolvedCurrentUrl = res.currentUrl ? getCanonicalVideoUrl(res.currentUrl) : undefined;
    if (earlyApproval?.hostCurrentUrl) {
      const cleanHostUrl = getCanonicalVideoUrl(earlyApproval.hostCurrentUrl);
      if (isUrlAllowed(cleanHostUrl)) {
        resolvedCurrentUrl = cleanHostUrl;
      } else {
        verifyAndRedirect(cleanHostUrl);
      }
    }

    const nextState: RoomStateInfo = {
      roomId: res.roomId,
      isHost: res.isHost ?? false,
      allowGuestControl:
        typeof earlyApproval?.allowGuestControl === 'boolean'
          ? earlyApproval.allowGuestControl
          : Boolean(res.allowGuestControl),
      serverUrl: resolvedServerUrl,
      currentUrl: resolvedCurrentUrl,
      mode: actualMode,
      p2pStatus: earlyApproval ? 'CONNECTED' : res.p2pStatus,
      connectionStatus: 'CONNECTED',
      guestAwaitingApproval: earlyApproval ? false : res.guestAwaitingApproval,
      connectedPeerCount: earlyApproval ? earlyApproval.memberCount || 2 : actualMode === 'P2P' ? 1 : 0,
      compositeCode: formatShareCode(actualMode, res.roomId, resolvedServerUrl),
      resumeToken: res.resumeToken,
      lastActiveAt: now,
      lastPlaybackActivityAt: now
    };

    setRoomState(nextState);
    persistRoomSession(nextState);
    syncKeepAliveAlarm(true);

    if (!nextState.isHost && nextState.currentUrl) {
      verifyAndRedirect(nextState.currentUrl);
    }

    broadcastRoomState(nextState);
    return { success: true, roomId: res.roomId, roomState: nextState };
  }

  public syncState(syncData: SyncData, senderTab?: chrome.tabs.Tab, targetGuestSocketId?: string): void {
    const room = getRoomState();
    if (!room) {
      console.warn('[Background] BG_SYNC_STATE 捨棄：尚未加入房間或工作階段已丟失');
      return;
    }

    if (syncData.action !== 'HEARTBEAT' || syncData.paused === false) {
      touchRoomPlaybackActivity(room);
    } else {
      touchRoomSessionActivity(room);
    }

    if (
      room.isHost &&
      (!room.currentUrl || isNonVideoBrowsePage(room.currentUrl)) &&
      senderTab?.url &&
      !isNonVideoBrowsePage(senderTab.url)
    ) {
      room.currentUrl = getCanonicalVideoUrl(senderTab.url);
      persistRoomSession(room);
      broadcastRoomState(room);
    }

    if (senderTab?.url && !isNonVideoBrowsePage(senderTab.url) && !syncData.videoUrl) {
      syncData.videoUrl = getCanonicalVideoUrl(senderTab.url);
    }

    if (senderTab?.url && room.currentUrl && !isNonVideoBrowsePage(room.currentUrl)) {
      const senderVideoId = getVideoIdentifier(senderTab.url);
      const roomVideoId = getVideoIdentifier(room.currentUrl);
      if (senderVideoId && roomVideoId && senderVideoId !== roomVideoId) {
        if (!(room.isHost && senderTab.active && !isNonVideoBrowsePage(senderTab.url))) {
          console.log(`[Background] 捨棄來自非當前房間目標影片分頁的同步事件 (${sanitizeLog(senderTab.url)})`);
          return;
        }
      }
    }

    this.getTransportForMode(room.mode).sendSyncState(room.roomId, syncData, targetGuestSocketId);
  }

  public redirectRoom(rawTargetUrl: string): { success: boolean; error?: string; code?: string } {
    const currentRoomState = getRoomState();
    if (!currentRoomState || !currentRoomState.isHost) {
      return { success: false, error: 'ERR_HOST_ONLY', code: 'ERR_HOST_ONLY' };
    }

    const cleanTarget = getCanonicalVideoUrl(rawTargetUrl);
    if (!isUrlAllowed(cleanTarget)) {
      verifyAndRedirect(cleanTarget);
      return { success: false, error: 'ERR_UNAUTHORIZED_URL', code: 'ERR_UNAUTHORIZED_URL' };
    }

    currentRoomState.currentUrl = cleanTarget;
    touchRoomPlaybackActivity(currentRoomState);
    persistRoomSession(currentRoomState);
    verifyAndRedirect(cleanTarget);
    // 全模式統一呼叫 broadcastRoomState，確保分頁與 Popup 目標影片摘要同步更新
    broadcastRoomState(currentRoomState);

    this.getTransportForMode(currentRoomState.mode).sendRedirectRoom(
      currentRoomState.roomId,
      cleanTarget,
      getCandidatesUnlocked()
    );
    return { success: true };
  }

  public togglePermission(allowGuestControl: boolean): { success: boolean; error?: string; code?: string } {
    const currentRoomState = getRoomState();
    if (!currentRoomState || !currentRoomState.isHost) {
      return { success: false, error: 'ERR_HOST_ONLY', code: 'ERR_HOST_ONLY' };
    }

    currentRoomState.allowGuestControl = Boolean(allowGuestControl);
    persistRoomSession(currentRoomState);
    broadcastToVideoTabs({
      type: 'CS_PERMISSION_UPDATED',
      payload: { allowGuestControl: currentRoomState.allowGuestControl }
    });

    const isConnected = currentRoomState.p2pStatus === 'CONNECTED' || currentRoomState.connectionStatus === 'CONNECTED';
    this.getTransportForMode(currentRoomState.mode).sendTogglePermission(
      currentRoomState.roomId,
      currentRoomState.allowGuestControl,
      isConnected
    );
    return { success: true };
  }

  public requestInitSync(): void {
    const currentRoomState = getRoomState();
    if (currentRoomState && !currentRoomState.isHost) {
      this.getTransportForMode(currentRoomState.mode).sendRequestInitSync(currentRoomState.roomId);
    }
  }

  public async approveJoinRequest(requestId: string): Promise<void> {
    const currentRoomState = getRoomState();
    const transport = this.getTransportForMode(currentRoomState?.mode || 'P2P');
    await transport.approveJoinRequest?.(requestId, currentRoomState?.currentUrl);

    const latestRoom = getRoomState();
    if (latestRoom?.pendingJoinRequests) {
      latestRoom.pendingJoinRequests = latestRoom.pendingJoinRequests.filter((r) => r.requestId !== requestId);
      persistRoomSession(latestRoom);
      syncJoinRequestBadge(latestRoom.pendingJoinRequests);
      broadcastRoomState(latestRoom);
    }

    // 房主核准觀眾後，分階段延遲主動單播推播當前影片時間與播放狀態，必帶 targetGuestSocketId 杜絕干擾既有觀眾
    for (const delay of [600, 1800]) {
      setTimeout(() => {
        if (getRoomState()?.isHost) {
          broadcastToVideoTabs({
            type: 'CS_REQUEST_CURRENT_STATE',
            payload: { targetGuestSocketId: requestId }
          });
        }
      }, delay);
    }
  }

  public async rejectJoinRequest(requestId: string): Promise<void> {
    const currentRoomState = getRoomState();
    const transport = this.getTransportForMode(currentRoomState?.mode || 'P2P');
    await transport.rejectJoinRequest?.(requestId);

    const latestRoom = getRoomState();
    if (latestRoom?.pendingJoinRequests) {
      latestRoom.pendingJoinRequests = latestRoom.pendingJoinRequests.filter((r) => r.requestId !== requestId);
      persistRoomSession(latestRoom);
      syncJoinRequestBadge(latestRoom.pendingJoinRequests);
      broadcastRoomState(latestRoom);
    }
  }

  public async leaveRoom(graceful: boolean = true, broadcast: boolean = true): Promise<void> {
    this.pendingEarlyGuestApproval = null;
    const activeRoom = getRoomState();
    const activeTransport = activeRoom ? this.getTransportForMode(activeRoom.mode) : null;
    clearBadgeAndResetSession(broadcast);
    void clearPlaylistIntent();

    if (activeTransport) {
      await Promise.allSettled([
        activeTransport.disconnect(graceful),
        this.getOppositeTransport(activeTransport).disconnect(false)
      ]);
    } else {
      await Promise.allSettled([this.relayTransport.disconnect(false), this.p2pTransport.disconnect(false)]);
    }
  }

  /**
   * 統一房間連線健康檢查與逾時核銷 (供 GET_ROOM_STATE 與 keepAlive Alarm 共用，消除 mode === 'P2P' 分支)
   */
  public async verifyRoomHealth(now: number = Date.now()): Promise<RoomStateInfo | null> {
    const room = getRoomState();
    if (!room) return null;

    const transport = this.getTransportForMode(room.mode);
    const health = await transport.checkHealth(room, now);
    if (health.shouldTeardown) {
      console.log(`[RoomCoordinator] 偵測到房間連線已失效或逾時 (${transport.kind})，自動靜默清理並釋放傳輸層`);
      await this.leaveRoom(false, true);
      return null;
    }

    const isDisconnectedOrReconnecting =
      room.connectionStatus === 'DISCONNECTED' || room.connectionStatus === 'RECONNECTING';
    if (isDisconnectedOrReconnecting && isSessionStale(room, now)) {
      console.log('[RoomCoordinator] 偵測到逾時斷線工作階段 (>3 分鐘)，自動靜默重置');
      await this.leaveRoom(false, true);
      return null;
    }

    return getRoomState();
  }

  /**
   * 供 keepAlive Alarm 呼叫：依傳輸層健康狀態執行重連或清理
   */
  public async handleKeepAliveHealthCheck(
    room: RoomStateInfo,
    now: number = Date.now()
  ): Promise<'HEALTHY' | 'RECONNECTING' | 'TORN_DOWN'> {
    const transport = this.getTransportForMode(room.mode);
    const health = await transport.checkHealth(room, now);

    if (health.healthy) {
      return 'HEALTHY';
    }
    if (health.shouldTeardown) {
      await this.leaveRoom(false, true);
      return 'TORN_DOWN';
    }
    if (health.reconnecting) {
      return 'RECONNECTING';
    }
    if (health.shouldReconnect && transport.reconnect) {
      transport.reconnect(room).catch((err) => {
        console.warn('[Background Keep-Alive] 恢復連線失敗:', sanitizeLog(err?.message || err));
        const latest = getRoomState();
        if (latest && isSessionStale(latest)) {
          void this.leaveRoom(false, true);
        }
      });
      return 'RECONNECTING';
    }
    return 'RECONNECTING';
  }

  // ----------------------------------------------------
  // 入站統一業務處理 (Unified Inbound Business Logic)
  // ----------------------------------------------------

  private handleInboundSyncState(sourceKind: 'RELAY' | 'P2P', syncData: SyncData, rawEnvelope?: any): void {
    const currentRoomState = getRoomState();
    if (!this.isEventFromActiveTransport(sourceKind, currentRoomState)) {
      return;
    }

    // 房主端二重防禦：若房主已關閉觀眾控制，直接忽略
    if (currentRoomState?.isHost && !currentRoomState.allowGuestControl && syncData?.action) {
      console.warn('[Background Security Drop] 房主已關閉觀眾操作，忽略傳入的播放操作');
      return;
    }

    const allowHeartbeat = sourceKind === 'RELAY' ? true : !currentRoomState?.isHost;
    const checked = validateSyncData(syncData, allowHeartbeat);
    if (!checked) {
      console.warn('[Background Security Drop] 捨棄校驗失敗的播放同步封包');
      return;
    }

    // 規格 BS-11：僅主動操作與播放中心跳 (paused===false) 刷新播放活躍時間；paused===true 不重置 30 分鐘閒置計時
    if (checked.action !== 'HEARTBEAT' || checked.paused === false) {
      touchRoomPlaybackActivity(currentRoomState);
    } else {
      touchRoomSessionActivity(currentRoomState);
    }

    // 規格 BS-10：觀眾端收到合法房主心跳或初始無目標頁之有效 videoUrl 時，自動校準房間 currentUrl 並同步 Popup
    if (
      currentRoomState &&
      !currentRoomState.isHost &&
      checked.videoUrl &&
      isUrlAllowed(checked.videoUrl) &&
      !isNonVideoBrowsePage(checked.videoUrl) &&
      (checked.action === 'HEARTBEAT' ||
        !currentRoomState.currentUrl ||
        isNonVideoBrowsePage(currentRoomState.currentUrl))
    ) {
      if (getVideoIdentifier(currentRoomState.currentUrl) !== getVideoIdentifier(checked.videoUrl)) {
        currentRoomState.currentUrl = checked.videoUrl;
        persistRoomSession(currentRoomState);
        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          chrome.runtime
            .sendMessage({
              type: 'CS_ROOM_STATE_CHANGED',
              payload: currentRoomState
            })
            .catch(() => {});
        }
      }
    }

    broadcastToVideoTabs({
      type: 'CS_SYNC_RECEIVED',
      payload: rawEnvelope?.data ? { ...rawEnvelope, data: checked } : { data: checked }
    });
  }

  private handleInboundSyncSeqAck(sourceKind: 'RELAY' | 'P2P', ack: SyncSeqAckMsg): void {
    const currentRoomState = getRoomState();
    if (!this.isEventFromActiveTransport(sourceKind, currentRoomState)) {
      return;
    }
    broadcastToVideoTabs({
      type: 'CS_SYNC_SEQ_ACK',
      payload: ack
    });
  }

  private handleInboundRedirectRoom(sourceKind: 'RELAY' | 'P2P', rawTargetUrl: string): void {
    const currentRoomState = getRoomState();
    if (!this.isEventFromActiveTransport(sourceKind, currentRoomState)) {
      return;
    }
    if (currentRoomState?.isHost) {
      console.warn('[Background Security Drop] 拒絕處理來自非房主之偽造 REDIRECT_ROOM 指令');
      return;
    }

    const cleanTarget = getCanonicalVideoUrl(rawTargetUrl);
    if (!isUrlAllowed(cleanTarget)) {
      verifyAndRedirect(cleanTarget);
      return;
    }

    if (currentRoomState) {
      currentRoomState.currentUrl = cleanTarget;
      touchRoomPlaybackActivity(currentRoomState);
      persistRoomSession(currentRoomState);
    }

    verifyAndRedirect(cleanTarget);
    // 全模式統一呼叫 broadcastRoomState，確保分頁與 Popup 一致更新
    broadcastRoomState(currentRoomState);
  }

  private handleInboundPermissionUpdated(sourceKind: 'RELAY' | 'P2P', allowGuestControl: boolean): void {
    const currentRoomState = getRoomState();
    if (!this.isEventFromActiveTransport(sourceKind, currentRoomState)) {
      return;
    }
    if (sourceKind === 'P2P' && currentRoomState?.isHost) {
      console.warn('[Background Security Drop] 拒絕處理來自觀眾之偽造 TOGGLE_PERMISSION 指令');
      return;
    }

    if (currentRoomState) {
      currentRoomState.allowGuestControl = allowGuestControl;
      persistRoomSession(currentRoomState);
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime
          .sendMessage({
            type: 'CS_ROOM_STATE_CHANGED',
            payload: currentRoomState
          })
          .catch(() => {});
      }
    }

    broadcastToVideoTabs({
      type: 'CS_PERMISSION_UPDATED',
      payload: { allowGuestControl }
    });
  }

  private handleInboundRequestCurrentState(
    sourceKind: 'RELAY' | 'P2P',
    payload: { targetGuestSocketId?: string; isReconnecting?: boolean }
  ): void {
    const currentRoomState = getRoomState();
    if (!this.isEventFromActiveTransport(sourceKind, currentRoomState)) {
      return;
    }
    if (currentRoomState && !currentRoomState.isHost) {
      return;
    }
    broadcastToVideoTabs({
      type: 'CS_REQUEST_CURRENT_STATE',
      payload
    });
  }

  private handleInboundMemberCountUpdated(sourceKind: 'RELAY' | 'P2P', count: number, p2pStatus?: P2PStatus): void {
    const currentRoomState = getRoomState();
    if (!currentRoomState || !this.isEventFromActiveTransport(sourceKind, currentRoomState)) {
      return;
    }

    const prevCount = currentRoomState.connectedPeerCount ?? 1;
    if (p2pStatus) {
      currentRoomState.p2pStatus = p2pStatus;
    }
    if (typeof count === 'number') {
      currentRoomState.connectedPeerCount = count;
      if (count >= 2 && prevCount <= 1) {
        currentRoomState.idleSince = undefined;
        currentRoomState.lastPlaybackActivityAt = Date.now();
      } else if (count <= 1 && prevCount >= 2 && !currentRoomState.idleSince) {
        currentRoomState.idleSince = Date.now();
      }
    }

    persistRoomSession(currentRoomState);
    broadcastRoomState(currentRoomState);
  }

  private handleInboundJoinRequestsUpdated(requests: JoinRequest[]): void {
    const currentRoomState = getRoomState();
    if (!currentRoomState) return;
    currentRoomState.pendingJoinRequests = requests;
    syncJoinRequestBadge(requests);
    broadcastRoomState(currentRoomState);
  }

  private handleInboundGuestApproved(payload: {
    roomId?: string;
    hostCurrentUrl?: string;
    allowGuestControl?: boolean;
    memberCount?: number;
  }): void {
    const currentRoomState = getRoomState();
    // 競態保護：若房主極速核准使 BG_P2P_GUEST_APPROVED 早於 joinRoom() 寫入 currentRoomState 抵達，先暫存待 joinRoom 立即套用
    if (!currentRoomState || (payload.roomId && currentRoomState.roomId !== payload.roomId)) {
      if (payload.roomId) {
        this.pendingEarlyGuestApproval = {
          roomId: payload.roomId,
          hostCurrentUrl: payload.hostCurrentUrl,
          allowGuestControl: payload.allowGuestControl,
          memberCount: payload.memberCount,
          receivedAt: Date.now()
        };
      }
      return;
    }

    currentRoomState.p2pStatus = 'CONNECTED';
    currentRoomState.guestAwaitingApproval = false;
    currentRoomState.connectedPeerCount = payload.memberCount || 2;
    if (typeof payload.allowGuestControl === 'boolean') {
      currentRoomState.allowGuestControl = payload.allowGuestControl;
    }
    const prevUrl = currentRoomState.currentUrl;
    if (payload.hostCurrentUrl) {
      const cleanHostUrl = getCanonicalVideoUrl(payload.hostCurrentUrl);
      if (isUrlAllowed(cleanHostUrl)) {
        currentRoomState.currentUrl = cleanHostUrl;
      } else {
        verifyAndRedirect(cleanHostUrl);
      }
    }
    persistRoomSession(currentRoomState);

    if (!currentRoomState.isHost && currentRoomState.currentUrl) {
      if (!prevUrl || prevUrl !== currentRoomState.currentUrl) {
        verifyAndRedirect(currentRoomState.currentUrl);
      }
    }
    broadcastRoomState(currentRoomState);
  }

  private handleInboundRejoinSuccess(payload: {
    roomId: string;
    isHost: boolean;
    allowGuestControl: boolean;
    currentUrl?: string;
    resumeToken?: string;
  }): void {
    const currentRoomState = getRoomState();
    if (!currentRoomState || currentRoomState.roomId !== payload.roomId) return;

    currentRoomState.isHost = payload.isHost;
    currentRoomState.allowGuestControl = payload.allowGuestControl;
    if (payload.currentUrl) {
      currentRoomState.currentUrl = getCanonicalVideoUrl(payload.currentUrl);
    }
    if (payload.resumeToken) {
      currentRoomState.resumeToken = payload.resumeToken;
    } else if (!payload.isHost) {
      currentRoomState.resumeToken = undefined;
    }
    currentRoomState.connectionStatus = 'CONNECTED';
    persistRoomSession(currentRoomState);
    broadcastRoomState(currentRoomState);
  }

  private handleInboundHostPrivilegeGranted(resumeToken?: string): void {
    const currentRoomState = getRoomState();
    if (!currentRoomState) return;
    currentRoomState.isHost = true;
    if (resumeToken) {
      currentRoomState.resumeToken = resumeToken;
    }
    persistRoomSession(currentRoomState);
    broadcastRoomState(currentRoomState);
  }

  private handleInboundHostChanged(newHostUserId: string): void {
    const currentRoomState = getRoomState();
    if (!currentRoomState) return;
    currentRoomState.isHost = newHostUserId === getUserId();
    persistRoomSession(currentRoomState);
    broadcastRoomState(currentRoomState);
  }

  private handleInboundConnectionStatusChanged(sourceKind: 'RELAY' | 'P2P', status: ConnectionStatus): void {
    const currentRoomState = getRoomState();
    if (!currentRoomState || !this.isEventFromActiveTransport(sourceKind, currentRoomState)) return;
    currentRoomState.connectionStatus = status;
    broadcastRoomState(currentRoomState);
  }

  private handleTerminalDisconnect(sourceKind: 'RELAY' | 'P2P', code?: string, notifyPopup: boolean = false): void {
    const currentRoomState = getRoomState();
    // 若尚未進入任何房間 (例如 P2P 握手重試或失敗後保留診斷日誌)，略過孤立之 P2P DISCONNECTED 事件避免誤殺 Offscreen Document
    if (sourceKind === 'P2P' && !currentRoomState) {
      return;
    }
    if (currentRoomState && !this.isEventFromActiveTransport(sourceKind, currentRoomState)) {
      return;
    }
    if (sourceKind === 'P2P' && currentRoomState) {
      recordDiagnosticEvent('SESSION', 'P2P_DISCONNECTED_AUTO_LEAVE', `roomId=${currentRoomState.roomId}`);
    }

    const transport = sourceKind === 'P2P' ? this.p2pTransport : this.relayTransport;
    clearBadgeAndResetSession(true);
    void clearPlaylistIntent();
    void transport.disconnect(false);

    if (notifyPopup && code && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime
        .sendMessage({
          type: 'CS_CONNECTION_STATUS_CHANGED',
          payload: { code, error: code }
        })
        .catch(() => {});
    }
  }
}
