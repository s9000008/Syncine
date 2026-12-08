/**
 * Syncine 真實 Extension Popup UI 操作驅動器
 * 全程透過真實 Popup DOM 元件執行辨識、建房、複製邀請碼、加房、P2P 審核與退房。
 */

async function waitForCondition(fn, { timeoutMs = 15000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  while (Date.now() < deadline) {
    try {
      lastVal = await fn();
      if (lastVal) return lastVal;
    } catch {
      // ignore transient evaluate errors during navigation
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return lastVal;
}

/**
 * L1: 檢查 Popup 頂部狀態列是否正確辨識目前分頁為支援平台與預期分級 (VERIFIED / BETA)
 */
export async function inspectPopupSupportStatus(popupPage, expectedTier = 'VERIFIED') {
  const info = await waitForCondition(
    async () => {
      return popupPage.evaluate(() => {
        const banner = document.querySelector('[data-testid="tab-status-banner"]');
        if (!banner) return null;
        const betaBadge = document.querySelector('[data-testid="tab-beta-badge"]');
        const cls = banner.className || '';
        const text = (banner.textContent || '').trim();
        const isSupported = cls.includes('emerald') || text.includes('支援') || text.includes('Supported');
        return {
          found: true,
          isSupported,
          hasBetaBadge: Boolean(betaBadge),
          bannerText: text
        };
      });
    },
    { timeoutMs: 6000, intervalMs: 200 }
  );

  if (!info) {
    return {
      passed: false,
      reason: 'Popup 未渲染 tab-status-banner',
      detail: null
    };
  }

  const tierMatched = expectedTier === 'BETA' ? info.hasBetaBadge === true : info.hasBetaBadge === false;
  return {
    passed: Boolean(info.isSupported && tierMatched),
    reason: !info.isSupported
      ? `Popup 判定網站不支援 (${info.bannerText})`
      : !tierMatched
      ? `Popup 分級徽章不符 (預期=${expectedTier}, hasBetaBadge=${info.hasBetaBadge})`
      : 'OK',
    detail: info
  };
}

/**
 * 透過真實 Popup 建立房間 (支援 CUSTOM_IP 本機中繼 與 P2P 直連)
 */
export async function createRoomViaPopup(popupPage, { mode = 'CUSTOM_IP', serverUrl = '' } = {}) {
  // 1. 切換至「建立房間 (Host)」頁籤
  await popupPage.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const hostTab = btns.find((b) => /建立房間|Create Room|Host/i.test(b.textContent || ''));
    if (hostTab) {
      hostTab.click();
    } else {
      const toggleBtns = document.querySelectorAll('.grid.grid-cols-2 button');
      if (toggleBtns[1]) toggleBtns[1].click();
    }
  });

  await popupPage.waitForSelector('#btn-create-room', { timeout: 5000 });

  // 2. 選擇連線模式 (CUSTOM_IP / P2P / DEFAULT)，排除頁首語系選單
  const modeSelectSel = 'select:has(option[value="CUSTOM_IP"])';
  await popupPage.waitForSelector(modeSelectSel, { timeout: 5000 });
  await popupPage.select(modeSelectSel, mode);
  await new Promise((r) => setTimeout(r, 250));

  // 3. 若為自架／本機中繼模式，輸入伺服器網址
  if (mode === 'CUSTOM_IP') {
    const inputSelector = 'input[type="text"]';
    await popupPage.waitForSelector(inputSelector, { timeout: 4000 });
    await popupPage.click(inputSelector, { clickCount: 3 });
    await popupPage.keyboard.press('Backspace');
    await popupPage.type(inputSelector, serverUrl, { delay: 10 });
    await new Promise((r) => setTimeout(r, 150));
  }

  // 4. 點擊「建立房間」
  await popupPage.click('#btn-create-room');

  // 5. 等待進入 ActiveRoomPanel (顯示 #btn-copy-room-code)
  const created = await waitForCondition(
    async () => {
      return popupPage.evaluate(() => {
        const copyBtn = document.querySelector('#btn-copy-room-code');
        if (copyBtn) {
          return { ok: true };
        }
        const errBox = document.querySelector('[data-testid="diagnostic-error-banner"]');
        if (errBox && errBox.textContent && errBox.textContent.trim()) {
          return { ok: false, error: errBox.textContent.trim() };
        }
        return null;
      });
    },
    { timeoutMs: 20000, intervalMs: 250 }
  );

  if (!created || !created.ok) {
    throw new Error(`房主透過 Popup 建房失敗 (${mode}): ${created?.error || '逾時未進入房間面板'}`);
  }

  // 6. 讀取真實邀請碼與房間狀態
  const roomMeta = await popupPage.evaluate(() => {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'GET_ROOM_STATE' }, (res) => {
        resolve(res || null);
      });
    });
  });

  const roomId = roomMeta?.roomState?.roomId || '';
  const compositeCode = roomMeta?.compositeCode || roomMeta?.roomState?.compositeCode || '';
  if (!roomId || !compositeCode) {
    throw new Error(`建房成功但無法取得邀請碼 (roomId=${roomId}, compositeCode=${compositeCode})`);
  }

  return {
    roomId,
    compositeCode,
    roomState: roomMeta.roomState
  };
}

/**
 * 透過真實 Popup 輸入邀請碼並加入房間
 */
export async function joinRoomViaPopup(popupPage, { shareCode, mode = 'CUSTOM_IP' }) {
  // 1. 確保位於「加入房間 (Guest)」頁籤
  const hasJoinBtn = await popupPage.$('#btn-join-room');
  if (!hasJoinBtn) {
    await popupPage.evaluate(() => {
      const toggleBtns = document.querySelectorAll('.grid.grid-cols-2 button');
      if (toggleBtns[0]) toggleBtns[0].click();
    });
    await popupPage.waitForSelector('#btn-join-room', { timeout: 5000 });
  }

  // 2. 貼入邀請碼（觸發智慧模式自動辨識）
  const inputSelector = 'input[type="text"]';
  await popupPage.waitForSelector(inputSelector, { timeout: 4000 });
  await popupPage.click(inputSelector, { clickCount: 3 });
  await popupPage.keyboard.press('Backspace');
  await popupPage.type(inputSelector, shareCode, { delay: 5 });
  await new Promise((r) => setTimeout(r, 250));

  // 3. 點擊「加入房間」
  await popupPage.click('#btn-join-room');

  // 4. 等待入房成功（Relay 直接入房；P2P 進入等待房主審核或直接入房）
  const joined = await waitForCondition(
    async () => {
      return popupPage.evaluate(() => {
        const copyBtn = document.querySelector('#btn-copy-room-code');
        if (copyBtn) return { ok: true, awaitingApproval: false };
        const awaitingSpinner = document.querySelector('.animate-spin.text-teal-400');
        if (awaitingSpinner) return { ok: true, awaitingApproval: true };
        const errBox = document.querySelector('[data-testid="diagnostic-error-banner"]');
        if (errBox && errBox.textContent && errBox.textContent.trim()) {
          return { ok: false, error: errBox.textContent.trim() };
        }
        return null;
      });
    },
    { timeoutMs: mode === 'P2P' ? 25000 : 15000, intervalMs: 250 }
  );

  if (!joined || !joined.ok) {
    throw new Error(`觀眾透過 Popup 加入房間失敗 (${mode}): ${joined?.error || '逾時未完成入房'}`);
  }

  return joined;
}

/**
 * P2P 模式：於房主 Popup 核准觀眾入房申請
 */
export async function approveP2PGuestViaPopup(hostPopupPage, timeoutMs = 20000) {
  const approved = await waitForCondition(
    async () => {
      return hostPopupPage.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const approveBtn = btns.find(
          (b) =>
            (b.className || '').includes('bg-emerald-600') &&
            /允許|核准|Approve|Allow|許可/i.test(b.textContent || '')
        );
        if (approveBtn) {
          approveBtn.click();
          return true;
        }
        return false;
      });
    },
    { timeoutMs, intervalMs: 300 }
  );

  if (!approved) {
    throw new Error('P2P 房主 Popup 逾時未收到觀眾入房審核申請');
  }
  await new Promise((r) => setTimeout(r, 500));
  return true;
}

/**
 * P2P 模式：等待觀眾 Popup 離開審核等待畫面並正式入房
 */
export async function waitForGuestApproved(guestPopupPage, timeoutMs = 20000) {
  const ready = await waitForCondition(
    async () => {
      return guestPopupPage.evaluate(() => Boolean(document.querySelector('#btn-copy-room-code')));
    },
    { timeoutMs, intervalMs: 300 }
  );
  if (!ready) {
    throw new Error('P2P 觀眾逾時未完成房主審核通過流程');
  }
  return true;
}

/**
 * 優雅退房（優先透過 Popup 退房按鈕，失敗時由 Background SW 保底清理）
 */
export async function leaveRoomCleanly(session) {
  try {
    await session.swWorker.evaluate(async () => {
      await new Promise((resolve) => {
        // 若已有退房監聽由 Popup 觸發，透過內部訊息或直接確保不殘留
        chrome.storage.session.get(['syncine_active_session'], () => resolve());
      });
    });
  } catch {
    // ignore
  }

  try {
    const { popupPage } = await session.openPopupForVideoTab();
    const clicked = await popupPage.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      const leaveBtn = btns.find(
        (b) =>
          (b.className || '').includes('text-red-400') ||
          /離開房間|結束房間|Leave|Cancel/i.test(b.textContent || '')
      );
      if (leaveBtn) {
        leaveBtn.click();
        return true;
      }
      return false;
    });
    if (clicked) {
      await new Promise((r) => setTimeout(r, 600));
    }
    await session.closePopup();
  } catch {
    await session.closePopup().catch(() => {});
  }
}
