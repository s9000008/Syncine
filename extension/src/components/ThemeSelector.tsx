import React, { useEffect, useRef, useState } from 'react';
import { Monitor, Moon, Palette, Sun, Check } from 'lucide-react';
import { useTheme } from '../theme/ThemeContext';
import { AppearanceMode, THEME_ACCENT_PRESETS, ThemeAccentId } from '../theme/theme';
import { useTranslation } from '../locales';

export const ThemeSelector: React.FC = () => {
  const { preference, setAppearance, setAccent } = useTheme();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const themeLabels = (t as any).theme || {
    buttonTitle: '外觀與色彩主題',
    appearanceTitle: '視窗外觀',
    system: '跟隨系統',
    light: '淺色',
    dark: '深色',
    paletteTitle: '色彩搭配',
    accents: {
      emerald: '翡翠綠',
      ocean: '海洋藍',
      violet: '星夜紫',
      rose: '珊瑚紅',
      amber: '暖陽琥珀'
    }
  };

  const appearanceOptions: { mode: AppearanceMode; label: string; icon: React.ReactNode }[] = [
    { mode: 'system', label: themeLabels.system, icon: <Monitor className="w-3 h-3" /> },
    { mode: 'light', label: themeLabels.light, icon: <Sun className="w-3 h-3" /> },
    { mode: 'dark', label: themeLabels.dark, icon: <Moon className="w-3 h-3" /> }
  ];

  const activePreset = THEME_ACCENT_PRESETS.find((p) => p.id === preference.accent) || THEME_ACCENT_PRESETS[0];

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        data-testid="theme-selector-btn"
        onClick={() => setOpen((prev) => !prev)}
        title={themeLabels.buttonTitle}
        aria-label={themeLabels.buttonTitle}
        className="flex items-center gap-1 px-2 py-1 rounded-lg bg-sc-surface hover:bg-sc-surface-2 border border-sc-border text-sc-text-muted hover:text-sc-text text-[11px] font-medium transition cursor-pointer shadow-sm"
      >
        <Palette className="w-3.5 h-3.5 text-sc-accent" />
        <span
          className="w-2 h-2 rounded-full border border-white/40 flex-shrink-0"
          style={{ backgroundColor: activePreset.swatchHex }}
        />
      </button>

      {open && (
        <div
          data-testid="theme-selector-popover"
          className="absolute right-0 mt-1.5 w-56 rounded-xl bg-sc-surface border border-sc-border-strong shadow-2xl p-3 z-50 space-y-3"
        >
          <div className="space-y-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-sc-text-subtle">
              {themeLabels.appearanceTitle}
            </div>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-sc-surface-deep border border-sc-border">
              {appearanceOptions.map((opt) => {
                const isSelected = preference.appearance === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    data-testid={`theme-appearance-${opt.mode}`}
                    onClick={() => setAppearance(opt.mode)}
                    className={`flex flex-col items-center justify-center gap-0.5 py-1.5 px-1 rounded-md text-[10px] font-semibold transition cursor-pointer ${
                      isSelected
                        ? 'bg-sc-accent text-white shadow-sm'
                        : 'text-sc-text-muted hover:text-sc-text hover:bg-sc-surface-2'
                    }`}
                  >
                    {opt.icon}
                    <span className="truncate max-w-full">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-sc-text-subtle">
              {themeLabels.paletteTitle}
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {THEME_ACCENT_PRESETS.map((preset) => {
                const isSelected = preference.accent === preset.id;
                const label = themeLabels.accents?.[preset.id as ThemeAccentId] || preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`theme-accent-${preset.id}`}
                    onClick={() => setAccent(preset.id)}
                    title={label}
                    aria-label={label}
                    className={`relative h-8 rounded-lg flex items-center justify-center transition cursor-pointer border ${
                      isSelected
                        ? 'border-sc-text scale-105 shadow-md'
                        : 'border-transparent hover:scale-105 opacity-85 hover:opacity-100'
                    }`}
                    style={{
                      background: `linear-gradient(135deg, ${preset.swatchHex}, ${preset.secondaryHex})`
                    }}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5 text-white drop-shadow" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
