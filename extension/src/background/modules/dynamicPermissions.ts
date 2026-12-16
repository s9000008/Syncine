import {
  PlatformDefinition,
  getActivePlatforms,
  getPlatformByDomain,
  getPlatformOptionalOrigins
} from '../../platforms';
import { ensureTabScriptsInjected } from './redirector';

export const DYNAMIC_OPTIONAL_SCRIPT_ID = 'syncine-opt-platforms';
export const DYNAMIC_OPTIONAL_SUBFRAME_SCRIPT_ID = 'syncine-opt-subframes';
const DEDICATED_SUBFRAME_OPTIONAL_ORIGINS = new Set(['https://geo.dailymotion.com/*']);

export interface OptionalPermissionCheckResult {
  required: boolean;
  granted: boolean;
  platformId?: string;
  platformName?: string;
  origins: string[];
}

function queryPermissionsContains(origins: string[]): Promise<boolean> {
  if (
    typeof chrome === 'undefined' ||
    !chrome.permissions?.contains ||
    !Array.isArray(origins) ||
    origins.length === 0
  ) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    try {
      chrome.permissions.contains({ origins }, (granted) => {
        if (chrome.runtime?.lastError) {
          resolve(false);
          return;
        }
        resolve(Boolean(granted));
      });
    } catch {
      resolve(false);
    }
  });
}

function queryAllGrantedOrigins(): Promise<string[]> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.getAll) {
    return Promise.resolve([]);
  }
  return new Promise<string[]>((resolve) => {
    try {
      chrome.permissions.getAll((perms) => {
        if (chrome.runtime?.lastError || !Array.isArray(perms?.origins)) {
          resolve([]);
          return;
        }
        resolve(perms.origins);
      });
    } catch {
      resolve([]);
    }
  });
}

/**
 * 檢查指定網址所屬平台是否具備 MV3 optional_host_permissions 按需授權需求及其目前授權狀態
 */
export async function hasOptionalPermissionForUrl(rawUrl?: string): Promise<OptionalPermissionCheckResult> {
  const platform: PlatformDefinition | null = getPlatformByDomain(rawUrl);
  if (!platform || !platform.enabled) {
    return {
      required: false,
      granted: true,
      platformId: platform?.id,
      platformName: platform?.name,
      origins: []
    };
  }

  const origins = getPlatformOptionalOrigins(platform.id);
  if (origins.length === 0) {
    return {
      required: false,
      granted: true,
      platformId: platform.id,
      platformName: platform.name,
      origins: []
    };
  }

  const granted = await queryPermissionsContains(origins);
  return {
    required: true,
    granted,
    platformId: platform.id,
    platformName: platform.name,
    origins
  };
}

/**
 * 依據使用者已核准之 optional_host_permissions，動態同步持久化 Content Script 註冊 (zero-disable MV3 架構)
 */
export async function syncRegisteredOptionalScripts(): Promise<string[]> {
  if (typeof chrome === 'undefined' || !chrome.scripting?.registerContentScripts) {
    return [];
  }

  const grantedOrigins = new Set(await queryAllGrantedOrigins());
  const optionalOriginsPool = new Set(
    getActivePlatforms().flatMap((p) => p.optionalHostPatterns || [])
  );
  const activeOptionalMatches = Array.from(optionalOriginsPool).filter((origin) => grantedOrigins.has(origin));
  const topFrameMatches = activeOptionalMatches.filter((origin) => !DEDICATED_SUBFRAME_OPTIONAL_ORIGINS.has(origin));
  const subframeMatches = activeOptionalMatches.filter((origin) => DEDICATED_SUBFRAME_OPTIONAL_ORIGINS.has(origin));

  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({
      ids: [DYNAMIC_OPTIONAL_SCRIPT_ID, DYNAMIC_OPTIONAL_SUBFRAME_SCRIPT_ID]
    });
    const existingIds = new Set((existing || []).map((item) => item.id));

    const syncGroup = async (scriptId: string, matches: string[], allFrames: boolean) => {
      const isReg = existingIds.has(scriptId);
      if (matches.length === 0) {
        if (isReg) {
          await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
        }
        return;
      }
      const scriptDef: chrome.scripting.RegisteredContentScript = {
        id: scriptId,
        matches,
        js: ['content.js'],
        allFrames,
        runAt: 'document_end',
        persistAcrossSessions: true
      };
      if (isReg && chrome.scripting.updateContentScripts) {
        await chrome.scripting.updateContentScripts([scriptDef]);
      } else {
        if (isReg) {
          await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
        }
        await chrome.scripting.registerContentScripts([scriptDef]);
      }
    };

    await syncGroup(DYNAMIC_OPTIONAL_SCRIPT_ID, topFrameMatches, false);
    await syncGroup(DYNAMIC_OPTIONAL_SUBFRAME_SCRIPT_ID, subframeMatches, true);
    return activeOptionalMatches;
  } catch (err) {
    console.warn('[Syncine DynamicPermissions] 同步可選平台動態腳本失敗:', err);
    return activeOptionalMatches;
  }
}

/**
 * 使用者於 Popup 點擊授權通過後呼叫：更新持久化動態腳本並立即熱注入當前分頁（免重整）
 */
export async function handleOptionalPermissionGranted(
  platformId?: string,
  tabId?: number,
  tabUrl?: string
): Promise<{ success: boolean; registeredCount: number }> {
  const registered = await syncRegisteredOptionalScripts();
  if (typeof tabId === 'number' && tabId > 0 && typeof tabUrl === 'string' && tabUrl) {
    await ensureTabScriptsInjected(tabId, tabUrl);
  }
  console.log(
    `[Syncine DynamicPermissions] 已完成可選平台授權與熱注入 (platform=${platformId || 'unknown'}, registeredOrigins=${registered.length})`
  );
  return { success: true, registeredCount: registered.length };
}
