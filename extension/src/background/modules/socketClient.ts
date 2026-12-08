import { io, Socket } from 'socket.io-client';
import { ConnectionMode, RoomStateInfo, SyncData } from '../../types/protocol';
import { APP_VERSION } from '../../version';
import { sanitizeLog } from '../../utils/sanitize';
import { getRoomState, getUserId, isSessionStale, persistRoomSession, setRoomState } from './session';
import { broadcastRoomState } from './redirector';
import { syncKeepAliveAlarm } from './keepAlive';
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

let socket: Socket | null = null;
let memberCountSyncTimer: ReturnType<typeof setInterval> | null = null;
let rejoinVerifyTimer: ReturnType<typeof setTimeout> | null = null;
let boundCallbacks: TransportEventCallbacks | null = null;

const REJOIN_VERIFY_TIMEOUT_MS = 8000;
const LEAVE_FLUSH_DELAY_MS = 80;

// 伺服器主動終止房間或連線之 ReturnCode（收到後必須清房、停 Alarm，禁止自動重連）
export const TERMINAL_SERVER_ERROR_CODES = new Set<string>([
  'ERR_ROOM_NOT_FOUND',
  'ERR_ROOM_CLOSED',
  'ERR_ROOM_IDLE_TIMEOUT',
  'ERR_CONNECTION_REPLACED',
  'ERR_IDLE_SOCKET',
  'ERR_RATE_LIMITED'
]);

const NOTICE_POPUP_CODES = new Set<string>([
  'ERR_ROOM_CLOSED',
  'ERR_ROOM_IDLE_TIMEOUT',
  'ERR_CONNECTION_REPLACED'
]);

function clearRejoinVerifyTimer(): void {
  if (rejoinVerifyTimer) {
    clearTimeout(rejoinVerifyTimer);
    rejoinVerifyTimer = null;
  }
}

/**
 * 判斷中繼連線於 connect 時是否必須主動送出 JOIN_ROOM 回魂與核驗存活
 * 涵蓋：同 Socket 斷線重連 (connectCount > 1)、SW 喚醒還原 (RECONNECTING)、與斷線後 Alarm 重建 Socket (DISCONNECTED)
 */
export function shouldRejoinRelayRoom(connectCount: number, roomState: RoomStateInfo | null): boolean {
  if (!roomState || !roomState.roomId || roomState.mode === 'P2P') {
    return false;
  }
  return (
    connectCount > 1 ||
    roomState.connectionStatus === 'RECONNECTING' ||
    roomState.connectionStatus === 'DISCONNECTED'
  );
}

export function getSocket(): Socket | null {
  return socket;
}

export function clearMemberCountSyncTimer(): void {
  if (memberCountSyncTimer) {
    clearInterval(memberCountSyncTimer);
    memberCountSyncTimer = null;
  }
}

export function disconnectSocket(notifyLeave: boolean = false): void {
  clearMemberCountSyncTimer();
  clearRejoinVerifyTimer();
  if (socket) {
    const targetSocket = socket;
    socket = null;
    if (notifyLeave && targetSocket.connected) {
      targetSocket.emit('LEAVE_ROOM');
      // 給予短暫 WebSocket 寫入緩衝時間，避免 LEAVE_ROOM 尚未送出即遭 ws.close() 截斷
      setTimeout(() => {
        try {
          targetSocket.disconnect();
        } catch {
          // 忽略已關閉連線之重複斷開
        }
      }, LEAVE_FLUSH_DELAY_MS);
    } else {
      targetSocket.disconnect();
    }
  }
}

function teardownRoomOnTerminalServerSignal(code?: string): void {
  const notifyPopup = Boolean(code && NOTICE_POPUP_CODES.has(code));
  if (boundCallbacks) {
    boundCallbacks.onTerminalDisconnect(code, notifyPopup);
    disconnectSocket(false);
    return;
  }
  setRoomState(null);
  persistRoomSession(null);
  syncKeepAliveAlarm(false);
  broadcastRoomState(null);
  if (notifyPopup && code && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    chrome.runtime
      .sendMessage({
        type: 'CS_CONNECTION_STATUS_CHANGED',
        payload: { code, error: code }
      })
      .catch(() => {});
  }
  disconnectSocket(false);
}

/**
 * 建立與維護 Socket.IO 中繼連線 (純傳輸與自動重連回魂；房間業務統一由 TransportEventCallbacks 交由 RoomCoordinator 處理)
 */
export function initSocketConnection(serverUrl: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    if (socket && socket.connected && (socket as any)._serverUrl === serverUrl) {
      console.log(`[Background] 重用現有 Socket.IO 連線: ${sanitizeLog(serverUrl)}`);
      return resolve(socket);
    }

    disconnectSocket(false);
    console.log(`[Background] 初始化 Socket.IO 連線: ${sanitizeLog(serverUrl)}`);

    const clientVersion = APP_VERSION.replace(/^v/i, '');
    const newSocket = io(serverUrl, {
      transports: ['websocket'],
      auth: { version: clientVersion },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      timeout: 8000
    });
    (newSocket as any)._serverUrl = serverUrl;
    socket = newSocket;

    let isSettled = false;
    let connectCount = 0;

    const cleanupOnInitialFailure = () => {
      newSocket.disconnect();
      if (socket === newSocket) {
        socket = null;
      }
      clearMemberCountSyncTimer();
    };

    const connectTimer = setTimeout(() => {
      if (!isSettled) {
        isSettled = true;
        cleanupOnInitialFailure();
        reject(new Error('ERR_SERVER_TIMEOUT'));
      }
    }, 8000);

    newSocket.on('connect', () => {
      connectCount++;
      if (!isSettled) {
        isSettled = true;
        clearTimeout(connectTimer);
        console.log(`[Background] Socket.IO 已成功連線至: ${sanitizeLog(serverUrl)} (ID: ${newSocket.id})`);
        resolve(newSocket);
      }

      const currentRoomState = getRoomState();
      if (!currentRoomState) {
        // 孤兒連線防呆：若重連時已不屬於任何房間，立刻主動斷線停止空轉
        if (connectCount > 1) {
          console.warn('[Background Reconnect] 偵測到無所屬房間之殘留連線自動重連，立即主動斷開');
          disconnectSocket(false);
        }
        return;
      }

      const shouldRejoinRoom = shouldRejoinRelayRoom(connectCount, currentRoomState);

      if (shouldRejoinRoom) {
        currentRoomState.connectionStatus = 'RECONNECTING';
        console.log(
          `[Background Reconnect] 網路連線已恢復或工作階段喚醒 (ID: ${newSocket.id})，維持 RECONNECTING 並自動發送 JOIN_ROOM 回魂加入房間: ${sanitizeLog(currentRoomState.roomId)}`
        );
        newSocket.emit('JOIN_ROOM', {
          event: 'JOIN_ROOM',
          roomId: currentRoomState.roomId,
          data: {
            userId: getUserId(),
            mode: currentRoomState.mode,
            isReconnecting: true,
            resumeToken: currentRoomState.resumeToken
          }
        });
        // 喚醒／重連核驗逾時保護：若 8 秒內未獲 JOIN_ROOM_SUCCESS 確認，靜默放棄過期工作階段避免卡死
        clearRejoinVerifyTimer();
        rejoinVerifyTimer = setTimeout(() => {
          rejoinVerifyTimer = null;
          const latest = getRoomState();
          if (latest && latest.mode !== 'P2P' && latest.connectionStatus !== 'CONNECTED') {
            console.warn(
              `[Background Reconnect] 回魂核驗逾時 (${REJOIN_VERIFY_TIMEOUT_MS}ms) 未獲伺服器確認，自動放棄過期房間並靜默重置: ${sanitizeLog(latest.roomId)}`
            );
            teardownRoomOnTerminalServerSignal();
          }
        }, REJOIN_VERIFY_TIMEOUT_MS);
      } else {
        currentRoomState.connectionStatus = 'CONNECTED';
        persistRoomSession(currentRoomState);
      }

      broadcastRoomState(currentRoomState);
    });

    newSocket.once('connect_error', (err) => {
      if (!isSettled) {
        isSettled = true;
        clearTimeout(connectTimer);
        cleanupOnInitialFailure();
        console.warn(`[Background] Socket.IO 首連失敗 (${sanitizeLog(serverUrl)}):`, sanitizeLog(err.message));
        reject(new Error('ERR_SERVER_UNREACHABLE'));
      }
    });

    newSocket.io.on('reconnect_attempt', (attempt) => {
      const currentRoomState = getRoomState();
      if (!currentRoomState) {
        disconnectSocket(false);
        return;
      }
      console.log(`[Background Reconnect] 正在嘗試重新連線至伺服器 (第 ${attempt} 次)...`);
      if (currentRoomState.connectionStatus !== 'RECONNECTING') {
        if (boundCallbacks) {
          boundCallbacks.onConnectionStatusChanged('RECONNECTING');
        } else {
          currentRoomState.connectionStatus = 'RECONNECTING';
          broadcastRoomState(currentRoomState);
        }
      }
    });

    // 所有房間業務事件皆以標準化回呼交由 RoomCoordinator 統一處理（零業務邏輯複製）
    newSocket.on('SYNC_STATE', (data) => {
      const syncPacket = data?.data || data;
      boundCallbacks?.onSyncState(syncPacket, data);
    });

    newSocket.on('SYNC_SEQ_ACK', (ack) => {
      if (!ack || typeof ack.seq !== 'number') return;
      boundCallbacks?.onSyncSeqAck(ack);
    });

    newSocket.on('REQUEST_CURRENT_STATE', (data) => {
      console.log('[Background] 收到 REQUEST_CURRENT_STATE，請 Host Content Script 報備進度');
      boundCallbacks?.onRequestCurrentState({
        targetGuestSocketId: data?.targetGuestSocketId,
        isReconnecting: Boolean(data?.isReconnecting)
      });
    });

    newSocket.on('REDIRECT_ROOM', (data) => {
      console.log('[Background] 收到 REDIRECT_ROOM 網頁跳轉:', sanitizeLog(data?.data?.targetUrl));
      if (data?.data?.targetUrl) {
        boundCallbacks?.onRedirectRoom(data.data.targetUrl);
      }
    });

    newSocket.on('TOGGLE_PERMISSION', (data) => {
      if (data?.data) {
        boundCallbacks?.onPermissionUpdated(Boolean(data.data.allowGuestControl));
      }
    });

    newSocket.on('MEMBER_COUNT_UPDATED', (data: { count: number }) => {
      console.log('[Background] 收到伺服器人數校準更新:', data?.count);
      if (typeof data?.count === 'number') {
        boundCallbacks?.onMemberCountUpdated(data.count);
      }
    });

    // 啟動 30 秒中繼模式定期校準 (清除舊計時器，防止重連累積洩漏)
    clearMemberCountSyncTimer();
    memberCountSyncTimer = setInterval(() => {
      const currentRoomState = getRoomState();
      if (newSocket && newSocket.connected && currentRoomState && currentRoomState.mode !== 'P2P') {
        newSocket.emit('GET_ROOM_MEMBER_COUNT', { roomId: currentRoomState.roomId });
      }
    }, 30000);

    newSocket.on('JOIN_ROOM_SUCCESS', (res: any) => {
      clearRejoinVerifyTimer();
      console.log('[Background] 收到 JOIN_ROOM_SUCCESS (回魂/校準成功):', sanitizeLog(res?.roomId));
      boundCallbacks?.onRejoinSuccess?.({
        roomId: res?.roomId,
        isHost: Boolean(res?.data?.isHost),
        allowGuestControl: Boolean(res?.data?.allowGuestControl),
        currentUrl: res?.data?.currentUrl,
        resumeToken: res?.data?.resumeToken
      });
    });

    newSocket.on('HOST_PRIVILEGE_GRANTED', (res: { resumeToken?: string }) => {
      console.log('[Background] 收到 HOST_PRIVILEGE_GRANTED，被正式提升為房主');
      boundCallbacks?.onHostPrivilegeGranted?.(res?.resumeToken);
    });

    newSocket.on('HOST_CHANGED', (res: { newHostUserId?: string }) => {
      console.log('[Background] 收到 HOST_CHANGED 房主轉移通知:', sanitizeLog(res?.newHostUserId));
      if (res?.newHostUserId) {
        boundCallbacks?.onHostChanged?.(res.newHostUserId);
      }
    });

    newSocket.on('ERROR', (err: any) => {
      clearRejoinVerifyTimer();
      console.warn('[Background] 收到伺服器錯誤通知:', sanitizeLog(err?.code || err?.message));
      const code = typeof err?.code === 'string' ? err.code : '';
      const msg = typeof err?.message === 'string' ? err.message : '';
      const currentRoomState = getRoomState();
      const isTerminal =
        TERMINAL_SERVER_ERROR_CODES.has(code) ||
        msg.includes('房間不存在') ||
        msg.includes('房間已關閉');

      if (isTerminal) {
        if (currentRoomState) {
          console.warn(
            `[Background] 收到終止型通知 (${sanitizeLog(code || msg)})，自動重置房間並斷開連線: ${sanitizeLog(currentRoomState.roomId)}`
          );
          teardownRoomOnTerminalServerSignal(code || 'ERR_ROOM_CLOSED');
        } else if (code === 'ERR_IDLE_SOCKET' || code === 'ERR_CONNECTION_REPLACED' || code === 'ERR_RATE_LIMITED') {
          disconnectSocket(false);
        }
      }
    });

    newSocket.on('disconnect', (reason) => {
      console.warn(`[Background] WebSocket 連線中斷: ${sanitizeLog(reason)}`);
      const currentRoomState = getRoomState();
      // 若為伺服器主動斷開 (io server disconnect)，必須尊重終止指令並清除工作階段，避免 keepAlive 30 秒後再次拉回連線
      if (reason === 'io server disconnect') {
        if (currentRoomState) {
          teardownRoomOnTerminalServerSignal();
        } else {
          disconnectSocket(false);
        }
        return;
      }
      if (currentRoomState) {
        if (boundCallbacks) {
          boundCallbacks.onConnectionStatusChanged('DISCONNECTED');
        } else {
          currentRoomState.connectionStatus = 'DISCONNECTED';
          broadcastRoomState(currentRoomState);
        }
      }
    });
  });
}

/**
 * 中繼伺服器傳輸層實作 (封裝 Socket.IO DEFAULT / CUSTOM_IP 連線)
 */
export class RelayTransport implements IRoomTransport {
  public readonly kind = 'RELAY' as const;
  public readonly capabilities: TransportCapabilities = {
    requiresJoinApproval: false,
    supportsReconnection: true,
    supportsHostTransfer: true
  };

  public bindEvents(callbacks: TransportEventCallbacks): void {
    boundCallbacks = callbacks;
  }

  public async createRoom(params: TransportCreateRoomParams): Promise<TransportCreateRoomResult> {
    try {
      const s = await initSocketConnection(params.serverUrl);
      return await new Promise<TransportCreateRoomResult>((resolve) => {
        s.emit('CREATE_ROOM', {
          event: 'CREATE_ROOM',
          data: {
            userId: params.userId,
            currentUrl: params.currentUrl,
            isSelfHosted: params.isSelfHosted,
            mode: params.mode,
            customServerUrl: params.mode === 'CUSTOM_IP' ? params.serverUrl : undefined,
            language: params.language,
            allowUniversal: params.allowUniversal,
            allowGuestControl: params.allowGuestControl
          }
        });

        let settled = false;
        const cleanup = () => {
          s.off('CREATE_ROOM_SUCCESS', onSuccess);
          s.off('ERROR', onError);
        };

        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          if (!getRoomState()) {
            disconnectSocket(false);
          }
          resolve({ success: false, error: 'ERR_SERVER_TIMEOUT', code: 'ERR_SERVER_TIMEOUT' });
        }, 6000);

        const onSuccess = (res: any) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanup();
          const resolvedAllowGuestControl = Boolean(res.data?.allowGuestControl) || params.allowGuestControl;
          if (params.allowGuestControl && !res.data?.allowGuestControl) {
            s.emit('TOGGLE_PERMISSION', {
              event: 'TOGGLE_PERMISSION',
              roomId: res.roomId,
              data: { allowGuestControl: true }
            });
          }
          resolve({
            success: true,
            roomId: res.roomId,
            allowGuestControl: resolvedAllowGuestControl,
            resumeToken: res.data?.resumeToken,
            mode: (res.data?.mode as ConnectionMode) || params.mode
          });
        };

        const onError = (err: any) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanup();
          if (!getRoomState()) {
            disconnectSocket(false);
          }
          const code = err?.code || 'ERR_UNKNOWN';
          resolve({ success: false, error: code, code });
        };

        s.once('CREATE_ROOM_SUCCESS', onSuccess);
        s.once('ERROR', onError);
      });
    } catch (err: any) {
      const code = err?.message || 'ERR_SERVER_UNREACHABLE';
      return { success: false, error: code, code };
    }
  }

  public async joinRoom(params: TransportJoinRoomParams): Promise<TransportJoinRoomResult> {
    try {
      const s = await initSocketConnection(params.serverUrl);
      return await new Promise<TransportJoinRoomResult>((resolve) => {
        s.emit('JOIN_ROOM', {
          event: 'JOIN_ROOM',
          roomId: params.roomId,
          data: {
            userId: params.userId,
            mode: params.mode,
            language: params.language,
            resumeToken: params.resumeToken
          }
        });

        let settled = false;
        const cleanup = () => {
          s.off('JOIN_ROOM_SUCCESS', onSuccess);
          s.off('ERROR', onError);
        };

        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          if (!getRoomState()) {
            disconnectSocket(false);
          }
          resolve({ success: false, error: 'ERR_SERVER_TIMEOUT', code: 'ERR_SERVER_TIMEOUT' });
        }, 6000);

        const onSuccess = (res: any) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanup();
          resolve({
            success: true,
            roomId: res.roomId,
            isHost: res.data?.isHost ?? false,
            allowGuestControl: Boolean(res.data?.allowGuestControl),
            currentUrl: res.data?.currentUrl,
            mode: (res.data?.mode as ConnectionMode) || params.mode,
            resumeToken: res.data?.resumeToken
          });
        };

        const onError = (err: any) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanup();
          if (!getRoomState()) {
            disconnectSocket(false);
          }
          const code = err?.code || 'ERR_ROOM_NOT_FOUND';
          resolve({ success: false, error: code, code });
        };

        s.once('JOIN_ROOM_SUCCESS', onSuccess);
        s.once('ERROR', onError);
      });
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'ERR_SERVER_UNREACHABLE',
        code: 'ERR_SERVER_UNREACHABLE'
      };
    }
  }

  public sendSyncState(roomId: string, syncData: SyncData, targetGuestSocketId?: string): void {
    const s = getSocket();
    if (s) {
      s.emit('SYNC_STATE', {
        event: 'SYNC_STATE',
        roomId,
        targetGuestSocketId,
        data: syncData
      });
    }
  }

  public sendRedirectRoom(roomId: string, targetUrl: string, allowUniversal: boolean): void {
    const s = getSocket();
    if (s) {
      s.emit('REDIRECT_ROOM', {
        event: 'REDIRECT_ROOM',
        roomId,
        data: {
          targetUrl,
          allowUniversal
        }
      });
    }
  }

  public sendTogglePermission(roomId: string, allowGuestControl: boolean): void {
    const s = getSocket();
    if (s) {
      s.emit('TOGGLE_PERMISSION', {
        event: 'TOGGLE_PERMISSION',
        roomId,
        data: { allowGuestControl }
      });
    }
  }

  public sendRequestInitSync(roomId: string): void {
    const s = getSocket();
    if (s && s.connected) {
      s.emit('REQUEST_INIT_SYNC', {
        event: 'REQUEST_INIT_SYNC',
        roomId
      });
    }
  }

  public async disconnect(graceful: boolean): Promise<void> {
    disconnectSocket(graceful);
  }

  public async checkHealth(room: RoomStateInfo, now: number = Date.now()): Promise<TransportHealthResult> {
    const s = getSocket();
    if (s && s.connected && room.connectionStatus === 'CONNECTED') {
      return { healthy: true };
    }
    if (isSessionStale(room, now)) {
      return { healthy: false, shouldTeardown: true };
    }
    const isAlreadyReconnecting = Boolean(s && (s as any).active && !s.connected);
    if (isAlreadyReconnecting) {
      return { healthy: false, reconnecting: true };
    }
    if (room.serverUrl && (!s || !s.connected)) {
      return { healthy: false, shouldReconnect: true };
    }
    return { healthy: false };
  }

  public async reconnect(room: RoomStateInfo): Promise<void> {
    if (!room.serverUrl) return;
    room.connectionStatus = 'RECONNECTING';
    await initSocketConnection(room.serverUrl);
  }
}
