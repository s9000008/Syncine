import { DeclarativeAdapterSpec, VideoPlatformAdapter } from './types';
import {
  detectVisibleAdPlaying,
  findGenericVideoElement,
  pickBestNonAdVideo,
  querySelectorAllDeep,
  querySelectorDeep
} from './videoDomUtils';
import { GLOBAL_ADAPTER_SPECS } from './globalAdapters';
import {
  anime1Adapter,
  bahamutAdapter,
  disneyAdapter,
  ensureAnime1SourceReady,
  findAnime1Video,
  findNetflixVideo,
  findNiconicoVideo,
  findPrimeVideo,
  isPrimeTrailerVideo,
  netflixAdapter,
  niconicoAdapter,
  primeAdapter,
  youtubeAdapter
} from './richAdapters';

function createSelectorAdapter(spec: DeclarativeAdapterSpec): VideoPlatformAdapter {
  return {
    id: spec.id,
    hostnames: spec.hostnames,
    findVideo: () => {
      const nodes = spec.useDeepShadowDom
        ? (querySelectorAllDeep(spec.videoSelector) as HTMLVideoElement[])
        : (Array.from(document.querySelectorAll(spec.videoSelector)) as HTMLVideoElement[]);
      return pickBestNonAdVideo(nodes) || findGenericVideoElement();
    },
    ...(spec.adContainerSelector || spec.adIndicatorSelector
      ? {
          isAdPlaying: () =>
            detectVisibleAdPlaying(spec.adContainerSelector, spec.adIndicatorSelector, spec.videoSelector)
        }
      : {}),
    isPlaylistSupported: (loc) => {
      if (spec.playlistPathOrSearchCheck?.(loc)) return true;
      return Boolean(
        spec.useDeepShadowDom
          ? querySelectorDeep(spec.playlistDomSelector)
          : document.querySelector(spec.playlistDomSelector)
      );
    },
    playlistClickSelector: spec.playlistClickSelector,
    playlistIgnoreSelector: spec.playlistIgnoreSelector,
    playlistClickLabel: spec.playlistClickLabel
  };
}

export const PLATFORM_ADAPTERS: VideoPlatformAdapter[] = [
  youtubeAdapter,
  netflixAdapter,
  niconicoAdapter,
  anime1Adapter,
  bahamutAdapter,
  disneyAdapter,
  primeAdapter,
  createSelectorAdapter({
    id: 'bilibili',
    hostnames: ['bilibili.com'],
    videoSelector: '.bpx-player-video-wrap video, .bilibili-player-video video',
    playlistPathOrSearchCheck: (loc) => {
      const p = loc.pathname.toLowerCase();
      const params = new URLSearchParams(loc.search);
      return p.includes('/bangumi/play/') || p.includes('/list/') || params.has('p') || params.has('P');
    },
    playlistDomSelector:
      '#multi_page, .multi-page-v1, .cur-list, .ep-list-wrapper, .section-ep-wrapper, .video-pod, .video-pod__list, .base-video-sections-v1, .video-sections-content-list, .bpx-player-ctrl-eplist, [class*="EpisodeVirtualList_"], .bpx-player-ctrl-btn-next, .squirtle-video-next',
    playlistClickSelector:
      '.bpx-player-ctrl-next, .bpx-player-ctrl-prev, .bpx-player-ctrl-eplist li, .bpx-player-ctrl-eplist-multi-menu-item, .bpx-player-ctrl-eplist-flat-item, .bpx-player-ctrl-btn-next, .bpx-player-ctrl-btn-prev, .squirtle-video-next, .squirtle-video-prev, .ep-item, a[href*="/bangumi/play/ep"], .section-ep-wrapper li, #multi_page .cur-list li, .multi-page-v1 .cur-list li, .part-item, .video-pod__item, .pod-item, .video-sections-item, .action-list-item, .multip-list-item, .multip-list-item-inner, .singlep-list-item-inner',
    playlistIgnoreSelector:
      '.rec-list .video-page-card-small, .next-play .video-page-card-small',
    playlistClickLabel: 'Bilibili Episode/Part Click'
  }),
  createSelectorAdapter({
    id: 'vimeo',
    hostnames: ['vimeo.com'],
    videoSelector: '.vp-video-wrapper video, .vp-video video, .player-container video',
    playlistPathOrSearchCheck: (loc) => {
      const p = loc.pathname.toLowerCase();
      return p.includes('/showcase/') || p.includes('/channels/') || p.includes('/groups/');
    },
    playlistDomSelector: '.playlist-container, .showcase-item, .vp-teleport-tray, [aria-label*="Next video"]',
    playlistClickSelector: '[aria-label*="Next video"], .vp-teleport-tray a, .showcase-item a, .vp-video-tray a',
    playlistClickLabel: 'Vimeo Next/Playlist Click'
  }),
  createSelectorAdapter({
    id: 'twitch',
    hostnames: ['twitch.tv'],
    videoSelector: 'div[data-a-target="video-player"] video, .video-player__container video',
    adIndicatorSelector:
      '[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"], [data-test-selector="ad-banner-default-text"]',
    playlistPathOrSearchCheck: (loc) => loc.search.includes('collection='),
    playlistDomSelector: '[data-a-target="player-next-video-button"], [data-a-target="collection-item"]',
    playlistClickSelector: '[data-a-target="player-next-video-button"], [data-a-target="collection-item"]',
    playlistClickLabel: 'Twitch Next/Collection Click'
  }),
  createSelectorAdapter({
    id: 'myvideo',
    hostnames: ['myvideo.net.tw'],
    videoSelector: '#video_player_html5_api, #playerContainer video, video.vjs-tech',
    playlistPathOrSearchCheck: (loc) => loc.pathname.toLowerCase().includes('/details/3/'),
    playlistDomSelector: '.episode-item, .episode_list, .drama-episode, .season-list, [data-testid="next-episode"]',
    playlistClickSelector: '.episode-item, .drama-episode, .season-list a, .episode_list a, [data-testid="next-episode"]',
    playlistClickLabel: 'MyVideo Episode Click'
  }),
  createSelectorAdapter({
    id: 'linetv',
    hostnames: ['linetv.tw'],
    videoSelector: '#line-player video, .player-container video, video.vjs-tech',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '.vjs-ad-playing, [class*="adCountdown" i], [class*="ad-skip" i], [class*="ad-overlay" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.toLowerCase().includes('/eps/'),
    playlistDomSelector: '.eps-item, .ep-btn, [data-testid="next-episode"], .episode_li, .eps_item',
    playlistClickSelector: '.eps-item, .ep-btn, [data-testid="next-episode"], .episode_li, .eps_item',
    playlistClickLabel: 'LINE TV Episode/Next Click'
  }),
  createSelectorAdapter({
    id: 'crunchyroll',
    hostnames: ['crunchyroll.com'],
    videoSelector: 'video#player0, #player0 video, .video-player video, #vilos video',
    adContainerSelector: '.vilos-ad-overlay, [class*="ad-container" i]',
    adIndicatorSelector: '.vilos-ad-overlay, [data-testid="ad-countdown"], [class*="ad-badge" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.toLowerCase().includes('/watch/'),
    playlistDomSelector:
      '[data-t="next-episode-btn"], [data-testid*="next_episode" i], [data-testid*="next-episode" i], [aria-label*="Next Episode" i], [aria-label*="下一集"], .playable-card, [data-t="episode-card"], .next-episode-btn',
    playlistClickSelector:
      '[data-t="next-episode-btn"], [data-testid*="next_episode" i], [data-testid*="next-episode" i], [aria-label*="Next Episode" i], [aria-label*="下一集"], .playable-card, [data-t="episode-card"], .next-episode-btn',
    playlistClickLabel: 'Crunchyroll Next/Episode Click'
  }),
  createSelectorAdapter({
    id: 'friday',
    hostnames: ['friday.tw'],
    videoSelector: '.player-container video, #player video, video.vjs-tech',
    playlistPathOrSearchCheck: (loc) => loc.search.includes('episode='),
    playlistDomSelector: '.episode-item, .drama-item, .item-episode, [data-episode]',
    playlistClickSelector: '.episode-item, .drama-item, .item-episode, [data-episode]',
    playlistClickLabel: 'friDay Episode Click'
  }),
  createSelectorAdapter({
    id: 'max',
    hostnames: ['max.com', 'hbomax.com'],
    videoSelector: '[data-testid="playerContainer"] video, [class*="VideoElement"] video',
    playlistPathOrSearchCheck: (loc) => {
      const p = loc.pathname.toLowerCase();
      return p.includes('/video/watch/') || p.includes('/player/');
    },
    playlistDomSelector:
      '[data-testid*="next-episode"], [data-testid*="up-next"], [aria-label*="Next Episode" i], [aria-label*="下一集"]',
    playlistClickSelector:
      '[data-testid*="next-episode"], [data-testid*="up-next"], [aria-label*="Next Episode" i], [aria-label*="下一集"]',
    playlistClickLabel: 'Max Next Episode Click'
  }),
  createSelectorAdapter({
    id: 'iqiyi',
    hostnames: ['iq.com', 'iqiyi.com'],
    videoSelector: '#iqpvid video, video[id*="iqp"], .iqp-player video, iq-player video',
    adContainerSelector: '.iqp-ad-box, [data-player-hook="ad"]',
    adIndicatorSelector: '.iqp-ad-box, .ad-skip-btn, .skippable-after, [data-player-hook="ad"], [class*="ad-countdown" i]',
    playlistDomSelector: '.album-item, .episode-item, .iqp-btn-next, [data-player-hook="next-btn"]',
    playlistClickSelector: '.album-item, .episode-item, .iqp-btn-next, [data-player-hook="next-btn"]',
    playlistClickLabel: 'iQIYI Episode/Next Click'
  }),
  createSelectorAdapter({
    id: 'appletv',
    hostnames: ['tv.apple.com'],
    videoSelector: 'amp-video-player video, apple-tv-plus-player video',
    useDeepShadowDom: true,
    playlistPathOrSearchCheck: (loc) => {
      const p = loc.pathname.toLowerCase();
      return p.includes('/episode/') || new URLSearchParams(loc.search).has('episodeId');
    },
    playlistDomSelector:
      '[data-testid*="next-episode"], .upstream-next-item, [aria-label*="Next Episode" i], [aria-label*="下一集"]',
    playlistClickSelector:
      '[data-testid*="next-episode"], .upstream-next-item, [aria-label*="Next Episode" i], [aria-label*="下一集"]',
    playlistClickLabel: 'Apple TV+ Next Episode Click'
  }),
  createSelectorAdapter({
    id: 'catchplay',
    hostnames: ['catchplay.com'],
    videoSelector: '.video-js video, video.vjs-tech, #player video, .player-container video',
    playlistPathOrSearchCheck: (loc) => {
      const params = new URLSearchParams(loc.search);
      return params.has('ep') || params.has('episode');
    },
    playlistDomSelector:
      '.episode-item, .next-episode, [class*="episode" i], [aria-label*="Next" i], [aria-label*="下一集"]',
    playlistClickSelector:
      '.episode-item, .next-episode, [class*="episode" i], [aria-label*="Next" i], [aria-label*="下一集"]',
    playlistClickLabel: 'CATCHPLAY+ Episode/Next Click'
  }),
  ...GLOBAL_ADAPTER_SPECS.map(createSelectorAdapter)
];

/**
 * 依據 hostname 解析對應之平台適配器（未命中特定網域則回傳 null 並降級使用通用方案）
 */
export function resolvePlatformAdapter(hostname: string = window.location.hostname): VideoPlatformAdapter | null {
  const cleanHost = hostname.toLowerCase();
  return PLATFORM_ADAPTERS.find((adapter) => adapter.hostnames.some((h) => cleanHost.includes(h))) || null;
}

export {
  findGenericVideoElement,
  ensureAnime1SourceReady,
  findAnime1Video,
  findNetflixVideo,
  findNiconicoVideo,
  findPrimeVideo,
  isPrimeTrailerVideo
};
export * from './types';
export * from './videoDomUtils';
