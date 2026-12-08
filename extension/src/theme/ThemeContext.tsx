import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  AppearanceMode,
  DEFAULT_THEME_PREFERENCE,
  ResolvedThemeMode,
  THEME_STORAGE_KEY,
  ThemeAccentId,
  ThemePreference,
  applyThemeToDocument,
  detectSystemPrefersDark,
  loadThemePreference,
  normalizeThemePreference,
  resolveEffectiveThemeMode,
  saveThemePreference
} from './theme';

interface ThemeContextValue {
  preference: ThemePreference;
  resolvedMode: ResolvedThemeMode;
  setAppearance: (appearance: AppearanceMode) => void;
  setAccent: (accent: ThemeAccentId) => void;
  setPreference: (next: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  preference: DEFAULT_THEME_PREFERENCE,
  resolvedMode: 'dark',
  setAppearance: () => {},
  setAccent: () => {},
  setPreference: () => {}
});

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [preference, setPreferenceState] = useState<ThemePreference>(DEFAULT_THEME_PREFERENCE);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => detectSystemPrefersDark());

  const resolvedMode = resolveEffectiveThemeMode(preference.appearance, systemPrefersDark);

  useEffect(() => {
    applyThemeToDocument(preference, systemPrefersDark);
  }, [preference, systemPrefersDark]);

  useEffect(() => {
    let active = true;
    loadThemePreference().then((loaded) => {
      if (active) {
        setPreferenceState(loaded);
      }
    });

    const mql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;

    const handleMediaChange = (e: MediaQueryListEvent) => {
      setSystemPrefersDark(e.matches);
    };

    if (mql) {
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', handleMediaChange);
      } else if (typeof (mql as any).addListener === 'function') {
        (mql as any).addListener(handleMediaChange);
      }
    }

    const handleStorageChange = (changes: any, areaName: string) => {
      if (areaName === 'local' && changes?.[THEME_STORAGE_KEY]?.newValue) {
        setPreferenceState(normalizeThemePreference(changes[THEME_STORAGE_KEY].newValue));
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(handleStorageChange);
    }

    return () => {
      active = false;
      if (mql) {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', handleMediaChange);
        } else if (typeof (mql as any).removeListener === 'function') {
          (mql as any).removeListener(handleMediaChange);
        }
      }
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(handleStorageChange);
      }
    };
  }, []);

  const updatePreference = useCallback((next: ThemePreference) => {
    const normalized = normalizeThemePreference(next);
    setPreferenceState(normalized);
    saveThemePreference(normalized);
  }, []);

  const setAppearance = useCallback(
    (appearance: AppearanceMode) => {
      setPreferenceState((prev) => {
        const normalized = normalizeThemePreference({ ...prev, appearance });
        saveThemePreference(normalized);
        return normalized;
      });
    },
    []
  );

  const setAccent = useCallback(
    (accent: ThemeAccentId) => {
      setPreferenceState((prev) => {
        const normalized = normalizeThemePreference({ ...prev, accent });
        saveThemePreference(normalized);
        return normalized;
      });
    },
    []
  );

  return (
    <ThemeContext.Provider
      value={{
        preference,
        resolvedMode,
        setAppearance,
        setAccent,
        setPreference: updatePreference
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
};

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
