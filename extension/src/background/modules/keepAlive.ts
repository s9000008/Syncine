import {
  evaluateRoomIdleState,
  ensureSessionHydrated,
  getCandidatesUnlocked,
  getRoomState,
  isSessionStale,
  persistRoomSession,
  ROOM_IDLE_TIMEOUT_MS,
  setRoomState,
  touchRoomSessionActivity
} from './session';
import { isPlatformActive, isPlatformDomainActive } from '../../platforms';
import { disconnectSocket, getSocket, initSocketConnection } from './socketClient';
import { closeOffscreenDocument, hasOffscreenDocument } from './offscreenManager';
import { broadcastRoomState } from './redirector';
import { RoomStateInfo } from '../../types/protocol';

export const KEEP_ALIVE_ALARM_NAME = 'syncine-ping-alarm';
export const LEGACY_KEEP_ALIVE_ALARM_NAME = 'coview-ping-alarm';

let idleAutoLeaveHandler: ((reason: string) => void) | null = null;
let transportHealthCheckHandler:
  | ((room: RoomStateInfo, now: number) => Promise<'HEALTHY' | 'RECONNECTING' | 'TORN_DOWN'>)
  | null = null;

export function setIdleAutoLeaveHandler(handler: ((reason: string) => void) | null): void {
  idleAutoLeaveHandler = handler;
}

export function setTransportHealthCheckHandler(
  handler: ((room: RoomStateInfo, now: number) => Promise<'HEALTHY' | 'RECONNECTING' | 'TORN_DOWN'>) | null
): void {
  transportHealthCheckHandler = handler;
}

/**
 * 依據是否處於活躍房間動態啟停 Service Worker 保活定時器（遵守 Chrome 官方 0.5 分鐘最低間隔）
 */
export function syncKeepAliveAlarm(isRoomActive: boolean): void {
  if (typeof chrome === 'undefined' || !chrome.alarms) return;

  if (isRoomActive) {
    chrome.alarms.get(KEEP_ALIVE_ALARM_NAME, (existing) => {
      if (!existing) {
        chrome.alarms.create(KEEP_ALIVE_ALARM_NAME, { periodInMinutes: 0.5 });
      }
    });
  } else {
    chrome.alarms.clear(KEEP_ALIVE_ALARM_NAME).catch(() => {});
    chrome.alarms.clear(LEGACY_KEEP_ALIVE_ALARM_NAME).catch(() => {});
  }
}

/**
 * 檢查瀏覽器目前是否仍有至少一個開啟中之受支援影片分頁（無法查詢分頁 API 時保守回傳 true）
 */
export async function hasAnyActiveVideoTab(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    return true;
  }
  const allowCandidates = getCandidatesUnlocked();
  return new Promise<boolean>((resolve) => {
    try {
      chrome.tabs.query({}, (tabs) => {
        if (!Array.isArray(tabs)) {
          resolve(true);
          return;
        }
        const found = tabs.some((tab) => {
          const url = tab?.url || (tab as any)?.pendingUrl;
          if (!url) return false;
          return isPlatformDomainActive(url, allowCandidates) || isPlatformActive(url, allowCandidates);
        });
        resolve(found);
      });
    } catch {
      resolve(true);
    }
  });
}

export interface KeepAliveTickOptions {
  checkHasVideoTab?: () => Promise<boolean>;
  now?: number;
  idleTimeoutMs?: number;
  onIdleLeave?: (reason: string) => void;
}

function triggerIdleAutoLeave(reason: string, customHandler?: (reason: string) => void): void {
  console.log(`[Background Keep-Alive] 房間已達 30 分鐘閒置上限 (${reason})，自動執行優雅退房`);
  const handler = customHandler || idleAutoLeaveHandler;
  if (handler) {
    handler(reason);
    return;
  }
  disconnectSocket(true);
  clearBadgeAndResetSession(true);
}

/**
 * 執行單次保活 Alarm 巡檢（必先等待 Hydration 完成，避免冷啟動誤判無房而提前清掉 Alarm）
 */
export async function handleKeepAliveAlarmTick(
  ensureHydrated: () => Promise<void> = () => ensureSessionHydrated(),
  options?: KeepAliveTickOptions
): Promise<void> {
  await ensureHydrated();
  const room = getRoomState();
  if (!room) {
    syncKeepAliveAlarm(false);
    return;
  }

  const now = options?.now ?? Date.now();
  const idleTimeoutMs = options?.idleTimeoutMs ?? ROOM_IDLE_TIMEOUT_MS;
  const checkHasVideoTab = options?.checkHasVideoTab ?? hasAnyActiveVideoTab;

  if (transportHealthCheckHandler) {
    const status = await transportHealthCheckHandler(room, now);
    if (status !== 'HEALTHY') {
      return;
    }
    const hasVideoTab = await checkHasVideoTab();
    const idleEval = evaluateRoomIdleState(room, hasVideoTab, now, idleTimeoutMs);
    if (idleEval.shouldLeave) {
      triggerIdleAutoLeave(idleEval.reason || 'PLAYBACK_IDLE', options?.onIdleLeave);
      return;
    }
    touchRoomSessionActivity(room);
    persistRoomSession(room);
    return;
  }

  if (room.mode === 'P2P') {
    const canCheckOffscreen = typeof chrome !== 'undefined' && Boolean((chrome as any).offscreen?.hasDocument);
    const offscreenAlive = canCheckOffscreen ? await hasOffscreenDocument() : true;
    if (!offscreenAlive || room.p2pStatus === 'DISCONNECTED' || isSessionStale(room, now)) {
      console.log('[Background Keep-Alive] P2P 房間已失效或逾時未活躍，自動靜默清理');
      clearBadgeAndResetSession(true);
      closeOffscreenDocument().catch(() => {});
      return;
    }

    const hasVideoTab = await checkHasVideoTab();
    const idleEval = evaluateRoomIdleState(room, hasVideoTab, now, idleTimeoutMs);
    if (idleEval.shouldLeave) {
      triggerIdleAutoLeave(idleEval.reason || 'PLAYBACK_IDLE', options?.onIdleLeave);
      return;
    }

    touchRoomSessionActivity(room);
    persistRoomSession(room);
    return;
  }

  const socket = getSocket();
  if (socket && socket.connected && room.connectionStatus === 'CONNECTED') {
    const hasVideoTab = await checkHasVideoTab();
    const idleEval = evaluateRoomIdleState(room, hasVideoTab, now, idleTimeoutMs);
    if (idleEval.shouldLeave) {
      triggerIdleAutoLeave(idleEval.reason || 'PLAYBACK_IDLE', options?.onIdleLeave);
      return;
    }

    touchRoomSessionActivity(room);
    persistRoomSession(room);
    return;
  }

  if (isSessionStale(room, now)) {
    console.log('[Background Keep-Alive] 中繼房間斷線超過 3 分鐘寬限上限，自動靜默放棄回連並重置');
    disconnectSocket(false);
    clearBadgeAndResetSession(true);
    return;
  }

  // 規格 BS-11：若現有 Socket 處於 active 自動重連中，避免強制重建砍斷正在握手的連線
  const isAlreadyReconnecting = Boolean(socket && (socket as any).active && !socket.connected);
  if (isAlreadyReconnecting) {
    return;
  }

  if (room.serverUrl && (!socket || !socket.connected)) {
    room.connectionStatus = 'RECONNECTING';
    console.log('[Background Keep-Alive] 偵測到中繼房間斷線，嘗試恢復連線並核驗房間存活');
    initSocketConnection(room.serverUrl).catch((err) => {
      console.warn('[Background Keep-Alive] 恢復連線失敗:', err?.message || err);
      const latest = getRoomState();
      if (latest && isSessionStale(latest)) {
        disconnectSocket(false);
        clearBadgeAndResetSession(true);
      }
    });
  }
}

/**
 * 初始化 MV3 Service Worker 保活與長連接監聽器
 */
export function initKeepAliveListeners(
  ensureHydrated?: () => Promise<void>,
  onIdleLeave?: (reason: string) => void
): void {
  if (onIdleLeave) {
    setIdleAutoLeaveHandler(onIdleLeave);
  }
  if (typeof chrome === 'undefined') return;

  if (chrome.runtime?.onConnect) {
    chrome.runtime.onConnect.addListener((port) => {
      if (port.name === 'syncine-keepalive' || port.name === 'coview-keepalive') {
        console.log('[Background] 收到 Content Script 長連接保活 Port');
        port.onDisconnect.addListener((p) => {
          const lastError = chrome.runtime.lastError;
          const portError = (p as any)?.error;
          if (lastError || portError) {
            // 正常 bfcache 或分頁關閉釋放
          }
          console.log('[Background] Content Script Port 斷開');
        });
      }
    });
  }

  if (chrome.alarms?.onAlarm) {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === KEEP_ALIVE_ALARM_NAME || alarm.name === LEGACY_KEEP_ALIVE_ALARM_NAME) {
        void handleKeepAliveAlarmTick(ensureHydrated);
      }
    });
  }
}

export function clearBadgeAndResetSession(broadcast: boolean = true): void {
  if (typeof chrome !== 'undefined' && chrome.action) {
    chrome.action.setBadgeText({ text: '' });
  }
  syncKeepAliveAlarm(false);
  setRoomState(null);
  persistRoomSession(null);
  if (broadcast) {
    broadcastRoomState(null);
  }
}
