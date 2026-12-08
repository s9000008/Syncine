import React from 'react';
import { SubtitleCue } from '../types/protocol';

interface SubtitleOverlayProps {
  cues: SubtitleCue[];
  enabled: boolean;
  fontScale: number;
}

/**
 * 向量字幕疊加層：純文字節點渲染（嚴格防範 HTML 注入與 XSS）
 * 支援字級縮放與高對比半透明黑底，全螢幕與一般視窗皆清晰可讀
 */
export const SubtitleOverlay: React.FC<SubtitleOverlayProps> = ({ cues, enabled, fontScale }) => {
  if (!enabled || cues.length === 0) return null;

  const clampedScale = Math.max(0.7, Math.min(2.0, fontScale || 1));
  const fontSizePx = Math.round(22 * clampedScale);

  return (
    <div
      data-testid="theater-subtitle-overlay"
      className="pointer-events-none absolute inset-x-4 bottom-14 flex flex-col items-center justify-end gap-1.5 z-20 select-none"
    >
      {cues.map((cue, index) => (
        <div
          key={`${cue.start}-${cue.end}-${index}`}
          style={{ fontSize: `${fontSizePx}px`, lineHeight: 1.38 }}
          className="max-w-[88%] px-3.5 py-1.5 rounded-lg bg-black/75 text-white font-semibold text-center whitespace-pre-line shadow-[0_2px_12px_rgba(0,0,0,0.85)] backdrop-blur-[2px]"
        >
          {cue.text}
        </div>
      ))}
    </div>
  );
};
