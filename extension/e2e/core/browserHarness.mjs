import puppeteer from 'puppeteer';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * 決定 E2E 測試用瀏覽器執行檔：
 * - 預設使用 Puppeteer 內建之 Chrome for Testing（完整支援 --load-extension 與 --headless=new；
 *   Chrome 137+ 正式品牌版已出於安全政策停用命令列 --load-extension）。
 * - 若明確傳入 --chrome=<path> 或設定環境變數 E2E_CHROME_EXECUTABLE_PATH，則優先採用指定路徑。
 */
export function detectChromeExecutable(cliChromePath) {
  if (cliChromePath && fs.existsSync(cliChromePath)) {
    return { executablePath: cliChromePath, source: 'cli-flag' };
  }
  if (process.env.E2E_CHROME_EXECUTABLE_PATH && fs.existsSync(process.env.E2E_CHROME_EXECUTABLE_PATH)) {
    return { executablePath: process.env.E2E_CHROME_EXECUTABLE_PATH, source: 'env' };
  }
  return { executablePath: undefined, source: 'puppeteer-chrome-for-testing' };
}

/**
 * 對 URL 進行隱私脫敏（移除常見敏感查詢參數，僅保留影片辨識用參數）。
 */
export function redactUrlForReport(rawUrl) {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl);
    const allowedParams = new Set(['v', 'list', 'p', 'P', 'bvid', 'sn', 'gti', 't']);
    const kept = [];
    for (const [k, v] of u.searchParams.entries()) {
      if (allowedParams.has(k)) {
        kept.push([k, v]);
      }
    }
    const qs = kept.length > 0 ? `?${new URLSearchParams(kept).toString()}` : '';
    return `${u.origin}${u.pathname}${qs}`;
  } catch {
    return String(rawUrl).slice(0, 120);
  }
}

export function attachConsoleCollector(page) {
  const pageErrors = [];
  const consoleErrors = [];
  const syncineErrors = [];

  const onPageError = (err) => {
    const msg = err?.message || String(err);
    pageErrors.push({ time: Date.now(), message: msg.slice(0, 300) });
    if (/syncine|chrome-extension/i.test(msg)) {
      syncineErrors.push(msg.slice(0, 300));
    }
  };
  const onConsole = (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text() || '';
    consoleErrors.push({ time: Date.now(), message: text.slice(0, 300) });
    if (/syncine|chrome-extension/i.test(text)) {
      syncineErrors.push(text.slice(0, 300));
    }
  };

  page.on('pageerror', onPageError);
  page.on('console', onConsole);

  return {
    getSummary: () => ({
      pageErrorCount: pageErrors.length,
      consoleErrorCount: consoleErrors.length,
      syncineErrorCount: syncineErrors.length,
      syncineErrors: syncineErrors.slice(-10),
      recentPageErrors: pageErrors.slice(-10).map((e) => e.message),
      recentConsoleErrors: consoleErrors.slice(-10).map((e) => e.message)
    }),
    clear: () => {
      pageErrors.length = 0;
      consoleErrors.length = 0;
      syncineErrors.length = 0;
    },
    detach: () => {
      page.off('pageerror', onPageError);
      page.off('console', onConsole);
    }
  };
}

export async function captureDiagnostics(page, reportDir, label) {
  if (!page || page.isClosed() || !reportDir) return null;
  try {
    fs.mkdirSync(reportDir, { recursive: true });
    const safeLabel = String(label || 'diag').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    const fileName = `${safeLabel}_${Date.now()}.png`;
    const fullPath = path.join(reportDir, fileName);
    await page.screenshot({ path: fullPath, fullPage: false }).catch(() => {});
    return fullPath;
  } catch {
    return null;
  }
}

/**
 * 啟動單一載入 Syncine 擴充套件的隔離 Chrome 實例 (Host 或 Guest)
 */
export async function launchExtensionBrowser({
  role,
  extPath,
  headless = true,
  executablePath,
  lang = 'zh-TW'
}) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), `syncine-live-${role}-`));
  const launchArgs = [
    `--disable-extensions-except=${extPath}`,
    `--load-extension=${extPath}`,
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
    `--lang=${lang}`,
    '--window-size=1280,800',
    '--disable-blink-features=AutomationControlled',
    `--user-data-dir=${profileDir}`
  ];

  const browser = await puppeteer.launch({
    headless: headless ? 'new' : false,
    executablePath,
    defaultViewport: { width: 1280, height: 800 },
    args: launchArgs
  });

  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker', { timeout: 15000 });
  const extId = new URL(swTarget.url()).hostname;
  const swWorker = await swTarget.worker();

  // 取得瀏覽器預設初始分頁作為主影片分頁
  const existingPages = await browser.pages();
  const videoPage = existingPages[0] || (await browser.newPage());
  await videoPage.setViewport({ width: 1280, height: 800 });
  await videoPage.setExtraHTTPHeaders({
    'Accept-Language': lang === 'zh-TW' ? 'zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7' : 'en-US,en;q=0.9'
  });

  // 記錄主視窗 ID，確保 Popup 若以獨立視窗開啟時仍能精準查詢主影片分頁
  const normalWindowId = await swWorker.evaluate(async () => {
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
    return wins[0]?.id ?? null;
  });

  let popupPage = null;
  let popupMode = 'UNOPENED';

  /**
   * 開啟真實 Syncine Extension Popup 並綁定至目前主影片分頁。
   * 優先嘗試原生 chrome.action.openPopup()；若無頭環境不支援則優雅回退至獨立 popup 視窗，
   * 並將 popup 內的 activeTab 查詢對齊主視窗的活躍影片分頁。
   */
  async function openPopupForVideoTab() {
    await closePopup();
    await videoPage.bringToFront().catch(() => {});

    // 方式 1：優先嘗試 Chrome 原生 toolbar action popup
    try {
      const popupTargetPromise = browser.waitForTarget(
        (t) => t.url().startsWith(`chrome-extension://${extId}/src/popup/index.html`),
        { timeout: 2200 }
      );
      await swWorker.evaluate(async (winId) => {
        if (chrome.action && typeof chrome.action.openPopup === 'function') {
          await chrome.action.openPopup(winId ? { windowId: winId } : undefined);
        } else {
          throw new Error('openPopup_unavailable');
        }
      }, normalWindowId);
      const target = await popupTargetPromise;
      const p = await target.page();
      if (p) {
        popupPage = p;
        popupMode = 'ACTION_OPEN_POPUP';
        await new Promise((r) => setTimeout(r, 500));
        return { popupPage, popupMode };
      }
    } catch {
      // Headless 模式或無焦點視窗時優雅回退至獨立 popup 視窗
    }

    // 方式 2：建立獨立 Extension 視窗並將 currentWindow active tab 指向主影片視窗
    const popupUrl = `chrome-extension://${extId}/src/popup/index.html`;
    const newPage = await browser.newPage();
    await newPage.setViewport({ width: 420, height: 720 });
    await newPage.evaluateOnNewDocument((targetWinId) => {
      if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.query === 'function') {
        const origQuery = chrome.tabs.query.bind(chrome.tabs);
        chrome.tabs.query = function patchedQuery(queryInfo, callback) {
          const patchedInfo = { ...(queryInfo || {}) };
          if (patchedInfo.currentWindow && patchedInfo.active && targetWinId) {
            delete patchedInfo.currentWindow;
            patchedInfo.windowId = targetWinId;
          }
          if (typeof callback === 'function') {
            return origQuery(patchedInfo, (tabs) => {
              const filtered = (tabs || []).filter((t) => !String(t.url || '').startsWith('chrome-extension://'));
              if (filtered.length > 0) {
                callback(filtered);
              } else {
                origQuery({ windowType: 'normal' }, (allTabs) => {
                  const nonExt = (allTabs || []).filter(
                    (t) => String(t.url || '').startsWith('http://') || String(t.url || '').startsWith('https://')
                  );
                  callback(nonExt.length > 0 ? [nonExt[0]] : tabs || []);
                });
              }
            });
          }
          return origQuery(patchedInfo);
        };
      }
    }, normalWindowId);

    await newPage.goto(popupUrl, { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 600));
    popupPage = newPage;
    popupMode = 'FALLBACK_POPUP_TAB';
    return { popupPage, popupMode };
  }

  async function closePopup() {
    if (popupPage && !popupPage.isClosed()) {
      await popupPage.close().catch(() => {});
    }
    popupPage = null;
  }

  /**
   * 透過 Background SW 查詢並聚焦主影片分頁 (Guest 跳轉後可能會導向或開啟新分頁)
   */
  async function resolveActiveVideoPage(urlHintPattern) {
    const pages = await browser.pages();
    const candidates = pages.filter((p) => {
      if (p.isClosed()) return false;
      const u = p.url() || '';
      if (!u.startsWith('http://') && !u.startsWith('https://')) return false;
      return true;
    });
    if (urlHintPattern) {
      const matched = candidates.find((p) => urlHintPattern.test(p.url()));
      if (matched) return matched;
    }
    if (candidates.length > 0) return candidates[candidates.length - 1];
    return videoPage;
  }

  /**
   * 查詢目前影片分頁是否成功掛載 Content Script 並回應 CS_PING
   */
  async function pingContentScript(targetUrlSubstring) {
    return swWorker.evaluate(async (urlSub) => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find(
        (t) =>
          t.id &&
          typeof t.url === 'string' &&
          (urlSub ? t.url.includes(urlSub) : t.url.startsWith('http'))
      );
      if (!tab?.id) return { ok: false, reason: 'no_tab' };
      return new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id, { type: 'CS_PING' }, (reply) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, reason: chrome.runtime.lastError.message, tabId: tab.id, tabUrl: tab.url });
          } else {
            resolve({
              ok: Boolean(reply?.success && reply?.isSiteActive),
              reply,
              tabId: tab.id,
              tabUrl: tab.url
            });
          }
        });
      });
    }, targetUrlSubstring);
  }

  /**
   * 取得 Background SW 目前房間狀態（唯讀診斷用）
   */
  async function getBackgroundRoomState() {
    return swWorker.evaluate(async () => {
      const session = await chrome.storage.session.get(['syncine_active_session']).catch(() => ({}));
      return session?.syncine_active_session || null;
    });
  }

  async function close() {
    await closePopup();
    await browser.close().catch(() => {});
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // Windows 偶發檔案鎖定不影響測試結果
    }
  }

  return {
    role,
    browser,
    extId,
    swWorker,
    videoPage,
    normalWindowId,
    openPopupForVideoTab,
    closePopup,
    resolveActiveVideoPage,
    pingContentScript,
    getBackgroundRoomState,
    close
  };
}
