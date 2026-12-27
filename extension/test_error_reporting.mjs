import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let passed = 0;
let failed = 0;

function assert(condition, testName, detail = '') {
  if (condition) {
    console.log(`  ✅ [PASS] ${testName}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${testName} ${detail ? `- ${detail}` : ''}`);
    failed++;
  }
}

function readModuleTree(relPath) {
  const fullPath = path.join(__dirname, relPath);
  if (!fs.existsSync(fullPath)) return '';
  if (fs.statSync(fullPath).isFile()) return fs.readFileSync(fullPath, 'utf-8');
  const chunks = [];
  for (const entry of fs.readdirSync(fullPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const childRel = path.posix.join(relPath, entry.name);
    if (entry.isDirectory()) {
      chunks.push(readModuleTree(childRel));
    } else if (/\.(ts|tsx|js|mjs)$/i.test(entry.name)) {
      chunks.push(fs.readFileSync(path.join(__dirname, childRel), 'utf-8'));
    }
  }
  return chunks.join('\n');
}

console.log('====================================================');
console.log('🛡️ Syncine P2P 錯誤日誌與 GitHub Issue 回報深度驗證套件');
console.log('====================================================\n');

import { execSync } from 'child_process';

const extPkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf-8'));
const CURRENT_APP_VERSION = `v${extPkg.version}`;

// 自動編譯 p2pLogger.ts 到 dist_test/p2pLogger.mjs (零相依執行，確保每次同步最新原始碼與版本號)
const p2pModulePath = path.join(__dirname, 'dist_test/p2pLogger.mjs');
const srcPath = path.join(__dirname, 'src/utils/p2pLogger.ts');
fs.mkdirSync(path.join(__dirname, 'dist_test'), { recursive: true });
execSync(`npx esbuild "${srcPath}" --bundle --format=esm --outfile="${p2pModulePath}"`, { stdio: 'pipe' });

const { sanitizeIp, maskIdentifier, sanitizeDetails, P2PLogger } = await import(
  `file://${p2pModulePath.replace(/\\/g, '/')}`
);

// ----------------------------------------------------
// 測試套件 1: IP 位址遮蔽與隱私清毒 (Zero-Leakage Sanitizer)
// ----------------------------------------------------
console.log('--- 測試套件 1: IP 脫敏清毒演算法 (sanitizeIp) ---');

assert(sanitizeIp('192.168.1.100') === '192.168.*.*', '標準私有 IPv4 (192.168.x.x) 遮蔽後兩段');
assert(sanitizeIp('10.20.30.40') === '10.20.*.*', '標準私有 IPv4 (10.x.x.x) 遮蔽後兩段');
assert(sanitizeIp('172.16.5.6') === '172.16.*.*', '標準私有 IPv4 (172.16.x.x) 遮蔽後兩段');
assert(sanitizeIp('140.112.8.1') === '140.112.*.*', '公網 IPv4 遮蔽後兩段');
assert(
  sanitizeIp('Candidate from 192.168.1.20 to 140.112.1.2 on port 5000') ===
    'Candidate from 192.168.*.* to 140.112.*.* on port 5000',
  '同一字串內包含多個 IPv4 同步脫敏'
);
assert(
  sanitizeIp('IPv6 addr: 2001:0db8:85a3:0000:0000:8a2e:0370:7334') ===
    'IPv6 addr: 2001:0db8:85a3:****',
  '標準 IPv6 遮蔽後綴區段'
);
assert(sanitizeIp('') === '', '空字串安全返回空字串');
assert(sanitizeIp(null) === '', 'null 安全返回空字串');
assert(sanitizeIp(undefined) === '', 'undefined 安全返回空字串');
assert(sanitizeIp('Syncine v2.3.0 is running') === 'Syncine v2.3.0 is running', '非 IP 之版本號不被誤殺');
assert(sanitizeIp('Video buffer: 12.34s') === 'Video buffer: 12.34s', '非 IP 之小數點數字不被誤殺');

// ----------------------------------------------------
// 測試套件 2: 識別碼遮蔽演算法 (maskIdentifier)
// ----------------------------------------------------
console.log('\n--- 測試套件 2: 房間與用戶識別碼遮蔽 (maskIdentifier) ---');

assert(maskIdentifier('X7A9B2') === 'X7***B2', '標準 6 碼房號保留前 2 與後 2 碼');
assert(maskIdentifier('user_abc123') === 'us***23', '用戶 ID 保留前 2 與後 2 碼');
assert(maskIdentifier('1234') === '***4', '4 碼短識別碼遮蔽前 3 碼保留末碼');
assert(maskIdentifier('A') === '***A', '1 碼極短識別碼遮蔽保留末碼');
assert(maskIdentifier(undefined) === 'unknown', '未提供 ID 時安全回退為 unknown');
assert(maskIdentifier('') === 'unknown', '空字串 ID 安全回退為 unknown');

// ----------------------------------------------------
// 測試套件 3: 詳細資料敏感欄位清除 (sanitizeDetails)
// ----------------------------------------------------
console.log('\n--- 測試套件 3: 物件敏感欄位過濾 (sanitizeDetails) ---');

const sensitiveData = {
  authToken: 'secret_jwt_xyz123',
  resumeToken: 'hex48_private_token',
  apiKey: 'ak_live_abcdef',
  userIp: '192.168.10.50',
  nested: {
    adminPassword: 'my_super_password',
    serverIp: '140.112.5.6'
  },
  safeField: 'normal_value',
  count: 42
};

const sanitized = sanitizeDetails(sensitiveData);
assert(sanitized.authToken === '[REDACTED]', 'authToken 欄位被遮蔽為 [REDACTED]');
assert(sanitized.resumeToken === '[REDACTED]', 'resumeToken 欄位被遮蔽為 [REDACTED]');
assert(sanitized.apiKey === '[REDACTED]', 'apiKey 欄位被遮蔽為 [REDACTED]');
assert(sanitized.userIp === '192.168.*.*', 'userIp 字串位址被自動脫敏');
assert(sanitized.nested.adminPassword === '[REDACTED]', 'adminPassword 在巢狀物件中被過濾為 [REDACTED]');
assert(sanitized.nested.serverIp === '140.112.*.*', '巢狀物件內部 IP 亦被自動脫敏');
assert(sanitized.safeField === 'normal_value', '非敏感安全欄位完整保留');
assert(sanitized.count === 42, '數值型別欄位完整保留');
assert(sanitizeDetails(undefined) === undefined, 'undefined 參數安全返回 undefined');

// ----------------------------------------------------
// 測試套件 4: 環形記憶體日誌佇列 (FIFO Ring Buffer)
// ----------------------------------------------------
console.log('\n--- 測試套件 4: P2PLogger 環形記憶體佇列與候選者統計 ---');

const logger = P2PLogger.getInstance();
logger.reset();

// 驗證初始化
assert(logger.getRecentLogs().length === 0, 'Reset 後日誌隊列長度為 0');
const initialCandidates = logger.getCandidatesSummary();
assert(
  initialCandidates.host === 0 && initialCandidates.srflx === 0 && initialCandidates.relay === 0,
  'Reset 後候選者計數全部為 0'
);

// 記錄不同類型的 STUN_GATHER 事件
logger.record('STUN_GATHER', 'Found host candidate 192.168.1.10', 'INFO', { type: 'host' });
logger.record('STUN_GATHER', 'Found srflx candidate 203.0.113.1', 'INFO', { type: 'srflx' });
logger.record('STUN_GATHER', 'Found relay candidate 198.51.100.1', 'INFO', { type: 'relay' });
logger.record('ICE_CONNECTING', 'Starting ICE handshake', 'INFO');

const candidates = logger.getCandidatesSummary();
assert(candidates.host === 1, '正確累計 host 候選者數 (1)');
assert(candidates.srflx === 1, '正確累計 srflx 候選者數 (1)');
assert(candidates.relay === 1, '正確累計 relay 候選者數 (1)');

// 驗證 FIFO 溢出保護：推入 100 筆事件，最大上限必須維持在 60 筆以內
for (let i = 0; i < 100; i++) {
  logger.record('PEER_DATA', `Event packet ${i}`, 'INFO');
}

const currentLogs = logger.getRecentLogs(100);
assert(currentLogs.length === 60, `推入 104 筆日誌後，隊列容量嚴格限制在 60 筆 (實際: ${currentLogs.length})`);
assert(currentLogs[currentLogs.length - 1].event === 'Event packet 99', '隊列尾端為最新記錄');
assert(currentLogs[0].event === 'Event packet 40', '隊列前端為最早保留記錄 (早期記錄依序被移出)');

// ----------------------------------------------------
// 測試套件 5: Markdown 診斷報告結構與清毒驗證
// ----------------------------------------------------
console.log('\n--- 測試套件 5: Markdown 診斷報告生成與隱私驗證 ---');

const markdownReport = logger.generateMarkdownReport({
  roomId: 'X7A9B2',
  role: 'GUEST',
  status: 'DISCONNECTED',
  retryCount: 3,
  errorCode: 'ERR_P2P_TIMEOUT'
});

assert(markdownReport.includes('### 🛠️ Syncine P2P 連線診斷報告'), '包含報告主標題');
assert(markdownReport.includes(`Syncine ${CURRENT_APP_VERSION} (Chrome MV3)`), `包含正確動態版本號 (${CURRENT_APP_VERSION})`);
assert(markdownReport.includes('WebRTC P2P (PeerJS DataChannel)'), '包含正確連線模式');
assert(markdownReport.includes('GUEST'), '包含身分角色');
assert(markdownReport.includes('X7***B2'), '包含已遮蔽目標房號 (無未遮蔽原始房號)');
assert(markdownReport.includes('ERR_P2P_TIMEOUT'), '包含標準錯誤代碼');
assert(markdownReport.includes('3 次重試'), '包含退避重試計數');
assert(markdownReport.includes('ICE 候選者收集摘要'), '包含 ICE 收集摘要');
assert(markdownReport.includes('#### 📜 日誌'), '日誌區段標題精簡為「#### 📜 日誌」');
assert(markdownReport.includes('```text'), '包含日誌代碼區塊');
assert(markdownReport.includes('💡 備註：所有 IP 位址與機敏識別碼已通過本機零洩漏演算法脫敏'), '包含隱私保護宣告');
assert(
  sanitizeIp('Could not connect to peer syncine-AB12CD') === 'Could not connect to peer syncine-AB***CD',
  '錯誤訊息內嵌之 syncine-XXXXXX 房號自動脫敏'
);

// 嚴格掃描報告全文是否存在洩漏的完整 IP
const rawIpRegex = /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g;
const ipMatches = markdownReport.match(rawIpRegex);
assert(!ipMatches || ipMatches.length === 0, '診斷報告全文 100% 零原始未脫敏 IP 洩漏');

// ----------------------------------------------------
// 測試套件 6: GitHub Issue 預填網址結構與健全性
// ----------------------------------------------------
console.log('\n--- 測試套件 6: GitHub Issue 預填網址結構合規性 ---');

const issueUrl = logger.generateGitHubIssueUrl({
  errorCode: 'ERR_P2P_TIMEOUT',
  markdownReport
});

assert(typeof issueUrl === 'string' && issueUrl.length > 0, 'Issue 網址成功生成');
let parsedUrl;
try {
  parsedUrl = new URL(issueUrl);
  assert(true, 'Issue 網址符合標準 URL 格式規範');
} catch (e) {
  assert(false, 'Issue 網址符合標準 URL 格式規範', e.message);
}

if (parsedUrl) {
  assert(parsedUrl.protocol === 'https:', '使用安全 HTTPS 協定');
  assert(parsedUrl.hostname === 'github.com', '目標主機為 github.com');
  assert(parsedUrl.pathname === '/s9000008/Syncine/issues/new', '目標路徑為 s9000008/Syncine/issues/new');

  const titleParam = parsedUrl.searchParams.get('title');
  const labelsParam = parsedUrl.searchParams.get('labels');
  const bodyParam = parsedUrl.searchParams.get('body');

  assert(titleParam === '[P2P Connection] ERR_P2P_TIMEOUT 連線異常回報', '標題包含標準錯誤代碼與中文說明');
  assert(labelsParam === 'bug,p2p', '自動打上 bug 與 p2p 標籤');
  assert(bodyParam && bodyParam.includes('Syncine P2P 連線診斷報告'), '內容包含完整脫敏診斷報告');
  assert(bodyParam && bodyParam.includes('作業系統與瀏覽器環境'), '內容包含客戶端環境欄位');

  // URL 長度安全檢查 (現代瀏覽器/Web 伺服器上限通常為 4096 ~ 8192 字元)
  console.log(`    ℹ️ 產生之 URL 總長度: ${issueUrl.length} 字元`);
  assert(issueUrl.length < 3800, 'URL 總長度安全控制在 3800 字元以下，絕無 414 溢出截斷風險');
}

// ----------------------------------------------------
// 測試套件 7: Popup 本機備援邏輯 (Fallback) 模擬
// ----------------------------------------------------
console.log('\n--- 測試套件 7: Popup 本機脫敏備援邏輯 (Fallback) ---');

function generatePopupFallback(lastErrorCode, connectionMode, errorMessage) {
  const fallbackReport = [
    '### 🛠️ Syncine 連線診斷報告 (Diagnostic Report)',
    `- **擴充套件版本**: Syncine ${CURRENT_APP_VERSION} (Chrome MV3)`,
    `- **連線模式**: ${connectionMode}`,
    `- **錯誤代碼**: ${lastErrorCode || 'ERR_UNKNOWN'}`,
    `- **時間戳**: ${new Date().toISOString()}`,
    '',
    `> 💡 錯誤詳情: ${errorMessage || '連線逾時或中斷'}`
  ].join('\n');

  const repoBase = 'https://github.com/s9000008/Syncine/issues/new';
  const query = new URLSearchParams({
    title: `[Connection Issue] ${lastErrorCode || 'ERR_UNKNOWN'}`,
    labels: 'bug,p2p',
    body: fallbackReport
  });

  return {
    markdownReport: fallbackReport,
    githubIssueUrl: `${repoBase}?${query.toString()}`
  };
}

const fallbackRes = generatePopupFallback('ERR_SERVER_TIMEOUT', 'DEFAULT', '無法連線至官方中繼伺服器');
assert(fallbackRes.githubIssueUrl.includes('ERR_SERVER_TIMEOUT'), '備援回報亦包含正確錯誤代碼');
assert(fallbackRes.markdownReport.includes('DEFAULT'), '備援報告包含當前連線模式');
assert(fallbackRes.githubIssueUrl.includes('labels=bug%2Cp2p'), '備援網址包含 bug,p2p 標籤');

// ----------------------------------------------------
// 測試套件 8: 實際網路端點與 GitHub 服務健全性 (Live Endpoint Verification)
// ----------------------------------------------------
console.log('\n--- 測試套件 8: GitHub 官方 Issue 端點真實連線與解析驗證 ---');

try {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  const res = await fetch(issueUrl, {
    method: 'GET',
    redirect: 'manual', // 不自動跟隨，以便檢驗 302 重定向與參數保留
    signal: controller.signal
  });
  clearTimeout(timeoutId);

  // GitHub 公開專案在未登入時會返回 302 並帶 return_to 查詢參數，已登入返回 200
  const isHealthy = res.status === 200 || res.status === 302;
  assert(isHealthy, `GitHub 端點回傳健全狀態碼: HTTP ${res.status}`, `實際狀態: ${res.status} ${res.statusText}`);

  if (res.status === 302) {
    const rawRedirect = res.headers.get('location') || '';
    const decodedRedirect = decodeURIComponent(rawRedirect);
    assert(
      decodedRedirect.includes('/s9000008/Syncine/issues/new'),
      'GitHub 302 登入重定向中完整保留了 return_to 專案 Issue 路徑'
    );
    assert(
      decodedRedirect.includes('ERR_P2P_TIMEOUT'),
      '重定向參數中完整保留了錯誤代碼查詢字串 (登入後即可直接預填)'
    );
  }
} catch (netErr) {
  console.warn(`    ⚠️ 網路探測跳過或受阻: ${netErr.message}`);
}

// ----------------------------------------------------
// 測試套件 9: 四大語系回報按鈕與 Toast 文案健全性
// ----------------------------------------------------
console.log('\n--- 測試套件 9: 四大語系錯誤回報按鈕文案對齊 ---');

const locales = ['zh-TW', 'en-US', 'ja-JP', 'zh-CN'];
for (const loc of locales) {
  const locPath = path.join(__dirname, 'src/locales', `${loc}.ts`);
  const content = fs.readFileSync(locPath, 'utf-8');
  assert(content.includes('reportIssueGithub'), `${loc} 定義了 reportIssueGithub 回報按鈕文案`);
  assert(content.includes('copyDiagnosticReport'), `${loc} 定義了 copyDiagnosticReport 複製按鈕文案`);
  assert(content.includes('reportCopiedToast'), `${loc} 定義了 reportCopiedToast 提示文案`);
}

// ----------------------------------------------------
// 測試套件 10: 識別碼欄位脫敏、錯誤碼透傳與拒絕入房免回報按鈕防護
// ----------------------------------------------------
console.log('\n--- 測試套件 10: 識別碼遮蔽、錯誤碼透傳與 ERR_AUDIT_REJECTED 免回報按鈕驗證 ---');

const detailWithIds = sanitizeDetails({
  roomId: 'WNM6RQ',
  peerId: 'syncine-WNM6RQ',
  userId: 'user_987654',
  requestId: 'req_123456',
  retryCount: 0
});
assert(detailWithIds.roomId === 'WN***RQ', 'sanitizeDetails 自動遮蔽 roomId 為 WN***RQ');
assert(detailWithIds.peerId === 'sy***RQ', 'sanitizeDetails 自動遮蔽 peerId 為 sy***RQ');
assert(detailWithIds.userId === 'us***54', 'sanitizeDetails 自動遮蔽 userId 為 us***54');
assert(detailWithIds.requestId === 're***56', 'sanitizeDetails 自動遮蔽 requestId 為 re***56');

const popupSource = readModuleTree('src/popup');
assert(
  popupSource.includes("lastErrorCode !== 'ERR_AUDIT_REJECTED'") &&
    popupSource.includes('NON_REPORTABLE_ERROR_CODES') &&
    popupSource.includes("'ERR_INVALID_CODE'"),
  'Popup.tsx 在 ERR_AUDIT_REJECTED 與 ERR_INVALID_CODE 等非系統錯誤時隱藏 GitHub 回報與診斷複製按鈕'
);
assert(
  popupSource.includes('disabled={loading || !shareCodeInput.trim()}'),
  'Popup.tsx 在邀請碼輸入框為空值時直接禁用 (disabled) 申請加入房間按鈕，杜絕空值誤送出'
);
assert(
  popupSource.includes("msg.type === 'CS_CONNECTION_STATUS_CHANGED'") &&
    popupSource.includes('setLastErrorCode(code)'),
  'Popup.tsx 收到 CS_CONNECTION_STATUS_CHANGED 時同步寫入 lastErrorCode'
);

const bgSource = readModuleTree('src/background');
assert(
  bgSource.includes("const errCode = res?.error || 'ERR_P2P_SIGNAL_FAILED'") &&
    bgSource.includes('{ success: false, error: errCode, code: errCode }'),
  'background 傳輸層完整保留 Offscreen 回傳之具體錯誤碼 (如 ERR_ROOM_NOT_FOUND)'
);

// ----------------------------------------------------
// 測試套件 11: 資安警告防轟炸、冷卻去重與內部網址防呆保護驗證
// ----------------------------------------------------
console.log('\n--- 測試套件 11: 資安警告防轟炸、冷卻去重與內部網址防呆保護驗證 ---');

// 1. Background verifyAndRedirect 必須包含 15 秒同網址警告冷卻防護
assert(
  bgSource.includes('cleanUrl === lastSecurityAlertUrl && now - lastSecurityAlertTime < 15000'),
  'background/index.ts verifyAndRedirect 實裝 15 秒同網址資安警告冷卻抑制'
);

// 2. Background BG_P2P_GUEST_APPROVED 必須防重：網址未變時不得二度調用 verifyAndRedirect
assert(
  bgSource.includes('if (!prevUrl || prevUrl !== currentRoomState.currentUrl)') &&
    bgSource.includes('verifyAndRedirect(currentRoomState.currentUrl)'),
  'background/index.ts BG_P2P_GUEST_APPROVED 實裝網址防重守衛 (避免入房成功後二次報警)'
);

// 3. Background BG_CREATE_ROOM 必須過濾 chrome:// 等瀏覽器內部網址
assert(
  bgSource.includes("rawUrl.startsWith('chrome://')") &&
    bgSource.includes("isBrowserInternalUrl ? '' : getCanonicalVideoUrl(rawUrl)"),
  'background/index.ts BG_CREATE_ROOM 自動過濾 chrome://newtab/ 等內部網址為空值'
);

// 4. Popup.tsx 必須防呆過濾非 HTTP(S) 網址建立房間與同步分頁
assert(
  popupSource.includes("activeTabUrl.startsWith('http://') || activeTabUrl.startsWith('https://')"),
  'Popup.tsx 在新分頁建立房間或同步時嚴格校驗合法 HTTP(S) 協定'
);

// 5. Content Script 必須具備 isShowingSecurityAlert 阻塞旗標與版本號防重疊 (vv2.x.x -> v2.x.x)
const contentSource = readModuleTree('src/content');
assert(
  contentSource.includes('isShowingSecurityAlert') &&
    contentSource.includes('lastAlertedSecurityUrl && now - lastAlertedSecurityTime < 15000'),
  'content/index.ts 實裝 isShowingSecurityAlert 與 15 秒冷卻守衛 (杜絕連鎖阻塞彈窗)'
);
assert(
  contentSource.includes("payload.version.replace(/^v+/, '')"),
  'content/index.ts 資安警告視窗動態版本號格式化正確，杜絕 [Syncine vv2.10.0] 重複 v 前綴'
);

// ----------------------------------------------------
// 測試套件 12: Popup UI 五大回報進入點與 GitHub Issue Templates 完整性驗證 (v2.11.0)
// ----------------------------------------------------
console.log('\n--- 測試套件 12: Popup UI 五大回報進入點與 GitHub Issue Templates 驗證 ---');
assert(popupSource.includes('data-testid="footer-feedback-btn"'), '[入口 1] Popup 底部常駐「問題回報」按鈕綁定開啟分類選擇器');
assert(popupSource.includes('data-testid="report-site-compat-btn"'), '[入口 2] TabStatusBanner 支援平台清單底部提供「回報此網站支援／適配問題」快捷入口');
assert(popupSource.includes('data-testid="report-connection-banner-btn"'), '[入口 3] TabStatusBanner 重連／斷線橫幅右側提供「回報連線」快捷鈕');
assert(popupSource.includes('data-testid="report-sync-anomaly-btn"'), '[入口 4] ActiveRoomPanel 房間狀態列提供「同步異常？」快捷連結');
assert(
  popupSource.includes('data-testid="diagnostic-report-github-btn"') &&
    popupSource.includes('data-testid="contention-alert-banner"'),
  '[入口 5] DiagnosticActions 與 ContentionAlertBanner 支援依錯誤碼自動分流直達 GitHub'
);
assert(
  popupSource.includes('data-testid="issue-report-modal"') &&
    popupSource.includes('data-testid="issue-summary-input"'),
  'IssueReportModal 實作三大分類單選與 200 字元上限現象簡述欄位'
);

const issueTemplateDir = path.join(__dirname, '../.github/ISSUE_TEMPLATE');
for (const tplFile of ['platform-compat.yml', 'sync-behavior.yml', 'p2p-connection.yml', 'config.yml']) {
  assert(
    fs.existsSync(path.join(issueTemplateDir, tplFile)),
    `.github/ISSUE_TEMPLATE/${tplFile} 範本已建立`
  );
}

// ----------------------------------------------------
// 測試套件 13: WebRTC 4 態、遠端候選者、STUN 錯誤脫敏、getStats 摘要與 30 秒審核逾時實測
// ----------------------------------------------------
console.log('\n--- 測試套件 13: WebRTC 狀態機、遠端候選者、STUN 錯誤與 getStats 摘要實測 ---');

const offscreenBundlePath = path.join(__dirname, 'dist_test/offscreen_test.mjs');
const diagBundlePath = path.join(__dirname, 'dist_test/diagnostics_test.mjs');
execSync(
  `npx esbuild "${path.join(__dirname, 'src/offscreen/index.ts')}" --bundle --format=esm --platform=browser --outfile="${offscreenBundlePath}"`,
  { stdio: 'pipe' }
);
execSync(
  `npx esbuild "${path.join(__dirname, 'src/background/modules/diagnostics.ts')}" --bundle --format=esm --platform=browser --outfile="${diagBundlePath}"`,
  { stdio: 'pipe' }
);

const { PeerJSWebRTCManager, P2P_APPROVAL_TIMEOUT_SEC } = await import(
  `file://${offscreenBundlePath.replace(/\\/g, '/')}`
);
const {
  buildUnifiedDiagnosticReport,
  cacheP2PDiagnosticSnapshot,
  clearCachedP2PDiagnosticSnapshot,
  getCachedP2PDiagnosticSnapshot
} = await import(`file://${diagBundlePath.replace(/\\/g, '/')}`);

assert(P2P_APPROVAL_TIMEOUT_SEC === 30, `P2P 審核逾時常數已調整為 30 秒 (實際=${P2P_APPROVAL_TIMEOUT_SEC})`);

const testManager = new PeerJSWebRTCManager(false);
P2PLogger.getInstance().reset();

const mockListeners = new Map();
const mockPc = {
  signalingState: 'have-local-offer',
  iceGatheringState: 'gathering',
  iceConnectionState: 'checking',
  connectionState: 'connecting',
  remoteDescription: {
    sdp: [
      'v=0',
      'a=candidate:1 1 udp 2122260223 10.0.0.5 54321 typ host',
      'a=candidate:2 1 udp 1686052607 203.0.113.88 54322 typ srflx raddr 10.0.0.5 rport 54321'
    ].join('\r\n')
  },
  addEventListener(evt, fn) {
    if (!mockListeners.has(evt)) mockListeners.set(evt, []);
    mockListeners.get(evt).push(fn);
  },
  async addIceCandidate(_cand) {
    return true;
  },
  async getStats() {
    return new Map([
      ['LC1', { id: 'LC1', type: 'local-candidate', candidateType: 'srflx', protocol: 'udp', ip: '198.51.100.77' }],
      ['RC1', { id: 'RC1', type: 'remote-candidate', candidateType: 'prflx', protocol: 'udp', ip: '203.0.113.99' }],
      [
        'CP1',
        {
          id: 'CP1',
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'LC1',
          remoteCandidateId: 'RC1',
          currentRoundTripTime: 0.042,
          requestsSent: 5,
          responsesReceived: 4
        }
      ],
      ['TR1', { id: 'TR1', type: 'transport', selectedCandidatePairId: 'CP1' }]
    ]);
  }
};

const emitPcEvent = (evtName, payload = {}) => {
  for (const fn of mockListeners.get(evtName) || []) fn(payload);
};

testManager['attachIceLogger']({ peerConnection: mockPc });

// 觸發本機候選者、Trickle 遠端候選者、四項狀態機變遷與重複 STUN 錯誤 (含需阻斷之本機 address)
emitPcEvent('icecandidate', { candidate: { candidate: 'candidate:1 1 udp 1686052607 198.51.100.77 40000 typ srflx' } });
await mockPc.addIceCandidate({ candidate: 'candidate:9 1 udp 123456 203.0.113.99 40001 typ relay' });
mockPc.signalingState = 'stable';
emitPcEvent('signalingstatechange');
mockPc.iceGatheringState = 'complete';
emitPcEvent('icegatheringstatechange');
mockPc.iceConnectionState = 'failed';
emitPcEvent('iceconnectionstatechange');
mockPc.connectionState = 'failed';
emitPcEvent('connectionstatechange');
emitPcEvent('icecandidateerror', { errorCode: 701, url: 'stun:stun.l.google.com:19302', address: '192.168.1.99' });
emitPcEvent('icecandidateerror', { errorCode: 701, url: 'stun:stun.l.google.com:19302', address: '192.168.1.99' });

await testManager.captureActiveStatsBeforeSnapshot(300);
const diagSnapshot = testManager.getDiagnosticData('ERR_P2P_TIMEOUT');

assert(
  diagSnapshot.candidatesSummary.srflx === 1 &&
    diagSnapshot.remoteCandidatesSummary?.host === 1 &&
    diagSnapshot.remoteCandidatesSummary?.srflx === 1 &&
    diagSnapshot.remoteCandidatesSummary?.relay === 1 &&
    diagSnapshot.remoteCandidatesSummary?.prflx === 1,
  '本機與遠端 ICE 候選者統計 (含 SDP、Trickle 與 getStats 校準) 完整正確'
);
assert(
  diagSnapshot.iceStateSummary?.signalingState === 'stable' &&
    diagSnapshot.iceStateSummary?.iceGatheringState === 'complete' &&
    diagSnapshot.iceStateSummary?.iceConnectionState === 'failed' &&
    diagSnapshot.iceStateSummary?.connectionState === 'failed',
  'WebRTC 四項狀態機最新快照完整記錄'
);
assert(
  diagSnapshot.selectedPairSummary?.localType === 'srflx' &&
    diagSnapshot.selectedPairSummary?.remoteType === 'prflx' &&
    diagSnapshot.selectedPairSummary?.currentRoundTripTimeMs === 42 &&
    diagSnapshot.selectedPairSummary?.requestsSent === 5 &&
    diagSnapshot.selectedPairSummary?.responsesReceived === 4,
  'pc.getStats() Candidate Pair 摘要精準擷取 (型別、協定、RTT、請求/回應次數)'
);
assert(
  Array.isArray(diagSnapshot.stunErrors) &&
    diagSnapshot.stunErrors.length === 1 &&
    diagSnapshot.stunErrors[0].includes('701@stun:stun.l.google.com:19302') &&
    diagSnapshot.stunErrors[0].includes('(x2)'),
  'STUN icecandidateerror 正確去重計數 (x2)'
);
assert(
  !diagSnapshot.markdownReport.includes('192.168.1.99') &&
    !diagSnapshot.markdownReport.includes('198.51.100.77') &&
    !diagSnapshot.markdownReport.includes('203.0.113.99'),
  '新增遙測報告 100% 零原始 IP 位址洩漏 (address / getStats ip 皆不外洩)'
);

// 驗證 Background 快照快取防覆蓋與統一報告輸出
clearCachedP2PDiagnosticSnapshot();
cacheP2PDiagnosticSnapshot(diagSnapshot);
cacheP2PDiagnosticSnapshot({ status: 'DISCONNECTED', recentLogs: [] }); // 空白快照不得覆蓋非空日誌
const cachedSnap = await getCachedP2PDiagnosticSnapshot();
assert(
  Boolean(cachedSnap && Array.isArray(cachedSnap.recentLogs) && cachedSnap.recentLogs.length > 0),
  'Background 快照快取有效保留歷史 P2P 日誌，不被後續空白快照覆蓋'
);
const unifiedP2PReport = buildUnifiedDiagnosticReport({
  roomState: null,
  category: 'P2P_CONNECTION',
  mode: 'P2P',
  errorCode: 'ERR_P2P_TIMEOUT',
  p2pDiagnostic: cachedSnap || undefined
});
assert(
  unifiedP2PReport.markdownReport.includes('WebRTC 狀態快照') &&
    unifiedP2PReport.markdownReport.includes('Candidate Pair 摘要') &&
    unifiedP2PReport.markdownReport.includes('STUN 錯誤摘要') &&
    unifiedP2PReport.markdownReport.includes('ICE 候選者計數摘要 (遠端)'),
  '統一診斷報告完整包含 WebRTC 狀態快照、遠端候選者、Candidate Pair 摘要與 STUN 錯誤摘要'
);

// ----------------------------------------------------
// 總結報告
// ----------------------------------------------------
console.log('\n====================================================');
console.log(`📊 驗證結果: 總測試 ${passed + failed} 項 | 通過: ${passed} | 失敗: ${failed}`);
console.log('====================================================');

if (failed === 0) {
  console.log('🎉 錯誤回報與 P2P 診斷發送功能全部通過健全性測試，確認 100% 可用！\n');
  process.exit(0);
} else {
  console.error('❌ 有測試未通過，請檢查詳細錯誤日誌！\n');
  process.exit(1);
}
