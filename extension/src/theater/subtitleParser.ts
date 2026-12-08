import { SubtitleCue } from '../types/protocol';

/**
 * Syncine 3.0.0 純本地外掛字幕解析引擎 (.srt / .vtt / .ass / .ssa)
 *
 * 資安原則：
 * - 100% 本地純 TypeScript 執行，零外部遠端依賴
 * - 嚴格剝離 HTML 標籤與 ASS 特效控制碼，僅保留純文字與換行，杜絕 XSS
 * - 限制最大條目數與單條長度，防範惡意超大字幕檔引發記憶體耗竭
 */

export const MAX_SUBTITLE_CUES = 15_000;
export const MAX_CUE_TEXT_LENGTH = 500;

export interface ParsedSubtitleResult {
  format: 'srt' | 'vtt' | 'ass';
  cues: SubtitleCue[];
}

function parseTimestampToSeconds(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  // 支援 HH:MM:SS.mmm、H:MM:SS.cc (ASS)、MM:SS.mmm
  const parts = cleaned.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s) && h >= 0 && m >= 0 && s >= 0) {
      return h * 3600 + m * 60 + s;
    }
  } else if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s) && m >= 0 && s >= 0) {
      return m * 60 + s;
    }
  }
  return null;
}

/**
 * 淨化字幕文字：移除危險 HTML 標籤與 ASS 控制碼，統一換行符
 */
export function sanitizeSubtitleText(raw: string): string {
  return String(raw || '')
    .replace(/\{\\[^}]*\}/g, '') // ASS/SSA 特效標籤 {\an8}, {\pos(...)}
    .replace(/\\N|\\n/g, '\n') // ASS 換行符
    .replace(/\\h/g, ' ') // ASS 硬空白
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '') // 剝除所有 HTML 標籤防 XSS
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .slice(0, MAX_CUE_TEXT_LENGTH);
}

function parseSrtOrVtt(content: string, format: 'srt' | 'vtt'): SubtitleCue[] {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    if (cues.length >= MAX_SUBTITLE_CUES) break;
    const lines = block
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    if (lines.length === 0) continue;

    // 跳過 WebVTT 標頭與註解
    const firstUpper = lines[0].trim().toUpperCase();
    if (
      firstUpper.startsWith('WEBVTT') ||
      firstUpper.startsWith('NOTE') ||
      firstUpper.startsWith('STYLE') ||
      firstUpper.startsWith('REGION')
    ) {
      continue;
    }

    const timingLineIdx = lines.findIndex((line) => line.includes('-->'));
    if (timingLineIdx === -1) continue;

    const timingLine = lines[timingLineIdx];
    const [rawStart, rawEndWithSettings] = timingLine.split('-->');
    if (!rawStart || !rawEndWithSettings) continue;

    // 去除 VTT 時間軸後方的定位參數 (如 align:start position:0%)
    const rawEnd = rawEndWithSettings.trim().split(/\s+/)[0];
    const start = parseTimestampToSeconds(rawStart);
    const end = parseTimestampToSeconds(rawEnd);
    if (start === null || end === null || end <= start) continue;

    const textLines = lines.slice(timingLineIdx + 1);
    const text = sanitizeSubtitleText(textLines.join('\n'));
    if (!text) continue;

    cues.push({
      start: Math.round(start * 1000) / 1000,
      end: Math.round(end * 1000) / 1000,
      text
    });
  }

  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return cues;
}

function parseAssOrSsa(content: string): SubtitleCue[] {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const cues: SubtitleCue[] = [];

  let inEvents = false;
  let formatFields: string[] = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];

  for (const rawLine of lines) {
    if (cues.length >= MAX_SUBTITLE_CUES) break;
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;

    if (line.startsWith('[')) {
      inEvents = line.toLowerCase() === '[events]';
      continue;
    }

    if (!inEvents) continue;

    if (line.toLowerCase().startsWith('format:')) {
      formatFields = line
        .slice(7)
        .split(',')
        .map((f) => f.trim().toLowerCase());
      continue;
    }

    if (line.toLowerCase().startsWith('dialogue:')) {
      const body = line.slice(9).trim();
      const startIdx = formatFields.indexOf('start');
      const endIdx = formatFields.indexOf('end');
      const textIdx = formatFields.indexOf('text');
      const effectiveStartIdx = startIdx >= 0 ? startIdx : 1;
      const effectiveEndIdx = endIdx >= 0 ? endIdx : 2;
      const effectiveTextIdx = textIdx >= 0 ? textIdx : 9;

      // 僅依欄位數切分前 effectiveTextIdx 個逗號，避免台詞內的逗號被截斷
      const parts: string[] = [];
      let cursor = 0;
      for (let i = 0; i < effectiveTextIdx; i++) {
        const commaPos = body.indexOf(',', cursor);
        if (commaPos === -1) break;
        parts.push(body.slice(cursor, commaPos).trim());
        cursor = commaPos + 1;
      }
      parts.push(body.slice(cursor));

      if (parts.length <= effectiveTextIdx) continue;
      const start = parseTimestampToSeconds(parts[effectiveStartIdx] || '');
      const end = parseTimestampToSeconds(parts[effectiveEndIdx] || '');
      if (start === null || end === null || end <= start) continue;

      const text = sanitizeSubtitleText(parts[effectiveTextIdx] || '');
      if (!text) continue;

      cues.push({
        start: Math.round(start * 1000) / 1000,
        end: Math.round(end * 1000) / 1000,
        text
      });
    }
  }

  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return cues;
}

export function detectSubtitleFormat(fileName: string, content: string): 'srt' | 'vtt' | 'ass' {
  const lower = (fileName || '').toLowerCase();
  if (lower.endsWith('.vtt')) return 'vtt';
  if (lower.endsWith('.ass') || lower.endsWith('.ssa')) return 'ass';
  if (lower.endsWith('.srt')) return 'srt';

  const trimmed = content.replace(/^\uFEFF/, '').trimStart();
  if (/^WEBVTT/i.test(trimmed)) return 'vtt';
  if (/\[Script Info\]/i.test(trimmed) || /^Dialogue:/im.test(trimmed)) return 'ass';
  return 'srt';
}

export function parseSubtitleContent(content: string, fileName: string = ''): ParsedSubtitleResult {
  const format = detectSubtitleFormat(fileName, content);
  const cues = format === 'ass' ? parseAssOrSsa(content) : parseSrtOrVtt(content, format);
  return { format, cues };
}

/**
 * 查詢當前播放時間（含偏移秒數）應顯示的所有字幕條目
 * 採用二分搜尋定位起點，確保 60fps 渲染高效不卡頓
 */
export function findActiveSubtitleCues(
  cues: readonly SubtitleCue[],
  currentTimeSec: number,
  offsetSec: number = 0
): SubtitleCue[] {
  if (!cues.length || !Number.isFinite(currentTimeSec)) return [];
  const targetTime = currentTimeSec + (Number.isFinite(offsetSec) ? offsetSec : 0);

  // 二分搜尋找出最後一個 start <= targetTime 的索引
  let lo = 0;
  let hi = cues.length - 1;
  let rightBound = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= targetTime) {
      rightBound = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (rightBound === -1) return [];

  // 向前掃描重疊中的條目（上限 25 條避免極端字幕檔線性退化）
  const active: SubtitleCue[] = [];
  const scanStart = Math.max(0, rightBound - 25);
  for (let i = scanStart; i <= rightBound; i++) {
    const cue = cues[i];
    if (cue.start <= targetTime && targetTime < cue.end) {
      active.push(cue);
    }
  }
  return active;
}
