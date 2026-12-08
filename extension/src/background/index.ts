import {
  ConnectionMode,
  ExtensionMessage,
  PlaybackConflictState,
  RoomStateInfo,
  getCanonicalVideoUrl
} from '../types/protocol';
import { HOST_WHITELIST, isPlatformPermitted, isUniversalSupportedUrl } from '../platforms';
import { DEFAULT_SERVER_URL } from '../config';
import { sanitizeLog } from '../utils/sanitize';
import { parseConnectionCode } from '../utils/connectionParser';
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
  persistRoomSession,
  setRoomState
} from './modules/session';
import {
  initKeepAliveListeners,
  setIdleAutoLeaveHandler,
  setTransportHealthCheckHandler,
  syncKeepAliveAlarm
} from './modules/keepAlive';
import { sendOffscreenMessage } from './modules/offscreenManager';
import {
  broadcastRoomState,
  broadcastToVideoTabs,
  isUrlAllowed,
  reinjectExistingVideoTabs,
  verifyAndRedirect
} from './modules/redirector';
import { RelayTransport, initSocketConnection } from './modules/socketClient';
import { P2PTransport } from './modules/p2pTransport';
import { RoomCoordinator } from './modules/roomCoordinator';
import { clearPlaylistIntent, getValidPlaylistIntent, savePlaylistIntent } from './modules/playlistIntent';

// 規格 5.1 安全白名單單一真理來源 (由 platforms.ts 統一維護並轉匯出供相容性引用)
export { HOST_WHITELIST };
export { isUrlAllowed, verifyAndRedirect };

const relayTransport = new RelayTransport();
const p2pTransport = new P2PTransport();
const roomCoordinator = new RoomCoordinator(relayTransport, p2pTransport);

export { roomCoordinator };

function performGracefulLeave(): void {
  void roomCoordinator.leaveRoom(true, true);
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
            void roomCoordinator.leaveRoom(false, true);
          }
        });
      }
    }
  });

// Service Worker 啟動時立即觸發非阻塞還原、保活監聽初始化與已開啟分頁之腳本自癒檢查
hydrateBackgroundSession().then(() => {
  reinjectExistingVideoTabs();
});
setTransportHealthCheckHandler((room, now) => roomCoordinator.handleKeepAliveHealthCheck(room, now));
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
    void roomCoordinator.leaveRoom(false, false);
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

// ----------------------------------------------------
// Message 監聽器 (統一委派至 RoomCoordinator 與傳輸層，零模式分支複製)
// ----------------------------------------------------
if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((request: ExtensionMessage, sender, sendResponse) => {
    const { type, payload } = request;

    switch (type) {
      case 'BG_CREATE_ROOM': {
        hydrateBackgroundSession()
          .then(() => roomCoordinator.createRoom(payload))
          .then((res) => sendResponse(res))
          .catch((err) => {
            console.warn('[Background] BG_CREATE_ROOM 失敗:', sanitizeLog(err?.message || err));
            sendResponse({ success: false, error: err?.message || 'ERR_UNKNOWN', code: err?.message || 'ERR_UNKNOWN' });
          });
        return true;
      }

      case 'BG_JOIN_ROOM': {
        hydrateBackgroundSession()
          .then(() => roomCoordinator.joinRoom(payload))
          .then((res) => sendResponse(res))
          .catch((err) => {
            sendResponse({ success: false, error: err?.message || 'ERR_UNKNOWN', code: err?.message || 'ERR_UNKNOWN' });
          });
        return true;
      }

      case 'BG_SYNC_STATE': {
        const syncData = payload?.data ?? (request as any).data;
        const targetGuestSocketId = payload?.targetGuestSocketId ?? (request as any).targetGuestSocketId;
        if (!syncData) break;

        hydrateBackgroundSession().then(() => {
          roomCoordinator.syncState(syncData, sender.tab, targetGuestSocketId);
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
          const res = roomCoordinator.redirectRoom(rawTargetUrl);
          if (res.success && typeof sender.tab?.id === 'number') {
            void clearPlaylistIntent(sender.tab.id);
          }
          sendResponse(res);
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
          sendResponse(roomCoordinator.togglePermission(Boolean(payload?.allowGuestControl)));
        });
        return true;
      }

      case 'BG_LEAVE_ROOM': {
        performGracefulLeave();
        sendResponse({ success: true });
        break;
      }

      case 'BG_APPROVE_JOIN_REQUEST': {
        hydrateBackgroundSession()
          .then(() => roomCoordinator.approveJoinRequest(payload.requestId))
          .then(() => sendResponse({ success: true }))
          .catch(() => sendResponse({ success: false }));
        return true;
      }

      case 'BG_REJECT_JOIN_REQUEST': {
        hydrateBackgroundSession()
          .then(() => roomCoordinator.rejectJoinRequest(payload.requestId))
          .then(() => sendResponse({ success: true }))
          .catch(() => sendResponse({ success: false }));
        return true;
      }

      case 'BG_REQUEST_INIT_SYNC': {
        hydrateBackgroundSession().then(() => {
          roomCoordinator.requestInitSync();
          sendResponse({ success: true });
        });
        return true;
      }

      case 'BG_MARK_PLAYLIST_INTENT': {
        const tabId = sender.tab?.id;
        hydrateBackgroundSession().then(async () => {
          const room = getRoomState();
          if (!room || !room.isHost || typeof tabId !== 'number') {
            sendResponse({ success: false });
            return;
          }
          const timestamp = typeof payload?.timestamp === 'number' ? payload.timestamp : Date.now();
          const source = sanitizeLog(payload?.source || 'Playlist Action', 80);
          const hostname = sanitizeLog(payload?.hostname || '', 80);
          const confirmedSupported = Boolean(payload?.confirmedSupported ?? true);
          await savePlaylistIntent({
            tabId,
            roomId: room.roomId,
            hostname,
            source,
            confirmedSupported,
            timestamp
          });
          // 跨 Frame 同步（僅限非頂層子框架，如 Crunchyroll static.crunchyroll.com iframe -> 頂層 crunchyroll.com）
          if (typeof sender.frameId === 'number' && sender.frameId !== 0 && typeof chrome !== 'undefined' && chrome.tabs?.sendMessage) {
            chrome.tabs
              .sendMessage(tabId, {
                type: 'CS_PLAYLIST_INTENT_SYNCED',
                payload: { timestamp, source, confirmedSupported }
              })
              .catch(() => {});
          }
          sendResponse({ success: true });
        });
        return true;
      }

      case 'BG_CLEAR_PLAYLIST_INTENT': {
        const tabId = sender.tab?.id;
        void clearPlaylistIntent(tabId);
        sendResponse({ success: true });
        break;
      }

      case 'GET_ROOM_STATE': {
        const tabUrl = sender.tab?.url;
        const tabId = sender.tab?.id;
        hydrateBackgroundSession().then(async () => {
          const roomState = await roomCoordinator.verifyRoomHealth();
          const pendingPlaylistIntent =
            roomState && roomState.isHost ? await getValidPlaylistIntent(tabId, roomState.roomId, Date.now(), tabUrl) : null;
          sendResponse({
            roomState,
            userId: getUserId(),
            compositeCode: roomState?.compositeCode,
            tabUrl,
            pendingPlaylistIntent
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
          const cleanHost =
            String(rawConflict.hostname || 'unknown')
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
          p2pTransport.handleOffscreenMessage(type, payload);
          sendResponse({ success: true });
        });
        return true;
      }

      case 'CS_ROOM_STATE_CHANGED': {
        if (payload === null) {
          void roomCoordinator.leaveRoom(false, true);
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

      case 'CS_JOIN_REQUESTS_UPDATED':
      case 'OFFSCREEN_P2P_STATUS':
      case 'OFFSCREEN_DATA_RECEIVED': {
        p2pTransport.handleOffscreenMessage(type, payload);
        break;
      }

      // Syncine 3.0.0 試驗：切換 Popup / Side Panel 預設行為
      case 'BG_SET_UI_MODE': {
        const preferSidePanel = Boolean(payload?.preferSidePanel);
        const sidePanelApi = (chrome as any)?.sidePanel;
        const persistAndReply = () => {
          if (chrome.storage?.local) {
            chrome.storage.local.set({ syncine_ui_mode: preferSidePanel ? 'sidepanel' : 'popup' });
          }
          sendResponse({ success: true, preferSidePanel });
        };

        if (sidePanelApi?.setPanelBehavior) {
          sidePanelApi
            .setPanelBehavior({ openPanelOnActionClick: preferSidePanel })
            .then(persistAndReply)
            .catch(() => persistAndReply());
        } else {
          persistAndReply();
        }
        return true;
      }

      // Syncine 3.0.0 試驗：開啟或聚焦內建本地放映室分頁 (theater.html)
      case 'BG_OPEN_THEATER': {
        const role = payload?.role === 'guest' ? 'guest' : 'host';
        const mode = payload?.streamMode === 'FILE_TRANSFER' ? 'FILE_TRANSFER' : 'MEDIA_STREAM';
        const roomId = typeof payload?.roomId === 'string' ? payload.roomId.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() : '';
        const params = new URLSearchParams({ role, mode });
        if (roomId) params.set('roomId', roomId);
        const baseTheaterUrl = chrome.runtime.getURL('src/theater/index.html');
        const targetUrl = `${baseTheaterUrl}?${params.toString()}`;

        chrome.tabs.query({}, (tabs) => {
          const existing = Array.isArray(tabs)
            ? tabs.find((tab) => typeof tab.url === 'string' && tab.url.startsWith(baseTheaterUrl))
            : undefined;

          if (existing?.id) {
            chrome.tabs.update(existing.id, { active: true, url: roomId || payload?.forceReload ? targetUrl : undefined }, (updatedTab) => {
              if (updatedTab?.windowId) {
                chrome.windows?.update?.(updatedTab.windowId, { focused: true }).catch?.(() => {});
              }
              sendResponse({ success: true, tabId: existing.id, url: targetUrl });
            });
          } else {
            chrome.tabs.create({ url: targetUrl, active: true }, (createdTab) => {
              sendResponse({ success: true, tabId: createdTab?.id, url: targetUrl });
            });
          }
        });
        return true;
      }
    }
  });
}

// 監聽分頁更新：
// 1. SPA 網址切換 (changeInfo.url) 即時同步 parentTabUrl 給跨網域子框架（如 Crunchyroll Vilos iframe）
// 2. 分頁載入完成 (status === 'complete') 處理通用模式注入與房間狀態推送
if (typeof chrome !== 'undefined' && chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    const activeRoom = getRoomState();
    const allowCandidates = getCandidatesUnlocked();

    if (
      changeInfo.url &&
      activeRoom &&
      (isPlatformPermitted(changeInfo.url) || (allowCandidates && isUniversalSupportedUrl(changeInfo.url)))
    ) {
      chrome.tabs
        .sendMessage(tabId, {
          type: 'CS_PARENT_URL_UPDATED',
          payload: { parentTabUrl: changeInfo.url },
          parentTabUrl: changeInfo.url
        })
        .catch(() => {});
    }

    if (changeInfo.status === 'complete' && tab?.url) {
      if (allowCandidates && isUniversalSupportedUrl(tab.url) && !isPlatformPermitted(tab.url)) {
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

      if (activeRoom && (isPlatformPermitted(tab.url) || (allowCandidates && isUniversalSupportedUrl(tab.url)))) {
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
