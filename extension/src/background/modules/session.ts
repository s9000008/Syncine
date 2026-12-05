import { RoomStateInfo } from '../../types/protocol';
import { sanitizeLog } from '../../utils/sanitize';

export const SESSION_STORAGE_KEY = 'syncine_active_session';
// 斷線／電腦休眠超過 3 分鐘未恢復活躍，即視為過期幽靈工作階段自動靜默核銷
export const SESSION_STALE_TTL_MS = 3 * 60 * 1000;
// 房間單人空房、無活躍影片分頁或無播放中活動超過 30 分鐘，自動優雅退房
export const ROOM_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * 密碼學安全隨機 User ID 產生器 (杜絕偽造與預測)
 */
export function generateSecureUserId(prefix: string = 'user_', byteLength: number = 8): string {
  const array = new Uint8Array(byteLength);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(array);
  } else {
    for (let i = 0; i < byteLength; i++) {
      array[i] = Math.floor(Math.random() * 256);
    }
  }
  return prefix + Array.from(array, (b) => b.toString(16).padStart(2, '0')).join('');
}

let userId: string = generateSecureUserId();
let currentRoomState: RoomStateInfo | null = null;
let candidatesUnlocked = false;
let hydrationPromise: Promise<void> | null = null;

function hasSessionStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean((chrome.storage as any)?.session);
}

export function getUserId(): string {
  return userId;
}

export function getRoomState(): RoomStateInfo | null {
  return currentRoomState;
}

export function setRoomState(state: RoomStateInfo | null): void {
  currentRoomState = state;
}

export function getCandidatesUnlocked(): boolean {
  return candidatesUnlocked;
}

/**
 * 判斷工作階段是否因休眠或長時間斷線而超過 3 分鐘新鮮度上限
 */
export function isSessionStale(state: RoomStateInfo | null, now: number = Date.now()): boolean {
  if (!state) return false;
  if (typeof state.lastActiveAt !== 'number' || !Number.isFinite(state.lastActiveAt) || state.lastActiveAt <= 0) {
    return false;
  }
  return now - state.lastActiveAt > SESSION_STALE_TTL_MS;
}

/**
 * 僅在連線健康狀態下刷新 lastActiveAt（斷線或重連中絕不延長壽命）
 */
export function touchRoomSessionActivity(state?: RoomStateInfo | null): void {
  const target = state !== undefined ? state : currentRoomState;
  if (!target) return;
  if (target.connectionStatus === 'DISCONNECTED' || target.connectionStatus === 'RECONNECTING') {
    return;
  }
  target.lastActiveAt = Date.now();
}

/**
 * 刷新有效觀影播放活動時間（僅於主動控制、換片、或 paused===false 播放中心跳呼叫；paused===true 心跳不得呼叫）
 */
export function touchRoomPlaybackActivity(state?: RoomStateInfo | null, now: number = Date.now()): void {
  const target = state !== undefined ? state : currentRoomState;
  if (!target) return;
  if (target.connectionStatus === 'DISCONNECTED' || target.connectionStatus === 'RECONNECTING') {
    return;
  }
  target.lastActiveAt = now;
  target.lastPlaybackActivityAt = now;
  // 若房內已有 2 人以上且正在活躍播放，解除閒置起點
  if ((target.connectedPeerCount ?? 1) >= 2) {
    target.idleSince = undefined;
  }
}

export interface RoomIdleEvaluation {
  shouldLeave: boolean;
  reason?: 'SOLO_IDLE' | 'NO_VIDEO_TAB_IDLE' | 'PLAYBACK_IDLE';
  changed: boolean;
}

/**
 * 評估房間是否已達客戶端 30 分鐘閒置關房門檻（純函式，便於精準單元測試）
 * 判定規則 (BS-11)：
 * 1. 連續 30 分鐘無播放中活動（例如電影演完停格 paused=true 或長時間暫停）-> PLAYBACK_IDLE
 * 2. 單人空房 (connectedPeerCount <= 1) 持續 30 分鐘 -> SOLO_IDLE
 * 3. 所有支援影片分頁皆已關閉持續 30 分鐘 -> NO_VIDEO_TAB_IDLE
 */
export function evaluateRoomIdleState(
  room: RoomStateInfo,
  hasActiveVideoTab: boolean,
  now: number = Date.now(),
  idleTimeoutMs: number = ROOM_IDLE_TIMEOUT_MS
): RoomIdleEvaluation {
  const prevIdleSince = room.idleSince;
  const playbackAnchor =
    typeof room.lastPlaybackActivityAt === 'number' && room.lastPlaybackActivityAt > 0
      ? room.lastPlaybackActivityAt
      : typeof room.lastActiveAt === 'number' && room.lastActiveAt > 0
      ? room.lastActiveAt
      : now;

  if (!room.lastPlaybackActivityAt) {
    room.lastPlaybackActivityAt = playbackAnchor;
  }

  // 1. 檢查全房播放活躍度（電影演完 paused=true 掛著不動滿 30 分鐘即觸發）
  if (now - playbackAnchor >= idleTimeoutMs) {
    return { shouldLeave: true, reason: 'PLAYBACK_IDLE', changed: prevIdleSince !== room.idleSince };
  }

  const isSolo = (room.connectedPeerCount ?? 1) <= 1;
  const isConditionallyIdle = isSolo || !hasActiveVideoTab;

  if (isConditionallyIdle) {
    if (typeof room.idleSince !== 'number' || !Number.isFinite(room.idleSince) || room.idleSince <= 0) {
      room.idleSince = now;
    }
    if (now - room.idleSince >= idleTimeoutMs) {
      return {
        shouldLeave: true,
        reason: isSolo ? 'SOLO_IDLE' : 'NO_VIDEO_TAB_IDLE',
        changed: prevIdleSince !== room.idleSince
      };
    }
  } else if (room.idleSince !== undefined) {
    room.idleSince = undefined;
  }

  return { shouldLeave: false, changed: prevIdleSince !== room.idleSince };
}

export function persistRoomSession(state: RoomStateInfo | null): void {
  if (typeof chrome === 'undefined' || !chrome.storage) return;
  const sessionArea = (chrome.storage as any).session;
  const localArea = chrome.storage.local;

  if (state) {
    const isHealthy = state.connectionStatus !== 'DISCONNECTED' && state.connectionStatus !== 'RECONNECTING';
    if (isHealthy || !state.lastActiveAt) {
      state.lastActiveAt = Date.now();
    }
    if (!state.lastPlaybackActivityAt) {
      state.lastPlaybackActivityAt = state.lastActiveAt;
    }
    if (sessionArea?.set) {
      sessionArea.set({ [SESSION_STORAGE_KEY]: state });
      // 清除舊版寫入磁碟 local 的殘留房間紀錄，確保關閉瀏覽器後永不帶出幽靈房
      localArea?.remove?.([SESSION_STORAGE_KEY]);
    } else if (localArea?.set) {
      localArea.set({ [SESSION_STORAGE_KEY]: state });
    }
  } else {
    sessionArea?.remove?.([SESSION_STORAGE_KEY]);
    localArea?.remove?.([SESSION_STORAGE_KEY]);
  }
}

export interface HydrateOptions {
  onRelaySessionRestored?: (saved: RoomStateInfo) => void;
}

/**
 * 確保 Service Worker 喚醒後已完成本機 storage 工作階段還原（單一併發鎖定）
 * 活躍房間優先自 chrome.storage.session 還原（僅限當次瀏覽器生命週期）；若為 P2P 或已超過 3 分鐘 TTL 則直接靜默清理
 */
export function ensureSessionHydrated(options?: HydrateOptions): Promise<void> {
  if (hydrationPromise) {
    return hydrationPromise;
  }

  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    hydrationPromise = Promise.resolve();
    return hydrationPromise;
  }

  const useSessionArea = hasSessionStorage();
  const localKeys = useSessionArea
    ? ['syncine_user_id', 'coview_user_id', 'syncine_unlock_candidates']
    : ['syncine_user_id', 'coview_user_id', SESSION_STORAGE_KEY, 'syncine_unlock_candidates'];

  const applyRestoredSession = (saved?: RoomStateInfo) => {
    if (!currentRoomState && saved) {
      console.log('[Background] 還原前次工作階段:', sanitizeLog(saved.roomId));

      if (saved.mode === 'P2P' || isSessionStale(saved)) {
        // P2P 連線依賴 Offscreen WebRTC Peer 實例，且任何逾時 (>3 分鐘) 工作階段均不還原，避免重開後殘留斷線幽靈房
        console.log(
          `[Background] 略過還原並清除無效/過期工作階段: ${sanitizeLog(saved.roomId)} (mode=${sanitizeLog(saved.mode || 'UNKNOWN')})`
        );
        currentRoomState = null;
        persistRoomSession(null);
      } else {
        currentRoomState = {
          ...saved,
          connectionStatus: 'RECONNECTING'
        };
        if (saved.serverUrl && options?.onRelaySessionRestored) {
          options.onRelaySessionRestored(currentRoomState);
        }
      }
    }
  };

  hydrationPromise = new Promise<void>((resolve) => {
    chrome.storage.local.get(localKeys, (result) => {
      if (result?.syncine_user_id) {
        userId = result.syncine_user_id;
      } else if (result?.coview_user_id) {
        userId = result.coview_user_id;
        chrome.storage.local.set({ syncine_user_id: userId });
      } else {
        chrome.storage.local.set({ syncine_user_id: userId });
      }

      candidatesUnlocked = Boolean(result?.syncine_unlock_candidates);

      if (useSessionArea) {
        // 主動移除任何舊版遺留於磁碟 local 的活躍工作階段紀錄
        chrome.storage.local.remove?.([SESSION_STORAGE_KEY]);
        (chrome.storage as any).session.get([SESSION_STORAGE_KEY], (sessionResult: any) => {
          applyRestoredSession(sessionResult?.[SESSION_STORAGE_KEY] as RoomStateInfo | undefined);
          resolve();
        });
      } else {
        applyRestoredSession(result?.[SESSION_STORAGE_KEY] as RoomStateInfo | undefined);
        resolve();
      }
    });
  });

  return hydrationPromise;
}

if (typeof chrome !== 'undefined' && chrome?.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.syncine_unlock_candidates) {
      candidatesUnlocked = Boolean(changes.syncine_unlock_candidates.newValue);
    }
  });
}
