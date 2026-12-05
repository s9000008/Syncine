import { IncomingHttpHeaders } from 'http';
import { getVideoIdentifier } from './types';
import { sanitizeLog } from './utils';

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';
export type LogFormat = 'logfmt' | 'json';
export type LogFieldValue = string | number | boolean | null | undefined;

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3
};

// 嚴格禁止寫入一般結構化日誌之機敏鍵名黑名單 (防範憑證與個資意外洩漏)
const BLOCKED_LOG_KEYS = new Set([
  'resumetoken',
  'hostresumetoken',
  'token',
  'password',
  'secret',
  'authorization',
  'cookie',
  'ip',
  'clientip',
  'remoteaddress',
  'x-forwarded-for',
  'fly-client-ip'
]);

const EVENT_CODE_PAD = 18;

export function resolveLogLevel(raw: string | undefined = process.env.LOG_LEVEL): LogLevel {
  const normalized = (raw || 'info').trim().toLowerCase();
  if (normalized === 'error' || normalized === 'warn' || normalized === 'info' || normalized === 'debug') {
    return normalized;
  }
  return 'info';
}

export function resolveLogFormat(raw: string | undefined = process.env.LOG_FORMAT): LogFormat {
  const normalized = (raw || 'logfmt').trim().toLowerCase();
  return normalized === 'json' ? 'json' : 'logfmt';
}

/**
 * 嚴格驗證 BCP 47 語系代碼 (長度 <= 10，如 zh-TW、zh-CN、en-US、ja-JP)
 */
export function sanitizeBcp47Lang(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,4})?$/.test(trimmed) && trimmed.length <= 10) {
    return trimmed;
  }
  return undefined;
}

/**
 * 讀取基礎設施邊緣節點粗粒度區域代碼（Fly.io 原生 Fly-Region 3 碼 POP，相容 Cloudflare CF-IPCountry）
 * 零個資、零 IP、零額外客戶端權限
 */
export function extractEdgeRegion(headers?: IncomingHttpHeaders | Record<string, string | string[] | undefined>): string {
  if (!headers) return 'direct';
  const rawFly = headers['fly-region'];
  const flyRegion = (Array.isArray(rawFly) ? rawFly[0] : rawFly || '').trim().toLowerCase();
  if (/^[a-z]{3}$/.test(flyRegion)) {
    return flyRegion;
  }

  const rawCf = headers['cf-ipcountry'];
  const cfCountry = (Array.isArray(rawCf) ? rawCf[0] : rawCf || '').trim().toLowerCase();
  if (/^[a-z]{2}$/.test(cfCountry) && cfCountry !== 'xx' && cfCountry !== 't1') {
    return `cf:${cfCountry}`;
  }

  return 'direct';
}

/**
 * 讀取客戶端連線握手附帶之純語意化版本字串 (無提供或格式不符時降級為 legacy)
 */
export function extractClientVersion(handshake?: {
  auth?: Record<string, unknown>;
  query?: Record<string, unknown>;
}): string {
  const raw = handshake?.auth?.version ?? handshake?.query?.ver;
  const candidate = (Array.isArray(raw) ? raw[0] : typeof raw === 'string' ? raw : '').trim().replace(/^v/i, '');
  if (/^[0-9]{1,2}\.[0-9]{1,3}\.[0-9]{1,3}(?:-[a-zA-Z0-9.]{1,16})?$/.test(candidate)) {
    return candidate;
  }
  return 'legacy';
}

/**
 * 產生脫敏影片摘要供日誌使用 (優先輸出平台短識別碼如 bili:BV1a1oSYyE4W，絕不輸出未淨化 query token)
 */
export function formatVideoLogSummary(rawUrl?: string): string {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) return 'none';
  const id = getVideoIdentifier(rawUrl);
  if (id && !/^https?:\/\//i.test(id)) {
    return sanitizeLog(id, 80);
  }
  try {
    const parsed = new URL(rawUrl.trim());
    return sanitizeLog(`${parsed.hostname}${parsed.pathname}`, 80) || 'none';
  } catch {
    return 'none';
  }
}

function formatLogfmtValue(raw: string | number | boolean): string {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? String(raw) : '0';
  }
  if (typeof raw === 'boolean') {
    return raw ? 'true' : 'false';
  }
  const clean = sanitizeLog(raw, 160);
  if (clean.length === 0) return '""';
  if (/[\s="]/.test(clean)) {
    return `"${clean.replace(/"/g, '\\"')}"`;
  }
  return clean;
}

/**
 * 格式化單行結構化日誌（支援 logfmt 與 json，自動清洗並阻斷機敏鍵）
 */
export function formatLogLine(
  level: LogLevel,
  event: string,
  fields: Record<string, LogFieldValue> = {},
  format: LogFormat = resolveLogFormat()
): string {
  const cleanEvent = sanitizeLog(event, 40).replace(/\s+/g, '_') || 'UNKNOWN';
  const safeEntries: [string, string | number | boolean][] = [];

  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue;
    const lowerKey = key.toLowerCase();
    if (BLOCKED_LOG_KEYS.has(lowerKey) || lowerKey === 'event' || lowerKey === 'level') continue;
    const cleanKey = sanitizeLog(key, 32).replace(/[^a-zA-Z0-9_.-]/g, '');
    if (!cleanKey) continue;
    if (typeof value === 'string') {
      safeEntries.push([cleanKey, sanitizeLog(value, 160)]);
    } else if (typeof value === 'number') {
      if (Number.isFinite(value)) safeEntries.push([cleanKey, value]);
    } else if (typeof value === 'boolean') {
      safeEntries.push([cleanKey, value]);
    }
  }

  if (format === 'json') {
    const payload: Record<string, string | number | boolean> = {
      level: level.toUpperCase(),
      event: cleanEvent
    };
    for (const [k, v] of safeEntries) {
      payload[k] = v;
    }
    return JSON.stringify(payload);
  }

  const levelTag = `[${level.toUpperCase()}]`.padEnd(7, ' ');
  const eventToken = `event=${cleanEvent}`.padEnd(6 + EVENT_CODE_PAD, ' ');
  const kvPart = safeEntries.map(([k, v]) => `${k}=${formatLogfmtValue(v)}`).join(' ');
  return kvPart ? `${levelTag} ${eventToken} ${kvPart}` : `${levelTag} ${eventToken}`.trimEnd();
}

export function logEvent(
  level: LogLevel,
  event: string,
  fields: Record<string, LogFieldValue> = {}
): void {
  const activeLevel = resolveLogLevel();
  if (LEVEL_PRIORITY[level] > LEVEL_PRIORITY[activeLevel]) {
    return;
  }
  const line = formatLogLine(level, event, fields, resolveLogFormat());
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}
