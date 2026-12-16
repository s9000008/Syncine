/**
 * 判斷是否為串流平台前置/插播廣告之 <video> 元素 (如 Google IMA / Niconico / YouTube Ad)
 */
export function isAdVideoElement(v: HTMLVideoElement): boolean {
  try {
    if (v.classList && (v.classList.contains('ad-video') || v.classList.contains('house_video'))) {
      return true;
    }
    return Boolean(
      v.closest(
        '.ima-ad-container, .ima_container, .house_ad_container, .ad_impression, [id*="ad-container" i], [class*="ad-container" i], [class*="ad_container" i], [class*="VideoAd"], #nv_watch_VideoAdContainer, .ytp-ad-player-overlay'
      )
    );
  } catch {
    return false;
  }
}

function isElementVisiblyRendered(el: Element | null): boolean {
  if (!el) return false;
  const htmlEl = el as HTMLElement;
  if (htmlEl.offsetWidth <= 0 || htmlEl.offsetHeight <= 0) return false;
  try {
    const style = window.getComputedStyle(htmlEl);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  } catch {
    return true;
  }
}

/**
 * 規格 4.2.4：跨平台防誤判可見廣告偵測器
 * 1. 若獨立廣告容器內存在正在播放且可見之廣告 <video>，判定為廣告中。
 * 2. 若明確可見之廣告倒數／跳過／標籤指示器存在且呈現於畫面，判定為廣告中。
 * 3. 若僅偵測到播放器根節點殘留 vjs-ad-playing 類名但主正片 <video> 已載入且正常播放中，則不誤判（防追蹤防護攔截廣告後卡死）。
 */
export function detectVisibleAdPlaying(
  adContainerSelector?: string,
  adIndicatorSelector?: string,
  mainVideoSelector?: string
): boolean {
  try {
    if (adContainerSelector) {
      const adContainers = document.querySelectorAll(adContainerSelector);
      for (let i = 0; i < adContainers.length; i++) {
        const container = adContainers[i];
        const adVideo = (
          container.tagName === 'VIDEO' ? container : container.querySelector('video')
        ) as HTMLVideoElement | null;
        if (adVideo && !adVideo.paused && isElementVisiblyRendered(adVideo)) {
          return true;
        }
      }
    }

    if (adIndicatorSelector) {
      const indicators = document.querySelectorAll(adIndicatorSelector);
      for (let i = 0; i < indicators.length; i++) {
        const indicator = indicators[i];
        if (!isElementVisiblyRendered(indicator)) continue;
        // 針對播放器根節點 .vjs-ad-playing 等狀態類名，若主正片已正常播放且具來源則防誤判
        if (indicator.classList.contains('vjs-ad-playing') && mainVideoSelector) {
          const mainVideo = document.querySelector(mainVideoSelector) as HTMLVideoElement | null;
          const isMainPlaying = Boolean(
            mainVideo &&
              !mainVideo.paused &&
              mainVideo.readyState >= 2 &&
              Boolean(mainVideo.currentSrc || mainVideo.getAttribute('src'))
          );
          if (isMainPlaying) continue;
        }
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * 支援穿透開放式 Shadow DOM (Open ShadowRoot) 之單一選擇器查詢 (供 Disney+ / Apple TV+ 選集與按鈕偵測)
 */
export function querySelectorDeep(
  selector: string,
  root: Document | ShadowRoot | Element = document,
  depth = 0
): Element | null {
  try {
    const direct = root.querySelector(selector);
    if (direct) return direct;
    if (depth >= 6) return null;

    const allEls = root.querySelectorAll('*');
    for (let i = 0; i < allEls.length; i++) {
      const sr = (allEls[i] as HTMLElement).shadowRoot;
      if (sr) {
        const found = querySelectorDeep(selector, sr, depth + 1);
        if (found) return found;
      }
    }
  } catch {
    // 忽略跨來源或已卸載節點異常
  }
  return null;
}

/**
 * 支援穿透開放式 Shadow DOM (Open ShadowRoot) 之多元素選擇器查詢
 */
export function querySelectorAllDeep(
  selector: string,
  root: Document | ShadowRoot | Element = document,
  depth = 0
): Element[] {
  const results: Element[] = [];
  try {
    const direct = root.querySelectorAll(selector);
    for (let i = 0; i < direct.length; i++) {
      results.push(direct[i]);
    }
    if (depth >= 6) return results;

    const allEls = root.querySelectorAll('*');
    for (let i = 0; i < allEls.length; i++) {
      const sr = (allEls[i] as HTMLElement).shadowRoot;
      if (sr) {
        const nested = querySelectorAllDeep(selector, sr, depth + 1);
        for (let j = 0; j < nested.length; j++) {
          results.push(nested[j]);
        }
      }
    }
  } catch {
    // 忽略跨來源或已卸載節點異常
  }
  return results;
}

/**
 * 支援穿透開放式 Shadow DOM (Open ShadowRoot) 之深度 <video> 搜尋器
 */
export function queryAllVideosDeep(
  root: Document | ShadowRoot | Element = document,
  depth = 0
): HTMLVideoElement[] {
  const results: HTMLVideoElement[] = [];
  try {
    const direct = root.querySelectorAll('video');
    for (let i = 0; i < direct.length; i++) {
      results.push(direct[i] as HTMLVideoElement);
    }
    if (depth >= 6) return results;

    const allEls = root.querySelectorAll('*');
    for (let i = 0; i < allEls.length; i++) {
      const sr = (allEls[i] as HTMLElement).shadowRoot;
      if (sr) {
        const nested = queryAllVideosDeep(sr, depth + 1);
        for (let j = 0; j < nested.length; j++) {
          results.push(nested[j]);
        }
      }
    }
  } catch {
    // 忽略跨來源或已卸載節點異常
  }
  return results;
}

function isBackgroundPreviewVideo(video: HTMLVideoElement): boolean {
  try {
    const root = typeof video.getRootNode === 'function' ? video.getRootNode() : null;
    const hostTag =
      root && 'host' in root && (root as ShadowRoot).host?.tagName
        ? String((root as ShadowRoot).host.tagName).toUpperCase()
        : '';
    return hostTag === 'AMP-BACKGROUND-VIDEO';
  } catch {
    return false;
  }
}

function isVideoMediaLoaded(video: HTMLVideoElement): boolean {
  return Boolean(
    video.readyState > 0 ||
      (Number.isFinite(video.duration) && video.duration > 0) ||
      video.currentSrc ||
      video.getAttribute('src')
  );
}

export function pickBestNonAdVideo(candidates: HTMLVideoElement[]): HTMLVideoElement | null {
  const clean = candidates.filter((v) => v && !isAdVideoElement(v));
  if (clean.length === 0) return null;
  if (clean.length === 1) return clean[0];

  // 若同時存在正片與背景預覽片 (如 Apple TV+ AMP-BACKGROUND-VIDEO)，優先從非背景預覽片中挑選
  const nonBg = clean.filter((v) => !isBackgroundPreviewVideo(v));
  const pool = nonBg.length > 0 ? nonBg : clean;

  const playingVisible = pool.find((v) => !v.paused && v.offsetWidth > 0 && v.offsetHeight > 0);
  if (playingVisible) return playingVisible;

  let bestLoadedVideo: HTMLVideoElement | null = null;
  let maxLoadedArea = -1;
  let bestFallbackVideo: HTMLVideoElement | null = null;
  let maxFallbackArea = 0;

  for (const v of pool) {
    try {
      const rect = v.getBoundingClientRect();
      const style = window.getComputedStyle(v);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
      const area = rect.width * rect.height;
      const loaded = isVideoMediaLoaded(v);
      // 嚴格優先於空殼佔位節點：同面積雙 <video> 暫停平手時，已載入媒體者必勝出
      if (loaded) {
        if (area > maxLoadedArea) {
          maxLoadedArea = area;
          bestLoadedVideo = v;
        }
      } else if (area > maxFallbackArea && area > 20000) {
        maxFallbackArea = area;
        bestFallbackVideo = v;
      }
    } catch {
      // 忽略計算樣式異常
    }
  }
  return bestLoadedVideo || bestFallbackVideo || pool.find(isVideoMediaLoaded) || pool[0];
}

/**
 * 標準影片的通用方案 (Generic HTML5 Video Fallback)
 */
export function findGenericVideoElement(): HTMLVideoElement | null {
  const videos = queryAllVideosDeep(document);
  if (videos.length === 0) return null;
  return pickBestNonAdVideo(videos);
}

/**
 * 瀏覽器自動播放政策 (Autoplay Policy) 彈性降級播放輔助函式
 */
export function safePlayVideo(video: HTMLVideoElement): void {
  if (!video.paused) return;
  video.play().catch((err) => {
    console.warn('[Syncine] video.play() 攔截 (受瀏覽器 Autoplay 政策限制):', err);
    video.muted = true;
    video
      .play()
      .then(() => {
        console.log('[Syncine] 由於瀏覽器 Autoplay 限制，已先自動靜音並開始播放，點擊頁面任意處即可開啟聲音');
        const unmute = () => {
          video.muted = false;
          window.removeEventListener('click', unmute);
          window.removeEventListener('keydown', unmute);
        };
        window.addEventListener('click', unmute, { once: true });
        window.addEventListener('keydown', unmute, { once: true });
      })
      .catch((e) => {
        console.error('[Syncine] 靜音播放仍然被攔截:', e);
      });
  });
}
