import { getPlatformByDomain } from '../../platforms';

/**
 * 跨頁換集意圖暫存模組 (MPA Reload & Crunchyroll Cross-Frame Intent Persistence)
 *
 * 資安原則：
 * - 僅由 Background Service Worker 讀寫 chrome.storage.session，不開放給未受信任之 Content Script 存取，
 *   徹底防止同空間內之 syncine_active_session / resumeToken 洩漏。
 * - 意圖嚴格綁定 tabId、roomId、同平台/同網域與 15 秒 TTL，避免跨分頁、跨站導航或過期誤觸發房間跳轉。
 */

export const PLAYLIST_INTENT_STORAGE_KEY = 'syncine_playlist_intent';
export const PLAYLIST_INTENT_TTL_MS = 15_000;

export interface StoredPlaylistIntent {
  tabId: number;
  roomId: string;
  hostname: string;
  source: string;
  confirmedSupported: boolean;
  timestamp: number;
}

let inMemoryIntents: Record<string, StoredPlaylistIntent> = {};

function getSessionStorageArea(): any | null {
  if (typeof chrome !== 'undefined' && (chrome.storage as any)?.session) {
    return (chrome.storage as any).session;
  }
  return null;
}

function pruneExpired(
  map: Record<string, StoredPlaylistIntent>,
  now: number
): Record<string, StoredPlaylistIntent> {
  const next: Record<string, StoredPlaylistIntent> = {};
  for (const [k, v] of Object.entries(map)) {
    if (v && typeof v.timestamp === 'number' && now - v.timestamp < PLAYLIST_INTENT_TTL_MS) {
      next[k] = v;
    }
  }
  return next;
}

async function readSessionMap(now: number): Promise<Record<string, StoredPlaylistIntent>> {
  const sessionArea = getSessionStorageArea();
  if (!sessionArea?.get) return {};
  try {
    const stored = await new Promise<any>((resolve) => {
      const maybePromise = sessionArea.get([PLAYLIST_INTENT_STORAGE_KEY], (res: any) => resolve(res));
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve).catch(() => resolve({}));
      }
    });
    const map = stored?.[PLAYLIST_INTENT_STORAGE_KEY];
    if (map && typeof map === 'object') {
      return pruneExpired(map, now);
    }
  } catch {
    // 忽略讀取異常
  }
  return {};
}

function isSameSiteOrPlatform(savedHostname?: string, currentTabUrl?: string): boolean {
  const cleanSaved = (savedHostname || '').trim().toLowerCase();
  if (!cleanSaved || !currentTabUrl) return true;
  try {
    const currentHost = new URL(currentTabUrl.trim()).hostname.toLowerCase();
    if (!currentHost) return false;
    if (cleanSaved === currentHost) return true;

    const savedPlatform = getPlatformByDomain(`https://${cleanSaved}`);
    const currentPlatform = getPlatformByDomain(currentTabUrl);
    if (savedPlatform && currentPlatform && savedPlatform.id === currentPlatform.id) {
      return true;
    }

    if (currentHost.endsWith('.' + cleanSaved) || cleanSaved.endsWith('.' + currentHost)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function savePlaylistIntent(intent: StoredPlaylistIntent, now: number = Date.now()): Promise<void> {
  const clean: StoredPlaylistIntent = {
    ...intent,
    timestamp: intent.timestamp || now
  };
  const key = String(clean.tabId);
  inMemoryIntents = pruneExpired(inMemoryIntents, now);
  inMemoryIntents[key] = clean;

  const sessionArea = getSessionStorageArea();
  if (sessionArea?.set) {
    try {
      const existing = await readSessionMap(now);
      const merged: Record<string, StoredPlaylistIntent> = { ...existing, ...inMemoryIntents, [key]: clean };
      inMemoryIntents = pruneExpired(merged, now);
      await sessionArea.set({ [PLAYLIST_INTENT_STORAGE_KEY]: inMemoryIntents });
    } catch {
      // 忽略儲存異常
    }
  }
}

export async function clearPlaylistIntent(tabId?: number): Promise<void> {
  const now = Date.now();
  if (typeof tabId === 'number') {
    delete inMemoryIntents[String(tabId)];
  } else {
    inMemoryIntents = {};
  }

  const sessionArea = getSessionStorageArea();
  if (sessionArea?.set && typeof tabId === 'number') {
    try {
      const existing = await readSessionMap(now);
      delete existing[String(tabId)];
      inMemoryIntents = { ...existing, ...inMemoryIntents };
      delete inMemoryIntents[String(tabId)];
      await sessionArea.set({ [PLAYLIST_INTENT_STORAGE_KEY]: inMemoryIntents });
    } catch {}
  } else if (sessionArea?.remove) {
    try {
      await sessionArea.remove([PLAYLIST_INTENT_STORAGE_KEY]);
    } catch {}
  }
}

export async function getValidPlaylistIntent(
  tabId: number | undefined,
  roomId: string | undefined,
  now: number = Date.now(),
  currentTabUrl?: string
): Promise<StoredPlaylistIntent | null> {
  if (typeof tabId !== 'number' || !roomId) return null;

  let candidate = inMemoryIntents[String(tabId)];

  if (!candidate) {
    const storedMap = await readSessionMap(now);
    if (Object.keys(storedMap).length > 0) {
      inMemoryIntents = { ...storedMap, ...inMemoryIntents };
      candidate = inMemoryIntents[String(tabId)];
    }
  }

  if (!candidate) return null;
  if (candidate.roomId !== roomId) return null;
  if (now - candidate.timestamp >= PLAYLIST_INTENT_TTL_MS) {
    await clearPlaylistIntent(tabId);
    return null;
  }
  if (!isSameSiteOrPlatform(candidate.hostname, currentTabUrl)) {
    return null;
  }

  return candidate;
}
