import {
  DiagnosticReportRequestPayload,
  PlaybackConflictState,
  ReportCategory,
  RoomStateInfo,
  UnifiedDiagnosticReport
} from '../../types/protocol';
import { maskIdentifier, sanitizeIp } from '../../utils/p2pLogger';
import { sanitizeLog } from '../../utils/sanitize';

const MAX_DIAGNOSTIC_EVENTS = 40;
const CONTENTION_ERROR_CODE = 'ERR_PLAYBACK_CONTENTION';
export const MAX_GITHUB_URL_BODY_CHARS = 3500;

export interface BackgroundDiagnosticEvent {
  timestamp: string;
  category: 'CONTENTION' | 'SYNC' | 'SESSION' | 'SYSTEM';
  event: string;
  detail?: string;
}

export type { ReportCategory, DiagnosticReportRequestPayload, UnifiedDiagnosticReport };

const diagnosticBuffer: BackgroundDiagnosticEvent[] = [];
let lastContentionLoggedAt = 0;

function redactSensitiveStrings(text: string): string {
  const ipMasked = sanitizeIp(text);
  const redactedUrls = ipMasked.replace(
    /https?:\/\/([^/\s?#]+)(?:[^\s]*)?/gi,
    (_m, host) => `https://${host}/[REDACTED]`
  );
  return redactedUrls.replace(
    /\b(token|auth|key|pass(?:word)?|secret|cred|cookie|session)=([^\s&;,]+)/gi,
    '$1=[REDACTED]'
  );
}

function sanitizeTextForDiagnostic(raw: unknown, maxLen = 160): string {
  return sanitizeLog(redactSensitiveStrings(String(raw ?? '')), maxLen);
}

/**
 * 嚴格提取純淨 Hostname，徹底剝除 protocol、pathname、search query 與 hash (零敏感參數外洩)
 */
export function extractPureHostname(raw?: string): string {
  if (!raw || typeof raw !== 'string') return 'unknown';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'unknown') return 'unknown';
  if (/^(chrome|edge|brave|about|file|moz-extension|chrome-extension):/i.test(trimmed)) {
    return 'unknown';
  }
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    const clean = parsed.hostname.toLowerCase().replace(/[^a-z0-9.-]/g, '').slice(0, 64);
    return clean || 'unknown';
  } catch {
    const firstSegment = (trimmed.replace(/^https?:\/\//i, '').split(/[/?#:\s]/)[0] || '').toLowerCase();
    const clean = firstSegment.replace(/[^a-z0-9.-]/g, '').slice(0, 64);
    return clean || 'unknown';
  }
}

/**
 * 依據顯式分類或錯誤代碼自動推斷問題分類 (規格 5.6.4 / 第 8 節)
 */
export function inferReportCategory(params: {
  category?: ReportCategory;
  errorCode?: string;
  contentionDetected?: boolean;
  mode?: string;
}): ReportCategory {
  if (
    params.category === 'PLATFORM_COMPAT' ||
    params.category === 'SYNC_BEHAVIOR' ||
    params.category === 'P2P_CONNECTION'
  ) {
    return params.category;
  }

  const code = (params.errorCode || '').trim().toUpperCase();
  if (code === CONTENTION_ERROR_CODE || (!code && params.contentionDetected)) {
    return 'PLATFORM_COMPAT';
  }
  if (
    code.startsWith('ERR_P2P') ||
    code.startsWith('ERR_SERVER') ||
    code === 'ERR_NETWORK_DISCONNECTED' ||
    (!code && !params.contentionDetected && params.mode === 'P2P')
  ) {
    return 'P2P_CONNECTION';
  }
  return 'SYNC_BEHAVIOR';
}

/**
 * 記錄脫敏的 Background 系統/同步診斷事件 (Zero Console Scraping / Zero Privileged Info)
 */
export function recordDiagnosticEvent(
  category: BackgroundDiagnosticEvent['category'],
  event: string,
  detail?: string
): void {
  const entry: BackgroundDiagnosticEvent = {
    timestamp: new Date().toISOString(),
    category,
    event: sanitizeTextForDiagnostic(event, 80),
    detail: detail ? sanitizeTextForDiagnostic(detail, 180) : undefined
  };

  if (diagnosticBuffer.length >= MAX_DIAGNOSTIC_EVENTS) {
    diagnosticBuffer.shift();
  }
  diagnosticBuffer.push(entry);
}

/**
 * 記錄來自 Content Script 的純淨行為級控制權衝突遙測 (僅網域/狀態機旗標)
 */
export function recordContentionDiagnostic(conflict: PlaybackConflictState): void {
  if (!conflict || conflict.lastDetectedAt === lastContentionLoggedAt) {
    return;
  }
  lastContentionLoggedAt = conflict.lastDetectedAt;

  const cleanHost = extractPureHostname(conflict.hostname);
  const cleanPlatform = sanitizeTextForDiagnostic(conflict.platformId || 'unknown', 32);
  recordDiagnosticEvent(
    'CONTENTION',
    conflict.circuitBreakerActive ? 'CIRCUIT_BREAKER_ACTIVE' : 'PLAYBACK_CONTENTION',
    `host=${cleanHost} platform=${cleanPlatform} reversals=${conflict.reversalCount}`
  );
}

export function getDiagnosticEventsSnapshot(): BackgroundDiagnosticEvent[] {
  return [...diagnosticBuffer];
}

export function clearDiagnosticEventsForTest(): void {
  diagnosticBuffer.length = 0;
  lastContentionLoggedAt = 0;
}

function getRoomRoleLabel(roomState: RoomStateInfo | null): string {
  if (!roomState) return 'Idle (Not in room)';
  if (roomState.isHost) return 'Host';
  return roomState.allowGuestControl ? 'Guest (Interactive)' : 'Guest (Controlled)';
}

function getSafeExtensionVersion(): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.getManifest) {
      return chrome.runtime.getManifest().version || '2.x';
    }
  } catch {
    // 測試環境無 chrome.runtime 時退回預設標記
  }
  return '2.x';
}

function getSafeEnvironmentCategory(): string {
  try {
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    if (!nav) return 'Chromium MV3';
    const ua = nav.userAgent || '';
    const browser = ua.includes('Edg/')
      ? 'Edge (Chromium)'
      : ua.includes('OPR/')
      ? 'Opera (Chromium)'
      : 'Chromium / Chrome';
    const os = ua.includes('Win')
      ? 'Windows'
      : ua.includes('Mac')
      ? 'macOS'
      : ua.includes('Linux')
      ? 'Linux'
      : 'Desktop';
    return `${browser} / ${os}`;
  } catch {
    return 'Chromium MV3';
  }
}

function getCategoryDisplayName(category: ReportCategory): string {
  switch (category) {
    case 'PLATFORM_COMPAT':
      return '平台支援與適配異常 (Platform Compatibility)';
    case 'P2P_CONNECTION':
      return 'P2P 與網路連線異常 (P2P & Network Connection)';
    case 'SYNC_BEHAVIOR':
    default:
      return '影音同步與房間異常 (Sync & Room Behavior)';
  }
}

function getDefaultProblemDescription(category: ReportCategory, isContention: boolean): string {
  if (isContention) {
    return '觀看影片期間發生播放／暫停反覆跳動，Syncine 已偵測到疑似第三方控制權衝突並觸發保護性節流。';
  }
  switch (category) {
    case 'PLATFORM_COMPAT':
      return '於目標串流平台觀看影片時遇到播放器偵測、選集連播或播放控制適配問題。';
    case 'P2P_CONNECTION':
      return '建立或加入房間時遇到 WebRTC P2P 信令握手逾時、ICE 打洞失敗或中繼伺服器連線中斷。';
    case 'SYNC_BEHAVIOR':
    default:
      return '使用 Syncine 同步觀影期間遇到播放、暫停、時間軸進度或換集跳轉不同步現象。';
  }
}

export function buildUnifiedDiagnosticReport(params: {
  roomState: RoomStateInfo | null;
  category?: ReportCategory;
  errorCode?: string;
  hostname?: string;
  platformId?: string;
  isSupportedSite?: boolean;
  userSummary?: string;
  extensionVersion?: string;
  p2pMarkdown?: string;
}): UnifiedDiagnosticReport {
  const { roomState } = params;
  const conflict = roomState?.playbackConflict;
  const contentionDetected = Boolean(conflict?.detected);

  const category = inferReportCategory({
    category: params.category,
    errorCode: params.errorCode,
    contentionDetected,
    mode: roomState?.mode
  });

  const defaultCodeByCategory =
    contentionDetected
      ? CONTENTION_ERROR_CODE
      : category === 'P2P_CONNECTION'
      ? 'ERR_P2P_TIMEOUT'
      : category === 'PLATFORM_COMPAT'
      ? 'PLATFORM_COMPAT_CHECK'
      : 'DIAGNOSTIC_SNAPSHOT';

  const rawCode = params.errorCode || defaultCodeByCategory;
  const errorCode = sanitizeLog(rawCode, 48) || defaultCodeByCategory;
  const version = sanitizeLog(params.extensionVersion || getSafeExtensionVersion(), 24);
  const mode = roomState?.mode || 'DEFAULT';
  const maskedRoom = roomState?.roomId ? maskIdentifier(roomState.roomId) : 'N/A';
  const nowIso = new Date().toISOString();

  const rawHostCandidate = params.hostname || conflict?.hostname || roomState?.currentUrl || '';
  const cleanHost = rawHostCandidate ? extractPureHostname(rawHostCandidate) : 'unknown';
  const cleanPlatform = sanitizeTextForDiagnostic(params.platformId || conflict?.platformId || 'unknown', 32);
  const cleanUserSummary = params.userSummary ? sanitizeTextForDiagnostic(params.userSummary, 200) : '';
  const isContentionIssue = contentionDetected || errorCode === CONTENTION_ERROR_CODE;
  const summaryText = cleanUserSummary || getDefaultProblemDescription(category, isContentionIssue);

  const buildReportLines = (eventLimit: number, p2pMaxChars?: number): string[] => {
    const out: string[] = [
      '### 📌 問題分類與現象描述',
      `- **回報分類**: \`${category}\` — ${getCategoryDisplayName(category)}`,
      `- **使用者簡述**: ${summaryText}`,
      '- **重現步驟**: 1. 開啟目標影片分頁 -> 2. 建立或加入同步房間 -> 3. 觸發異常現象',
      '- **預期與實際現象**: (請於此補充實際畫面表現或控制反應)',
      '',
      '### 🧩 執行環境與系統摘要',
      '### 🛠️ Syncine 綜合診斷報告 (Diagnostic Report)',
      `- **擴充套件版本**: Syncine v${version} (Chrome MV3)`,
      `- **瀏覽器與系統大類**: ${getSafeEnvironmentCategory()}`,
      `- **連線模式**: ${mode}`,
      `- **房間角色**: ${getRoomRoleLabel(roomState)}`,
      `- **房間識別碼**: ${maskedRoom}`,
      `- **觸發代碼**: ${errorCode}`,
      `- **時間戳**: ${nowIso}`,
      '',
      '### 🔍 分類專屬診斷遙測'
    ];

    if (category === 'PLATFORM_COMPAT' || isContentionIssue) {
      const supportLabel =
        params.isSupportedSite === true
          ? '正式支援或已啟用 (Supported / Active)'
          : params.isSupportedSite === false
          ? '未收錄或通用模式未啟用 (Unsupported / Unlisted)'
          : cleanPlatform !== 'unknown'
          ? `已識別平台 (${cleanPlatform})`
          : '未指定 (N/A)';
      out.push(`- **目標網域 (僅 Hostname)**: ${cleanHost} (${cleanPlatform})`);
      out.push(`- **網站支援狀態**: ${supportLabel}`);
    }

    if (category === 'SYNC_BEHAVIOR') {
      out.push(`- **房間成員數**: ${roomState?.connectedPeerCount || 1}`);
      out.push(`- **房間連線狀態**: ${roomState?.connectionStatus || 'IDLE'}`);
      if (cleanHost !== 'unknown') {
        out.push(`- **目標網域 (僅 Hostname)**: ${cleanHost} (${cleanPlatform})`);
      }
    }

    if (category === 'P2P_CONNECTION') {
      out.push(`- **P2P 狀態機**: ${roomState?.p2pStatus || 'DISCONNECTED'}`);
      out.push(`- **房間連線狀態**: ${roomState?.connectionStatus || 'DISCONNECTED'}`);
      out.push(`- **房間成員數**: ${roomState?.connectedPeerCount || 1}`);
    }

    if (conflict && (conflict.detected || conflict.reversalCount > 0)) {
      const conflictHost = extractPureHostname(conflict.hostname || cleanHost);
      const conflictPlatform = sanitizeTextForDiagnostic(conflict.platformId || cleanPlatform, 32);
      out.push('');
      out.push('#### ⚠️ 播放控制權衝突遙測 (Playback Contention Telemetry)');
      out.push(
        `- **保護狀態**: ${conflict.circuitBreakerActive ? '斷路器已啟動 (Circuit Breaker Active)' : '監測中 (Monitoring)'}`
      );
      out.push(`- **目標網域 (僅 Hostname)**: ${conflictHost} (${conflictPlatform})`);
      out.push(`- **短時間狀態反轉次數**: ${conflict.reversalCount}`);
      out.push(
        '- **可能原因與建議**: 疑似頁面存在其他第三方同步／播放控制擴充套件同時操作 `<video>`，建議暫時停用其他同類擴充套件後重新整理分頁。'
      );

      const recentConflictEvents = Array.isArray(conflict.recentEvents)
        ? conflict.recentEvents.slice(-Math.min(10, eventLimit))
        : [];
      if (recentConflictEvents.length > 0) {
        out.push('');
        out.push('```text');
        for (const evt of recentConflictEvents) {
          const timeStr = new Date(evt.timestamp).toISOString().split('T')[1]?.slice(0, 8) || '00:00:00';
          const evtType = sanitizeLog(evt.type, 32);
          const evtAction = sanitizeLog(evt.observedAction, 12);
          const evtExpected = sanitizeLog(evt.expectedState, 12);
          out.push(
            `[${timeStr}] ${evtType} | observed=${evtAction} expected=${evtExpected} | delta=${Math.max(0, Math.round(evt.deltaMs))}ms | userInput=${evt.hadRecentUserInput ? 'Y' : 'N'}`
          );
        }
        out.push('```');
      }
      out.push('');
    } else {
      out.push('- **播放控制衝突狀態**: 正常 (未偵測到異常播放反轉)');
      out.push('');
    }

    const filteredBgEvents =
      category === 'P2P_CONNECTION'
        ? diagnosticBuffer.filter((e) => e.category === 'SESSION' || e.category === 'SYSTEM' || e.category === 'SYNC')
        : diagnosticBuffer;
    const recentBgEvents = filteredBgEvents.slice(-eventLimit);
    if (recentBgEvents.length > 0) {
      out.push('#### 📋 背景狀態機事件軌跡 (Sanitized Events)');
      out.push('```text');
      for (const evt of recentBgEvents) {
        const timeStr = evt.timestamp.split('T')[1]?.slice(0, 8) || evt.timestamp;
        out.push(`[${timeStr}] [${evt.category}] ${evt.event}${evt.detail ? ` — ${evt.detail}` : ''}`);
      }
      out.push('```');
      out.push('');
    }

    if (params.p2pMarkdown && params.p2pMarkdown.trim()) {
      out.push('#### 🔗 WebRTC / P2P 補充遙測');
      let cleanP2p = redactSensitiveStrings(params.p2pMarkdown.trim());
      if (typeof p2pMaxChars === 'number' && cleanP2p.length > p2pMaxChars) {
        const p2pLines = cleanP2p.split('\n');
        cleanP2p = p2pLines.slice(0, 10).concat(['...(已精簡中間日誌)...'], p2pLines.slice(-8)).join('\n');
        if (cleanP2p.length > p2pMaxChars) {
          cleanP2p = cleanP2p.slice(0, p2pMaxChars) + '\n...(truncated)';
        }
      }
      out.push(cleanP2p);
      out.push('');
    }

    out.push(
      '> 🔒 隱私保護聲明：Syncine 採用零額外權限架構，絕不讀取頁面 Console、Cookie 或完整網址查詢參數；上述資料僅為本機脫敏之狀態機遙測。'
    );

    return out;
  };

  // 1. 完整未截斷 Markdown 報告 (供剪貼簿複製)
  const markdownReport = buildReportLines(15).join('\n');

  // 2. 依三大分類組裝 GitHub Issue Title 與 Labels (規格 5.6.4)
  const repoBase = 'https://github.com/s9000008/Syncine/issues/new';
  let issueTitle: string;
  let labels: string;

  if (category === 'PLATFORM_COMPAT') {
    const hostForTitle = cleanHost !== 'unknown' ? cleanHost : 'video-site';
    const suffix = isContentionIssue
      ? `${CONTENTION_ERROR_CODE} 播放控制權衝突回報`
      : params.errorCode
      ? errorCode
      : '平台適配問題';
    issueTitle = `[Platform Compat] ${hostForTitle} - ${suffix}`;
    labels = 'bug,compatibility';
  } else if (category === 'P2P_CONNECTION') {
    issueTitle = `[P2P Connection] ${errorCode} 連線異常回報`;
    labels = 'bug,p2p';
  } else {
    const syncSuffix = params.errorCode ? errorCode : '同步行為異常';
    issueTitle = `[Sync Behavior] [${mode}] ${syncSuffix}`;
    labels = 'bug,sync';
  }

  // 3. URL 長度安全截斷保護 (上限 3500 字元)
  let urlBody = markdownReport;
  let truncated = false;

  if (urlBody.length > MAX_GITHUB_URL_BODY_CHARS) {
    truncated = true;
    const truncationNotice =
      '\n\n> ⚠️ **預填長度安全截斷提示**：因瀏覽器網址長度上限 (3500 字元)，此處僅保留最近 8 筆關鍵事件；**完整未截斷之脫敏報告已自動複製至您的剪貼簿**，可直接按 `Ctrl+V` 貼上覆蓋。';
    const compactReport = buildReportLines(8, 900).join('\n');
    if (compactReport.length + truncationNotice.length <= MAX_GITHUB_URL_BODY_CHARS) {
      urlBody = compactReport + truncationNotice;
    } else {
      const allowedSlice = Math.max(500, MAX_GITHUB_URL_BODY_CHARS - truncationNotice.length - 20);
      urlBody = compactReport.slice(0, allowedSlice) + '\n```\n' + truncationNotice;
    }
  }

  const query = new URLSearchParams({
    title: issueTitle,
    labels,
    body: urlBody
  });

  return {
    category,
    markdownReport,
    githubIssueUrl: `${repoBase}?${query.toString()}`,
    errorCode,
    contentionDetected,
    truncated
  };
}
