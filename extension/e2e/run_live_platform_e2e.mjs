/**
 * Syncine 5 大免費支援網站自動化真實瀏覽器 E2E 測試執行器
 *
 * 使用範例：
 *   node e2e/run_live_platform_e2e.mjs --mode=relay
 *   node e2e/run_live_platform_e2e.mjs --platforms=youtube,bilibili --mode=p2p
 *   node e2e/run_live_platform_e2e.mjs --platforms=bilibili --headed
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { FREE_PLATFORMS_CATALOG, loadLocalOverrides } from './config/freePlatforms.catalog.mjs';
import { startLocalRelay } from './core/relayFixture.mjs';
import {
  attachConsoleCollector,
  captureDiagnostics,
  detectChromeExecutable,
  launchExtensionBrowser,
  redactUrlForReport
} from './core/browserHarness.mjs';
import {
  approveP2PGuestViaPopup,
  createRoomViaPopup,
  inspectPopupSupportStatus,
  joinRoomViaPopup,
  leaveRoomCleanly,
  waitForGuestApproved
} from './core/extensionDriver.mjs';
import {
  assertEpisodeNavigationSync,
  assertHeartbeatTolerance,
  assertPlaybackRateSync,
  assertPlayPauseSync,
  assertSeekSync,
  waitForCondition,
  waitForPlayableVideo
} from './core/syncAssertions.mjs';
import { computeOverallStatus, printConsoleSummary, writeReports } from './core/reportGenerator.mjs';
import { DualBrowserRecorder } from './core/videoRecorder.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXT_DIR = path.resolve(__dirname, '..');
const EXT_DIST = path.join(EXT_DIR, 'dist');
const REPORTS_DIR = path.join(EXT_DIR, 'e2e-reports');

function parseCliArgs(argv) {
  const opts = {
    platforms: null,
    mode: 'relay', // relay | p2p | both
    headed: false,
    chrome: null,
    timeoutMs: 45000,
    retries: 1,
    skipL7: false,
    record: false
  };
  for (const arg of argv) {
    if (arg.startsWith('--platforms=')) {
      opts.platforms = arg
        .slice('--platforms='.length)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    } else if (arg.startsWith('--mode=')) {
      opts.mode = arg.slice('--mode='.length).trim().toLowerCase();
    } else if (arg === '--headed') {
      opts.headed = true;
    } else if (arg.startsWith('--chrome=')) {
      opts.chrome = arg.slice('--chrome='.length).trim();
    } else if (arg.startsWith('--timeout=')) {
      const n = parseInt(arg.slice('--timeout='.length), 10);
      if (Number.isFinite(n) && n >= 5000) opts.timeoutMs = n;
    } else if (arg.startsWith('--retries=')) {
      const n = parseInt(arg.slice('--retries='.length), 10);
      if (Number.isFinite(n) && n >= 0) opts.retries = n;
    } else if (arg === '--skip-l7') {
      opts.skipL7 = true;
    } else if (arg === '--record') {
      opts.record = true;
    }
  }
  return opts;
}

function getExtensionVersion() {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIST, 'manifest.json'), 'utf8'));
    return `v${manifest.version || '0.0.0'}`;
  } catch {
    return 'v0.0.0';
  }
}

/**
 * 校驗免費平台目錄與 shared/platforms.ts 定義一致
 */
function verifyCatalogAlignment() {
  const sharedPath = path.resolve(EXT_DIR, '..', 'shared', 'platforms.ts');
  const src = fs.readFileSync(sharedPath, 'utf8');
  const missing = FREE_PLATFORMS_CATALOG.filter((p) => !src.includes(`id: '${p.id}'`)).map((p) => p.id);
  if (missing.length > 0) {
    throw new Error(`測試目錄與 shared/platforms.ts 出現漂移，缺少平台 ID: ${missing.join(', ')}`);
  }
}

/**
 * 解析平台可用測試網址（優先本機覆寫 -> 靜態候選清單 -> 動態發現如 Twitch VOD）
 */
async function resolveTargetUrl(platformSpec, hostPage, localOverrides) {
  const override = localOverrides?.urls?.[platformSpec.id];
  if (override) return [override];

  const candidates = [...(platformSpec.urls || [])];
  if (candidates.length === 0 && typeof platformSpec.resolveDynamicUrl === 'function') {
    const dynUrl = await platformSpec.resolveDynamicUrl(hostPage);
    if (dynUrl) candidates.push(dynUrl);
  }
  return candidates;
}

/**
 * 執行單一平台 × 單一連線模式之完整 L1 ~ L7 實網端到端驗證
 */
async function runPlatformCase(platformSpec, { mode, relayUrl, chromeInfo, headless, timeoutMs, skipL7, record, recordingsDir, localOverrides, runDiagDir }) {
  const startedAt = Date.now();
  const steps = {
    L1: { status: 'SKIPPED', detail: '' },
    L2: { status: 'SKIPPED', detail: '' },
    L3: { status: 'SKIPPED', detail: '' },
    L4: { status: 'SKIPPED', detail: '' },
    L5: { status: 'SKIPPED', detail: '' },
    L6: { status: 'SKIPPED', detail: '' },
    L7: { status: 'SKIPPED', detail: '' }
  };
  const screenshots = [];
  let finalObj = null;
  let recordingPath = null;
  let recorder = null;
  let testedUrl = '';
  let popupMode = 'UNOPENED';
  let hostSession = null;
  let guestSession = null;
  let hostConsole = null;
  let guestConsole = null;

  console.log(`\n--------------------------------------------------------------------------------`);
  console.log(`🎬 [${platformSpec.name} (${platformSpec.id})] 開始實網 E2E 驗證 (mode=${mode}, tier=${platformSpec.supportTier})`);
  console.log(`--------------------------------------------------------------------------------`);

  try {
    hostSession = await launchExtensionBrowser({
      role: `host-${platformSpec.id}`,
      extPath: EXT_DIST,
      headless,
      executablePath: chromeInfo.executablePath
    });
    guestSession = await launchExtensionBrowser({
      role: `guest-${platformSpec.id}`,
      extPath: EXT_DIST,
      headless,
      executablePath: chromeInfo.executablePath
    });

    if (record && recordingsDir) {
      const recOut = path.join(recordingsDir, `${platformSpec.id}_${mode}.webm`);
      recorder = new DualBrowserRecorder({
        hostSession,
        guestSession,
        platformName: platformSpec.name,
        platformId: platformSpec.id,
        mode,
        supportTier: platformSpec.supportTier,
        outputPath: recOut
      });
      await recorder.start().catch((e) => {
        console.warn(`  ⚠️ 啟動錄影器失敗: ${e?.message || e}`);
        recorder = null;
      });
    }

    const hostPage = hostSession.videoPage;
    hostConsole = attachConsoleCollector(hostPage);

    // 0. 解析並開啟目標免費影片網址
    recorder?.setStage('載入目標免費串流影片頁...');
    const urlCandidates = await resolveTargetUrl(platformSpec, hostPage, localOverrides);
    if (urlCandidates.length === 0) {
      steps.L1 = { status: 'BLOCKED_GEO', detail: '無法取得公開可觀看之測試網址（可能受地區或即時清單影響）' };
      return finalizeResult();
    }

    let loadedOk = false;
    let earlyBlock = null;
    for (const candidateUrl of urlCandidates) {
      testedUrl = redactUrlForReport(candidateUrl);
      console.log(`  ▸ Host 開啟目標頁面: ${testedUrl}`);
      try {
        await hostPage.goto(candidateUrl, { waitUntil: 'domcontentloaded', timeout: Math.max(20000, timeoutMs) });
        await new Promise((r) => setTimeout(r, 1800));
        if (platformSpec.prePlayHook) {
          await platformSpec.prePlayHook(hostPage).catch(() => {});
        }
        if (platformSpec.detectBlockHook && !platformSpec.skipEarlyBlockOnLoad) {
          const blk = await platformSpec.detectBlockHook(hostPage).catch(() => ({ blocked: false }));
          if (blk?.blocked) {
            earlyBlock = blk;
            console.log(`  ⚠️ 偵測到外部阻擋 (${blk.status}): ${blk.reason}，嘗試備援網址...`);
            continue;
          }
        }
        loadedOk = true;
        break;
      } catch (navErr) {
        console.log(`  ⚠️ 載入候選網址失敗 (${navErr.message})，嘗試下一個...`);
      }
    }

    if (!loadedOk) {
      const shot = await captureDiagnostics(hostPage, runDiagDir, `${platformSpec.id}_${mode}_load_blocked`);
      if (shot) screenshots.push(shot);
      steps.L1 = {
        status: earlyBlock?.status || 'FAIL',
        detail: earlyBlock?.reason || '所有候選測試網址皆無法正常載入'
      };
      return finalizeResult();
    }

    // =========================================================================
    // L1: Content Script 注入存活 + Popup 正確辨識支援與分級
    // =========================================================================
    recorder?.setStage('L1: 驗證 Content Script 注入與 Popup 支援燈號...');
    const pingOk = await waitForCondition(
      async () => {
        const res = await hostSession.pingContentScript();
        return res?.ok ? res : null;
      },
      { timeoutMs: 8000, intervalMs: 350 }
    );

    const { popupPage: hostPopup, popupMode: detectedPopupMode } = await hostSession.openPopupForVideoTab();
    popupMode = detectedPopupMode;
    const popupCheck = await inspectPopupSupportStatus(hostPopup, platformSpec.supportTier);
    const hostErrsAfterL1 = hostConsole.getSummary();

    if (!pingOk || !popupCheck.passed || hostErrsAfterL1.syncineErrorCount > 0) {
      const shotPage = await captureDiagnostics(hostPage, runDiagDir, `${platformSpec.id}_${mode}_L1_page`);
      const shotPop = await captureDiagnostics(hostPopup, runDiagDir, `${platformSpec.id}_${mode}_L1_popup`);
      if (shotPage) screenshots.push(shotPage);
      if (shotPop) screenshots.push(shotPop);
      steps.L1 = {
        status: 'FAIL',
        detail: !pingOk
          ? 'Content Script 未回應 CS_PING'
          : !popupCheck.passed
          ? popupCheck.reason
          : `偵測到 Syncine 執行期錯誤: ${hostErrsAfterL1.syncineErrors[0]}`
      };
      console.log(`  ❌ [L1] ${steps.L1.detail}`);
      return finalizeResult();
    }

    steps.L1 = {
      status: 'PASS',
      detail: `CS_PING 存活 + Popup 辨識支援 (${platformSpec.supportTier}, ${popupMode})`
    };
    console.log(`  ✅ [L1] ${steps.L1.detail}`);

    // =========================================================================
    // L2: 房主建房 -> 觀眾加房自動跳轉 -> 雙端可播 <video> 掛載
    // =========================================================================
    recorder?.setStage('L2: 房主建房 → 觀眾貼碼入房並自動跳轉掛載影片...');
    const uiMode = mode === 'p2p' ? 'P2P' : 'CUSTOM_IP';
    const created = await createRoomViaPopup(hostPopup, { mode: uiMode, serverUrl: relayUrl });
    console.log(`  ▸ Host 已建房 (mode=${uiMode})，正在由 Guest 透過 Popup 加入...`);

    if (mode !== 'p2p') {
      await hostSession.closePopup();
      await hostPage.bringToFront().catch(() => {});
    }

    const { popupPage: guestPopup } = await guestSession.openPopupForVideoTab();
    const joinRes = await joinRoomViaPopup(guestPopup, { shareCode: created.compositeCode, mode: uiMode });

    if (mode === 'p2p' && joinRes.awaitingApproval) {
      console.log(`  ▸ P2P 模式：Host Popup 正在核准觀眾入房申請...`);
      await approveP2PGuestViaPopup(hostPopup, 20000);
      await waitForGuestApproved(guestPopup, 20000);
      await hostSession.closePopup();
      await hostPage.bringToFront().catch(() => {});
    }

    await guestSession.closePopup();

    // 等待 Guest 自動跳轉至目標平台影片頁
    const guestVideoPage = await waitForCondition(
      async () => {
        const p = await guestSession.resolveActiveVideoPage(platformSpec.hostMatchPattern);
        return p && platformSpec.hostMatchPattern.test(p.url()) ? p : null;
      },
      { timeoutMs: 18000, intervalMs: 350 }
    );

    if (!guestVideoPage) {
      const gCur = await guestSession.resolveActiveVideoPage();
      const shot = await captureDiagnostics(gCur, runDiagDir, `${platformSpec.id}_${mode}_L2_guest_no_nav`);
      if (shot) screenshots.push(shot);
      steps.L2 = {
        status: 'FAIL',
        detail: `觀眾加房後逾時未自動跳轉至目標網站 (guestUrl=${redactUrlForReport(gCur?.url())})`
      };
      console.log(`  ❌ [L2] ${steps.L2.detail}`);
      return finalizeResult();
    }

    await guestVideoPage.bringToFront().catch(() => {});
    guestConsole = attachConsoleCollector(guestVideoPage);

    // 等待雙端主影片 <video> 就緒
    const effectiveVideoTimeout = Math.max(timeoutMs, platformSpec.videoReadyTimeoutMs || 0);
    const [hostVideoRes, guestVideoRes] = await Promise.all([
      waitForPlayableVideo(hostPage, {
        timeoutMs: effectiveVideoTimeout,
        prePlayHook: platformSpec.prePlayHook,
        detectBlockHook: platformSpec.detectBlockHook
      }),
      waitForPlayableVideo(guestVideoPage, {
        timeoutMs: effectiveVideoTimeout,
        prePlayHook: platformSpec.prePlayHook,
        detectBlockHook: platformSpec.detectBlockHook
      })
    ]);

    if (!hostVideoRes.ok || !guestVideoRes.ok) {
      const blockedStatus = hostVideoRes.blockedStatus || guestVideoRes.blockedStatus;
      const reason = !hostVideoRes.ok ? `Host: ${hostVideoRes.reason}` : `Guest: ${guestVideoRes.reason}`;
      const shotH = await captureDiagnostics(hostPage, runDiagDir, `${platformSpec.id}_${mode}_L2_host`);
      const shotG = await captureDiagnostics(guestVideoPage, runDiagDir, `${platformSpec.id}_${mode}_L2_guest`);
      if (shotH) screenshots.push(shotH);
      if (shotG) screenshots.push(shotG);
      steps.L2 = {
        status: blockedStatus || 'FAIL',
        detail: reason
      };
      console.log(`  ${blockedStatus ? '⚠️' : '❌'} [L2] ${steps.L2.detail}`);
      return finalizeResult();
    }

    // 等待初始同步拉取 (REQUEST_CURRENT_STATE) 穩定收斂
    await new Promise((r) => setTimeout(r, 1500));
    steps.L2 = {
      status: 'PASS',
      detail: `觀眾自動跳轉成功 + 雙端 <video> 就緒 (hostDur=${hostVideoRes.snapshot.duration.toFixed(0)}s, guestDur=${guestVideoRes.snapshot.duration.toFixed(0)}s)`
    };
    console.log(`  ✅ [L2] ${steps.L2.detail}`);

    // =========================================================================
    // L3: Play / Pause 主動同步
    // =========================================================================
    recorder?.setStage('L3: 驗證房主 Play / Pause 雙端即時同步...');
    steps.L3 = await assertPlayPauseSync(hostPage, guestVideoPage, {
      prePlayHook: platformSpec.prePlayHook
    });
    console.log(`  ${steps.L3.status === 'PASS' ? '✅' : '❌'} [L3 Play/Pause] ${steps.L3.detail}`);

    // =========================================================================
    // L4: Seek 精準進度同步
    // =========================================================================
    recorder?.setStage('L4: 驗證房主 Seek 拖曳進度條精準對齊...');
    steps.L4 = await assertSeekSync(hostPage, guestVideoPage);
    console.log(`  ${steps.L4.status === 'PASS' ? '✅' : steps.L4.status === 'N/A' ? '➖' : '❌'} [L4 Seek] ${steps.L4.detail}`);

    // =========================================================================
    // L5: PlaybackRate 倍速同步
    // =========================================================================
    recorder?.setStage('L5: 驗證房主 PlaybackRate 倍速切換同步 (1.5x → 1.0x)...');
    steps.L5 = await assertPlaybackRateSync(hostPage, guestVideoPage);
    console.log(`  ${steps.L5.status === 'PASS' ? '✅' : steps.L5.status === 'N/A' ? '➖' : '❌'} [L5 Rate] ${steps.L5.detail}`);

    // =========================================================================
    // L6: Heartbeat 5 秒容差漂移修正與容差內不跳針
    // =========================================================================
    recorder?.setStage('L6: 驗證 Heartbeat 心跳拉偏校正與容差內不跳針...');
    steps.L6 = await assertHeartbeatTolerance(hostPage, guestVideoPage);
    console.log(`  ${steps.L6.status === 'PASS' ? '✅' : steps.L6.status === 'N/A' ? '➖' : '❌'} [L6 Heartbeat] ${steps.L6.detail}`);

    // =========================================================================
    // L7: 上下一集／清單換集同步與房主防重整
    // =========================================================================
    if (skipL7) {
      steps.L7 = { status: 'SKIPPED', detail: '已透過 --skip-l7 略過' };
    } else {
      recorder?.setStage('L7: 驗證上下集／清單換集跳轉與房主防重整...');
      steps.L7 = await assertEpisodeNavigationSync(hostSession, guestSession, hostPage, platformSpec);
      console.log(`  ${steps.L7.status === 'PASS' ? '✅' : steps.L7.status === 'N/A' ? '➖' : '❌'} [L7 Episode] ${steps.L7.detail}`);
    }

    // 若任何步驟 FAIL，保存雙端截圖便於排錯
    if (computeOverallStatus(steps) === 'FAIL') {
      const shotH = await captureDiagnostics(hostPage, runDiagDir, `${platformSpec.id}_${mode}_fail_host`);
      const shotG = await captureDiagnostics(guestVideoPage, runDiagDir, `${platformSpec.id}_${mode}_fail_guest`);
      if (shotH) screenshots.push(shotH);
      if (shotG) screenshots.push(shotG);
    }

    return finalizeResult();
  } catch (err) {
    console.error(`  ❌ [${platformSpec.id}] 未預期異常:`, err?.message || err);
    if (hostSession?.videoPage) {
      const shot = await captureDiagnostics(hostSession.videoPage, runDiagDir, `${platformSpec.id}_${mode}_exception`);
      if (shot) screenshots.push(shot);
    }
    const firstPendingKey = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7'].find((k) => steps[k].status === 'SKIPPED') || 'L1';
    steps[firstPendingKey] = { status: 'FAIL', detail: `執行異常: ${err?.message || String(err)}` };
    return finalizeResult();
  } finally {
    if (recorder) {
      const overallNow = computeOverallStatus(steps);
      const kind = overallNow === 'PASS' ? 'PASS' : overallNow.startsWith('BLOCKED_') ? 'BLOCKED' : 'FAIL';
      recordingPath = await recorder.stop(`測試完成 — 總評: ${overallNow}`, kind).catch(() => null);
      if (recordingPath) {
        console.log(`  🎥 實況錄影已儲存: ${recordingPath}`);
      }
      if (finalObj) {
        finalObj.recordingPath = recordingPath;
      }
    }
    if (hostSession) await leaveRoomCleanly(hostSession).catch(() => {});
    if (guestSession) await leaveRoomCleanly(guestSession).catch(() => {});
    hostConsole?.detach();
    guestConsole?.detach();
    if (hostSession) await hostSession.close();
    if (guestSession) await guestSession.close();
  }

  function finalizeResult() {
    const hSum = hostConsole?.getSummary() || { syncineErrorCount: 0, syncineErrors: [] };
    const gSum = guestConsole?.getSummary() || { syncineErrorCount: 0, syncineErrors: [] };
    const syncineErrors = [...hSum.syncineErrors, ...gSum.syncineErrors];
    finalObj = {
      platformId: platformSpec.id,
      platformName: platformSpec.name,
      supportTier: platformSpec.supportTier,
      mode,
      testedUrl,
      popupMode,
      steps,
      overall: computeOverallStatus(steps),
      syncineErrorCount: hSum.syncineErrorCount + gSum.syncineErrorCount,
      syncineErrors,
      screenshots,
      recordingPath,
      durationMs: Date.now() - startedAt
    };
    return finalObj;
  }
}

async function main() {
  const startedAll = Date.now();
  const opts = parseCliArgs(process.argv.slice(2));

  if (!fs.existsSync(path.join(EXT_DIST, 'manifest.json'))) {
    console.error('❌ 找不到 extension/dist/manifest.json，請先於 extension/ 執行 npm run build！');
    process.exit(1);
  }

  verifyCatalogAlignment();

  const chromeInfo = detectChromeExecutable(opts.chrome);
  const localOverrides = loadLocalOverrides();
  const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runDiagDir = path.join(REPORTS_DIR, runId);
  const recordingsDir = path.join(REPORTS_DIR, 'recordings');

  const selectedPlatforms = opts.platforms
    ? FREE_PLATFORMS_CATALOG.filter((p) => opts.platforms.includes(p.id))
    : FREE_PLATFORMS_CATALOG;

  if (selectedPlatforms.length === 0) {
    console.error(`❌ 找不到符合條件的免費平台 (${opts.platforms?.join(', ')})。可用清單: ${FREE_PLATFORMS_CATALOG.map((p) => p.id).join(', ')}`);
    process.exit(1);
  }

  const modesToRun = opts.mode === 'both' ? ['relay', 'p2p'] : [opts.mode];
  const needsRelay = modesToRun.includes('relay');

  console.log('================================================================================');
  console.log('🧪 Syncine 5 大免費網站自動化真實瀏覽器 E2E 測試套件啟動');
  console.log(`   目標平台: ${selectedPlatforms.map((p) => p.id).join(', ')}`);
  console.log(`   連線模式: ${modesToRun.join(' + ')} | 瀏覽器: ${chromeInfo.source} (${opts.headed ? 'Headed' : 'Headless'})`);
  console.log('================================================================================');

  let relay = null;
  if (needsRelay) {
    relay = await startLocalRelay();
    console.log(`✅ 本機測試中繼伺服器已就緒: ${relay.serverUrl}`);
  }

  const results = [];
  try {
    for (const mode of modesToRun) {
      for (const platformSpec of selectedPlatforms) {
        let lastResult = null;
        for (let attempt = 0; attempt <= opts.retries; attempt++) {
          if (attempt > 0) {
            console.log(`  🔁 [${platformSpec.id}/${mode}] 執行第 ${attempt} 次重試...`);
          }
          lastResult = await runPlatformCase(platformSpec, {
            mode,
            relayUrl: relay?.serverUrl || '',
            chromeInfo,
            headless: !opts.headed,
            timeoutMs: opts.timeoutMs,
            skipL7: opts.skipL7,
            record: opts.record,
            recordingsDir,
            localOverrides,
            runDiagDir
          });
          if (lastResult.overall === 'PASS' || lastResult.overall.startsWith('BLOCKED_')) {
            break;
          }
        }
        results.push(lastResult);
      }
    }
  } finally {
    if (relay) {
      await relay.stop();
      console.log('🛑 本機測試中繼伺服器已優雅關閉');
    }
  }

  const summary = {
    total: results.length,
    passed: results.filter((r) => r.overall === 'PASS').length,
    failed: results.filter((r) => r.overall === 'FAIL').length,
    blocked: results.filter((r) => r.overall.startsWith('BLOCKED_')).length
  };

  const report = {
    meta: {
      timestamp: new Date().toISOString(),
      extensionVersion: getExtensionVersion(),
      chromeSource: chromeInfo.source,
      headless: !opts.headed,
      durationMs: Date.now() - startedAll
    },
    summary,
    results
  };

  writeReports(REPORTS_DIR, report);
  printConsoleSummary(report);

  process.exit(summary.failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('❌ E2E 執行器發生致命錯誤:', err);
  process.exit(1);
});
