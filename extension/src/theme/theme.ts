/**
 * Syncine 3.0.0 系統跟隨與多色系主題核心模組 (Theme & Color Palette Engine)
 *
 * 支援：
 * - 外觀模式：system (預設跟隨作業系統) / light / dark
 * - 5 組色系搭配：emerald / ocean / violet / rose / amber
 * - 透過 chrome.storage.local 實現 Popup / Side Panel / Theater 三端即時同步
 */

export type AppearanceMode = 'system' | 'light' | 'dark';
export type ResolvedThemeMode = 'light' | 'dark';
export type ThemeAccentId = 'emerald' | 'ocean' | 'violet' | 'rose' | 'amber';

export interface ThemePreference {
  appearance: AppearanceMode;
  accent: ThemeAccentId;
}

export interface ThemeAccentPreset {
  id: ThemeAccentId;
  swatchHex: string;
  secondaryHex: string;
}

export const THEME_STORAGE_KEY = 'syncine_theme_preference';

export const DEFAULT_THEME_PREFERENCE: ThemePreference = {
  appearance: 'system',
  accent: 'emerald'
};

export const VALID_APPEARANCE_MODES: readonly AppearanceMode[] = ['system', 'light', 'dark'];

export const THEME_ACCENT_PRESETS: readonly ThemeAccentPreset[] = [
  { id: 'emerald', swatchHex: '#10b981', secondaryHex: '#14b8a6' },
  { id: 'ocean', swatchHex: '#3b82f6', secondaryHex: '#06b6d4' },
  { id: 'violet', swatchHex: '#8b5cf6', secondaryHex: '#a855f7' },
  { id: 'rose', swatchHex: '#f43f5e', secondaryHex: '#ec4899' },
  { id: 'amber', swatchHex: '#f59e0b', secondaryHex: '#f97316' }
];

export const VALID_THEME_ACCENTS: readonly ThemeAccentId[] = THEME_ACCENT_PRESETS.map((p) => p.id);

export function normalizeThemePreference(raw: unknown): ThemePreference {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_THEME_PREFERENCE };
  }
  const obj = raw as Record<string, unknown>;
  const appearance = VALID_APPEARANCE_MODES.includes(obj.appearance as AppearanceMode)
    ? (obj.appearance as AppearanceMode)
    : DEFAULT_THEME_PREFERENCE.appearance;
  const accent = VALID_THEME_ACCENTS.includes(obj.accent as ThemeAccentId)
    ? (obj.accent as ThemeAccentId)
    : DEFAULT_THEME_PREFERENCE.accent;
  return { appearance, accent };
}

export function detectSystemPrefersDark(): boolean {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return true;
}

export function resolveEffectiveThemeMode(
  appearance: AppearanceMode,
  systemPrefersDark: boolean = detectSystemPrefersDark()
): ResolvedThemeMode {
  if (appearance === 'light') return 'light';
  if (appearance === 'dark') return 'dark';
  return systemPrefersDark ? 'dark' : 'light';
}

export function applyThemeToDocument(
  preference: ThemePreference,
  systemPrefersDark: boolean = detectSystemPrefersDark()
): ResolvedThemeMode {
  const effectiveMode = resolveEffectiveThemeMode(preference.appearance, systemPrefersDark);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.theme = effectiveMode;
    document.documentElement.dataset.accent = preference.accent;
    document.documentElement.style.colorScheme = effectiveMode;
  }
  return effectiveMode;
}

export async function loadThemePreference(): Promise<ThemePreference> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([THEME_STORAGE_KEY], (res) => {
          if (chrome.runtime?.lastError) {
            resolve({ ...DEFAULT_THEME_PREFERENCE });
            return;
          }
          resolve(normalizeThemePreference(res?.[THEME_STORAGE_KEY]));
        });
      } catch {
        resolve({ ...DEFAULT_THEME_PREFERENCE });
      }
    });
  }
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_STORAGE_KEY) : null;
    if (raw) {
      return normalizeThemePreference(JSON.parse(raw));
    }
  } catch {
    // ignore storage fallback errors
  }
  return { ...DEFAULT_THEME_PREFERENCE };
}

export function saveThemePreference(preference: ThemePreference): void {
  const normalized = normalizeThemePreference(preference);
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    try {
      chrome.storage.local.set({ [THEME_STORAGE_KEY]: normalized });
    } catch {
      // ignore storage errors
    }
    return;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(normalized));
    }
  } catch {
    // ignore storage errors
  }
}
