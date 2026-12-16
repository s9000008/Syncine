/**
 * Syncine 前後端共用平台中央註冊表與局部開放 / 白名單安全中心 (Single Source of Truth)
 *
 * 架構原則：
 * 1. 單一宣告式 PLATFORM_REGISTRY 統一衍生 HOST_WHITELIST、isPlatformActive、isPlatformPermitted、isUrlAllowed 與 isServerUrlAllowed。
 * 2. 雙層零擴權授權架構 (v2.14.0)：
 *    - STATIC (23 站)：既有靜態預授權平台（已徹底清理停運／退場之 KKTV、HBO GO Asia 與獨立版 Hulu，靜態權限只減不增）。
 *    - OPTIONAL (42 站)：全球 9 大區域平台宣告於 Manifest optional_host_permissions，確保既有線上用戶 100% 靜默無痛更新。
 * 3. 非官方／高風險站台（含 Anime1.me 等盜版站台）嚴格隔離於 HIGH_RISK_STREAMING_CATALOG，
 *    完全不包含於 Manifest 靜態或可選授權清單。
 * 4. SSRF 縱深防禦：isPrivateOrInternalHost 嚴格攔截本機與內網 RFC 1918 / Link-Local 位址。
 */

export type PlatformSupportTier = 'VERIFIED' | 'BETA';
export type PlatformAccessType = 'FREE' | 'PAID';
export type PlatformPermissionMode = 'STATIC' | 'OPTIONAL';
export type PlatformRegion =
  | 'GLOBAL'
  | 'GREATER_CHINA'
  | 'JAPAN'
  | 'KOREA'
  | 'SEA'
  | 'INDIA'
  | 'ANZ'
  | 'EUROPE'
  | 'LATAM';

export const PLATFORM_REGIONS: readonly PlatformRegion[] = [
  'GLOBAL',
  'GREATER_CHINA',
  'JAPAN',
  'KOREA',
  'SEA',
  'INDIA',
  'ANZ',
  'EUROPE',
  'LATAM'
];

export interface PlatformDefinition {
  id: string;
  name: string;
  enabled: boolean; // 是否正式啟用支援 (局部開放開關)
  supportTier: PlatformSupportTier; // 支援成熟度分級：VERIFIED (確認支援) / BETA (實驗性支援)
  accessType: PlatformAccessType; // 平台存取性質：FREE (免費) / PAID (付費/訂閱)
  region: PlatformRegion; // 所屬區域分類 (供 UI 區域篩選與文件對齊)
  permissionMode?: PlatformPermissionMode; // 預設 'STATIC'；新增全球平台為 'OPTIONAL' (optional_host_permissions)
  optionalHostPatterns?: string[]; // OPTIONAL 平台專屬，嚴格對齊 manifest.json optional_host_permissions
  domains: string[]; // 匹配網域名稱 (包含子網域或頂級域名)
  strictSubdomains?: string[]; // 若共用頂級域名，限制允許之精確主機名稱
  whitelistPatterns: RegExp[]; // 衍生統一 HOST_WHITELIST 之正則條目
  matchUrl: (url: URL) => boolean;
}

export const TWITCH_EXCLUDED_PATHS: readonly string[] = [
  'directory',
  'p',
  'settings',
  'search',
  'videos',
  'downloads',
  'wallet',
  'subscriptions',
  'inventory',
  'drops',
  'moderator'
];

export const KICK_EXCLUDED_PATHS: readonly string[] = [
  'browse',
  'categories',
  'following',
  'search',
  'settings',
  'transactions',
  'subscriptions',
  'dashboard',
  'terms-of-service',
  'privacy-policy',
  'community-guidelines',
  'help',
  'about'
];

interface OptionalPlatformInput {
  id: string;
  name: string;
  accessType: PlatformAccessType;
  region: PlatformRegion;
  domains: string[];
  strictSubdomains?: string[];
  optionalHostPatterns: string[];
  whitelistPatterns: RegExp[];
  matchUrl: (url: URL) => boolean;
}

function defineOptionalPlatform(input: OptionalPlatformInput): PlatformDefinition {
  return {
    id: input.id,
    name: input.name,
    enabled: true,
    supportTier: 'BETA',
    accessType: input.accessType,
    region: input.region,
    permissionMode: 'OPTIONAL',
    optionalHostPatterns: input.optionalHostPatterns,
    domains: input.domains,
    strictSubdomains: input.strictSubdomains,
    whitelistPatterns: input.whitelistPatterns,
    matchUrl: input.matchUrl
  };
}

export const PLATFORM_REGISTRY: PlatformDefinition[] = [
  // =========================================================================
  // A. 靜態預授權正式平台 (STATIC — 23 站：7 個 VERIFIED + 16 個 BETA)
  //    註：已移除停運之 KKTV、退役之 HBO GO Asia 與整併退場之獨立版 Hulu
  // =========================================================================
  {
    id: 'youtube',
    name: 'YouTube',
    enabled: true,
    supportTier: 'VERIFIED',
    accessType: 'FREE',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['youtube.com', 'youtu.be'],
    whitelistPatterns: [
      /^https:\/\/www\.youtube\.com\/watch\?.*v=[a-zA-Z0-9_-]+/,
      /^https:\/\/www\.youtube\.com\/watch\?v=[a-zA-Z0-9_-]+/,
      /^https:\/\/(www\.|m\.)?youtube\.com\/(watch\?.*v=|shorts\/|live\/|embed\/)[a-zA-Z0-9_-]+/,
      /^https:\/\/youtu\.be\/[a-zA-Z0-9_-]+/
    ],
    matchUrl: (url) => {
      const h = url.hostname.toLowerCase();
      if (h === 'youtube.com' || h.endsWith('.youtube.com')) {
        return (
          (url.pathname === '/watch' && url.searchParams.has('v')) ||
          url.pathname.startsWith('/embed/') ||
          url.pathname.startsWith('/shorts/') ||
          url.pathname.startsWith('/live/')
        );
      }
      if (h === 'youtu.be' || h.endsWith('.youtu.be')) {
        return url.pathname.length > 1;
      }
      return false;
    }
  },
  {
    id: 'bilibili',
    name: 'Bilibili',
    enabled: true,
    supportTier: 'VERIFIED',
    accessType: 'FREE',
    region: 'GREATER_CHINA',
    permissionMode: 'STATIC',
    domains: ['bilibili.com'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?bilibili\.com\/(?:[a-zA-Z]{2}(?:-[a-zA-Z]{2,4})?\/)?(video\/[a-zA-Z0-9]+|list\/.+\?.*bvid=(?:BV[a-zA-Z0-9]+|av[0-9]+))/i,
      /^https:\/\/(www\.)?bilibili\.com\/(?:[a-zA-Z]{2}(?:-[a-zA-Z]{2,4})?\/)?bangumi\/play\/(ep|ss)[0-9]+/i
    ],
    matchUrl: (url) => {
      const normalizedPath = url.pathname
        .toLowerCase()
        .replace(/^\/[a-z]{2}(?:-[a-z]{2,4})?(?=\/)/, '');
      const bvid = url.searchParams.get('bvid');
      const hasValidBvid = Boolean(bvid && /^(BV[a-zA-Z0-9]+|av[0-9]+)$/i.test(bvid));
      return (
        normalizedPath.startsWith('/video/') ||
        normalizedPath.startsWith('/bangumi/play/') ||
        (normalizedPath.startsWith('/list/') && hasValidBvid)
      );
    }
  },
  {
    id: 'niconico',
    name: 'Niconico',
    enabled: true,
    supportTier: 'VERIFIED',
    accessType: 'FREE',
    region: 'JAPAN',
    permissionMode: 'STATIC',
    domains: ['nicovideo.jp'],
    whitelistPatterns: [/^https:\/\/(www\.|sp\.)?nicovideo\.jp\/watch\/[a-zA-Z0-9]+/],
    matchUrl: (url) => url.pathname.includes('/watch/')
  },
  {
    id: 'netflix',
    name: 'Netflix',
    enabled: true,
    supportTier: 'VERIFIED',
    accessType: 'PAID',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['netflix.com'],
    whitelistPatterns: [/^https:\/\/(www\.)?netflix\.com\/(?:[a-zA-Z]{2}(?:-[a-zA-Z0-9]{2,4})?\/)?watch\/[0-9]+/],
    matchUrl: (url) => url.pathname.includes('/watch/')
  },
  {
    id: 'vimeo',
    name: 'Vimeo',
    enabled: true,
    supportTier: 'VERIFIED',
    accessType: 'FREE',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['vimeo.com'],
    whitelistPatterns: [
      /^https:\/\/(www\.|player\.)?vimeo\.com\/([0-9]{5,}|channels\/.+|groups\/.+|showcase\/.+|video\/[0-9]+)/
    ],
    matchUrl: (url) => /\/([0-9]{5,}|video\/[0-9]+|channels\/|groups\/|showcase\/)/.test(url.pathname)
  },
  {
    id: 'gamer',
    name: '巴哈姆特動畫瘋',
    enabled: true,
    supportTier: 'VERIFIED',
    accessType: 'PAID',
    region: 'GREATER_CHINA',
    permissionMode: 'STATIC',
    domains: ['gamer.com.tw'],
    strictSubdomains: ['ani.gamer.com.tw'],
    whitelistPatterns: [/^https:\/\/ani\.gamer\.com\.tw\/animeVideo\.php\?.*sn=[0-9]+/],
    matchUrl: (url) =>
      url.hostname.toLowerCase() === 'ani.gamer.com.tw' &&
      url.pathname.includes('animeVideo.php') &&
      url.searchParams.has('sn')
  },
  {
    id: 'twitch',
    name: 'Twitch',
    enabled: true,
    supportTier: 'VERIFIED',
    accessType: 'FREE',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['twitch.tv'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?twitch\.tv\/(videos\/[0-9]+|(?!(?:directory|p|settings|search|videos|downloads|wallet|subscriptions|inventory|drops|moderator)(?:\/|[?#]|$))[a-zA-Z0-9_]{3,25}(\/clip\/[a-zA-Z0-9_-]+\/?|\/)?(?:[?#].*)?$)/,
      /^https:\/\/clips\.twitch\.tv\/[a-zA-Z0-9_-]+/
    ],
    matchUrl: (url) => {
      if (url.hostname.toLowerCase().includes('clips.twitch.tv')) return url.pathname.length > 1;
      if (url.pathname.includes('/videos/') || url.pathname.includes('/clip/')) return true;
      const ch = url.pathname.slice(1).split('/')[0];
      return Boolean(ch && !TWITCH_EXCLUDED_PATHS.includes(ch.toLowerCase()));
    }
  },
  {
    id: 'disney',
    name: 'Disney+',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['disneyplus.com'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?disneyplus\.com\/([a-zA-Z]{2}(-[a-zA-Z0-9]{2,4})?\/)?(video|play)\/[a-zA-Z0-9_\/-]+/
    ],
    matchUrl: (url) => url.pathname.includes('/video/') || url.pathname.includes('/play/')
  },
  {
    id: 'prime',
    name: 'Prime Video',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['primevideo.com', 'amazon.com'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?primevideo\.com\/([a-zA-Z0-9_-]+\/)*(detail\/[a-zA-Z0-9._-]+|watch\?.*gti=[a-zA-Z0-9._-]+)/,
      /^https:\/\/(www\.)?amazon\.com\/gp\/video\/(detail\/[a-zA-Z0-9._-]+|watch\?.*gti=[a-zA-Z0-9._-]+)/
    ],
    matchUrl: (url) =>
      url.pathname.includes('/detail/') ||
      url.pathname.includes('/gp/video/detail/') ||
      ((url.pathname.includes('/watch') || url.pathname.includes('/gp/video/watch')) && url.searchParams.has('gti'))
  },
  {
    id: 'myvideo',
    name: 'MyVideo',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GREATER_CHINA',
    permissionMode: 'STATIC',
    domains: ['myvideo.net.tw'],
    whitelistPatterns: [/^https:\/\/(www\.)?myvideo\.net\.tw\/(details\/[0-9]+\/[0-9]+|player\/[0-9]+)/],
    matchUrl: (url) => url.pathname.includes('/details/') || url.pathname.includes('/player/')
  },
  {
    id: 'linetv',
    name: 'LINE TV',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GREATER_CHINA',
    permissionMode: 'STATIC',
    domains: ['linetv.tw'],
    whitelistPatterns: [/^https:\/\/(www\.)?linetv\.tw\/([a-zA-Z-]+\/)?drama\/[0-9]+(\/eps\/[0-9]+)?/],
    matchUrl: (url) => url.pathname.includes('/drama/')
  },
  {
    id: 'crunchyroll',
    name: 'Crunchyroll',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['crunchyroll.com'],
    whitelistPatterns: [/^https:\/\/(www\.)?crunchyroll\.com\/([a-zA-Z]{2}(-[a-zA-Z0-9]{2,4})?\/)?watch\/[a-zA-Z0-9]+/],
    matchUrl: (url) => url.pathname.includes('/watch/')
  },
  {
    id: 'friday',
    name: '遠傳 friDay 影音',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GREATER_CHINA',
    permissionMode: 'STATIC',
    domains: ['friday.tw'],
    strictSubdomains: ['video.friday.tw'],
    whitelistPatterns: [/^https:\/\/video\.friday\.tw\/((drama|movie|anime|show|detail|sn)\/(detail\/)?[0-9]+|player)/],
    matchUrl: (url) =>
      url.hostname.toLowerCase() === 'video.friday.tw' &&
      (/\/(detail|drama|movie|anime|show|sn)\//.test(url.pathname) || url.pathname.includes('/player'))
  },
  {
    id: 'max',
    name: 'Max (HBO)',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['max.com', 'hbomax.com'],
    whitelistPatterns: [
      /^https:\/\/(www\.|play\.)?max\.com\/.*(video\/watch|player|watch)\/[a-zA-Z0-9_-]+(\/[a-zA-Z0-9_-]+)?/,
      /^https:\/\/(www\.|play\.)?hbomax\.com\/.*(video\/watch|player|watch)\/[a-zA-Z0-9_-]+(\/[a-zA-Z0-9_-]+)?/
    ],
    matchUrl: (url) =>
      url.pathname.includes('/video/watch') || url.pathname.includes('/player/') || url.pathname.includes('/watch/')
  },
  {
    id: 'iqiyi',
    name: '愛奇藝 iQIYI',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GREATER_CHINA',
    permissionMode: 'STATIC',
    domains: ['iq.com', 'iqiyi.com'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?iq\.com\/([a-zA-Z0-9_-]+\/)?play\/[a-zA-Z0-9._~%-]+(?:\/)?(?:[?#].*)?$/,
      /^https:\/\/(www\.)?iqiyi\.com\/[va]_[a-zA-Z0-9]+\.html/
    ],
    matchUrl: (url) => {
      const h = url.hostname.toLowerCase();
      if (h === 'iq.com' || h.endsWith('.iq.com')) return url.pathname.includes('/play/');
      if (h === 'iqiyi.com' || h.endsWith('.iqiyi.com')) return url.pathname.includes('/v_') || url.pathname.includes('/a_');
      return false;
    }
  },
  {
    id: 'appletv',
    name: 'Apple TV+',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['tv.apple.com'],
    whitelistPatterns: [/^https:\/\/tv\.apple\.com\/.+/],
    matchUrl: (url) =>
      url.pathname.includes('/episode/') ||
      url.pathname.includes('/movie/') ||
      url.pathname.includes('/show/') ||
      url.pathname.includes('/sport/') ||
      url.pathname.includes('umc.cmc.')
  },
  {
    id: 'catchplay',
    name: 'CATCHPLAY+',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GREATER_CHINA',
    permissionMode: 'STATIC',
    domains: ['catchplay.com'],
    whitelistPatterns: [/^https:\/\/(www\.)?catchplay\.com\/.*(watch|play|video)\/[a-zA-Z0-9_-]+/],
    matchUrl: (url) =>
      url.pathname.includes('/watch/') || url.pathname.includes('/play/') || url.pathname.includes('/video/')
  },
  // --- 預授權轉正 6 大平台 (零 Manifest 擴權) ---
  {
    id: 'litv',
    name: 'LiTV 立視線上影視',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'FREE',
    region: 'GREATER_CHINA',
    permissionMode: 'STATIC',
    domains: ['litv.tv'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?litv\.tv\/(vod|drama|anime|movie|show|variety)\/.+/i
    ],
    matchUrl: (url) =>
      /^\/(?:vod|drama|anime|movie|show|variety)\/.+/i.test(url.pathname) &&
      (url.pathname.includes('watch') ||
        url.pathname.includes('content') ||
        url.searchParams.has('content_id') ||
        url.pathname.split('/').filter(Boolean).length >= 2)
  },
  {
    id: 'wetv',
    name: 'WeTV',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GREATER_CHINA',
    permissionMode: 'STATIC',
    domains: ['wetv.vip'],
    whitelistPatterns: [/^https:\/\/(www\.)?wetv\.vip\/(?:[a-zA-Z]{2}(?:-[a-zA-Z]{2,4})?\/)?play\/[a-zA-Z0-9_-]+/i],
    matchUrl: (url) => /\/play\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  },
  {
    id: 'bilibili_tv',
    name: 'Bilibili 國際版',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'FREE',
    region: 'SEA',
    permissionMode: 'STATIC',
    domains: ['bilibili.tv'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?bilibili\.tv\/(?:[a-zA-Z]{2}(?:-[a-zA-Z]{2,4})?\/)?(play|video)\/[0-9]+(?:\/[0-9]+)?/i
    ],
    matchUrl: (url) => /\/(?:play|video)\/[0-9]+/i.test(url.pathname)
  },
  {
    id: 'dailymotion',
    name: 'Dailymotion',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'FREE',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['dailymotion.com'],
    optionalHostPatterns: ['https://geo.dailymotion.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?dailymotion\.com\/video\/[a-zA-Z0-9]+/i],
    matchUrl: (url) => /\/video\/[a-zA-Z0-9]+/i.test(url.pathname)
  },
  {
    id: 'peacock',
    name: 'Peacock',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['peacocktv.com'],
    whitelistPatterns: [/^https:\/\/(www\.)?peacocktv\.com\/watch\/(?:playback\/)?[a-zA-Z0-9_\/-]+/i],
    matchUrl: (url) => url.pathname.startsWith('/watch/') && url.pathname.length > '/watch/'.length
  },
  {
    id: 'paramount',
    name: 'Paramount+',
    enabled: true,
    supportTier: 'BETA',
    accessType: 'PAID',
    region: 'GLOBAL',
    permissionMode: 'STATIC',
    domains: ['paramountplus.com'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?paramountplus\.com\/(?:[a-zA-Z]{2}\/)?(?:shows|movies)\/.+\/video\/[a-zA-Z0-9_-]+/i,
      /^https:\/\/(www\.)?paramountplus\.com\/(?:[a-zA-Z]{2}\/)?movies\/video\/[a-zA-Z0-9_-]+/i,
      /^https:\/\/(www\.)?paramountplus\.com\/(?:[a-zA-Z]{2}\/)?(?:shows|movies)\/[a-zA-Z0-9_-]+\/?$/i
    ],
    matchUrl: (url) =>
      /\/(?:shows|movies)\//i.test(url.pathname) && url.pathname.split('/').filter(Boolean).length >= 2
  },

  // =========================================================================
  // B. 全球 9 大區域按需動態授權平台 (OPTIONAL — 42 站，零更新停用警告)
  // =========================================================================

  // --- 🌍 全球跨區 (5 站) ---
  defineOptionalPlatform({
    id: 'kick',
    name: 'Kick',
    accessType: 'FREE',
    region: 'GLOBAL',
    domains: ['kick.com'],
    optionalHostPatterns: ['https://kick.com/*', 'https://www.kick.com/*'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?kick\.com\/(?:video\/[a-zA-Z0-9-]+|[a-zA-Z0-9_-]{3,30}\/(?:videos|clips)\/[a-zA-Z0-9_-]+|(?!(?:browse|categories|following|search|settings|transactions|subscriptions|dashboard|terms-of-service|privacy-policy|community-guidelines|help|about)(?:\/|[?#]|$))[a-zA-Z0-9_-]{3,30}\/?(?:[?#].*)?$)/i
    ],
    matchUrl: (url) => {
      if (/\/(?:video|videos|clips)\/[a-zA-Z0-9_-]+/i.test(url.pathname)) return true;
      const segs = url.pathname.split('/').filter(Boolean);
      return segs.length === 1 && !KICK_EXCLUDED_PATHS.includes(segs[0].toLowerCase());
    }
  }),
  defineOptionalPlatform({
    id: 'tubi',
    name: 'Tubi',
    accessType: 'FREE',
    region: 'GLOBAL',
    domains: ['tubitv.com'],
    optionalHostPatterns: ['https://tubitv.com/*', 'https://www.tubitv.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?tubitv\.com\/(?:movies|tv-shows)\/[0-9]+/i],
    matchUrl: (url) => /^\/(?:movies|tv-shows)\/[0-9]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'plutotv',
    name: 'Pluto TV',
    accessType: 'FREE',
    region: 'GLOBAL',
    domains: ['pluto.tv'],
    optionalHostPatterns: ['https://pluto.tv/*', 'https://www.pluto.tv/*'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?pluto\.tv\/(?:[a-zA-Z]{2}(?:-[a-zA-Z]{2})?\/)?(?:live-tv|on-demand\/(?:movies|series))\/.+/i
    ],
    matchUrl: (url) => /\/(?:live-tv|on-demand\/(?:movies|series))\//i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'viki',
    name: 'Rakuten Viki',
    accessType: 'FREE',
    region: 'GLOBAL',
    domains: ['viki.com'],
    optionalHostPatterns: ['https://www.viki.com/*', 'https://viki.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?viki\.com\/videos\/[0-9]+v/i],
    matchUrl: (url) => /^\/videos\/[0-9]+v/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'mubi',
    name: 'MUBI',
    accessType: 'PAID',
    region: 'GLOBAL',
    domains: ['mubi.com'],
    optionalHostPatterns: ['https://mubi.com/*', 'https://www.mubi.com/*'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?mubi\.com\/(?:[a-zA-Z]{2}(?:\/[a-zA-Z]{2})?\/)?(?:films\/[a-zA-Z0-9_-]+\/watch|watch\/[a-zA-Z0-9_-]+)/i
    ],
    matchUrl: (url) => /\/films\/[a-zA-Z0-9_-]+\/watch|\/watch\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),

  // --- 🇨🇳 大中華補齊 (3 站) ---
  defineOptionalPlatform({
    id: 'youku',
    name: '優酷 Youku',
    accessType: 'FREE',
    region: 'GREATER_CHINA',
    domains: ['youku.com'],
    optionalHostPatterns: ['https://v.youku.com/*', 'https://youku.com/*', 'https://www.youku.com/*'],
    whitelistPatterns: [/^https:\/\/(v\.|www\.)?youku\.com\/v_show\/id_[a-zA-Z0-9=_-]+\.html/i],
    matchUrl: (url) => /\/v_show\/id_[a-zA-Z0-9=_-]+\.html/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'qqvideo',
    name: '騰訊視頻',
    accessType: 'FREE',
    region: 'GREATER_CHINA',
    domains: ['v.qq.com'],
    strictSubdomains: ['v.qq.com'],
    optionalHostPatterns: ['https://v.qq.com/*'],
    whitelistPatterns: [
      /^https:\/\/v\.qq\.com\/x\/(?:cover\/[a-zA-Z0-9]+(?:\/[a-zA-Z0-9]+)?|page\/[a-zA-Z0-9]+)\.html/i
    ],
    matchUrl: (url) => /^\/x\/(?:cover|page)\/[a-zA-Z0-9\/]+\.html/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'mgtv',
    name: '芒果TV',
    accessType: 'FREE',
    region: 'GREATER_CHINA',
    domains: ['mgtv.com'],
    optionalHostPatterns: ['https://www.mgtv.com/*', 'https://w.mgtv.com/*', 'https://mgtv.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.|w\.)?mgtv\.com\/b\/[0-9]+\/[0-9]+\.html/i],
    matchUrl: (url) => /^\/b\/[0-9]+\/[0-9]+\.html/i.test(url.pathname)
  }),

  // --- 🇯🇵 日本 (4 站) ---
  defineOptionalPlatform({
    id: 'abema',
    name: 'ABEMA',
    accessType: 'FREE',
    region: 'JAPAN',
    domains: ['abema.tv'],
    optionalHostPatterns: ['https://abema.tv/*', 'https://www.abema.tv/*'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?abema\.tv\/(?:video\/episode\/[a-zA-Z0-9_-]+|(?:channels|now-on-air)\/[a-zA-Z0-9_-]+)/i
    ],
    matchUrl: (url) =>
      /^\/video\/episode\/[a-zA-Z0-9_-]+|^\/(?:channels|now-on-air)\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'tver',
    name: 'TVer',
    accessType: 'FREE',
    region: 'JAPAN',
    domains: ['tver.jp'],
    optionalHostPatterns: ['https://tver.jp/*', 'https://www.tver.jp/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?tver\.jp\/(?:episodes\/ep[a-zA-Z0-9]+|live\/[a-zA-Z0-9_-]+)/i],
    matchUrl: (url) => /^\/(?:episodes\/ep[a-zA-Z0-9]+|live\/[a-zA-Z0-9_-]+)/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'unext',
    name: 'U-NEXT',
    accessType: 'PAID',
    region: 'JAPAN',
    domains: ['video.unext.jp'],
    strictSubdomains: ['video.unext.jp'],
    optionalHostPatterns: ['https://video.unext.jp/*'],
    whitelistPatterns: [/^https:\/\/video\.unext\.jp\/play\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/i],
    matchUrl: (url) => /^\/play\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'danime',
    name: 'dアニメストア',
    accessType: 'PAID',
    region: 'JAPAN',
    domains: ['animestore.docomo.ne.jp'],
    strictSubdomains: ['animestore.docomo.ne.jp'],
    optionalHostPatterns: ['https://animestore.docomo.ne.jp/*'],
    whitelistPatterns: [/^https:\/\/animestore\.docomo\.ne\.jp\/animestore\/sc_d_pc\?.*partId=[0-9]+/i],
    matchUrl: (url) => url.pathname.includes('/animestore/sc_d_pc') && url.searchParams.has('partId')
  }),

  // --- 🇰🇷 韓國 (5 站) ---
  defineOptionalPlatform({
    id: 'chzzk',
    name: 'CHZZK 치지직',
    accessType: 'FREE',
    region: 'KOREA',
    domains: ['chzzk.naver.com'],
    strictSubdomains: ['chzzk.naver.com'],
    optionalHostPatterns: ['https://chzzk.naver.com/*'],
    whitelistPatterns: [/^https:\/\/chzzk\.naver\.com\/(?:live|video|clips)\/[a-zA-Z0-9_-]+/i],
    matchUrl: (url) => /^\/(?:live|video|clips)\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'soop',
    name: 'SOOP',
    accessType: 'FREE',
    region: 'KOREA',
    domains: ['sooplive.co.kr', 'sooplive.com'],
    optionalHostPatterns: [
      'https://play.sooplive.co.kr/*',
      'https://vod.sooplive.co.kr/*',
      'https://ch.sooplive.co.kr/*',
      'https://www.sooplive.co.kr/*',
      'https://play.sooplive.com/*',
      'https://vod.sooplive.com/*',
      'https://ch.sooplive.com/*',
      'https://www.sooplive.com/*'
    ],
    whitelistPatterns: [
      /^https:\/\/vod\.sooplive\.(?:co\.kr|com)\/player\/[0-9]+/i,
      /^https:\/\/play\.sooplive\.(?:co\.kr|com)\/[a-zA-Z0-9_-]+(?:\/[0-9]+)?/i
    ],
    matchUrl: (url) => {
      const h = url.hostname.toLowerCase();
      if (h === 'vod.sooplive.co.kr' || h === 'vod.sooplive.com') return /^\/player\/[0-9]+/i.test(url.pathname);
      if (h === 'play.sooplive.co.kr' || h === 'play.sooplive.com') {
        return /^\/[a-zA-Z0-9_-]+/i.test(url.pathname) && url.pathname !== '/';
      }
      return false;
    }
  }),
  defineOptionalPlatform({
    id: 'tving',
    name: 'TVING 티빙',
    accessType: 'PAID',
    region: 'KOREA',
    domains: ['tving.com'],
    optionalHostPatterns: ['https://www.tving.com/*', 'https://tving.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?tving\.com\/player\/[A-Za-z0-9._-]+/i],
    matchUrl: (url) => /^\/player\/[A-Za-z0-9._-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'wavve',
    name: 'Wavve 웨이브',
    accessType: 'PAID',
    region: 'KOREA',
    domains: ['wavve.com'],
    optionalHostPatterns: ['https://www.wavve.com/*', 'https://wavve.com/*'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?wavve\.com\/player\/(?:vod|movie|live)\?.*(?:contentid|movieid|channelid)=[A-Za-z0-9._-]+/i
    ],
    matchUrl: (url) =>
      /^\/player\/(?:vod|movie|live)/i.test(url.pathname) &&
      (url.searchParams.has('contentid') || url.searchParams.has('movieid') || url.searchParams.has('channelid'))
  }),
  defineOptionalPlatform({
    id: 'coupangplay',
    name: 'Coupang Play',
    accessType: 'PAID',
    region: 'KOREA',
    domains: ['coupangplay.com'],
    optionalHostPatterns: ['https://www.coupangplay.com/*', 'https://coupangplay.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?coupangplay\.com\/(?:play|titles)\/[a-zA-Z0-9_-]+/i],
    matchUrl: (url) => /^\/(?:play|titles)\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),

  // --- 🌴 東南亞 (5 站) ---
  defineOptionalPlatform({
    id: 'viu',
    name: 'Viu',
    accessType: 'FREE',
    region: 'SEA',
    domains: ['viu.com'],
    optionalHostPatterns: ['https://www.viu.com/*', 'https://viu.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?viu\.com\/ott\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\/vod\/[0-9]+/i],
    matchUrl: (url) => /\/vod\/[0-9]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'vidio',
    name: 'Vidio',
    accessType: 'FREE',
    region: 'SEA',
    domains: ['vidio.com'],
    optionalHostPatterns: ['https://www.vidio.com/*', 'https://vidio.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?vidio\.com\/(?:watch|live|premier)\/[0-9]+/i],
    matchUrl: (url) => /^\/(?:watch|live|premier)\/[0-9]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'mewatch',
    name: 'meWATCH',
    accessType: 'FREE',
    region: 'SEA',
    domains: ['mewatch.sg'],
    optionalHostPatterns: ['https://www.mewatch.sg/*', 'https://mewatch.sg/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?mewatch\.sg\/(?:watch\/[a-zA-Z0-9_-]+|channels\/[a-zA-Z0-9_-]+)/i],
    matchUrl: (url) => /^\/(?:watch|channels)\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'trueid',
    name: 'TrueID',
    accessType: 'FREE',
    region: 'SEA',
    domains: ['movie.trueid.net', 'tv.trueid.net', 'watch.trueid.net', 'ttid.co'],
    strictSubdomains: ['movie.trueid.net', 'tv.trueid.net', 'watch.trueid.net', 'ttid.co'],
    optionalHostPatterns: [
      'https://movie.trueid.net/*',
      'https://tv.trueid.net/*',
      'https://watch.trueid.net/*',
      'https://ttid.co/*'
    ],
    whitelistPatterns: [
      /^https:\/\/(?:movie|tv|watch)\.trueid\.net\/(?:[a-zA-Z]{2}-[a-zA-Z]{2}\/)?(?:watch|detail|live|series|movie)\/[a-zA-Z0-9_-]+/i,
      /^https:\/\/ttid\.co\/[a-zA-Z0-9_\/-]+/i
    ],
    matchUrl: (url) => {
      if (url.hostname.toLowerCase() === 'ttid.co') return url.pathname.length > 1;
      return /\/(?:watch|detail|live|series|movie)\/[a-zA-Z0-9_-]+/i.test(url.pathname);
    }
  }),
  defineOptionalPlatform({
    id: 'iwanttfc',
    name: 'iWantTFC',
    accessType: 'FREE',
    region: 'SEA',
    domains: ['iwanttfc.com'],
    optionalHostPatterns: ['https://www.iwanttfc.com/*', 'https://iwanttfc.com/*'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?iwanttfc\.com\/(?:watch|video)\/[a-zA-Z0-9_-]+/i,
      /^https:\/\/(www\.)?iwanttfc\.com\/#!\/hero\/[a-zA-Z0-9_-]+/i
    ],
    matchUrl: (url) =>
      /^\/(?:watch|video)\/[a-zA-Z0-9_-]+/i.test(url.pathname) || /^#!\/hero\/[a-zA-Z0-9_-]+/i.test(url.hash)
  }),

  // --- 🇮🇳 印度／南亞 (3 站，同步涵蓋東南亞 Hotstar) ---
  defineOptionalPlatform({
    id: 'jiohotstar',
    name: 'JioHotstar',
    accessType: 'FREE',
    region: 'INDIA',
    domains: ['hotstar.com', 'jiohotstar.com'],
    optionalHostPatterns: [
      'https://www.hotstar.com/*',
      'https://hotstar.com/*',
      'https://www.jiohotstar.com/*',
      'https://jiohotstar.com/*'
    ],
    whitelistPatterns: [
      /^https:\/\/(www\.)?(?:jio)?hotstar\.com\/(?:[a-zA-Z]{2}\/)?(?:shows|movies|sports|tv)\/.+\/[0-9]+(?:\/watch)?/i,
      /^https:\/\/(www\.)?(?:jio)?hotstar\.com\/(?:[a-zA-Z]{2}\/)?watch\/[a-zA-Z0-9_-]+/i
    ],
    matchUrl: (url) =>
      /\/(?:shows|movies|sports|tv)\/.+\/[0-9]+/i.test(url.pathname) || /\/watch\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'sonyliv',
    name: 'SonyLIV',
    accessType: 'PAID',
    region: 'INDIA',
    domains: ['sonyliv.com'],
    optionalHostPatterns: ['https://www.sonyliv.com/*', 'https://sonyliv.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?sonyliv\.com\/(?:shows|movies|sports|live-tv)\/.+[0-9]{6,}/i],
    matchUrl: (url) => /^\/(?:shows|movies|sports|live-tv)\/.+[0-9]{6,}/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'zee5',
    name: 'ZEE5',
    accessType: 'PAID',
    region: 'INDIA',
    domains: ['zee5.com'],
    optionalHostPatterns: ['https://www.zee5.com/*', 'https://zee5.com/*'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?zee5\.com\/(?:global\/)?(?:movies|tv-shows|web-series)\/details\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+/i
    ],
    matchUrl: (url) => /\/(?:movies|tv-shows|web-series)\/details\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),

  // --- 🇦🇺🇳🇿 澳洲與紐西蘭 (5 站) ---
  defineOptionalPlatform({
    id: 'stan',
    name: 'Stan',
    accessType: 'PAID',
    region: 'ANZ',
    domains: ['stan.com.au'],
    optionalHostPatterns: ['https://play.stan.com.au/*', 'https://www.stan.com.au/*'],
    whitelistPatterns: [/^https:\/\/(?:play|www)\.stan\.com\.au\/programs\/[0-9]+\/play/i],
    matchUrl: (url) => /^\/programs\/[0-9]+\/play/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'binge',
    name: 'BINGE',
    accessType: 'PAID',
    region: 'ANZ',
    domains: ['binge.com.au'],
    optionalHostPatterns: ['https://binge.com.au/*', 'https://www.binge.com.au/*'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?binge\.com\.au\/(?:shows\/show-[a-zA-Z0-9_!-]+|movies\/movie-[a-zA-Z0-9_!-]+|player\/[a-zA-Z0-9_!-]+)/i
    ],
    matchUrl: (url) => /^\/(?:shows\/show-|movies\/movie-|player\/)/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'abciview',
    name: 'ABC iview',
    accessType: 'FREE',
    region: 'ANZ',
    domains: ['iview.abc.net.au'],
    strictSubdomains: ['iview.abc.net.au'],
    optionalHostPatterns: ['https://iview.abc.net.au/*'],
    whitelistPatterns: [/^https:\/\/iview\.abc\.net\.au\/(?:show\/[a-zA-Z0-9_-]+\/(?:series\/[0-9]+\/)?)?video\/[A-Za-z0-9]+/i],
    matchUrl: (url) => /\/video\/[A-Za-z0-9]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'sbsondemand',
    name: 'SBS On Demand',
    accessType: 'FREE',
    region: 'ANZ',
    domains: ['sbs.com.au'],
    strictSubdomains: ['www.sbs.com.au'],
    optionalHostPatterns: ['https://www.sbs.com.au/*'],
    whitelistPatterns: [/^https:\/\/www\.sbs\.com\.au\/ondemand\/(?:watch|tv-series\/.+\/watch|movie\/.+\/watch)\/[0-9]+/i],
    matchUrl: (url) => /^\/ondemand\/.*watch\/[0-9]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'tvnz',
    name: 'TVNZ+',
    accessType: 'FREE',
    region: 'ANZ',
    domains: ['tvnz.co.nz'],
    optionalHostPatterns: ['https://www.tvnz.co.nz/*', 'https://tvnz.co.nz/*'],
    whitelistPatterns: [
      /^https:\/\/(www\.)?tvnz\.co\.nz\/(?:shows\/[a-zA-Z0-9_-]+\/episodes\/[a-zA-Z0-9_-]+|movies\/[a-zA-Z0-9_-]+)/i
    ],
    matchUrl: (url) => /^\/(?:shows\/[a-zA-Z0-9_-]+\/episodes\/[a-zA-Z0-9_-]+|movies\/[a-zA-Z0-9_-]+)/i.test(url.pathname)
  }),

  // --- 🇪🇺🇬🇧 歐洲 (8 站) ---
  defineOptionalPlatform({
    id: 'bbciplayer',
    name: 'BBC iPlayer',
    accessType: 'FREE',
    region: 'EUROPE',
    domains: ['bbc.co.uk'],
    strictSubdomains: ['www.bbc.co.uk'],
    optionalHostPatterns: ['https://www.bbc.co.uk/*'],
    whitelistPatterns: [/^https:\/\/www\.bbc\.co\.uk\/iplayer\/(?:episode\/[a-zA-Z0-9]+|live\/[a-zA-Z0-9_-]+)/i],
    matchUrl: (url) => /^\/iplayer\/(?:episode\/[a-zA-Z0-9]+|live\/[a-zA-Z0-9_-]+)/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'itvx',
    name: 'ITVX',
    accessType: 'FREE',
    region: 'EUROPE',
    domains: ['itv.com'],
    optionalHostPatterns: ['https://www.itv.com/*', 'https://itv.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?itv\.com\/watch\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+/i],
    matchUrl: (url) => /^\/watch\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'channel4',
    name: 'Channel 4',
    accessType: 'FREE',
    region: 'EUROPE',
    domains: ['channel4.com'],
    optionalHostPatterns: ['https://www.channel4.com/*', 'https://channel4.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?channel4\.com\/programmes\/[a-zA-Z0-9_-]+\/on-demand\/[0-9-]+/i],
    matchUrl: (url) => /^\/programmes\/[a-zA-Z0-9_-]+\/on-demand\/[0-9-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'arte',
    name: 'ARTE',
    accessType: 'FREE',
    region: 'EUROPE',
    domains: ['arte.tv'],
    optionalHostPatterns: ['https://www.arte.tv/*', 'https://arte.tv/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?arte\.tv\/[a-z]{2}\/videos\/[0-9A-Za-z-]+/i],
    matchUrl: (url) => /^\/[a-z]{2}\/videos\/[0-9A-Za-z-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'canalplus',
    name: 'Canal+',
    accessType: 'PAID',
    region: 'EUROPE',
    domains: ['canalplus.com'],
    optionalHostPatterns: ['https://www.canalplus.com/*', 'https://canalplus.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?canalplus\.com\/(?:.+\/h\/[0-9_]+|live\/[a-zA-Z0-9_-]+)/i],
    matchUrl: (url) => /\/h\/[0-9_]+|^\/live\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'joyn',
    name: 'Joyn',
    accessType: 'FREE',
    region: 'EUROPE',
    domains: ['joyn.de'],
    optionalHostPatterns: ['https://www.joyn.de/*', 'https://joyn.de/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?joyn\.de\/play\/(?:serien|filme|live-tv|sport)\/[a-zA-Z0-9_\/-]+/i],
    matchUrl: (url) => /^\/play\/(?:serien|filme|live-tv|sport)\/[a-zA-Z0-9_\/-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'rtveplay',
    name: 'RTVE Play',
    accessType: 'FREE',
    region: 'EUROPE',
    domains: ['rtve.es'],
    strictSubdomains: ['www.rtve.es'],
    optionalHostPatterns: ['https://www.rtve.es/*'],
    whitelistPatterns: [/^https:\/\/www\.rtve\.es\/play\/videos\/.+\/[0-9]+\/?/i],
    matchUrl: (url) => /^\/play\/videos\/.+\/[0-9]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'raiplay',
    name: 'RaiPlay',
    accessType: 'FREE',
    region: 'EUROPE',
    domains: ['raiplay.it'],
    strictSubdomains: ['www.raiplay.it'],
    optionalHostPatterns: ['https://www.raiplay.it/*'],
    whitelistPatterns: [/^https:\/\/www\.raiplay\.it\/(?:video\/.+\.html|dirette\/[a-zA-Z0-9_-]+)/i],
    matchUrl: (url) => /^\/video\/.+\.html|^\/dirette\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),

  // --- 🌎 中南美洲 (4 站) ---
  defineOptionalPlatform({
    id: 'globoplay',
    name: 'Globoplay',
    accessType: 'PAID',
    region: 'LATAM',
    domains: ['globoplay.globo.com'],
    strictSubdomains: ['globoplay.globo.com'],
    optionalHostPatterns: ['https://globoplay.globo.com/*'],
    whitelistPatterns: [/^https:\/\/globoplay\.globo\.com\/(?:v\/[0-9]+|agora-na-tv)/i],
    matchUrl: (url) => /^\/v\/[0-9]+|^\/agora-na-tv/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'vix',
    name: 'ViX',
    accessType: 'FREE',
    region: 'LATAM',
    domains: ['vix.com'],
    optionalHostPatterns: ['https://vix.com/*', 'https://www.vix.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?vix\.com\/(?:[a-z]{2}-[a-z]{2}\/)?(?:video|canales)\/[a-zA-Z0-9_-]+/i],
    matchUrl: (url) => /\/(?:video|canales)\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'mercadoplay',
    name: 'Mercado Play',
    accessType: 'FREE',
    region: 'LATAM',
    domains: [
      'play.mercadolibre.com',
      'play.mercadolivre.com.br',
      'play.mercadolibre.com.mx',
      'play.mercadolibre.com.ar',
      'play.mercadolibre.com.co',
      'play.mercadolibre.com.cl'
    ],
    strictSubdomains: [
      'play.mercadolibre.com',
      'play.mercadolivre.com.br',
      'play.mercadolibre.com.mx',
      'play.mercadolibre.com.ar',
      'play.mercadolibre.com.co',
      'play.mercadolibre.com.cl'
    ],
    optionalHostPatterns: [
      'https://play.mercadolibre.com/*',
      'https://play.mercadolivre.com.br/*',
      'https://play.mercadolibre.com.mx/*',
      'https://play.mercadolibre.com.ar/*',
      'https://play.mercadolibre.com.co/*',
      'https://play.mercadolibre.com.cl/*'
    ],
    whitelistPatterns: [
      /^https:\/\/play\.mercadoli(?:bre\.com(?:\.(?:mx|ar|co|cl))?|vre\.com\.br)\/(?:ver|assistir)\/[a-zA-Z0-9_-]+/i
    ],
    matchUrl: (url) => /^\/(?:ver|assistir)\/[a-zA-Z0-9_-]+/i.test(url.pathname)
  }),
  defineOptionalPlatform({
    id: 'clarovideo',
    name: 'Claro video',
    accessType: 'PAID',
    region: 'LATAM',
    domains: ['clarovideo.com'],
    optionalHostPatterns: ['https://www.clarovideo.com/*', 'https://clarovideo.com/*'],
    whitelistPatterns: [/^https:\/\/(www\.)?clarovideo\.com\/(?:[a-zA-Z]+\/)?player\/[a-zA-Z0-9_\/-]+/i],
    matchUrl: (url) => /\/player\/[a-zA-Z0-9_\/-]+/i.test(url.pathname)
  })
];

/**
 * 依據 PLATFORM_REGISTRY 單一來源自動衍生之 65 大正式平台正則白名單
 */
export const HOST_WHITELIST: RegExp[] = PLATFORM_REGISTRY.filter((p) => p.enabled).flatMap((p) => p.whitelistPatterns);

/**
 * 依據網域取得對應之平台定義（不限是否已進入播放子路徑，供 SPA 首頁導航與按需授權守衛使用）
 */
export function getPlatformByDomain(rawUrl?: string): PlatformDefinition | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const url = new URL(rawUrl.trim());
    if (url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase();
    for (const p of PLATFORM_REGISTRY) {
      if (p.domains.some((d) => host === d || host.endsWith('.' + d))) {
        if (p.strictSubdomains && !p.strictSubdomains.includes(host)) continue;
        return p;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * 取得當前播放頁網址對應之平台定義（必須同時匹配網域與播放頁路徑 matchUrl）
 */
export function getPlatformByUrl(rawUrl?: string): PlatformDefinition | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const trimmed = rawUrl.trim();
    const url = new URL(trimmed);
    if (url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase();
    for (const p of PLATFORM_REGISTRY) {
      if (p.domains.some((d) => host === d || host.endsWith('.' + d))) {
        if (p.strictSubdomains && !p.strictSubdomains.includes(host)) continue;
        if (p.matchUrl(url) && p.whitelistPatterns.some((regex) => regex.test(url.href))) {
          return p;
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * 非官方／高風險第三方影視網站清單（含盜版站台如 Anime1.me）：
 * 零 Manifest 宣告與零正式授權，僅在彩蛋解鎖後於 activeTab 手動測試時有限放行。
 */
export const HIGH_RISK_STREAMING_CATALOG: { name: string; pattern: RegExp }[] = [
  { name: 'Anime1.me', pattern: /(?:^|\.)anime1\.me/i },
  { name: 'Gimy 劇迷', pattern: /(?:^|\.)gimy\.[a-z0-9_-]+/i },
  { name: '楓林網 (8maple)', pattern: /(?:^|\.)8maple\.[a-z0-9_-]+|maplestage\./i },
  { name: '小鴨影音 / 123KUBO', pattern: /kubo|kobo/i },
  { name: 'MoMoVOD', pattern: /(?:^|\.)momovod\.[a-z0-9_-]+/i },
  { name: '伊莉影音', pattern: /eyny\.com/i },
  { name: '歐樂影院 (OleVod)', pattern: /olevod/i },
  { name: 'AGE動漫', pattern: /(?:^|\.)(agemys|agefans)\.[a-z0-9_-]+/i },
  { name: '櫻花動漫', pattern: /(?:^|\.)(yhdm|yinghuacd|yhdmp)\.[a-z0-9_-]+/i },
  { name: 'Myself 動漫', pattern: /myself-bbs\.com/i },
  { name: 'Girigiri愛動漫', pattern: /girigirilove/i },
  { name: 'Animeflix / Zoro (HiAnime)', pattern: /animeflix|zoro\.to|hianime\.to/i }
];

export function getHighRiskPlatform(rawUrl?: string): { name: string; isHighRisk: boolean } | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const url = new URL(rawUrl.trim());
    if (url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase();
    for (const item of HIGH_RISK_STREAMING_CATALOG) {
      if (item.pattern.test(host)) {
        return { name: item.name, isHighRisk: true };
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * 檢查主機名稱是否為本機、私有網路 (RFC 1918)、Link-Local 雲端中繼資料或內部保留網域 (SSRF 縱深防禦)
 */
export function isPrivateOrInternalHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }
  if (
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host)
  ) {
    return true;
  }
  return false;
}

/**
 * 檢查當前網址是否為可透過 activeTab 通用模式支援之高風險或第三方串流網頁 (嚴格 HTTPS + 過濾內部與本機網址)
 */
export function isUniversalSupportedUrl(rawUrl?: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const url = new URL(rawUrl.trim());
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    if (isPrivateOrInternalHost(host)) {
      return false;
    }
    if (host === 'anime1.me' || host.endsWith('.anime1.me')) {
      return (url.pathname.length > 1 && url.pathname !== '/') || url.searchParams.has('cat');
    }
    if (getHighRiskPlatform(rawUrl)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * 檢查當前網址是否為「已正式開放啟用支援 (Active)」之影音播放頁 (或彩蛋解鎖之通用 activeTab 網頁)
 */
export function isPlatformActive(rawUrl?: string, allowCandidates = false): boolean {
  const p = getPlatformByUrl(rawUrl);
  if (p) {
    return allowCandidates ? true : Boolean(p.enabled);
  }
  if (allowCandidates && isUniversalSupportedUrl(rawUrl)) {
    return true;
  }
  return false;
}

/**
 * 檢查當前網域是否屬於「已開放啟用 (或彩蛋解鎖)」之平台網域
 */
export function isPlatformDomainActive(rawUrl?: string, allowCandidates = false): boolean {
  const p = getPlatformByDomain(rawUrl);
  if (p) {
    return allowCandidates ? true : Boolean(p.enabled);
  }
  if (allowCandidates && isUniversalSupportedUrl(rawUrl)) {
    return true;
  }
  return false;
}

/**
 * 檢查當前網址是否在「授權名單」之有效播放頁中
 */
export function isPlatformPermitted(rawUrl?: string): boolean {
  const p = getPlatformByUrl(rawUrl);
  return Boolean(p);
}

/**
 * 檢查當前網域是否在「授權網域名單」中
 */
export function isPlatformDomainPermitted(rawUrl?: string): boolean {
  const p = getPlatformByDomain(rawUrl);
  return Boolean(p);
}

/**
 * 取得所有已正式開放支援之平台清單
 */
export function getActivePlatforms(): PlatformDefinition[] {
  return PLATFORM_REGISTRY.filter((p) => p.enabled);
}

/**
 * 取得已完成實測確認支援 (VERIFIED) 之正式開放平台清單
 */
export function getVerifiedPlatforms(): PlatformDefinition[] {
  return PLATFORM_REGISTRY.filter((p) => p.enabled && p.supportTier === 'VERIFIED');
}

/**
 * 取得實驗性支援 (BETA) 之正式開放平台清單
 */
export function getBetaPlatforms(): PlatformDefinition[] {
  return PLATFORM_REGISTRY.filter((p) => p.enabled && p.supportTier === 'BETA');
}

/**
 * 取得採 MV3 optional_host_permissions 按需授權之平台清單
 */
export function getOptionalPlatforms(): PlatformDefinition[] {
  return PLATFORM_REGISTRY.filter((p) => p.enabled && p.permissionMode === 'OPTIONAL');
}

/**
 * 依據平台 ID 取得其按需授權 Origins（無按需補充 Origin 之純 STATIC 平台回傳空陣列；如 Dailymotion 跨域子框架 geo.dailymotion.com 則回傳該補充 Origin）
 */
export function getPlatformOptionalOrigins(platformId: string): string[] {
  const found = PLATFORM_REGISTRY.find((p) => p.id === platformId);
  if (!found || !Array.isArray(found.optionalHostPatterns) || found.optionalHostPatterns.length === 0) {
    return [];
  }
  return [...found.optionalHostPatterns];
}

/**
 * 核心網址安全白名單校驗器 (客戶端 / 共用單一驗證實作)
 * 基於 PLATFORM_REGISTRY 與 isPrivateOrInternalHost 單一來源衍生，杜絕重複規則漂移。
 */
export function isUrlAllowed(rawUrl: string, allowCandidates = false): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const targetUrl = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
    if (parsed.protocol !== 'https:' || isPrivateOrInternalHost(parsed.hostname)) {
      return false;
    }
  } catch {
    return false;
  }

  if (!isPlatformActive(targetUrl, allowCandidates)) {
    return false;
  }

  if (allowCandidates && (isPlatformPermitted(targetUrl) || isUniversalSupportedUrl(targetUrl))) {
    return true;
  }

  const matched = getPlatformByUrl(targetUrl);
  if (!matched || !matched.enabled) return false;

  return matched.whitelistPatterns.some((regex) => regex.test(parsed.href)) && matched.matchUrl(parsed);
}

/**
 * 伺服器端重導向與建房白名單驗證 (嚴格強制 HTTPS + SSRF 防禦 + 註冊平台放行)
 */
export function isServerUrlAllowed(rawUrl: string, allowUniversal = false): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const targetUrl = rawUrl.trim();

  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== 'https:' || isPrivateOrInternalHost(parsed.hostname)) {
      return false;
    }
  } catch {
    return false;
  }

  if (isPlatformPermitted(targetUrl)) {
    return true;
  }

  if (allowUniversal && isUniversalSupportedUrl(targetUrl)) {
    return true;
  }

  return false;
}
