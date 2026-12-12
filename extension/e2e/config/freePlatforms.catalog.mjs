import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * 載入選用之本機覆寫設定檔 (extension/e2e/e2e.local.json，已納入 .gitignore)
 * 格式範例: { "urls": { "twitch": "https://www.twitch.tv/videos/123456789" } }
 */
export function loadLocalOverrides() {
  const localPath = path.resolve(__dirname, '../e2e.local.json');
  if (!fs.existsSync(localPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(localPath, 'utf8')) || {};
  } catch {
    return {};
  }
}

function parseBiliEpisode(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const m = u.pathname.match(/\/(BV[a-zA-Z0-9]+|av[0-9]+)/i);
    const vid = m ? m[1] : '';
    const rawP = (u.searchParams.get('p') ?? u.searchParams.get('P') ?? '').trim();
    const p = /^\d+$/.test(rawP) && parseInt(rawP, 10) > 1 ? String(parseInt(rawP, 10)) : '1';
    return { vid: vid.toLowerCase(), p };
  } catch {
    return { vid: '', p: '1' };
  }
}

function parseYouTubeVideoId(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.includes('youtu.be')) return u.pathname.slice(1).split('/')[0] || '';
    return u.searchParams.get('v') || '';
  } catch {
    return '';
  }
}

/**
 * 通用反機器人 / 驗證挑戰偵測（嚴格只做偵測與回報，絕不嘗試繞過）
 */
async function detectCommonBotOrGeoBlock(page) {
  return page.evaluate(() => {
    const title = (document.title || '').toLowerCase();
    const bodyText = (document.body?.innerText || '').slice(0, 2000).toLowerCase();

    if (
      title.includes('just a moment') ||
      title.includes('attention required') ||
      Boolean(document.querySelector('#challenge-running, .cf-turnstile, .g-recaptcha, iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .geetest_holder'))
    ) {
      return { blocked: true, status: 'BLOCKED_BOT_CHECK', reason: '頁面出現反機器人/CAPTCHA 驗證挑戰' };
    }
    if (
      bodyText.includes("confirm you're not a bot") ||
      bodyText.includes('confirm you’re not a bot') ||
      bodyText.includes('登入以確認您不是機器人') ||
      bodyText.includes('verify you are human')
    ) {
      return { blocked: true, status: 'BLOCKED_BOT_CHECK', reason: '平台要求真人/機器人驗證' };
    }
    return { blocked: false };
  });
}

/**
 * Syncine 5 大免費支援平台實網 E2E 測試目錄
 * 嚴格對應 shared/platforms.ts 所有 enabled: true && accessType === 'FREE' 平台
 */
export const FREE_PLATFORMS_CATALOG = [
  {
    id: 'youtube',
    name: 'YouTube',
    supportTier: 'VERIFIED',
    accessType: 'FREE',
    hostMatchPattern: /youtube\.com|youtu\.be/i,
    urls: [
      'https://www.youtube.com/watch?v=aqz-KE-bpKQ&list=PL6B3937A5D230E335',
      'https://www.youtube.com/watch?v=YE7VzlLtp-4&list=PL6B3937A5D230E335',
      'https://www.youtube.com/watch?v=aqz-KE-bpKQ'
    ],
    prePlayHook: async (page) => {
      await page.evaluate(() => {
        const consentBtns = Array.from(document.querySelectorAll('button'));
        const accept = consentBtns.find((b) =>
          /accept all|全部接受|我同意|agree/i.test((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || ''))
        );
        if (accept && accept.offsetParent !== null) accept.click();
      });
    },
    detectBlockHook: detectCommonBotOrGeoBlock,
    episodeNav: {
      expectSpaNoReload: true,
      clickNext: async (page) => {
        // 先滑過播放器讓控制列顯示，再點下一部按鈕
        await page.hover('#movie_player, .html5-video-player').catch(() => {});
        return page.evaluate(() => {
          const btn = document.querySelector('.ytp-next-button');
          if (!btn) return { clicked: false, reason: '找不到 .ytp-next-button' };
          const href = btn.getAttribute('href') || '';
          if (!href && btn.getAttribute('aria-disabled') === 'true') {
            return { clicked: false, reason: '.ytp-next-button 為停用狀態（非播放清單頁）' };
          }
          btn.click();
          return { clicked: true };
        });
      },
      isNextUrl: (before, after) => {
        const a = parseYouTubeVideoId(before);
        const b = parseYouTubeVideoId(after);
        return Boolean(a && b && a !== b);
      },
      isSameEpisodeUrl: (a, b) => {
        const va = parseYouTubeVideoId(a);
        const vb = parseYouTubeVideoId(b);
        return Boolean(va && vb && va === vb);
      }
    }
  },
  {
    id: 'bilibili',
    name: 'Bilibili',
    supportTier: 'VERIFIED',
    accessType: 'FREE',
    hostMatchPattern: /bilibili\.com/i,
    urls: [
      'https://www.bilibili.com/video/BV1zDWKeiETo/',
      'https://www.bilibili.com/video/BV1dm421g7rr/'
    ],
    prePlayHook: async (page) => {
      await page.evaluate(() => {
        // 關閉未登入彈出視窗（若出現）以免遮擋播放器控制按鈕
        const closeSelectors = [
          '.bili-mini-close-icon',
          '.login-tip-close',
          '.bpx-player-dialog-close',
          '.vip-login-close'
        ];
        for (const sel of closeSelectors) {
          const el = document.querySelector(sel);
          if (el && el.offsetParent !== null) el.click();
        }
      });
    },
    detectBlockHook: async (page) => {
      const common = await detectCommonBotOrGeoBlock(page);
      if (common.blocked) return common;
      return page.evaluate(() => {
        const text = (document.body?.innerText || '').slice(0, 1500);
        if (/非常抱歉，根据版权方要求|您所在的地区无法观看|地區限制/i.test(text)) {
          return { blocked: true, status: 'BLOCKED_GEO', reason: 'Bilibili 影片受地區版權限制' };
        }
        return { blocked: false };
      });
    },
    episodeNav: {
      expectSpaNoReload: true,
      clickNext: async (page) => {
        await page.hover('.bpx-player-video-area, .bpx-player-container').catch(() => {});
        await new Promise((r) => setTimeout(r, 250));
        return page.evaluate(() => {
          const btn = document.querySelector('.bpx-player-ctrl-next');
          if (!btn) return { clicked: false, reason: '找不到 .bpx-player-ctrl-next' };
          btn.click();
          return { clicked: true };
        });
      },
      clickPrev: async (page) => {
        await page.hover('.bpx-player-video-area, .bpx-player-container').catch(() => {});
        await new Promise((r) => setTimeout(r, 250));
        return page.evaluate(() => {
          const btn = document.querySelector('.bpx-player-ctrl-prev');
          if (!btn) return { clicked: false, reason: '找不到 .bpx-player-ctrl-prev' };
          btn.click();
          return { clicked: true };
        });
      },
      isNextUrl: (before, after) => {
        const a = parseBiliEpisode(before);
        const b = parseBiliEpisode(after);
        return Boolean(a.vid && b.vid && (a.vid !== b.vid || a.p !== b.p));
      },
      isSameEpisodeUrl: (a, b) => {
        const pa = parseBiliEpisode(a);
        const pb = parseBiliEpisode(b);
        return Boolean(pa.vid && pb.vid && pa.vid === pb.vid && pa.p === pb.p);
      }
    }
  },
  {
    id: 'vimeo',
    name: 'Vimeo',
    supportTier: 'VERIFIED',
    accessType: 'FREE',
    hostMatchPattern: /vimeo\.com/i,
    urls: [
      'https://vimeo.com/76979871',
      'https://vimeo.com/1084537'
    ],
    prePlayHook: async (page) => {
      await page.evaluate(() => {
        const acceptBtn = document.querySelector('#onetrust-accept-btn-handler');
        if (acceptBtn && acceptBtn.offsetParent !== null) acceptBtn.click();
        // Vimeo 播放器預設暫停且可能延遲載入 stream，嘗試點擊大播放鈕啟動載入
        const videos = Array.from(document.querySelectorAll('video'));
        const hasLoaded = videos.some((v) => v.readyState >= 1);
        if (!hasLoaded) {
          const playBtn = document.querySelector(
            'button[aria-label="Play"], button[data-play-button="true"], .vp-play-button'
          );
          if (playBtn && playBtn.offsetParent !== null) playBtn.click();
        }
      });
    },
    detectBlockHook: async (page) => {
      const common = await detectCommonBotOrGeoBlock(page);
      if (common.blocked) return common;
      return page.evaluate(() => {
        const text = (document.body?.innerText || '').slice(0, 1500);
        if (/Log in to watch|Enter password to watch/i.test(text)) {
          return { blocked: true, status: 'BLOCKED_AUTH', reason: 'Vimeo 影片要求登入或密碼' };
        }
        return { blocked: false };
      });
    },
    episodeNav: null
  },
  {
    id: 'twitch',
    name: 'Twitch',
    supportTier: 'VERIFIED',
    accessType: 'FREE',
    hostMatchPattern: /twitch\.tv/i,
    urls: [],
    /**
     * Twitch 歷史 VOD 具 14~60 天效期，動態自公開頻道列表取得可公開觀看的 VOD，避免固定網址過期
     */
    resolveDynamicUrl: async (page) => {
      const candidateChannels = [
        'https://www.twitch.tv/directory/category/just-chatting/videos/all',
        'https://www.twitch.tv/directory/all/videos/all'
      ];
      for (const dirUrl of candidateChannels) {
        try {
          await page.goto(dirUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
          await new Promise((r) => setTimeout(r, 3000));
          const found = await page.evaluate(() => {
            const links = Array.from(document.querySelectorAll('a[href*="/videos/"]'));
            for (const a of links) {
              const href = a.getAttribute('href') || '';
              if (!/^\/videos\/\d+/.test(href)) continue;
              // 避開標註「訂閱者專屬」的卡片
              const cardText = (a.closest('article')?.innerText || a.parentElement?.innerText || '').toLowerCase();
              if (/sub-only|subscribers only|訂閱者專屬|仅限订阅者/i.test(cardText)) continue;
              return `https://www.twitch.tv${href.split('?')[0]}`;
            }
            return null;
          });
          if (found) return found;
        } catch {
          // try next directory
        }
      }
      return null;
    },
    prePlayHook: async (page) => {
      await page.evaluate(() => {
        const accept = document.querySelector('[data-a-target="consent-banner-accept"]');
        if (accept && accept.offsetParent !== null) accept.click();
        const startWatching = document.querySelector(
          '[data-a-target="content-classification-gate-overlay-start-watching-button"]'
        );
        if (startWatching && startWatching.offsetParent !== null) startWatching.click();
      });
    },
    detectBlockHook: async (page) => {
      const common = await detectCommonBotOrGeoBlock(page);
      if (common.blocked) return common;
      return page.evaluate(() => {
        const text = (document.body?.innerText || '').slice(0, 1800);
        if (/Subscribe to watch|訂閱即可觀看|僅限訂閱者觀看/i.test(text)) {
          return { blocked: true, status: 'BLOCKED_AUTH', reason: '選中之 Twitch VOD 為訂閱者專屬影片' };
        }
        return { blocked: false };
      });
    },
    episodeNav: null
  },
  {
    id: 'niconico',
    name: 'Niconico',
    supportTier: 'VERIFIED',
    accessType: 'FREE',
    hostMatchPattern: /nicovideo\.jp/i,
    urls: [
      'https://www.nicovideo.jp/watch/sm9',
      'https://www.nicovideo.jp/watch/sm1097445',
      'https://www.nicovideo.jp/watch/sm2057168'
    ],
    prePlayHook: async (page) => {
      await page.evaluate(() => {
        // 關閉 Cookie 或歡迎彈窗（若存在）
        const btns = Array.from(document.querySelectorAll('button'));
        const agree = btns.find((b) =>
          /同意して閉じる|すべて許可|Accept|閉じる/i.test(b.textContent || '') && b.offsetParent !== null
        );
        if (agree) agree.click();

        // 若影片尚未載入，嘗試點播放鈕觸發載入
        const videos = Array.from(document.querySelectorAll('video'));
        const hasLoaded = videos.some((v) => v.readyState >= 1);
        if (!hasLoaded) {
          const playBtn = document.querySelector(
            'button[aria-label*="再生"], button[aria-label*="Play" i], .ActionButton.ControllerButton.PlayerPlayButton'
          );
          if (playBtn && playBtn.offsetParent !== null) playBtn.click();
        }
      });
    },
    detectBlockHook: async (page) => {
      const common = await detectCommonBotOrGeoBlock(page);
      if (common.blocked) return common;
      return page.evaluate(() => {
        const text = (document.body?.innerText || '').slice(0, 2000);
        if (/お住まいの地域からは視聴できません|not available in your country|地域制限/i.test(text)) {
          return { blocked: true, status: 'BLOCKED_GEO', reason: 'Niconico 影片受地區版權限制' };
        }
        if (/この動画を視聴するにはログインが必要です|ログインして視聴/i.test(text)) {
          return { blocked: true, status: 'BLOCKED_AUTH', reason: 'Niconico 要求登入帳號方可觀看此影片' };
        }
        return { blocked: false };
      });
    },
    episodeNav: null
  },
  {
    id: 'dailymotion',
    name: 'Dailymotion',
    supportTier: 'BETA',
    accessType: 'FREE',
    hostMatchPattern: /dailymotion\.com/i,
    urls: [
      'https://www.dailymotion.com/video/x84sh87',
      'https://www.dailymotion.com/video/x7tgad0'
    ],
    prePlayHook: async (page) => {
      await page.evaluate(() => {
        const acceptBtn = Array.from(document.querySelectorAll('button')).find((b) =>
          /accept|agree|同意|接受/i.test(b.textContent || '') && b.offsetParent !== null
        );
        if (acceptBtn) acceptBtn.click();
      });
    },
    detectBlockHook: detectCommonBotOrGeoBlock,
    episodeNav: null
  }
];
