import { io, Socket } from 'socket.io-client';
import {
  RoomStateInfo,
  getCanonicalVideoUrl,
  getVideoIdentifier,
  isNonVideoBrowsePage,
  validateSyncData
} from '../../types/protocol';
import { APP_VERSION } from '../../version';
import { sanitizeLog } from '../../utils/sanitize';
import {
  getRoomState,
  getUserId,
  persistRoomSession,
  setRoomState,
  touchRoomPlaybackActivity,
  touchRoomSessionActivity
} from './session';
import { broadcastRoomState, broadcastToVideoTabs, isUrlAllowed, verifyAndRedirect } from './redirector';
import { syncKeepAliveAlarm } from './keepAlive';

let socket: Socket | null = null;
let memberCountSyncTimer: ReturnType<typeof setInterval> | null = null;
let rejoinVerifyTimer: ReturnType<typeof setTimeout> | null = null;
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
  setRoomState(null);
  persistRoomSession(null);
  syncKeepAliveAlarm(false);
  broadcastRoomState(null);
  if (code && NOTICE_POPUP_CODES.has(code) && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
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
 * 建立與維護 Socket.IO 中繼連線 (含斷線自動重連與房間回魂)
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

      // 若為斷線後的重新連線或 Service Worker 喚醒還原工作階段，維持 RECONNECTING 並主動發送 JOIN_ROOM 進行房間狀態回魂與存活核驗，僅於 JOIN_ROOM_SUCCESS 確認房間存活後才轉為 CONNECTED 並持久化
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
            setRoomState(null);
            persistRoomSession(null);
            syncKeepAliveAlarm(false);
            broadcastRoomState(null);
            disconnectSocket(false);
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
        currentRoomState.connectionStatus = 'RECONNECTING';
        broadcastRoomState(currentRoomState);
      }
    });

    // 接收 SYNC_STATE 訊息轉發至 Content Script（同步補齊中繼端 currentUrl 校準與播放活躍追蹤）
    newSocket.on('SYNC_STATE', (data) => {
      const currentRoomState = getRoomState();
      if (currentRoomState?.mode === 'P2P' && currentRoomState?.p2pStatus === 'CONNECTED') {
        return;
      }
      const syncPacket = data?.data || data;
      const checked = validateSyncData(syncPacket, true);
      if (!checked) {
        console.warn('[Background Security Drop] 捨棄格式無效的中繼 SYNC_STATE 封包');
        return;
      }

      // 規格 BS-11：僅主動操作與播放中心跳 (paused===false) 刷新播放活躍時間；paused===true 不重置 30 分鐘閒置計時
      if (checked.action !== 'HEARTBEAT' || checked.paused === false) {
        touchRoomPlaybackActivity(currentRoomState);
      } else {
        touchRoomSessionActivity(currentRoomState);
      }

      // 規格 BS-10：中繼觀眾端收到合法房主心跳或初始無目標頁之有效 videoUrl 時，自動校準房間 currentUrl 並同步 Popup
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
        payload: data?.data ? { ...data, data: checked } : checked
      });
    });

    // 接收伺服器權威序號 ACK，通知發起方 Content Script 推進 lastAppliedSeq (規格 4.2.3)
    newSocket.on('SYNC_SEQ_ACK', (ack) => {
      const currentRoomState = getRoomState();
      if (currentRoomState?.mode === 'P2P' && currentRoomState?.p2pStatus === 'CONNECTED') {
        return;
      }
      if (!ack || typeof ack.seq !== 'number') return;
      broadcastToVideoTabs({
        type: 'CS_SYNC_SEQ_ACK',
        payload: ack
      });
    });

    // 接收 REQUEST_CURRENT_STATE (Host 被要求回傳當前狀態給新觀眾或回魂觀眾)
    newSocket.on('REQUEST_CURRENT_STATE', (data) => {
      console.log('[Background] 收到 REQUEST_CURRENT_STATE，請 Host Content Script 報備進度');
      broadcastToVideoTabs({
        type: 'CS_REQUEST_CURRENT_STATE',
        payload: data
      });
    });

    // 接收 REDIRECT_ROOM 網頁跳轉（先通過白名單檢查，再寫入房間狀態，避免髒 URL 污染 session）
    newSocket.on('REDIRECT_ROOM', (data) => {
      console.log('[Background] 收到 REDIRECT_ROOM 網頁跳轉:', sanitizeLog(data?.data?.targetUrl));
      if (data?.data?.targetUrl) {
        const cleanTarget = getCanonicalVideoUrl(data.data.targetUrl);
        if (!isUrlAllowed(cleanTarget)) {
          verifyAndRedirect(cleanTarget);
          return;
        }
        const currentRoomState = getRoomState();
        if (currentRoomState) {
          currentRoomState.currentUrl = cleanTarget;
          touchRoomPlaybackActivity(currentRoomState);
          persistRoomSession(currentRoomState);
        }
        verifyAndRedirect(cleanTarget);
        broadcastToVideoTabs({
          type: 'CS_ROOM_STATE_CHANGED',
          payload: currentRoomState
        });
      }
    });

    // 接收 TOGGLE_PERMISSION 權限變更
    newSocket.on('TOGGLE_PERMISSION', (data) => {
      const currentRoomState = getRoomState();
      if (currentRoomState && data?.data) {
        currentRoomState.allowGuestControl = Boolean(data.data.allowGuestControl);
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
        payload: data?.data
      });
    });

    // 接收伺服器定時或即時人數校準通知
    newSocket.on('MEMBER_COUNT_UPDATED', (data: { count: number }) => {
      console.log('[Background] 收到伺服器人數校準更新:', data?.count);
      const currentRoomState = getRoomState();
      if (currentRoomState && typeof data?.count === 'number') {
        const prevCount = currentRoomState.connectedPeerCount ?? 1;
        currentRoomState.connectedPeerCount = data.count;
        if (data.count >= 2 && prevCount <= 1) {
          currentRoomState.idleSince = undefined;
          currentRoomState.lastPlaybackActivityAt = Date.now();
        } else if (data.count <= 1 && prevCount >= 2 && !currentRoomState.idleSince) {
          currentRoomState.idleSince = Date.now();
        }
        persistRoomSession(currentRoomState);
        broadcastRoomState(currentRoomState);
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

    // 接收回魂/重連成功事件 (適用於自動重連後的回應與角色校準)
    newSocket.on('JOIN_ROOM_SUCCESS', (res: any) => {
      clearRejoinVerifyTimer();
      console.log('[Background] 收到 JOIN_ROOM_SUCCESS (回魂/校準成功):', sanitizeLog(res?.roomId));
      const currentRoomState = getRoomState();
      if (currentRoomState && currentRoomState.roomId === res.roomId) {
        currentRoomState.isHost = Boolean(res.data?.isHost);
        currentRoomState.allowGuestControl = Boolean(res.data?.allowGuestControl);
        if (res.data?.currentUrl) {
          currentRoomState.currentUrl = getCanonicalVideoUrl(res.data.currentUrl);
        }
        if (res.data?.resumeToken) {
          currentRoomState.resumeToken = res.data.resumeToken;
        } else if (!res.data?.isHost) {
          currentRoomState.resumeToken = undefined;
        }
        currentRoomState.connectionStatus = 'CONNECTED';
        persistRoomSession(currentRoomState);
        broadcastRoomState(currentRoomState);
      }
    });

    // 接收 HOST_PRIVILEGE_GRANTED (原房主離線逾時換人，新房主獲頒權限與 Token)
    newSocket.on('HOST_PRIVILEGE_GRANTED', (res: { resumeToken?: string }) => {
      console.log('[Background] 收到 HOST_PRIVILEGE_GRANTED，被正式提升為房主');
      const currentRoomState = getRoomState();
      if (currentRoomState) {
        currentRoomState.isHost = true;
        if (res?.resumeToken) {
          currentRoomState.resumeToken = res.resumeToken;
        }
        persistRoomSession(currentRoomState);
        broadcastRoomState(currentRoomState);
      }
    });

    // 接收 HOST_CHANGED (原房主離線逾時轉移廣播，同步校準房間內成員之房主狀態)
    newSocket.on('HOST_CHANGED', (res: { newHostUserId?: string }) => {
      console.log('[Background] 收到 HOST_CHANGED 房主轉移通知:', sanitizeLog(res?.newHostUserId));
      const currentRoomState = getRoomState();
      if (currentRoomState && res?.newHostUserId) {
        currentRoomState.isHost = res.newHostUserId === getUserId();
        persistRoomSession(currentRoomState);
        broadcastRoomState(currentRoomState);
      }
    });

    // 監聽伺服器錯誤（終止型錯誤碼立即清房並斷線，杜絕孤兒連線與重連迴圈）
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
          console.warn(`[Background] 收到終止型通知 (${sanitizeLog(code || msg)})，自動重置房間並斷開連線: ${sanitizeLog(currentRoomState.roomId)}`);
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
        currentRoomState.connectionStatus = 'DISCONNECTED';
        broadcastRoomState(currentRoomState);
      }
    });
  });
}
