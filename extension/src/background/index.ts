import {
  ConnectionMode,
  ExtensionMessage,
  PlaybackConflictState,
  RoomStateInfo,
  getCanonicalVideoUrl,
  getVideoIdentifier,
  isNonVideoBrowsePage,
  validateSyncData
} from '../types/protocol';
import { HOST_WHITELIST, isPlatformPermitted, isUniversalSupportedUrl } from '../platforms';
import { DEFAULT_SERVER_URL } from '../config';
import { sanitizeLog } from '../utils/sanitize';
import { parseConnectionCode, formatShareCode } from '../utils/connectionParser';
import {
  buildUnifiedDiagnosticReport,
  recordContentionDiagnostic,
  recordDiagnosticEvent
} from './modules/diagnostics';
import {
  ensureSessionHydrated,
  getCandidatesUnlocked,
  getRoomState,
  getUserId,
  isSessionStale,
  persistRoomSession,
  setRoomState,
  touchRoomPlaybackActivity,
  touchRoomSessionActivity
} from './modules/session';
import { clearBadgeAndResetSession, initKeepAliveListeners, setIdleAutoLeaveHandler, syncKeepAliveAlarm } from './modules/keepAlive';
import { closeOffscreenDocument, hasOffscreenDocument, sendOffscreenMessage } from './modules/offscreenManager';
import {
  broadcastRoomState,
  broadcastToVideoTabs,
  isUrlAllowed,
  reinjectExistingVideoTabs,
  syncJoinRequestBadge,
  verifyAndRedirect
} from './modules/redirector';
import { disconnectSocket, getSocket, initSocketConnection } from './modules/socketClient';

// 規格 5.1 安全白名單單一真理來源 (由 platforms.ts 統一維護並轉匯出供相容性引用)
export { HOST_WHITELIST };
export { isUrlAllowed, verifyAndRedirect };

function performGracefulLeave(): void {
  const activeRoom = getRoomState();
  const wasP2P = activeRoom?.mode === 'P2P';
  disconnectSocket(true);
  clearBadgeAndResetSession(true);

  if (wasP2P) {
    // 等待 Offscreen 完成 ROOM_CLOSED / GUEST_LEFT 優雅通知並沖刷 DataChannel 後再關閉 Offscreen Document
    const gracefulClosePromise = chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_CLOSE_P2P',
        payload: { graceful: true }
      } as ExtensionMessage)
      .catch(() => {});
    const timeoutPromise = new Promise<void>((resolve) => setTimeout(resolve, 400));
    Promise.race([gracefulClosePromise, timeoutPromise]).finally(() => {
      closeOffscreenDocument().catch(() => {});
    });
  } else {
    closeOffscreenDocument().catch(() => {});
  }
}

const hydrateBackgroundSession = () =>
  ensureSessionHydrated({
    onRelaySessionRestored: (saved) => {
      syncKeepAliveAlarm(true);
      if (saved.serverUrl) {
        initSocketConnection(saved.serverUrl).catch((err) => {
          console.warn(
            '[Background] 喚醒恢復舊中繼工作階段連線失敗，自動放棄並靜默清理:',
            sanitizeLog(err?.message || err)
          );
          const latest = getRoomState();
          if (latest && latest.roomId === saved.roomId && latest.connectionStatus !== 'CONNECTED') {
            disconnectSocket(false);
            clearBadgeAndResetSession(true);
          }
        });
      }
    }
  });

// Service Worker 啟動時立即觸發非阻塞還原、保活監聽初始化與已開啟分頁之腳本自癒檢查
hydrateBackgroundSession().then(() => {
  reinjectExistingVideoTabs();
});
setIdleAutoLeaveHandler(() => {
  performGracefulLeave();
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    chrome.runtime
      .sendMessage({
        type: 'CS_CONNECTION_STATUS_CHANGED',
        payload: { code: 'ERR_ROOM_IDLE_TIMEOUT', error: 'ERR_ROOM_IDLE_TIMEOUT' }
      })
      .catch(() => {});
  }
});
initKeepAliveListeners(hydrateBackgroundSession);

if (typeof chrome !== 'undefined' && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    hydrateBackgroundSession().then(() => {
      reinjectExistingVideoTabs();
    });
  });
}

// 瀏覽器冷啟動：強制清除任何殘留之舊工作階段、Badge 與 Alarm，杜絕重開後回連上一次已斷線房間
if (typeof chrome !== 'undefined' && chrome.runtime?.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    console.log('[Background] 瀏覽器冷啟動，清除任何舊工作階段殘留');
    disconnectSocket(false);
    closeOffscreenDocument().catch(() => {});
    clearBadgeAndResetSession(false);
  });
}

// 最後一個瀏覽器視窗關閉時（含 Windows Edge 背景常駐／Startup Boost 情境），自動執行優雅退房
if (typeof chrome !== 'undefined' && chrome.windows?.onRemoved && chrome.windows?.getAll) {
  chrome.windows.onRemoved.addListener(() => {
    chrome.windows.getAll({}, (windows) => {
      if (Array.isArray(windows) && windows.length === 0 && getRoomState()) {
        console.log('[Background] 偵測到最後一個瀏覽器視窗已關閉，自動執行優雅退房清理工作階段');
        performGracefulLeave();
      }
    });
  });
}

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
 * 解析複合分享碼 (RoomID|Base64(ServerURL))
 */
export function parseShareCode(inputCode: string): { roomId: string; serverUrl: string; mode: ConnectionMode } {
  const parsed = parseConnectionCode(inputCode, 'DEFAULT', DEFAULT_SERVER_URL);
  return {
    roomId: parsed.roomId,
    serverUrl: parsed.serverUrl || DEFAULT_SERVER_URL,
    mode: parsed.mode
  };
}

function handleCreateRoom(payload: any, sendResponse: (res: any) => void): void {
  const mode: ConnectionMode = payload?.mode || 'DEFAULT';
  const serverUrl = payload?.customServerUrl || DEFAULT_SERVER_URL;
  const cleanUrl = sanitizeRoomInitialUrl(payload?.currentUrl);
  const userId = getUserId();
  const candidatesUnlocked = getCandidatesUnlocked();
  const defaultAllowGuestControl = Boolean(payload?.allowGuestControl ?? payload?.defaultAllowGuestControl);

  if (mode === 'P2P') {
    sendOffscreenMessage({
      type: 'OFFSCREEN_PEER_CREATE_ROOM',
      payload: { userId, allowGuestControl: defaultAllowGuestControl }
    } as ExtensionMessage)
      .then((res) => {
        if (res?.success) {
          const compositeCode = formatShareCode('P2P', res.roomId);
          const now = Date.now();
          const nextState: RoomStateInfo = {
            roomId: res.roomId,
            isHost: true,
            allowGuestControl: defaultAllowGuestControl,
            serverUrl: 'P2P',
            currentUrl: cleanUrl,
            mode: 'P2P',
            p2pStatus: 'CONNECTED',
            connectionStatus: 'CONNECTED',
            connectedPeerCount: 1,
            pendingJoinRequests: [],
            compositeCode,
            lastActiveAt: now,
            lastPlaybackActivityAt: now,
            idleSince: now
          };
          setRoomState(nextState);
          persistRoomSession(nextState);
          syncKeepAliveAlarm(true);
          sendOffscreenMessage({
            type: 'OFFSCREEN_UPDATE_PERMISSION',
            payload: { allowGuestControl: defaultAllowGuestControl }
          } as ExtensionMessage).catch(() => {});
          broadcastRoomState(nextState);
          sendResponse({
            success: true,
            compositeCode,
            roomId: res.roomId,
            roomState: nextState
          });
        } else {
          const errCode = res?.error || 'ERR_P2P_SIGNAL_FAILED';
          sendResponse({ success: false, error: errCode, code: errCode });
        }
      })
      .catch((err) => {
        sendResponse({ success: false, error: err?.message || 'ERR_P2P_SIGNAL_FAILED', code: 'ERR_P2P_SIGNAL_FAILED' });
      });
    return;
  }

  initSocketConnection(serverUrl)
    .then((s) => {
      s.emit('CREATE_ROOM', {
        event: 'CREATE_ROOM',
        data: {
          userId,
          currentUrl: cleanUrl,
          isSelfHosted: mode === 'CUSTOM_IP' || !!payload?.customServerUrl,
          mode,
          customServerUrl: mode === 'CUSTOM_IP' ? serverUrl : undefined,
          language: payload?.language,
          allowUniversal: candidatesUnlocked,
          allowGuestControl: defaultAllowGuestControl
        }
      });

      let createSettled = false;
      const cleanupCreateListeners = () => {
        s.off('CREATE_ROOM_SUCCESS', onCreateSuccess);
        s.off('ERROR', onCreateError);
      };

      const createTimer = setTimeout(() => {
        if (createSettled) return;
        createSettled = true;
        cleanupCreateListeners();
        if (!getRoomState()) {
          disconnectSocket(false);
        }
        sendResponse({ success: false, error: 'ERR_SERVER_TIMEOUT', code: 'ERR_SERVER_TIMEOUT' });
      }, 6000);

      const onCreateSuccess = (res: any) => {
        if (createSettled) return;
        createSettled = true;
        clearTimeout(createTimer);
        cleanupCreateListeners();
        const compositeCode = formatShareCode(mode, res.roomId, serverUrl);
        const resolvedAllowGuestControl = Boolean(res.data?.allowGuestControl) || defaultAllowGuestControl;
        if (defaultAllowGuestControl && !res.data?.allowGuestControl) {
          s.emit('TOGGLE_PERMISSION', {
            event: 'TOGGLE_PERMISSION',
            roomId: res.roomId,
            data: { allowGuestControl: true }
          });
        }
        const now = Date.now();
        const nextState: RoomStateInfo = {
          roomId: res.roomId,
          isHost: true,
          allowGuestControl: resolvedAllowGuestControl,
          serverUrl,
          currentUrl: cleanUrl,
          mode,
          p2pStatus: undefined,
          connectionStatus: 'CONNECTED',
          connectedPeerCount: 1,
          compositeCode,
          resumeToken: res.data?.resumeToken,
          lastActiveAt: now,
          lastPlaybackActivityAt: now,
          idleSince: now
        };
        setRoomState(nextState);
        persistRoomSession(nextState);
        syncKeepAliveAlarm(true);

        broadcastToVideoTabs({
          type: 'CS_ROOM_STATE_CHANGED',
          payload: nextState
        });

        sendResponse({ success: true, compositeCode, roomId: res.roomId, roomState: nextState });
      };

      const onCreateError = (err: any) => {
        if (createSettled) return;
        createSettled = true;
        clearTimeout(createTimer);
        cleanupCreateListeners();
        if (!getRoomState()) {
          disconnectSocket(false);
        }
        const code = err?.code || 'ERR_UNKNOWN';
        sendResponse({ success: false, error: code, code });
      };

      s.once('CREATE_ROOM_SUCCESS', onCreateSuccess);
      s.once('ERROR', onCreateError);
    })
    .catch((err) => {
      console.warn('[Background] BG_CREATE_ROOM 失敗:', sanitizeLog(err?.message || err));
      sendResponse({ success: false, error: err?.message || 'ERR_SERVER_UNREACHABLE', code: err?.message || 'ERR_SERVER_UNREACHABLE' });
    });
}

function handleJoinRoom(payload: any, sendResponse: (res: any) => void): void {
  const rawInput = payload?.shareCode ? String(payload.shareCode).trim() : '';
  const fallbackMode: ConnectionMode = payload?.mode || 'P2P';
  const parsed = parseConnectionCode(rawInput, fallbackMode, DEFAULT_SERVER_URL);
  const { roomId, serverUrl, mode } = parsed;
  const userId = getUserId();

  if (!roomId) {
    sendResponse({ success: false, error: 'ERR_INVALID_CODE', code: 'ERR_INVALID_CODE' });
    return;
  }

  if (mode === 'P2P') {
    sendOffscreenMessage({
      type: 'OFFSCREEN_PEER_JOIN_ROOM',
      payload: { roomId, userId }
    } as ExtensionMessage)
      .then((res) => {
        if (res?.success) {
          const existingState = getRoomState();
          // 若在回調抵達前已收到核准訊號，避免被覆蓋為 awaitingApproval: true
          if (!existingState || existingState.p2pStatus !== 'CONNECTED') {
            const nextState: RoomStateInfo = {
              roomId: res.roomId,
              isHost: false,
              allowGuestControl: false,
              serverUrl: 'P2P',
              mode: 'P2P',
              p2pStatus: 'CONNECTING',
              connectionStatus: 'CONNECTED',
              guestAwaitingApproval: true,
              connectedPeerCount: 1,
              compositeCode: formatShareCode('P2P', res.roomId)
            };
            setRoomState(nextState);
            persistRoomSession(nextState);
          }
          syncKeepAliveAlarm(true);
          const latestState = getRoomState();
          broadcastToVideoTabs({
            type: 'CS_ROOM_STATE_CHANGED',
            payload: latestState
          });
          sendResponse({ success: true, roomId: res.roomId, roomState: latestState });
        } else {
          const errCode = res?.error || 'ERR_P2P_SIGNAL_FAILED';
          sendResponse({ success: false, error: errCode, code: errCode });
        }
      })
      .catch((err) => {
        sendResponse({ success: false, error: err?.message || 'ERR_P2P_SIGNAL_FAILED', code: 'ERR_P2P_SIGNAL_FAILED' });
      });
    return;
  }

  initSocketConnection(serverUrl)
    .then((s) => {
      const existingState = getRoomState();
      s.emit('JOIN_ROOM', {
        event: 'JOIN_ROOM',
        roomId,
        data: {
          userId,
          mode,
          language: payload?.language,
          resumeToken: existingState?.roomId === roomId ? existingState.resumeToken : undefined
        }
      });

      let joinSettled = false;
      const cleanupJoinListeners = () => {
        s.off('JOIN_ROOM_SUCCESS', onJoinSuccess);
        s.off('ERROR', onJoinError);
      };

      const joinTimer = setTimeout(() => {
        if (joinSettled) return;
        joinSettled = true;
        cleanupJoinListeners();
        if (!getRoomState()) {
          disconnectSocket(false);
        }
        sendResponse({ success: false, error: 'ERR_SERVER_TIMEOUT', code: 'ERR_SERVER_TIMEOUT' });
      }, 6000);

      const onJoinSuccess = (res: any) => {
        if (joinSettled) return;
        joinSettled = true;
        clearTimeout(joinTimer);
        cleanupJoinListeners();
        const actualMode: ConnectionMode = res.data?.mode || mode;
        const now = Date.now();

        const nextState: RoomStateInfo = {
          roomId: res.roomId,
          isHost: res.data?.isHost ?? false,
          allowGuestControl: Boolean(res.data?.allowGuestControl),
          serverUrl,
          currentUrl: getCanonicalVideoUrl(res.data?.currentUrl),
          mode: actualMode,
          p2pStatus: undefined,
          connectionStatus: 'CONNECTED',
          connectedPeerCount: 0,
          compositeCode: formatShareCode(actualMode, res.roomId, serverUrl),
          resumeToken: res.data?.resumeToken,
          lastActiveAt: now,
          lastPlaybackActivityAt: now
        };
        setRoomState(nextState);
        persistRoomSession(nextState);
        syncKeepAliveAlarm(true);

        if (!nextState.isHost && nextState.currentUrl) {
          verifyAndRedirect(nextState.currentUrl);
        }

        broadcastToVideoTabs({
          type: 'CS_ROOM_STATE_CHANGED',
          payload: nextState
        });

        sendResponse({ success: true, roomId: res.roomId, roomState: nextState });
      };

      const onJoinError = (err: any) => {
        if (joinSettled) return;
        joinSettled = true;
        clearTimeout(joinTimer);
        cleanupJoinListeners();
        if (!getRoomState()) {
          disconnectSocket(false);
        }
        const code = err?.code || 'ERR_ROOM_NOT_FOUND';
        sendResponse({ success: false, error: code, code });
      };

      s.once('JOIN_ROOM_SUCCESS', onJoinSuccess);
      s.once('ERROR', onJoinError);
    })
    .catch((err) => {
      sendResponse({ success: false, error: err?.message || 'ERR_SERVER_UNREACHABLE', code: 'ERR_SERVER_UNREACHABLE' });
    });
}

function handleOffscreenDataReceived(syncData: any): void {
  if (!syncData || typeof syncData !== 'object') return;
  const currentRoomState = getRoomState();

  // 房主端二重防禦：若房主已關閉觀眾控制，且為播放操作，直接忽略
  if (currentRoomState?.isHost && !currentRoomState.allowGuestControl && syncData.action) {
    console.warn('[Background Security Drop] 房主已關閉觀眾操作，忽略 DataChannel 傳入的播放操作');
    return;
  }

  // 觀眾端不可發起 REDIRECT_ROOM 或 TOGGLE_PERMISSION
  if (currentRoomState?.isHost && (syncData.type === 'REDIRECT_ROOM' || syncData.type === 'TOGGLE_PERMISSION')) {
    console.warn('[Background Security Drop] 拒絕處理 DataChannel 傳入之偽造特權指令:', sanitizeLog(syncData.type));
    return;
  }

  if (syncData.action) {
    const validated = validateSyncData(syncData, !currentRoomState?.isHost);
    if (!validated) {
      console.warn('[Background Security Drop] 捨棄校驗失敗的 DataChannel 播放同步封包');
      return;
    }
    if (validated.action !== 'HEARTBEAT' || validated.paused === false) {
      touchRoomPlaybackActivity(currentRoomState);
    } else {
      touchRoomSessionActivity(currentRoomState);
    }
    // 觀眾端若收到合法房主心跳或初始無目標頁之有效 videoUrl，自動校準房間 currentUrl 並同步 Popup
    if (
      currentRoomState &&
      !currentRoomState.isHost &&
      validated.videoUrl &&
      isUrlAllowed(validated.videoUrl) &&
      !isNonVideoBrowsePage(validated.videoUrl) &&
      (validated.action === 'HEARTBEAT' ||
        !currentRoomState.currentUrl ||
        isNonVideoBrowsePage(currentRoomState.currentUrl))
    ) {
      if (getVideoIdentifier(currentRoomState.currentUrl) !== getVideoIdentifier(validated.videoUrl)) {
        currentRoomState.currentUrl = validated.videoUrl;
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
      payload: { data: validated }
    });
  } else if (syncData.type === 'REDIRECT_ROOM') {
    const cleanTarget = getCanonicalVideoUrl(syncData.targetUrl);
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
    broadcastRoomState(currentRoomState);
  } else if (syncData.type === 'TOGGLE_PERMISSION') {
    const allow = Boolean(syncData.allowGuestControl);
    if (currentRoomState) {
      currentRoomState.allowGuestControl = allow;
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
      payload: { allowGuestControl: allow }
    });
  } else if (syncData.type === 'SYNC_SEQ_ACK' && typeof syncData.seq === 'number') {
    broadcastToVideoTabs({
      type: 'CS_SYNC_SEQ_ACK',
      payload: syncData
    });
  } else if (syncData.type === 'REQUEST_INIT_SYNC') {
    if (currentRoomState?.isHost) {
      broadcastToVideoTabs({
        type: 'CS_REQUEST_CURRENT_STATE',
        payload: {
          targetGuestSocketId: syncData.requesterPeerId
        }
      });
    }
  }
}

// ----------------------------------------------------
// Message 監聽器 (來自 Popup, Content Script 與 Offscreen)
// ----------------------------------------------------
if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((request: ExtensionMessage, sender, sendResponse) => {
    const { type, payload } = request;

    switch (type) {
      case 'BG_CREATE_ROOM': {
        hydrateBackgroundSession().then(() => handleCreateRoom(payload, sendResponse));
        return true;
      }

      case 'BG_JOIN_ROOM': {
        hydrateBackgroundSession().then(() => handleJoinRoom(payload, sendResponse));
        return true;
      }

      case 'BG_SYNC_STATE': {
        const syncData = payload?.data ?? (request as any).data;
        const targetGuestSocketId = payload?.targetGuestSocketId ?? (request as any).targetGuestSocketId;
        if (!syncData) break;

        hydrateBackgroundSession().then(() => {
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
            sender.tab?.url &&
            !isNonVideoBrowsePage(sender.tab.url)
          ) {
            room.currentUrl = getCanonicalVideoUrl(sender.tab.url);
            persistRoomSession(room);
            broadcastRoomState(room);
          }

          if (sender.tab?.url && !isNonVideoBrowsePage(sender.tab.url) && !syncData.videoUrl) {
            syncData.videoUrl = getCanonicalVideoUrl(sender.tab.url);
          }

          if (sender.tab?.url && room.currentUrl && !isNonVideoBrowsePage(room.currentUrl)) {
            const senderVideoId = getVideoIdentifier(sender.tab.url);
            const roomVideoId = getVideoIdentifier(room.currentUrl);
            if (senderVideoId && roomVideoId && senderVideoId !== roomVideoId) {
              if (!(room.isHost && sender.tab.active && !isNonVideoBrowsePage(sender.tab.url))) {
                console.log(`[Background] 捨棄來自非當前房間目標影片分頁的同步事件 (${sanitizeLog(sender.tab.url)})`);
                return;
              }
            }
          }

          if (room.mode === 'P2P') {
            chrome.runtime
              .sendMessage({
                type: 'OFFSCREEN_SEND_DATA',
                payload: syncData,
                targetPeerId: targetGuestSocketId
              } as ExtensionMessage)
              .catch(() => {});
          } else {
            const socket = getSocket();
            if (socket) {
              socket.emit('SYNC_STATE', {
                event: 'SYNC_STATE',
                roomId: room.roomId,
                targetGuestSocketId,
                data: syncData
              });
            }
          }
        });
        break;
      }

      case 'BG_REDIRECT_ROOM': {
        const rawTargetUrl = payload?.targetUrl ?? (request as any).targetUrl;
        if (!rawTargetUrl || typeof rawTargetUrl !== 'string') {
          sendResponse({ success: false, error: 'ERR_INVALID_CODE', code: 'ERR_INVALID_CODE' });
          return true;
        }
        hydrateBackgroundSession().then(() => {
          const currentRoomState = getRoomState();
          if (currentRoomState && currentRoomState.isHost) {
            const cleanTarget = getCanonicalVideoUrl(rawTargetUrl);
            if (!isUrlAllowed(cleanTarget)) {
              verifyAndRedirect(cleanTarget);
              sendResponse({ success: false, error: 'ERR_UNAUTHORIZED_URL', code: 'ERR_UNAUTHORIZED_URL' });
              return;
            }
            currentRoomState.currentUrl = cleanTarget;
            touchRoomPlaybackActivity(currentRoomState);
            persistRoomSession(currentRoomState);
            verifyAndRedirect(cleanTarget);
            broadcastToVideoTabs({
              type: 'CS_ROOM_STATE_CHANGED',
              payload: currentRoomState
            });

            if (currentRoomState.mode === 'P2P') {
              chrome.runtime
                .sendMessage({
                  type: 'OFFSCREEN_SEND_DATA',
                  payload: {
                    type: 'REDIRECT_ROOM',
                    targetUrl: cleanTarget
                  }
                } as ExtensionMessage)
                .catch(() => {});
            }

            const socket = getSocket();
            if (socket) {
              socket.emit('REDIRECT_ROOM', {
                event: 'REDIRECT_ROOM',
                roomId: currentRoomState.roomId,
                data: {
                  targetUrl: cleanTarget,
                  allowUniversal: getCandidatesUnlocked()
                }
              });
            }
            sendResponse({ success: true });
          } else {
            sendResponse({ success: false, error: 'ERR_HOST_ONLY', code: 'ERR_HOST_ONLY' });
          }
        });
        return true;
      }

      case 'BG_NAVIGATE_TO_ROOM_VIDEO': {
        hydrateBackgroundSession().then(async () => {
          const currentRoomState = getRoomState();
          const rawUrl = currentRoomState?.currentUrl || '';
          const cleanTarget = rawUrl ? getCanonicalVideoUrl(rawUrl) : '';
          if (!cleanTarget) {
            sendResponse({ success: false, error: 'ERR_INVALID_CODE', code: 'ERR_INVALID_CODE' });
            return;
          }
          if (!isUrlAllowed(cleanTarget)) {
            await verifyAndRedirect(cleanTarget);
            sendResponse({ success: false, error: 'ERR_UNAUTHORIZED_URL', code: 'ERR_UNAUTHORIZED_URL' });
            return;
          }
          const redirected = await verifyAndRedirect(cleanTarget);
          sendResponse({
            success: redirected,
            targetUrl: cleanTarget,
            ...(redirected ? {} : { error: 'ERR_UNAUTHORIZED_URL', code: 'ERR_UNAUTHORIZED_URL' })
          });
        });
        return true;
      }

      case 'BG_TOGGLE_PERMISSION': {
        hydrateBackgroundSession().then(() => {
          const currentRoomState = getRoomState();
          if (currentRoomState && currentRoomState.isHost) {
            currentRoomState.allowGuestControl = Boolean(payload?.allowGuestControl);
            persistRoomSession(currentRoomState);
            broadcastToVideoTabs({
              type: 'CS_PERMISSION_UPDATED',
              payload: { allowGuestControl: currentRoomState.allowGuestControl }
            });

            if (currentRoomState.mode === 'P2P') {
              chrome.runtime
                .sendMessage({
                  type: 'OFFSCREEN_UPDATE_PERMISSION',
                  payload: { allowGuestControl: currentRoomState.allowGuestControl }
                } as ExtensionMessage)
                .catch(() => {});

              if (currentRoomState.p2pStatus === 'CONNECTED') {
                chrome.runtime
                  .sendMessage({
                    type: 'OFFSCREEN_SEND_DATA',
                    payload: {
                      type: 'TOGGLE_PERMISSION',
                      allowGuestControl: currentRoomState.allowGuestControl
                    }
                  } as ExtensionMessage)
                  .catch(() => {});
              }
            }

            const socket = getSocket();
            if (socket) {
              socket.emit('TOGGLE_PERMISSION', {
                event: 'TOGGLE_PERMISSION',
                roomId: currentRoomState.roomId,
                data: { allowGuestControl: currentRoomState.allowGuestControl }
              });
            }
            sendResponse({ success: true });
          } else {
            sendResponse({ success: false, error: 'ERR_HOST_ONLY', code: 'ERR_HOST_ONLY' });
          }
        });
        return true;
      }

      case 'BG_LEAVE_ROOM': {
        performGracefulLeave();
        sendResponse({ success: true });
        break;
      }

      case 'BG_APPROVE_JOIN_REQUEST': {
        hydrateBackgroundSession().then(() => {
          const currentRoomState = getRoomState();
          sendOffscreenMessage({
            type: 'OFFSCREEN_APPROVE_JOIN_REQUEST',
            payload: {
              requestId: payload.requestId,
              hostCurrentUrl: currentRoomState?.currentUrl
            }
          } as ExtensionMessage).then(() => {
            const latestRoom = getRoomState();
            if (latestRoom?.pendingJoinRequests) {
              latestRoom.pendingJoinRequests = latestRoom.pendingJoinRequests.filter(
                (r) => r.requestId !== payload.requestId
              );
              persistRoomSession(latestRoom);
              syncJoinRequestBadge(latestRoom.pendingJoinRequests);
              broadcastRoomState(latestRoom);
            }
            // 房主核准觀眾後，分階段延遲主動推播當前影片時間與播放狀態，兼顧已就緒與導航載入中之觀眾對齊
            for (const delay of [600, 1800]) {
              setTimeout(() => {
                if (getRoomState()?.isHost) {
                  broadcastToVideoTabs({
                    type: 'CS_REQUEST_CURRENT_STATE',
                    payload: {}
                  });
                }
              }, delay);
            }
            sendResponse({ success: true });
          });
        });
        return true;
      }

      case 'BG_REJECT_JOIN_REQUEST': {
        hydrateBackgroundSession().then(() => {
          sendOffscreenMessage({
            type: 'OFFSCREEN_REJECT_JOIN_REQUEST',
            payload: { requestId: payload.requestId }
          } as ExtensionMessage).then(() => {
            const latestRoom = getRoomState();
            if (latestRoom?.pendingJoinRequests) {
              latestRoom.pendingJoinRequests = latestRoom.pendingJoinRequests.filter(
                (r) => r.requestId !== payload.requestId
              );
              persistRoomSession(latestRoom);
              syncJoinRequestBadge(latestRoom.pendingJoinRequests);
              broadcastRoomState(latestRoom);
            }
            sendResponse({ success: true });
          });
        });
        return true;
      }

      case 'BG_REQUEST_INIT_SYNC': {
        hydrateBackgroundSession().then(() => {
          const currentRoomState = getRoomState();
          if (currentRoomState && !currentRoomState.isHost) {
            if (currentRoomState.mode === 'P2P') {
              chrome.runtime
                .sendMessage({
                  type: 'OFFSCREEN_SEND_DATA',
                  payload: { type: 'REQUEST_INIT_SYNC' }
                } as ExtensionMessage)
                .catch(() => {});
            } else {
              const socket = getSocket();
              if (socket && socket.connected) {
                socket.emit('REQUEST_INIT_SYNC', {
                  event: 'REQUEST_INIT_SYNC',
                  roomId: currentRoomState.roomId
                });
              }
            }
          }
          sendResponse({ success: true });
        });
        return true;
      }

      case 'CS_JOIN_REQUESTS_UPDATED': {
        const currentRoomState = getRoomState();
        if (currentRoomState) {
          const requests = payload?.pendingRequests || [];
          currentRoomState.pendingJoinRequests = requests;
          syncJoinRequestBadge(requests);
          broadcastRoomState(currentRoomState);
        }
        break;
      }

      case 'GET_ROOM_STATE': {
        const tabUrl = sender.tab?.url;
        hydrateBackgroundSession().then(async () => {
          let roomState = getRoomState();
          if (roomState) {
            const isDisconnectedOrReconnecting =
              roomState.connectionStatus === 'DISCONNECTED' || roomState.connectionStatus === 'RECONNECTING';
            if (isDisconnectedOrReconnecting && isSessionStale(roomState)) {
              console.log('[Background] GET_ROOM_STATE 偵測到逾時斷線工作階段 (>3 分鐘)，自動靜默重置');
              disconnectSocket(false);
              clearBadgeAndResetSession(true);
              roomState = null;
            } else if (roomState.mode === 'P2P') {
              const canCheckOffscreen = Boolean((chrome as any)?.offscreen?.hasDocument);
              const offscreenAlive = canCheckOffscreen ? await hasOffscreenDocument() : true;
              if (
                !offscreenAlive ||
                roomState.p2pStatus === 'DISCONNECTED' ||
                roomState.connectionStatus === 'DISCONNECTED' ||
                isSessionStale(roomState)
              ) {
                console.log('[Background] GET_ROOM_STATE 偵測到 P2P 連線/Offscreen 已失效，自動靜默清房');
                clearBadgeAndResetSession(true);
                roomState = null;
              }
            }
          }
          sendResponse({
            roomState,
            userId: getUserId(),
            compositeCode: roomState?.compositeCode,
            tabUrl
          });
        });
        return true;
      }

      case 'BG_PLAYBACK_CONFLICT_DETECTED': {
        hydrateBackgroundSession().then(() => {
          const currentRoomState = getRoomState();
          if (!currentRoomState || !payload) {
            sendResponse({ success: false });
            return;
          }
          const rawConflict = payload as PlaybackConflictState;
          const cleanHost = String(rawConflict.hostname || 'unknown')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9.-]/g, '')
            .slice(0, 80) || 'unknown';
          const cleanPlatform = sanitizeLog(rawConflict.platformId || 'unknown', 32) || 'unknown';
          const sanitizedConflict: PlaybackConflictState = {
            detected: Boolean(rawConflict.detected),
            platformId: cleanPlatform,
            hostname: cleanHost,
            reversalCount: Math.max(0, Math.min(9999, Number(rawConflict.reversalCount) || 0)),
            circuitBreakerActive: Boolean(rawConflict.circuitBreakerActive),
            lastDetectedAt: Number(rawConflict.lastDetectedAt) || Date.now(),
            dismissed: currentRoomState.playbackConflict?.dismissed ?? false,
            recentEvents: Array.isArray(rawConflict.recentEvents)
              ? rawConflict.recentEvents.slice(-15).map((evt) => ({
                  timestamp: Number(evt?.timestamp) || Date.now(),
                  type: evt?.type || 'UNPROMPTED_STATE_FLIP',
                  platformId: cleanPlatform,
                  hostname: cleanHost,
                  expectedState: evt?.expectedState || 'IDLE',
                  observedAction: evt?.observedAction || 'PLAY',
                  deltaMs: Math.max(0, Math.min(60000, Number(evt?.deltaMs) || 0)),
                  hadRecentUserInput: Boolean(evt?.hadRecentUserInput)
                }))
              : []
          };
          currentRoomState.playbackConflict = sanitizedConflict;
          recordContentionDiagnostic(sanitizedConflict);
          persistRoomSession(currentRoomState);
          broadcastRoomState(currentRoomState);
          sendResponse({ success: true });
        });
        return true;
      }

      case 'BG_DISMISS_PLAYBACK_CONFLICT': {
        hydrateBackgroundSession().then(() => {
          const currentRoomState = getRoomState();
          if (currentRoomState?.playbackConflict) {
            currentRoomState.playbackConflict = {
              ...currentRoomState.playbackConflict,
              dismissed: true
            };
            recordDiagnosticEvent('CONTENTION', 'CONFLICT_BANNER_DISMISSED');
            persistRoomSession(currentRoomState);
            broadcastRoomState(currentRoomState);
          }
          sendResponse({ success: true });
        });
        return true;
      }

      case 'GET_DIAGNOSTIC_REPORT':
      case 'GET_P2P_DIAGNOSTIC': {
        hydrateBackgroundSession().then(() => {
          const currentRoomState = getRoomState();
          const requestedCategory =
            payload?.category === 'PLATFORM_COMPAT' ||
            payload?.category === 'SYNC_BEHAVIOR' ||
            payload?.category === 'P2P_CONNECTION'
              ? payload.category
              : undefined;
          const requestedMode =
            payload?.mode === 'P2P' || payload?.mode === 'DEFAULT' || payload?.mode === 'CUSTOM_IP'
              ? payload.mode
              : undefined;
          const requestedCode = typeof payload?.errorCode === 'string' ? payload.errorCode : undefined;
          const requestedHostname = typeof payload?.hostname === 'string' ? payload.hostname : undefined;
          const requestedPlatformId = typeof payload?.platformId === 'string' ? payload.platformId : undefined;
          const requestedIsSupported =
            typeof payload?.isSupportedSite === 'boolean' ? payload.isSupportedSite : undefined;
          const requestedSummary = typeof payload?.userSummary === 'string' ? payload.userSummary : undefined;

          const needsP2POffscreen =
            requestedCategory === 'P2P_CONNECTION' ||
            (currentRoomState?.mode || requestedMode) === 'P2P' ||
            (typeof requestedCode === 'string' && requestedCode.startsWith('ERR_P2P'));

          if (!needsP2POffscreen) {
            const report = buildUnifiedDiagnosticReport({
              roomState: currentRoomState,
              category: requestedCategory,
              mode: requestedMode,
              errorCode: requestedCode,
              hostname: requestedHostname,
              platformId: requestedPlatformId,
              isSupportedSite: requestedIsSupported,
              userSummary: requestedSummary
            });
            sendResponse({ success: true, data: report });
            return;
          }

          sendOffscreenMessage({
            type: 'OFFSCREEN_GET_DIAGNOSTIC',
            payload: { errorCode: requestedCode }
          } as ExtensionMessage)
            .then((res) => {
              const p2pData = res?.success ? res?.data : undefined;
              const report = buildUnifiedDiagnosticReport({
                roomState: currentRoomState,
                category: requestedCategory,
                mode: requestedMode,
                errorCode: requestedCode,
                hostname: requestedHostname,
                platformId: requestedPlatformId,
                isSupportedSite: requestedIsSupported,
                userSummary: requestedSummary,
                p2pDiagnostic: p2pData,
                p2pMarkdown: p2pData?.markdownReport
              });
              sendResponse({ success: true, data: report });
            })
            .catch(() => {
              const report = buildUnifiedDiagnosticReport({
                roomState: currentRoomState,
                category: requestedCategory,
                mode: requestedMode,
                errorCode: requestedCode,
                hostname: requestedHostname,
                platformId: requestedPlatformId,
                isSupportedSite: requestedIsSupported,
                userSummary: requestedSummary
              });
              sendResponse({ success: true, data: report });
            });
        });
        return true;
      }

      case 'BG_P2P_GUEST_APPROVED': {
        hydrateBackgroundSession().then(() => {
          const currentRoomState = getRoomState();
          if (currentRoomState) {
            currentRoomState.p2pStatus = 'CONNECTED';
            currentRoomState.guestAwaitingApproval = false;
            currentRoomState.connectedPeerCount = payload?.memberCount || 2;
            if (typeof payload?.allowGuestControl === 'boolean') {
              currentRoomState.allowGuestControl = payload.allowGuestControl;
            }
            const prevUrl = currentRoomState.currentUrl;
            if (payload?.hostCurrentUrl) {
              const cleanHostUrl = getCanonicalVideoUrl(payload.hostCurrentUrl);
              if (isUrlAllowed(cleanHostUrl)) {
                currentRoomState.currentUrl = cleanHostUrl;
              } else {
                verifyAndRedirect(cleanHostUrl);
              }
            }
            persistRoomSession(currentRoomState);
            // 核心防轟炸：若網址未變更且已在 JOIN_ROOM_SUCCESS 階段校驗過，切勿重複執行 verifyAndRedirect 避免二次警報
            if (!currentRoomState.isHost && currentRoomState.currentUrl) {
              if (!prevUrl || prevUrl !== currentRoomState.currentUrl) {
                verifyAndRedirect(currentRoomState.currentUrl);
              }
            }
            broadcastRoomState(currentRoomState);
          }
          sendResponse({ success: true });
        });
        return true;
      }

      case 'CS_ROOM_STATE_CHANGED': {
        if (payload === null) {
          clearBadgeAndResetSession(true);
        } else if (payload) {
          const nextState: RoomStateInfo = {
            ...(getRoomState() || ({} as RoomStateInfo)),
            ...payload
          };
          setRoomState(nextState);
          persistRoomSession(nextState);
          syncKeepAliveAlarm(true);
          broadcastToVideoTabs({
            type: 'CS_ROOM_STATE_CHANGED',
            payload: nextState
          });
        }
        break;
      }

      case 'OFFSCREEN_P2P_STATUS': {
        const currentRoomState = getRoomState();
        if (currentRoomState) {
          if (currentRoomState.mode === 'P2P' && payload?.status === 'DISCONNECTED') {
            recordDiagnosticEvent('SESSION', 'P2P_DISCONNECTED_AUTO_LEAVE', `roomId=${currentRoomState.roomId}`);
            clearBadgeAndResetSession(true);
            break;
          }
          const prevCount = currentRoomState.connectedPeerCount ?? 1;
          currentRoomState.p2pStatus = payload.status;
          currentRoomState.connectedPeerCount = payload.peerCount;
          if (typeof payload.peerCount === 'number') {
            if (payload.peerCount >= 2 && prevCount <= 1) {
              currentRoomState.idleSince = undefined;
              currentRoomState.lastPlaybackActivityAt = Date.now();
            } else if (payload.peerCount <= 1 && prevCount >= 2 && !currentRoomState.idleSince) {
              currentRoomState.idleSince = Date.now();
            }
          }
          persistRoomSession(currentRoomState);
          broadcastRoomState(currentRoomState);
        }
        break;
      }

      case 'OFFSCREEN_DATA_RECEIVED': {
        handleOffscreenDataReceived(payload);
        break;
      }
    }
  });
}

// 監聽分頁載入完成：若處於 activeTab 通用模式且為外部網頁，安全嘗試注入 content.js；若已在房間內則主動推播房間狀態加速首連同步
if (typeof chrome !== 'undefined' && chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete' && tab?.url) {
      if (getCandidatesUnlocked() && isUniversalSupportedUrl(tab.url) && !isPlatformPermitted(tab.url)) {
        if (typeof (chrome as any).scripting !== 'undefined' && (chrome as any).scripting.executeScript) {
          (chrome as any).scripting
            .executeScript({
              target: { tabId },
              files: ['content.js']
            })
            .then(() => {
              setTimeout(() => {
                chrome.tabs.sendMessage(tabId, { type: 'CS_ACTIVATE_UNIVERSAL' }).catch(() => {});
              }, 120);
            })
            .catch(() => {});
        }
      }

      const activeRoom = getRoomState();
      if (activeRoom && (isPlatformPermitted(tab.url) || (getCandidatesUnlocked() && isUniversalSupportedUrl(tab.url)))) {
        setTimeout(() => {
          const latestRoom = getRoomState();
          if (latestRoom) {
            chrome.tabs
              .sendMessage(tabId, {
                type: 'CS_ROOM_STATE_CHANGED',
                payload: latestRoom,
                parentTabUrl: tab.url
              })
              .catch(() => {});
          }
        }, 200);
      }
    }
  });
}
