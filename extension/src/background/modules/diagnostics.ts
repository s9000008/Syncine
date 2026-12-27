import {
  DiagnosticReportRequestPayload,
  P2PDiagnosticData,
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
export const LAST_P2P_DIAGNOSTIC_SESSION_KEY = 'syncine_last_p2p_diagnostic_snapshot';

export interface BackgroundDiagnosticEvent {
  timestamp: string;
  category: 'CONTENTION' | 'SYNC' | 'SESSION' | 'SYSTEM';
  event: string;
  detail?: string;
}

export type { ReportCategory, DiagnosticReportRequestPayload, UnifiedDiagnosticReport };

const diagnosticBuffer: BackgroundDiagnosticEvent[] = [];
let lastContentionLoggedAt = 0;
let lastP2PDiagnosticSnapshot: Partial<P2PDiagnosticData> | null = null;

function hasUsefulP2PDiagnostic(snapshot?: Partial<P2PDiagnosticData> | null): boolean {
  if (!snapshot || typeof snapshot !== 'object') return false;
  if (Array.isArray(snapshot.recentLogs) && snapshot.recentLogs.length > 0) return true;
  if (snapshot.selectedPairSummary) return true;
  if (Array.isArray(snapshot.stunErrors) && snapshot.stunErrors.length > 0) return true;
  const ice = snapshot.iceStateSummary;
  if (
    ice &&
    ((ice.signalingState && ice.signalingState !== 'n/a') ||
      (ice.iceGatheringState && ice.iceGatheringState !== 'n/a') ||
      (ice.iceConnectionState && ice.iceConnectionState !== 'n/a') ||
      (ice.connectionState && ice.connectionState !== 'n/a'))
  ) {
    return true;
  }
  const c = snapshot.candidatesSummary;
  if (c && ((c.host || 0) > 0 || (c.srflx || 0) > 0 || (c.prflx || 0) > 0 || (c.relay || 0) > 0)) {
    return true;
  }
  const rc = snapshot.remoteCandidatesSummary;
  if (rc && ((rc.host || 0) > 0 || (rc.srflx || 0) > 0 || (rc.prflx || 0) > 0 || (rc.relay || 0) > 0)) {
    return true;
  }
  return false;
}

/**
 * 暫存最近一次有效的 P2P 診斷快照（記憶體 + chrome.storage.session 雙寫），防止 Offscreen 關閉後回報遺失
 */
export function cacheP2PDiagnosticSnapshot(snapshot?: Partial<P2PDiagnosticData> | null): void {
  if (!hasUsefulP2PDiagnostic(snapshot)) return;
  const incomingLogsCount = Array.isArray(snapshot?.recentLogs) ? snapshot!.recentLogs.length : 0;
  const existingLogsCount = Array.isArray(lastP2PDiagnosticSnapshot?.recentLogs)
    ? lastP2PDiagnosticSnapshot!.recentLogs.length
    : 0;
  if (existingLogsCount > 0 && incomingLogsCount === 0) {
    return;
  }

  lastP2PDiagnosticSnapshot = {
    ...snapshot,
    candidatesSummary: snapshot?.candidatesSummary ? { ...snapshot.candidatesSummary } : undefined,
    remoteCandidatesSummary: snapshot?.remoteCandidatesSummary ? { ...snapshot.remoteCandidatesSummary } : undefined,
    iceStateSummary: snapshot?.iceStateSummary ? { ...snapshot.iceStateSummary } : undefined,
    selectedPairSummary: snapshot?.selectedPairSummary ? { ...snapshot.selectedPairSummary } : undefined,
    stunErrors: Array.isArray(snapshot?.stunErrors) ? [...snapshot!.stunErrors] : undefined,
    recentLogs: Array.isArray(snapshot?.recentLogs) ? snapshot!.recentLogs.slice(-30) : undefined
  };

  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.session?.set) {
      void chrome.storage.session.set({
        [LAST_P2P_DIAGNOSTIC_SESSION_KEY]: lastP2PDiagnosticSnapshot
      });
    }
  } catch {}
}

export function clearCachedP2PDiagnosticSnapshot(): void {
  lastP2PDiagnosticSnapshot = null;
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.session?.remove) {
      void chrome.storage.session.remove(LAST_P2P_DIAGNOSTIC_SESSION_KEY);
    }
  } catch {}
}

export async function getCachedP2PDiagnosticSnapshot(): Promise<Partial<P2PDiagnosticData> | null> {
  if (lastP2PDiagnosticSnapshot) {
    return lastP2PDiagnosticSnapshot;
  }
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.session?.get) {
      const stored = await chrome.storage.session.get(LAST_P2P_DIAGNOSTIC_SESSION_KEY);
      const saved = stored?.[LAST_P2P_DIAGNOSTIC_SESSION_KEY] as Partial<P2PDiagnosticData> | undefined;
      if (hasUsefulP2PDiagnostic(saved)) {
        lastP2PDiagnosticSnapshot = saved!;
        return lastP2PDiagnosticSnapshot;
      }
    }
  } catch {}
  return null;
}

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
  lastP2PDiagnosticSnapshot = null;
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
      return '平台支援與適配異常';
    case 'P2P_CONNECTION':
      return 'P2P 與網路連線異常';
    case 'SYNC_BEHAVIOR':
    default:
      return '影音同步與房間異常';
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

function resolvePlatformSupportLabel(cleanPlatform: string, isSupportedSite?: boolean): string {
  if (cleanPlatform !== 'unknown' && cleanPlatform !== 'universal' && isSupportedSite !== false) {
    return '正式支援 (Official)';
  }
  if (cleanPlatform === 'universal' || (isSupportedSite === true && cleanPlatform === 'unknown')) {
    return '通用彩蛋 (Universal Easter Egg)';
  }
  return '未收錄 (Unlisted)';
}

export function buildUnifiedDiagnosticReport(params: {
  roomState: RoomStateInfo | null;
  category?: ReportCategory;
  mode?: 'DEFAULT' | 'CUSTOM_IP' | 'P2P';
  errorCode?: string;
  hostname?: string;
  platformId?: string;
  isSupportedSite?: boolean;
  userSummary?: string;
  extensionVersion?: string;
  p2pMarkdown?: string;
  p2pDiagnostic?: Partial<P2PDiagnosticData>;
}): UnifiedDiagnosticReport {
  const { roomState } = params;
  const conflict = roomState?.playbackConflict;
  const contentionDetected = Boolean(conflict?.detected);
  const requestedMode =
    params.mode === 'P2P' || params.mode === 'DEFAULT' || params.mode === 'CUSTOM_IP' ? params.mode : undefined;
  const mode = roomState?.mode || requestedMode || 'DEFAULT';

  const category = inferReportCategory({
    category: params.category,
    errorCode: params.errorCode,
    contentionDetected,
    mode
  });

  const explicitErrorCode = params.errorCode ? sanitizeLog(params.errorCode, 48) : '';
  const defaultCodeByCategory =
    contentionDetected
      ? CONTENTION_ERROR_CODE
      : category === 'P2P_CONNECTION'
      ? 'ERR_P2P_TIMEOUT'
      : category === 'PLATFORM_COMPAT'
      ? 'PLATFORM_COMPAT_CHECK'
      : 'DIAGNOSTIC_SNAPSHOT';

  const errorCode = explicitErrorCode || defaultCodeByCategory;
  const version = sanitizeLog(params.extensionVersion || getSafeExtensionVersion(), 24);
  const maskedRoom = roomState?.roomId ? maskIdentifier(roomState.roomId) : 'N/A';
  const nowIso = new Date().toISOString();

  const rawHostCandidate = params.hostname || conflict?.hostname || roomState?.currentUrl || '';
  const cleanHost = rawHostCandidate ? extractPureHostname(rawHostCandidate) : 'unknown';
  const cleanPlatform = sanitizeTextForDiagnostic(params.platformId || conflict?.platformId || 'unknown', 32);
  const cleanUserSummary = params.userSummary ? sanitizeTextForDiagnostic(params.userSummary, 200) : '';
  const isContentionIssue = contentionDetected || errorCode === CONTENTION_ERROR_CODE;
  const summaryText = cleanUserSummary || getDefaultProblemDescription(category, isContentionIssue);

  const buildReportLines = (eventLimit: number): string[] => {
    // 共同基礎區段 1 & 2 (嚴格對齊規格 5.6.4 第 2 項)
    const out: string[] = [
      '### 📌 問題分類與現象描述',
      `- **回報類別**: \`${category}\` (${getCategoryDisplayName(category)})`,
      `- **使用者簡述**: ${summaryText}`,
      '- **重現步驟**:',
      '  1. 開啟目標影片分頁並啟動 Syncine',
      '  2. 建立或加入同步觀影房間',
      '  3. 觸發異常之具體操作：',
      '- **預期與實際現象**:',
      '  - 預期現象：正常連線並即時同步播放狀態',
      '  - 實際現象：(請於此補充實際看到之畫面或錯誤現象)',
      '',
      '### 🧩 執行環境與系統摘要',
      `- **擴充套件版本**: Syncine v${version} (Chrome MV3)`,
      `- **瀏覽器與 OS 大類**: ${getSafeEnvironmentCategory()}`,
      `- **連線模式**: ${mode}`,
      `- **房間角色**: ${getRoomRoleLabel(roomState)}`,
      `- **房間識別碼**: ${maskedRoom}`,
      `- **觸發代碼**: ${errorCode}`,
      `- **ISO-8601 時間戳**: ${nowIso}`,
      '',
      '### 🔍 分類專屬診斷遙測'
    ];

    // 分類專屬遙測區段 (嚴格依三大分類各自獨立輸出專屬欄位與對應事件，不混雜其他分類遙測)
    if (category === 'PLATFORM_COMPAT') {
      const supportLabel = resolvePlatformSupportLabel(cleanPlatform, params.isSupportedSite);
      const conflictLimit = Math.min(10, eventLimit);

      out.push(`- **目標網域 (僅 Hostname)**: ${cleanHost}`);
      out.push(`- **平台識別碼 (platformId)**: ${cleanPlatform}`);
      out.push(`- **網站支援狀態**: ${supportLabel}`);

      if (conflict && (conflict.detected || conflict.reversalCount > 0)) {
        const conflictHost = extractPureHostname(conflict.hostname || cleanHost);
        const conflictPlatform = sanitizeTextForDiagnostic(conflict.platformId || cleanPlatform, 32);
        out.push(
          `- **播放控制衝突狀態 (playbackConflict)**: ${
            conflict.circuitBreakerActive ? '斷路器已啟動 (Circuit Breaker Active)' : '監測中 (Monitoring)'
          } | 反轉次數: ${conflict.reversalCount} | 網域: ${conflictHost} (${conflictPlatform})`
        );

        const recentConflictEvents = Array.isArray(conflict.recentEvents)
          ? conflict.recentEvents.slice(-conflictLimit)
          : [];
        if (recentConflictEvents.length > 0) {
          out.push('');
          out.push(`#### ⚠️ 近 ${recentConflictEvents.length} 筆 CONTENTION 狀態反轉事件`);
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
      } else {
        out.push('- **播放控制衝突狀態 (playbackConflict)**: 正常 (未偵測到異常播放反轉)');
      }

      const contentionBgEvents = diagnosticBuffer.filter((e) => e.category === 'CONTENTION').slice(-conflictLimit);
      if (contentionBgEvents.length > 0) {
        out.push('');
        out.push(`#### 📋 近 ${contentionBgEvents.length} 筆背景 CONTENTION 事件紀錄`);
        out.push('```text');
        for (const evt of contentionBgEvents) {
          const timeStr = evt.timestamp.split('T')[1]?.slice(0, 8) || evt.timestamp;
          out.push(`[${timeStr}] [${evt.category}] ${evt.event}${evt.detail ? ` — ${evt.detail}` : ''}`);
        }
        out.push('```');
      }
      out.push('');
    } else if (category === 'SYNC_BEHAVIOR') {
      const syncLimit = Math.min(15, eventLimit);
      out.push(
        `- **房間成員狀態**: 成員數 ${roomState?.connectedPeerCount || 1} 人 | 連線狀態 ${
          roomState?.connectionStatus || 'IDLE'
        } | 觀眾控制權限 ${roomState?.allowGuestControl ? '已開放 (Interactive)' : '僅房主控制 (Controlled)'}`
      );
      if (cleanHost !== 'unknown') {
        out.push(`- **目前同步網域 (僅 Hostname)**: ${cleanHost} (${cleanPlatform})`);
      }

      const recentFlips = Array.isArray(conflict?.recentEvents) ? conflict!.recentEvents.slice(-syncLimit) : [];
      if (recentFlips.length > 0) {
        out.push('');
        out.push('#### 🔄 播放器狀態翻轉與時間差 (State Flips & deltaMs)');
        out.push('```text');
        for (const evt of recentFlips) {
          const timeStr = new Date(evt.timestamp).toISOString().split('T')[1]?.slice(0, 8) || '00:00:00';
          const evtType = sanitizeLog(evt.type, 32);
          const evtAction = sanitizeLog(evt.observedAction, 12);
          const evtExpected = sanitizeLog(evt.expectedState, 12);
          out.push(
            `[${timeStr}] ${evtType} | ${evtExpected} -> ${evtAction} | delta=${Math.max(0, Math.round(evt.deltaMs))}ms | userInput=${evt.hadRecentUserInput ? 'Y' : 'N'}`
          );
        }
        out.push('```');
      }

      const syncBgEvents = diagnosticBuffer
        .filter((e) => e.category === 'SYNC' || e.category === 'SESSION' || e.category === 'CONTENTION')
        .slice(-syncLimit);
      out.push('');
      out.push(`#### 📋 近 ${syncBgEvents.length} 筆 SYNC / SESSION / CONTENTION 背景狀態機事件軌跡`);
      if (syncBgEvents.length > 0) {
        out.push('```text');
        for (const evt of syncBgEvents) {
          const timeStr = evt.timestamp.split('T')[1]?.slice(0, 8) || evt.timestamp;
          out.push(`[${timeStr}] [${evt.category}] ${evt.event}${evt.detail ? ` — ${evt.detail}` : ''}`);
        }
        out.push('```');
      } else {
        out.push('- (尚無近期背景狀態機事件)');
      }
      out.push('');
    } else if (category === 'P2P_CONNECTION') {
      const p2pLimit = Math.min(15, eventLimit);
      const p2pDiag = params.p2pDiagnostic;
      const p2pStatus = p2pDiag?.status || roomState?.p2pStatus || 'DISCONNECTED';
      const retryCount = typeof p2pDiag?.retryCount === 'number' ? p2pDiag.retryCount : 0;
      const cands = p2pDiag?.candidatesSummary || { host: 0, srflx: 0, prflx: 0, relay: 0 };
      const remoteCands = p2pDiag?.remoteCandidatesSummary;
      const iceStates = p2pDiag?.iceStateSummary;
      const pair = p2pDiag?.selectedPairSummary;
      const stunErrors = Array.isArray(p2pDiag?.stunErrors) ? p2pDiag!.stunErrors : [];

      out.push(`- **P2P 連線狀態 (P2PStatus)**: ${p2pStatus}`);
      out.push(`- **退避重試次數 (retryCount)**: ${retryCount} 次`);
      out.push(
        `- **ICE 候選者計數摘要 (本機)**: host: ${cands.host}, srflx: ${cands.srflx}, prflx: ${cands.prflx ?? 0}, relay: ${cands.relay}`
      );
      if (remoteCands) {
        out.push(
          `- **ICE 候選者計數摘要 (遠端)**: host: ${remoteCands.host}, srflx: ${remoteCands.srflx}, prflx: ${remoteCands.prflx ?? 0}, relay: ${remoteCands.relay}`
        );
      }
      if (
        iceStates &&
        ((iceStates.signalingState && iceStates.signalingState !== 'n/a') ||
          (iceStates.iceGatheringState && iceStates.iceGatheringState !== 'n/a') ||
          (iceStates.iceConnectionState && iceStates.iceConnectionState !== 'n/a') ||
          (iceStates.connectionState && iceStates.connectionState !== 'n/a'))
      ) {
        out.push(
          `- **WebRTC 狀態快照**: signaling=${iceStates.signalingState || 'n/a'} | iceGathering=${iceStates.iceGatheringState || 'n/a'} | iceConnection=${iceStates.iceConnectionState || 'n/a'} | connection=${iceStates.connectionState || 'n/a'}`
        );
      }
      if (pair) {
        const localLabel = `${pair.localType || 'unknown'}/${pair.localProtocol || '?'}`;
        const remoteLabel = `${pair.remoteType || 'unknown'}/${pair.remoteProtocol || '?'}`;
        const rttLabel = typeof pair.currentRoundTripTimeMs === 'number' ? `${pair.currentRoundTripTimeMs}ms` : 'n/a';
        out.push(
          `- **Candidate Pair 摘要**: ${localLabel} -> ${remoteLabel} | state=${pair.state || 'unknown'} | nominated=${pair.nominated ? 'Y' : 'N'} | rtt=${rttLabel} | req=${pair.requestsSent ?? 0}/resp=${pair.responsesReceived ?? 0}`
        );
      }
      if (stunErrors.length > 0) {
        const errList = stunErrors.map((e) => redactSensitiveStrings(String(e))).join(', ');
        out.push(`- **STUN 錯誤摘要**: ${errList}`);
      }

      const structuredLogs = Array.isArray(p2pDiag?.recentLogs) ? p2pDiag!.recentLogs.slice(-p2pLimit) : [];
      if (structuredLogs.length > 0) {
        out.push('');
        out.push(`#### 🔗 近 ${structuredLogs.length} 筆 p2pLogger 分階段脫敏日誌`);
        out.push('```text');
        for (const log of structuredLogs) {
          const timeStr = new Date(log.timestamp).toISOString().split('T')[1]?.slice(0, 8) || '00:00:00';
          const detailsStr = log.details ? ' ' + redactSensitiveStrings(JSON.stringify(log.details)) : '';
          out.push(`[${timeStr}] [${log.level}] [${log.stage}] ${redactSensitiveStrings(log.event)}${detailsStr}`);
        }
        out.push('```');
      } else if (params.p2pMarkdown && params.p2pMarkdown.trim()) {
        out.push('');
        out.push(`#### 🔗 p2pLogger 分階段脫敏日誌`);
        const rawLines = redactSensitiveStrings(params.p2pMarkdown.trim()).split('\n');
        const slicedLines = eventLimit < 15 && rawLines.length > eventLimit ? rawLines.slice(-eventLimit) : rawLines;
        out.push('```text');
        out.push(...slicedLines);
        out.push('```');
      }

      const sessionBgEvents = diagnosticBuffer.filter((e) => e.category === 'SESSION').slice(-p2pLimit);
      if (sessionBgEvents.length > 0) {
        out.push('');
        out.push(`#### 📋 背景 SESSION 事件軌跡 (近 ${sessionBgEvents.length} 筆)`);
        out.push('```text');
        for (const evt of sessionBgEvents) {
          const timeStr = evt.timestamp.split('T')[1]?.slice(0, 8) || evt.timestamp;
          out.push(`[${timeStr}] [${evt.category}] ${evt.event}${evt.detail ? ` — ${evt.detail}` : ''}`);
        }
        out.push('```');
      }
    }

    return out;
  };

  // 1. 完整未截斷 Markdown 報告 (供剪貼簿複製)
  const markdownReport = buildReportLines(15).join('\n');

  // 2. 依三大分類組裝 GitHub Issue Title 與 Labels (嚴格對齊規格 5.6.4 第 1 項)
  const repoBase = 'https://github.com/s9000008/Syncine/issues/new';
  let issueTitle: string;
  let labels: string;

  if (category === 'PLATFORM_COMPAT') {
    const hostForTitle = cleanHost !== 'unknown' ? cleanHost : 'video-site';
    const titleRight =
      explicitErrorCode
        ? explicitErrorCode
        : isContentionIssue
        ? CONTENTION_ERROR_CODE
        : '平台適配問題';
    issueTitle = `[Platform Compat] ${hostForTitle} - ${titleRight}`;
    labels = 'bug,compatibility';
  } else if (category === 'P2P_CONNECTION') {
    issueTitle = `[P2P Connection] ${errorCode} 連線異常回報`;
    labels = 'bug,p2p';
  } else {
    const syncRight = explicitErrorCode ? explicitErrorCode : '同步行為異常';
    issueTitle = `[Sync Behavior] [${mode}] ${syncRight}`;
    labels = 'bug,sync';
  }

  // 3. URL 長度安全截斷保護 (上限 3500 字元，僅保留摘要與最後 8 筆關鍵事件)
  let urlBody = markdownReport;
  let truncated = false;

  if (urlBody.length > MAX_GITHUB_URL_BODY_CHARS) {
    truncated = true;
    const truncationNotice =
      '\n\n> ⚠️ **預填長度安全截斷提示**：因瀏覽器網址長度上限 (3500 字元)，此處僅保留摘要與最後 8 筆關鍵事件；**完整未截斷之脫敏報告已自動複製至您的剪貼簿**，可直接按 `Ctrl+V` 貼上覆蓋。';
    const compactReport = buildReportLines(8).join('\n');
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
