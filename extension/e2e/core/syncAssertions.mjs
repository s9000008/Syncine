/**
 * Syncine 實網 L2 ~ L7 同步能力自動化驗收探針
 */

export async function waitForCondition(fn, { timeoutMs = 10000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastVal = null;
  while (Date.now() < deadline) {
    try {
      lastVal = await fn();
      if (lastVal) return lastVal;
    } catch {
      // ignore transient navigation errors
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return lastVal;
}

/**
 * 取得頁面上最主要之 HTML5 <video> 快照（支援穿透 Open Shadow DOM 與識別 YouTube 廣告）
 */
export async function getPrimaryVideoSnapshot(page) {
  return page.evaluate(() => {
    const AD_CONTAINER_SEL =
      '[class*="VideoAd"], #nv_watch_VideoAdContainer, [class*="AdContainer"], .ima_container, .ima-ad-container, .house_ad_container, .ad_impression';
    const isYtAd = Boolean(
      document.querySelector('.ad-showing, .ad-interrupting, .ytp-ad-player-overlay, .ytp-ad-module .ytp-ad-text')
    );
    const nicoAdContainer = document.querySelector('#nv_watch_VideoAdContainer, [class*="VideoAdContainer"]');
    const nicoAdOverlayActive = (() => {
      if (!nicoAdContainer || !window.location.hostname.includes('nicovideo.jp')) return false;
      let cur = nicoAdContainer;
      for (let i = 0; i < 3 && cur; i++) {
        const st = window.getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0' || st.pointerEvents === 'none') {
          return false;
        }
        cur = cur.parentElement;
      }
      return nicoAdContainer.offsetWidth > 0 && nicoAdContainer.offsetHeight >= 150;
    })();
    const nicoAdVideo = nicoAdContainer ? nicoAdContainer.querySelector('video') : null;
    const isNicoAdPlaying = Boolean(
      nicoAdOverlayActive ||
        (nicoAdContainer &&
          nicoAdContainer.offsetWidth > 0 &&
          nicoAdVideo &&
          !nicoAdVideo.paused &&
          (nicoAdVideo.currentSrc || nicoAdVideo.getAttribute('src')))
    );
    const isImaOrLitvAd = (() => {
      const imaContainers = document.querySelectorAll(
        '.ima_container, .ima-ad-container, .house_ad_container, .ad_impression'
      );
      for (const c of imaContainers) {
        const v = c.querySelector('video');
        if (v && !v.paused && v.readyState >= 1 && c.offsetWidth > 0) return true;
      }
      const litvLinear = document.querySelector('.litv-player.linear_ad_impression');
      if (litvLinear) {
        const mainV = document.querySelector('#mainPlayerSection video.vjs-tech:not(.house_video)');
        if (!mainV || mainV.readyState === 0 || !mainV.currentSrc) return true;
      }
      return false;
    })();
    const videos = [];
    const collect = (root) => {
      if (!root) return;
      try {
        for (const v of root.querySelectorAll('video')) {
          if (
            (v.classList && (v.classList.contains('ad-video') || v.classList.contains('house_video'))) ||
            (v.closest && v.closest(AD_CONTAINER_SEL))
          ) {
            continue;
          }
          videos.push(v);
        }
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot) collect(el.shadowRoot);
        }
      } catch {
        // ignore
      }
    };
    collect(document);

    if (videos.length === 0) {
      return { found: false, isAd: isYtAd || isNicoAdPlaying || isImaOrLitvAd, count: 0 };
    }

    const scored = videos
      .map((v) => {
        const rect = v.getBoundingClientRect();
        const area = Math.max(0, rect.width) * Math.max(0, rect.height);
        const readyBonus = v.readyState >= 1 ? 1_000_000 : 0;
        const durBonus = Number.isFinite(v.duration) && v.duration > 10 ? 500_000 : 0;
        return { v, score: area + readyBonus + durBonus, rect };
      })
      .sort((a, b) => b.score - a.score);

    const best = scored[0].v;
    const rect = scored[0].rect;
    const isAd = isYtAd || isNicoAdPlaying || isImaOrLitvAd;
    return {
      found: true,
      isAd,
      count: videos.length,
      readyState: best.readyState,
      paused: best.paused,
      ended: best.ended,
      currentTime: Number(best.currentTime || 0),
      duration: Number(best.duration || 0),
      isLive: !Number.isFinite(best.duration) || best.duration === Infinity,
      playbackRate: Number(best.playbackRate || 1),
      muted: Boolean(best.muted),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      hasSrc: Boolean(best.currentSrc || best.getAttribute('src'))
    };
  });
}

/**
 * L2: 等待目標網頁完成載入並掛載可播放之主 <video> 節點（含廣告略過與阻擋偵測）
 */
export async function waitForPlayableVideo(
  page,
  { timeoutMs = 40000, prePlayHook = null, detectBlockHook = null } = {}
) {
  const deadline = Date.now() + timeoutMs;
  let lastSnap = null;

  while (Date.now() < deadline) {
    if (detectBlockHook) {
      const block = await detectBlockHook(page).catch(() => null);
      if (block && block.blocked) {
        return { ok: false, blockedStatus: block.status, reason: block.reason, snapshot: lastSnap };
      }
    }

    if (prePlayHook) {
      await prePlayHook(page).catch(() => {});
    }

    lastSnap = await getPrimaryVideoSnapshot(page).catch(() => null);

    // 若平台前置廣告播放中，嘗試點擊官方略過鈕並繼續等待正片（絕不於廣告期間強行對底層正片呼叫 play）
    if (lastSnap?.isAd) {
      await page
        .evaluate(() => {
          const skip = document.querySelector(
            '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, [aria-label*="スキップ"]'
          );
          if (skip && skip.offsetWidth > 0) {
            skip.click();
            return;
          }
          const textSkip = Array.from(document.querySelectorAll('button, div, span')).find((el) => {
            const txt = (el.textContent || '').trim();
            return /^(略過廣告|跳過廣告|Skip Ad|Skip Ads|広告をスキップ)$/i.test(txt) && el.offsetWidth > 0 && el.offsetWidth < 240;
          });
          if (textSkip) textSkip.click();
        })
        .catch(() => {});
      await new Promise((r) => setTimeout(r, 800));
      continue;
    }

    if (lastSnap?.found) {
      // 確保靜音並啟動載入 metadata（避免瀏覽器阻擋或懶載入）
      if (lastSnap.readyState < 1 || lastSnap.paused) {
        await page
          .evaluate(() => {
            const AD_CONTAINER_SEL =
              '[class*="VideoAd"], #nv_watch_VideoAdContainer, [class*="AdContainer"], .ima_container, .ima-ad-container, .house_ad_container, .ad_impression';
            const mp = document.getElementById('movie_player');
            const videos = Array.from(document.querySelectorAll('video')).filter(
              (v) =>
                !(v.classList && (v.classList.contains('ad-video') || v.classList.contains('house_video'))) &&
                !(v.closest && v.closest(AD_CONTAINER_SEL))
            );
            const best = videos.sort(
              (a, b) =>
                (b.readyState >= 1 ? 1e6 : 0) +
                b.getBoundingClientRect().width * b.getBoundingClientRect().height -
                ((a.readyState >= 1 ? 1e6 : 0) +
                  a.getBoundingClientRect().width * a.getBoundingClientRect().height)
            )[0];
            if (best) {
              best.muted = true;
              if (best.readyState < 1) {
                const p = best.play();
                if (p && typeof p.catch === 'function') p.catch(() => {});
              }
            }
            if (mp && typeof mp.mute === 'function') {
              try {
                mp.mute();
              } catch {
                // ignore
              }
            }
          })
          .catch(() => {});
      }

      if (lastSnap.readyState >= 1 && (lastSnap.isLive || lastSnap.duration > 3)) {
        return { ok: true, snapshot: lastSnap };
      }
    }

    await new Promise((r) => setTimeout(r, 600));
  }

  return {
    ok: false,
    blockedStatus: null,
    reason: lastSnap?.isAd
      ? '廣告逾時未結束，無法進入正片'
      : `逾時 ${timeoutMs}ms 未偵測到可播 <video> (last=${JSON.stringify(lastSnap)})`,
    snapshot: lastSnap
  };
}

/**
 * 驅動房主端播放操作（YouTube 優先透過 #movie_player 原生 API，其餘平台操作 HTML5 <video>）
 */
export async function driveHostAction(page, action, value) {
  return page.evaluate(
    ({ act, val }) => {
      const AD_CONTAINER_SEL =
        '[class*="VideoAd"], #nv_watch_VideoAdContainer, [class*="AdContainer"], .ima_container, .ima-ad-container, .house_ad_container, .ad_impression';
      const mp = document.getElementById('movie_player');
      const videos = Array.from(document.querySelectorAll('video')).filter(
        (v) =>
          !(v.classList && (v.classList.contains('ad-video') || v.classList.contains('house_video'))) &&
          !(v.closest && v.closest(AD_CONTAINER_SEL))
      );
      const best = videos.sort(
        (a, b) =>
          (b.readyState >= 1 ? 1e6 : 0) +
          b.getBoundingClientRect().width * b.getBoundingClientRect().height -
          ((a.readyState >= 1 ? 1e6 : 0) +
            a.getBoundingClientRect().width * a.getBoundingClientRect().height)
      )[0];
      if (!best) return { ok: false, reason: 'no_video' };
      best.muted = true;

      if (act === 'PLAY') {
        if (mp && typeof mp.playVideo === 'function') {
          mp.mute?.();
          mp.playVideo();
        } else {
          const p = best.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
        return { ok: true };
      }
      if (act === 'PAUSE') {
        if (mp && typeof mp.pauseVideo === 'function') {
          mp.pauseVideo();
        } else {
          best.pause();
        }
        return { ok: true };
      }
      if (act === 'SEEK') {
        if (mp && typeof mp.seekTo === 'function') {
          mp.seekTo(val, true);
        } else {
          best.currentTime = val;
        }
        return { ok: true };
      }
      if (act === 'RATE') {
        if (mp && typeof mp.setPlaybackRate === 'function') {
          mp.setPlaybackRate(val);
        } else {
          best.playbackRate = val;
        }
        return { ok: true };
      }
      return { ok: false, reason: 'unknown_action' };
    },
    { act: action, val: value }
  );
}

/**
 * L3: Play / Pause 主動同步驗證
 */
export async function assertPlayPauseSync(hostPage, guestPage, { timeoutMs = 7000, prePlayHook = null } = {}) {
  const dismissOverlays = async () => {
    if (!prePlayHook) return false;
    const [hClosed, gClosed] = await Promise.all([
      prePlayHook(hostPage).catch(() => false),
      prePlayHook(guestPage).catch(() => false)
    ]);
    return Boolean(hClosed || gClosed);
  };

  await dismissOverlays();

  // 1. 先讓房主進入播放
  const tPlayStart = Date.now();
  await driveHostAction(hostPage, 'PLAY');
  const hostPlaying = await waitForCondition(
    async () => {
      await dismissOverlays();
      const s = await getPrimaryVideoSnapshot(hostPage);
      return s.found && !s.paused;
    },
    { timeoutMs: 5000, intervalMs: 200 }
  );
  if (!hostPlaying) {
    return { status: 'FAIL', detail: '房主端無法進入播放狀態 (可能遭自動播放或播放器遮罩阻擋)' };
  }

  const guestPlaying = await waitForCondition(
    async () => {
      await dismissOverlays();
      const s = await getPrimaryVideoSnapshot(guestPage);
      return s.found && !s.paused;
    },
    { timeoutMs, intervalMs: 200 }
  );
  const playLatencyMs = Date.now() - tPlayStart;
  if (!guestPlaying) {
    const gs = await getPrimaryVideoSnapshot(guestPage);
    return { status: 'FAIL', detail: `房主播放後觀眾未同步播放 (guestPaused=${gs?.paused}, readyState=${gs?.readyState})` };
  }

  // 等待避開短暫防抖與遠端靜默窗口
  await new Promise((r) => setTimeout(r, 1200));
  await dismissOverlays();

  // 2. 房主暫停 → 驗證觀眾同步暫停
  const tPauseStart = Date.now();
  await driveHostAction(hostPage, 'PAUSE');
  const guestPaused = await waitForCondition(
    async () => {
      const s = await getPrimaryVideoSnapshot(guestPage);
      return s.found && s.paused;
    },
    { timeoutMs, intervalMs: 200 }
  );
  const pauseLatencyMs = Date.now() - tPauseStart;
  if (!guestPaused) {
    const gs = await getPrimaryVideoSnapshot(guestPage);
    return { status: 'FAIL', detail: `房主暫停後觀眾未同步暫停 (guestPaused=${gs?.paused})` };
  }

  await new Promise((r) => setTimeout(r, 1200));
  await dismissOverlays();

  // 3. 房主恢復播放 → 驗證觀眾同步恢復播放
  await driveHostAction(hostPage, 'PLAY');
  const guestResumed = await waitForCondition(
    async () => {
      // 若網站於恢復播放瞬間彈出可關閉未登入提示窗並強制中斷觀眾播放，關閉彈窗後由房主重送一次 Pause->Play 驗證真實通道
      const closedModal = await dismissOverlays();
      if (closedModal) {
        await driveHostAction(hostPage, 'PAUSE');
        await new Promise((r) => setTimeout(r, 400));
        await driveHostAction(hostPage, 'PLAY');
      }
      const s = await getPrimaryVideoSnapshot(guestPage);
      return s.found && !s.paused;
    },
    { timeoutMs, intervalMs: 250 }
  );
  if (!guestResumed) {
    return { status: 'FAIL', detail: '房主恢復播放後觀眾未同步恢復播放' };
  }

  return {
    status: 'PASS',
    detail: `Play=${playLatencyMs}ms, Pause=${pauseLatencyMs}ms`
  };
}

/**
 * L4: Seek 精準進度同步驗證
 */
export async function assertSeekSync(hostPage, guestPage, { toleranceSec = 2.5, timeoutMs = 8000 } = {}) {
  const hostSnap = await getPrimaryVideoSnapshot(hostPage);
  if (!hostSnap.found || hostSnap.isLive || !Number.isFinite(hostSnap.duration) || hostSnap.duration < 25) {
    return {
      status: 'N/A',
      detail: `片長不足或為直播串流 (duration=${hostSnap?.duration})`
    };
  }

  // 選擇距離目前進度至少 15 秒的安全目標點
  let targetSec = Math.min(Math.floor(hostSnap.duration * 0.35), Math.floor(hostSnap.duration - 15));
  if (Math.abs(targetSec - hostSnap.currentTime) < 12) {
    targetSec = hostSnap.currentTime > 30 ? Math.max(8, Math.floor(hostSnap.currentTime - 20)) : Math.min(Math.floor(hostSnap.duration - 12), Math.floor(hostSnap.currentTime + 25));
  }

  const tStart = Date.now();
  await driveHostAction(hostPage, 'SEEK', targetSec);

  let finalDelta = Infinity;
  let lastHostT = 0;
  let lastGuestT = 0;

  const synced = await waitForCondition(
    async () => {
      const [h, g] = await Promise.all([getPrimaryVideoSnapshot(hostPage), getPrimaryVideoSnapshot(guestPage)]);
      if (!h.found || !g.found) return false;
      lastHostT = h.currentTime;
      lastGuestT = g.currentTime;
      finalDelta = Math.abs(g.currentTime - h.currentTime);
      const elapsedSec = Math.max(0, (Date.now() - tStart) / 1000);
      const hostReached = h.currentTime >= targetSec - 4 && h.currentTime <= targetSec + elapsedSec + 6;
      return hostReached && finalDelta <= toleranceSec;
    },
    { timeoutMs, intervalMs: 250 }
  );

  const latencyMs = Date.now() - tStart;
  if (!synced) {
    return {
      status: 'FAIL',
      detail: `Seek 目標 ${targetSec}s 未收斂 (host=${lastHostT.toFixed(1)}s, guest=${lastGuestT.toFixed(1)}s, delta=${finalDelta.toFixed(2)}s)`
    };
  }

  return {
    status: 'PASS',
    detail: `target=${targetSec}s, delta=${finalDelta.toFixed(2)}s (${latencyMs}ms)`
  };
}

/**
 * L5: PlaybackRate 倍速同步驗證
 */
export async function assertPlaybackRateSync(hostPage, guestPage, { timeoutMs = 6000 } = {}) {
  const hostSnap = await getPrimaryVideoSnapshot(hostPage);
  if (!hostSnap.found || hostSnap.isLive) {
    return { status: 'N/A', detail: '直播串流不驗證倍速同步' };
  }

  // 等待前一步驟 (Seek) 的緩衝與冷卻期穩定
  await new Promise((r) => setTimeout(r, 800));

  await driveHostAction(hostPage, 'RATE', 1.5);
  await new Promise((r) => setTimeout(r, 500));
  const hostApplied = await waitForCondition(
    async () => Math.abs((await getPrimaryVideoSnapshot(hostPage)).playbackRate - 1.5) < 0.05,
    { timeoutMs: 2000, intervalMs: 200 }
  );
  if (!hostApplied) {
    return { status: 'N/A', detail: '目標平台播放器本身未允許或自動還原 1.5x 倍速（平台限制／內部狀態鎖定）' };
  }

  const guestSynced15 = await waitForCondition(
    async () => Math.abs((await getPrimaryVideoSnapshot(guestPage)).playbackRate - 1.5) < 0.05,
    { timeoutMs, intervalMs: 200 }
  );
  if (!guestSynced15) {
    const [hs, gs] = await Promise.all([getPrimaryVideoSnapshot(hostPage), getPrimaryVideoSnapshot(guestPage)]);
    await driveHostAction(hostPage, 'RATE', 1.0).catch(() => {});
    if (Math.abs((hs?.playbackRate ?? 1) - 1.5) >= 0.05) {
      return {
        status: 'N/A',
        detail: `房主端平台播放器於設定後自動將倍速還原回 ${hs?.playbackRate}x（非套件同步故障）`
      };
    }
    return {
      status: 'FAIL',
      detail: `房主切至 1.5x 後觀眾維持 ${gs?.playbackRate}x (hostNow=${hs?.playbackRate}x, hostPaused=${hs?.paused}, guestPaused=${gs?.paused})`
    };
  }

  // 恢復 1.0x
  await new Promise((r) => setTimeout(r, 400));
  await driveHostAction(hostPage, 'RATE', 1.0);
  const guestSynced10 = await waitForCondition(
    async () => Math.abs((await getPrimaryVideoSnapshot(guestPage)).playbackRate - 1.0) < 0.05,
    { timeoutMs, intervalMs: 200 }
  );
  if (!guestSynced10) {
    const gs = await getPrimaryVideoSnapshot(guestPage);
    return { status: 'FAIL', detail: `房主恢復 1.0x 後觀眾維持 ${gs?.playbackRate}x` };
  }

  return { status: 'PASS', detail: '1.5x -> 1.0x 雙向倍速完全同步' };
}

/**
 * L6: Heartbeat 5 秒容差對齊驗證 (>5s 自動拉回, <5s 不強制跳針)
 */
export async function assertHeartbeatTolerance(hostPage, guestPage) {
  const hostSnap = await getPrimaryVideoSnapshot(hostPage);
  if (!hostSnap.found || hostSnap.isLive || !Number.isFinite(hostSnap.duration) || hostSnap.duration < 35) {
    return { status: 'N/A', detail: '直播或短片略過 5 秒容差漂移測試' };
  }

  // 確保房主正在播放以持續發送 3 秒定時心跳
  if (hostSnap.paused) {
    await driveHostAction(hostPage, 'PLAY');
    await new Promise((r) => setTimeout(r, 1200));
  }

  // A. 刻意將觀眾拉偏 +9s (超過 5s 容差) → 等待心跳拉回 <= 3.0s
  const beforeDriftHost = await getPrimaryVideoSnapshot(hostPage);
  const driftOffset = beforeDriftHost.currentTime + 12 < beforeDriftHost.duration ? 9 : -9;
  const driftedTarget = Math.max(2, Math.min(beforeDriftHost.duration - 5, beforeDriftHost.currentTime + driftOffset));

  await driveHostAction(guestPage, 'SEEK', driftedTarget);
  await new Promise((r) => setTimeout(r, 500));

  let recoveredDelta = Infinity;
  const recovered = await waitForCondition(
    async () => {
      const [h, g] = await Promise.all([getPrimaryVideoSnapshot(hostPage), getPrimaryVideoSnapshot(guestPage)]);
      if (!h.found || !g.found) return false;
      recoveredDelta = Math.abs(g.currentTime - h.currentTime);
      return recoveredDelta <= 3.0;
    },
    { timeoutMs: 11000, intervalMs: 400 }
  );

  if (!recovered) {
    const [h, g] = await Promise.all([getPrimaryVideoSnapshot(hostPage), getPrimaryVideoSnapshot(guestPage)]);
    return {
      status: 'FAIL',
      detail: `觀眾拉偏 ${driftOffset}s 後未於心跳拉回 (host=${h.currentTime.toFixed(1)}s, guest=${g.currentTime.toFixed(1)}s, delta=${recoveredDelta.toFixed(2)}s)`
    };
  }

  // B. 刻意將觀眾輕微拉偏 +1.8s (於 5s 容差內) → 觀察 4.2s（至少一個 3s 心跳週期）確認不被強制跳針
  const baseline = await getPrimaryVideoSnapshot(hostPage);
  const smallTarget = Math.min(baseline.duration - 6, baseline.currentTime + 1.8);
  await driveHostAction(guestPage, 'SEEK', smallTarget);
  await new Promise((r) => setTimeout(r, 400));

  // 安裝 seeked 計數器觀察接下來的 4.2s 是否被心跳強制 seek
  await guestPage.evaluate(() => {
    window.__syncineE2eHeartbeatSeekCount = 0;
    const v = Array.from(document.querySelectorAll('video')).sort(
      (a, b) =>
        b.getBoundingClientRect().width * b.getBoundingClientRect().height -
        a.getBoundingClientRect().width * a.getBoundingClientRect().height
    )[0];
    if (v) {
      const handler = () => {
        window.__syncineE2eHeartbeatSeekCount = (window.__syncineE2eHeartbeatSeekCount || 0) + 1;
      };
      v.addEventListener('seeked', handler);
      window.__syncineE2eCleanupSeekSpy = () => v.removeEventListener('seeked', handler);
    }
  });

  await new Promise((r) => setTimeout(r, 4200));

  const extraSeeks = await guestPage.evaluate(() => {
    const c = window.__syncineE2eHeartbeatSeekCount || 0;
    if (typeof window.__syncineE2eCleanupSeekSpy === 'function') {
      window.__syncineE2eCleanupSeekSpy();
    }
    return c;
  });

  if (extraSeeks > 0) {
    return {
      status: 'FAIL',
      detail: `漂移僅 +1.8s (<5s 容差) 卻遭心跳強制 Seek (${extraSeeks} 次)`
    };
  }

  return {
    status: 'PASS',
    detail: `>5s 拉偏(${driftOffset}s)已自動拉回(delta=${recoveredDelta.toFixed(2)}s); <5s(+1.8s)零強制跳針`
  };
}

/**
 * L7: 上下一集／清單換集同步與防重整守衛驗證
 */
export async function assertEpisodeNavigationSync(hostSession, guestSession, hostPage, platformSpec) {
  if (!platformSpec.episodeNav) {
    return { status: 'N/A', detail: '本平台未配置清單／上下集實測案例' };
  }

  const navSpec = platformSpec.episodeNav;
  const beforeHostUrl = hostPage.url();

  // 標記房主頁面實例 ID 以驗證 SPA 無重整守衛
  const instanceToken = `inst_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await hostPage.evaluate((tok) => {
    window.__syncineE2eInstanceToken = tok;
  }, instanceToken);

  // 1. 房主點擊下一集按鈕
  const clickRes = await navSpec.clickNext(hostPage);
  if (!clickRes?.clicked) {
    return {
      status: 'FAIL',
      detail: `無法在房主端點擊下一集按鈕: ${clickRes?.reason || 'button_not_found'}`
    };
  }

  // 等待房主網址確實切換
  const hostChangedUrl = await waitForCondition(
    async () => {
      const u = hostPage.url();
      return navSpec.isNextUrl(beforeHostUrl, u) ? u : null;
    },
    { timeoutMs: 12000, intervalMs: 300 }
  );
  if (!hostChangedUrl) {
    return {
      status: 'FAIL',
      detail: `點擊下一集後房主網址未變更 (before=${beforeHostUrl}, now=${hostPage.url()})`
    };
  }

  // 檢查 SPA 房主是否無重整
  const hostTokenAfter = await hostPage.evaluate(() => window.__syncineE2eInstanceToken || null).catch(() => null);
  const hostNoReload = !navSpec.expectSpaNoReload || hostTokenAfter === instanceToken;

  // 2. 驗證觀眾端自動跳轉至相同新集數
  const guestRedirectedUrl = await waitForCondition(
    async () => {
      const gPage = await guestSession.resolveActiveVideoPage();
      const u = gPage.url();
      return navSpec.isSameEpisodeUrl(hostChangedUrl, u) ? u : null;
    },
    { timeoutMs: 15000, intervalMs: 350 }
  );

  if (!guestRedirectedUrl) {
    const gPage = await guestSession.resolveActiveVideoPage();
    return {
      status: 'FAIL',
      detail: `房主切至新集數 (${hostChangedUrl}) 後，觀眾端逾時未自動跳轉 (guestUrl=${gPage.url()})`
    };
  }

  // 3. 若平台配置了「回上一集 → 再點下一集」回歸驗證（如 Bilibili lastAutoRedirectedUrl 驗證）
  let roundTripDetail = '';
  if (typeof navSpec.clickPrev === 'function') {
    await new Promise((r) => setTimeout(r, 1500));
    const prevClick = await navSpec.clickPrev(hostPage);
    if (prevClick?.clicked) {
      const hostBackUrl = await waitForCondition(
        async () => {
          const u = hostPage.url();
          return navSpec.isSameEpisodeUrl(beforeHostUrl, u) ? u : null;
        },
        { timeoutMs: 12000, intervalMs: 300 }
      );
      const guestBackUrl = hostBackUrl
        ? await waitForCondition(
            async () => {
              const gPage = await guestSession.resolveActiveVideoPage();
              return navSpec.isSameEpisodeUrl(beforeHostUrl, gPage.url()) ? gPage.url() : null;
            },
            { timeoutMs: 15000, intervalMs: 350 }
          )
        : null;

      if (!hostBackUrl || !guestBackUrl) {
        return {
          status: 'FAIL',
          detail: `點上一集回原集數未同步 (hostBack=${Boolean(hostBackUrl)}, guestBack=${Boolean(guestBackUrl)})`
        };
      }

      // 再次點下一集（驗證 lastAutoRedirectedUrl 不會永久攔截二次切集！）
      await new Promise((r) => setTimeout(r, 1500));
      const secondNext = await navSpec.clickNext(hostPage);
      if (!secondNext?.clicked) {
        return { status: 'FAIL', detail: '回原集後第二次點擊下一集按鈕失敗' };
      }
      const guestSecondNext = await waitForCondition(
        async () => {
          const gPage = await guestSession.resolveActiveVideoPage();
          return navSpec.isSameEpisodeUrl(hostChangedUrl, gPage.url()) ? gPage.url() : null;
        },
        { timeoutMs: 15000, intervalMs: 350 }
      );
      if (!guestSecondNext) {
        return {
          status: 'FAIL',
          detail: '回上一集後第二次點擊下一集遭攔截，觀眾未再次跳轉 (lastAutoRedirectedUrl 回歸)'
        };
      }
      roundTripDetail = ' + 往返切集(1→2→1→2)通過';
    }
  }

  return {
    status: hostNoReload ? 'PASS' : 'FAIL',
    detail: hostNoReload
      ? `房主無重整換集 + 觀眾自動跳轉同步${roundTripDetail}`
      : `觀眾有跳轉，但房主端發生非預期重整 (expectSpaNoReload=true)`
  };
}
