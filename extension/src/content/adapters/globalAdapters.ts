import { DeclarativeAdapterSpec } from './types';

/**
 * 全球 9 大區域 48 個轉正／擴充平台宣告式適配器清單（6 站靜態預授權轉正 ＋ 42 站按需動態授權）
 * 統一提供：專屬 <video> 選擇器、防誤判廣告偵測選擇器、以及嚴格條件化選集／上下集連播選擇器。
 */
export const GLOBAL_ADAPTER_SPECS: readonly DeclarativeAdapterSpec[] = [
  // =========================================================================
  // 預授權轉正 6 大平台 (STATIC)
  // =========================================================================
  {
    id: 'litv',
    hostnames: ['litv.tv'],
    videoSelector: '.video-js video, video.vjs-tech, #player video, .player-container video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '.vjs-ad-playing, [class*="ad-countdown" i], [class*="adSkip" i]',
    playlistPathOrSearchCheck: (loc) => loc.search.includes('content_id='),
    playlistDomSelector: '.episode-list, .ep-list, [class*="episode" i], [class*="next-ep" i]',
    playlistClickSelector: '.episode-list a, .ep-list a, [class*="episode" i] a, [class*="next-ep" i]',
    playlistClickLabel: 'LiTV Episode/Next Click'
  },
  {
    id: 'wetv',
    hostnames: ['wetv.vip'],
    videoSelector: '.txp_video_container video, txpdiv video, #player video, video',
    adContainerSelector: '.txp_ad_video, [class*="txp_ad"]',
    adIndicatorSelector: '.txp_ad_skip, .txp_ad_countdown, [class*="ad-countdown" i]',
    playlistPathOrSearchCheck: (loc) => /\/play\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+/i.test(loc.pathname),
    playlistDomSelector: '.play-relevant__list, .episode-list, [class*="episode-item" i], .txp_btn_next',
    playlistClickSelector: '.play-relevant__list a, .episode-list a, [class*="episode-item" i], .txp_btn_next',
    playlistClickLabel: 'WeTV Episode/Next Click'
  },
  {
    id: 'bilibili_tv',
    hostnames: ['bilibili.tv'],
    videoSelector: '.bstar-video-player video, .player-wrap video, .bpx-player-video-wrap video, video',
    adContainerSelector: '.bstar-ad video, [class*="ad-container" i]',
    adIndicatorSelector: '.bstar-ad-skip, [class*="ad-banner" i]',
    playlistPathOrSearchCheck: (loc) => /\/play\/[0-9]+/i.test(loc.pathname),
    playlistDomSelector: '.ep-list, .ep-item, [class*="episode" i], [class*="next-btn" i]',
    playlistClickSelector: '.ep-list a, .ep-item, [class*="episode" i] a, [class*="next-btn" i]',
    playlistClickLabel: 'Bilibili.tv Episode/Next Click'
  },
  {
    id: 'dailymotion',
    hostnames: ['dailymotion.com'],
    videoSelector: '#dmp_Video, .dmp_VideoView video, .player video, video',
    adContainerSelector: '.dmp_AdvertisingModule video, [class*="ad-container" i]',
    adIndicatorSelector: '.dmp_AdvertisingModule .dmp_AdCountdown, .dmp_SkipAdButton, [class*="ad_countdown" i]',
    playlistPathOrSearchCheck: (loc) => loc.search.includes('playlist='),
    playlistDomSelector: '.playlist-container, [data-testid="next-video"], [aria-label*="Next" i]',
    playlistClickSelector: '.playlist-container a, [data-testid="next-video"], [aria-label*="Next" i]',
    playlistClickLabel: 'Dailymotion Next/Playlist Click'
  },
  {
    id: 'peacock',
    hostnames: ['peacocktv.com'],
    videoSelector: '.playback-container video, [data-testid="video-player"] video, video',
    adContainerSelector: '[data-testid*="ad-container" i], [class*="ad-overlay" i]',
    adIndicatorSelector: '[data-testid="ad-countdown"], [class*="ad-countdown" i], [class*="ad-badge" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/watch/playback/'),
    playlistDomSelector: '[data-testid*="next-episode" i], [data-testid*="up-next" i], [aria-label*="Next Episode" i]',
    playlistClickSelector: '[data-testid*="next-episode" i], [data-testid*="up-next" i], [aria-label*="Next Episode" i]',
    playlistClickLabel: 'Peacock Next Episode Click'
  },
  {
    id: 'paramount',
    hostnames: ['paramountplus.com'],
    videoSelector: '.video-container video, [data-testid="video-player"] video, .player-wrapper video, video',
    adContainerSelector: '.ad-container, [class*="ad-player" i]',
    adIndicatorSelector: '.ad-countdown, [class*="ad-badge" i], [class*="ad-remaining" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/shows/'),
    playlistDomSelector: '[data-testid*="next-episode" i], .up-next, .episode-card, [aria-label*="Next Episode" i]',
    playlistClickSelector: '[data-testid*="next-episode" i], .up-next a, .episode-card a, [aria-label*="Next Episode" i]',
    playlistClickLabel: 'Paramount+ Next/Episode Click'
  },

  // =========================================================================
  // 🌍 全球跨區 (5 站)
  // =========================================================================
  {
    id: 'kick',
    hostnames: ['kick.com'],
    videoSelector: '#video-player, video.vjs-tech, [data-testid="video-player"] video, video',
    playlistDomSelector: '[data-testid="next-video"], [aria-label*="Next" i]',
    playlistClickSelector: '[data-testid="next-video"], [aria-label*="Next" i]',
    playlistClickLabel: 'Kick Next Video Click'
  },
  {
    id: 'tubi',
    hostnames: ['tubitv.com'],
    videoSelector: '#videoPlayerComponent, [data-id="video-player"] video, video',
    adContainerSelector: '[class*="AdOverlay" i], [class*="ad-container" i]',
    adIndicatorSelector: '[data-id="adMessage"], [class*="AdMessage" i], [class*="ad-countdown" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/tv-shows/'),
    playlistDomSelector: '[data-id="nextEpisode"], [class*="EpisodeItem" i], [aria-label*="Next Episode" i]',
    playlistClickSelector: '[data-id="nextEpisode"], [class*="EpisodeItem" i] a, [aria-label*="Next Episode" i]',
    playlistClickLabel: 'Tubi Next/Episode Click'
  },
  {
    id: 'plutotv',
    hostnames: ['pluto.tv'],
    videoSelector: '[class*="video-player" i] video, .video-wrapper video, video',
    adContainerSelector: '[class*="ad-container" i], .ima-ad-container',
    adIndicatorSelector: '[class*="ad-countdown" i], [class*="adCounter" i], [data-testid*="ad-badge" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/on-demand/series/'),
    playlistDomSelector: '[class*="episode" i], [aria-label*="Next Episode" i]',
    playlistClickSelector: '[class*="episode" i] a, [aria-label*="Next Episode" i]',
    playlistClickLabel: 'Pluto TV Episode/Next Click'
  },
  {
    id: 'viki',
    hostnames: ['viki.com'],
    videoSelector: '.vjs-tech, #vmplayer_html5_api, .vmp-player video, video',
    adContainerSelector: '.ima-ad-container, .vjs-ad-container',
    adIndicatorSelector: '.vjs-ad-playing, .vmp-ad-overlay, [class*="ad-countdown" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/videos/'),
    playlistDomSelector: '[data-testid*="next-episode" i], .vmp-next-episode, [class*="episode-list" i] a',
    playlistClickSelector: '[data-testid*="next-episode" i], .vmp-next-episode, [class*="episode-list" i] a',
    playlistClickLabel: 'Rakuten Viki Next/Episode Click'
  },
  {
    id: 'mubi',
    hostnames: ['mubi.com'],
    videoSelector: '.mubi-player video, [data-testid="player"] video, video',
    playlistDomSelector: '[data-testid="next-episode"], [aria-label*="Next" i]',
    playlistClickSelector: '[data-testid="next-episode"], [aria-label*="Next" i]',
    playlistClickLabel: 'MUBI Next Click'
  },

  // =========================================================================
  // 🇨🇳 大中華補齊 (3 站)
  // =========================================================================
  {
    id: 'youku',
    hostnames: ['youku.com'],
    videoSelector: '#ykPlayer video, .youku-film-player video, .h5-ext-layer video, video',
    adContainerSelector: '.h5-ext-layer [class*="ad" i], .spv_ad, [class*="ad-container" i]',
    adIndicatorSelector: '.spv_ad, .ad-skip, [class*="ad-countdown" i], [class*="ad_countdown" i], .h5-ext-layer [class*="skip" i]',
    playlistPathOrSearchCheck: (loc) => /\/v_show\/id_/i.test(loc.pathname),
    playlistDomSelector: '.anthology-content, .pic-text-item, .kui-next-icon-0, [class*="anthology" i] a',
    playlistClickSelector: '.anthology-content a, .pic-text-item, .kui-next-icon-0, [class*="anthology" i] a',
    playlistClickLabel: 'Youku Episode/Next Click'
  },
  {
    id: 'qqvideo',
    hostnames: ['v.qq.com'],
    videoSelector: '.txp_video_container video, #player video, video',
    adContainerSelector: '.txp_ad_video, .txp_ad_container',
    adIndicatorSelector: '.txp_ad_skip, .txp_ad_countdown, .txp_ad_link',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/x/cover/'),
    playlistDomSelector: '.episode-list-rect, .episode-item, .txp_btn_next, [class*="episode-list" i]',
    playlistClickSelector: '.episode-list-rect a, .episode-item, .txp_btn_next, [class*="episode-list" i] a',
    playlistClickLabel: 'Tencent Video Episode/Next Click'
  },
  {
    id: 'mgtv',
    hostnames: ['mgtv.com'],
    videoSelector: '#mgtv-player-wrap video, .mango-layer video, video',
    adContainerSelector: '.mango-ad-container, [class*="ad-video" i]',
    adIndicatorSelector: '.ad-skip, [class*="ad-countdown" i], [class*="skip-ad" i]',
    playlistPathOrSearchCheck: (loc) => /^\/b\/[0-9]+\/[0-9]+\.html/i.test(loc.pathname),
    playlistDomSelector: '.episode-items, .play-list-item, .u-control-next, [class*="episode" i] a',
    playlistClickSelector: '.episode-items a, .play-list-item, .u-control-next, [class*="episode" i] a',
    playlistClickLabel: 'MangoTV Episode/Next Click'
  },

  // =========================================================================
  // 🇯🇵 日本 (4 站)
  // =========================================================================
  {
    id: 'abema',
    hostnames: ['abema.tv'],
    videoSelector: '.com-a-Video__video-element, [class*="VideoPlayer"] video, video',
    adContainerSelector: '.com-playback-AdOverlay, [class*="AdOverlay"], [class*="Commercial"]',
    adIndicatorSelector: '.com-playback-AdOverlay, [class*="AdIndicator"], [class*="ad-countdown" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/video/episode/'),
    playlistDomSelector: '[class*="EpisodeList"], [class*="NextEpisode"], [aria-label*="次のエピソード"]',
    playlistClickSelector: '[class*="EpisodeList"] a, [class*="NextEpisode"], [aria-label*="次のエピソード"]',
    playlistClickLabel: 'ABEMA Episode/Next Click'
  },
  {
    id: 'tver',
    hostnames: ['tver.jp'],
    videoSelector: '.video-js video, video.vjs-tech, [class*="player" i] video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '.vjs-ad-playing, [class*="AdCountdown" i], [class*="ad-overlay" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/episodes/'),
    playlistDomSelector: '[class*="EpisodeList" i], [class*="episode-item" i], [aria-label*="次のエピソード"]',
    playlistClickSelector: '[class*="EpisodeList" i] a, [class*="episode-item" i] a, [aria-label*="次のエピソード"]',
    playlistClickLabel: 'TVer Episode/Next Click'
  },
  {
    id: 'unext',
    hostnames: ['video.unext.jp'],
    videoSelector: '[class*="Player"] video, #player video, video',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/play/'),
    playlistDomSelector: '[data-testid*="next-episode" i], [class*="NextEpisode" i], [class*="EpisodeList" i] a',
    playlistClickSelector: '[data-testid*="next-episode" i], [class*="NextEpisode" i], [class*="EpisodeList" i] a',
    playlistClickLabel: 'U-NEXT Episode/Next Click'
  },
  {
    id: 'danime',
    hostnames: ['animestore.docomo.ne.jp'],
    videoSelector: '#video, .playerArea video, video',
    playlistPathOrSearchCheck: (loc) => loc.search.includes('partId='),
    playlistDomSelector: '.nextBtn, .prevBtn, .episodeList, [class*="next" i]',
    playlistClickSelector: '.nextBtn, .prevBtn, .episodeList a',
    playlistClickLabel: 'd Anime Store Episode/Next Click'
  },

  // =========================================================================
  // 🇰🇷 韓國 (5 站)
  // =========================================================================
  {
    id: 'chzzk',
    hostnames: ['chzzk.naver.com'],
    videoSelector: '.webplayer-internal-video, #live_player_layout video, [class*="player_video"] video, video',
    adContainerSelector: '[class*="ad_container" i], [class*="video_ad" i]',
    adIndicatorSelector: '[class*="ad_skip" i], [class*="ad_countdown" i], [class*="ad_badge" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/video/'),
    playlistDomSelector: '[class*="next_video" i], [aria-label*="다음 동영상"], [aria-label*="Next" i]',
    playlistClickSelector: '[class*="next_video" i], [aria-label*="다음 동영상"], [aria-label*="Next" i]',
    playlistClickLabel: 'CHZZK Next Video Click'
  },
  {
    id: 'soop',
    hostnames: ['sooplive.co.kr'],
    videoSelector: '#livePlayer, #afreecatv_player video, .player_area video, video',
    adContainerSelector: '#ad_area, [class*="ad_container" i]',
    adIndicatorSelector: '#ad_area .ad_skip, [class*="ad_countdown" i], [class*="ad_skip" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/player/'),
    playlistDomSelector: '.btn_next, [class*="playlist" i] a, [aria-label*="다음"]',
    playlistClickSelector: '.btn_next, [class*="playlist" i] a, [aria-label*="다음"]',
    playlistClickLabel: 'SOOP Next/Playlist Click'
  },
  {
    id: 'tving',
    hostnames: ['tving.com'],
    videoSelector: '.player-container video, #player video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '[class*="ad-countdown" i], [class*="ad-skip" i], [class*="ad_badge" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/player/'),
    playlistDomSelector: '[class*="next-episode" i], [class*="episode-list" i] a, [aria-label*="다음 화"]',
    playlistClickSelector: '[class*="next-episode" i], [class*="episode-list" i] a, [aria-label*="다음 화"]',
    playlistClickLabel: 'TVING Episode/Next Click'
  },
  {
    id: 'wavve',
    hostnames: ['wavve.com'],
    videoSelector: '.wavve-player video, #player video, video',
    playlistPathOrSearchCheck: (loc) => loc.search.includes('contentid='),
    playlistDomSelector: '.btn-next-episode, .episode-list a, [aria-label*="다음 회"]',
    playlistClickSelector: '.btn-next-episode, .episode-list a, [aria-label*="다음 회"]',
    playlistClickLabel: 'Wavve Episode/Next Click'
  },
  {
    id: 'coupangplay',
    hostnames: ['coupangplay.com'],
    videoSelector: '.video-js video, video.vjs-tech, [data-testid="video-player"] video, video',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/play/'),
    playlistDomSelector: '[data-testid*="next-episode" i], [class*="nextEpisode" i], [aria-label*="다음 화"]',
    playlistClickSelector: '[data-testid*="next-episode" i], [class*="nextEpisode" i], [aria-label*="다음 화"]',
    playlistClickLabel: 'Coupang Play Episode/Next Click'
  },

  // =========================================================================
  // 🌴 東南亞 (5 站)
  // =========================================================================
  {
    id: 'viu',
    hostnames: ['viu.com'],
    videoSelector: '.vjs-tech, #viu-player video, .player-wrapper video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '.vjs-ad-playing, [class*="ad-countdown" i], [class*="ad-skip" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/vod/'),
    playlistDomSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Next" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Next" i]',
    playlistClickLabel: 'Viu Episode/Next Click'
  },
  {
    id: 'vidio',
    hostnames: ['vidio.com'],
    videoSelector: '.vjs-tech, #vod-player video, .video-js video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '.vjs-ad-playing, [class*="ad-countdown" i], [class*="ad-skip" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/watch/'),
    playlistDomSelector: '.episode-list a, [class*="next-episode" i], [data-testid*="next-episode" i]',
    playlistClickSelector: '.episode-list a, [class*="next-episode" i], [data-testid*="next-episode" i]',
    playlistClickLabel: 'Vidio Episode/Next Click'
  },
  {
    id: 'mewatch',
    hostnames: ['mewatch.sg'],
    videoSelector: '.player-container video, video.vjs-tech, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '.vjs-ad-playing, [class*="ad-countdown" i], [class*="ad-badge" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/watch/'),
    playlistDomSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Next Episode" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Next Episode" i]',
    playlistClickLabel: 'meWATCH Episode/Next Click'
  },
  {
    id: 'trueid',
    hostnames: ['trueid.net', 'ttid.co'],
    videoSelector: '.video-js video, video.vjs-tech, [class*="player" i] video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '.vjs-ad-playing, [class*="ad-countdown" i], [class*="ad-skip" i]',
    playlistPathOrSearchCheck: (loc) => /\/(?:watch|series)\//i.test(loc.pathname),
    playlistDomSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Next" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Next" i]',
    playlistClickLabel: 'TrueID Episode/Next Click'
  },
  {
    id: 'iwanttfc',
    hostnames: ['iwanttfc.com'],
    videoSelector: '.video-js video, video.vjs-tech, [class*="player" i] video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '.vjs-ad-playing, [class*="ad-countdown" i]',
    playlistPathOrSearchCheck: (loc) => /\/(?:watch|video)\//i.test(loc.pathname),
    playlistDomSelector: '[class*="episode" i] a, [class*="next-episode" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="next-episode" i]',
    playlistClickLabel: 'iWantTFC Episode/Next Click'
  },

  // =========================================================================
  // 🇮🇳 印度／南亞 (3 站)
  // =========================================================================
  {
    id: 'jiohotstar',
    hostnames: ['hotstar.com', 'jiohotstar.com'],
    videoSelector: '#player-container video, [data-testid="video-player"] video, video',
    adContainerSelector: '[data-testid*="ad-container" i], [class*="ad-container" i]',
    adIndicatorSelector: '[data-testid*="ad-badge" i], [class*="ad-countdown" i], [class*="ad-tag" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/shows/'),
    playlistDomSelector: '[data-testid*="next-episode" i], [data-testid*="episode-card" i], [aria-label*="Next Episode" i]',
    playlistClickSelector: '[data-testid*="next-episode" i], [data-testid*="episode-card" i], [aria-label*="Next Episode" i]',
    playlistClickLabel: 'JioHotstar Episode/Next Click'
  },
  {
    id: 'sonyliv',
    hostnames: ['sonyliv.com'],
    videoSelector: '.player-container video, #video-player video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '[class*="ad-countdown" i], [class*="ad-badge" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/shows/'),
    playlistDomSelector: '[class*="episode" i] a, [class*="next-episode" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="next-episode" i]',
    playlistClickLabel: 'SonyLIV Episode/Next Click'
  },
  {
    id: 'zee5',
    hostnames: ['zee5.com'],
    videoSelector: '.player-container video, #videoPlayer video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '[class*="ad-countdown" i], [class*="ad-label" i]',
    playlistPathOrSearchCheck: (loc) => /\/(?:tv-shows|web-series)\//i.test(loc.pathname),
    playlistDomSelector: '[class*="episode" i] a, [class*="nextEpisode" i], [aria-label*="Next Episode" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="nextEpisode" i], [aria-label*="Next Episode" i]',
    playlistClickLabel: 'ZEE5 Episode/Next Click'
  },

  // =========================================================================
  // 🇦🇺🇳🇿 澳洲與紐西蘭 (5 站)
  // =========================================================================
  {
    id: 'stan',
    hostnames: ['stan.com.au'],
    videoSelector: '.player__video, [data-testid="video-player"] video, video',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/programs/'),
    playlistDomSelector: '[data-testid*="next-episode" i], .up-next, [aria-label*="Next Episode" i]',
    playlistClickSelector: '[data-testid*="next-episode" i], .up-next, [aria-label*="Next Episode" i]',
    playlistClickLabel: 'Stan Next Episode Click'
  },
  {
    id: 'binge',
    hostnames: ['binge.com.au'],
    videoSelector: '[data-testid="video-player"] video, .player-container video, video',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/shows/'),
    playlistDomSelector: '[data-testid*="next-episode" i], [data-testid*="episode-card" i], [aria-label*="Next Episode" i]',
    playlistClickSelector: '[data-testid*="next-episode" i], [data-testid*="episode-card" i], [aria-label*="Next Episode" i]',
    playlistClickLabel: 'BINGE Episode/Next Click'
  },
  {
    id: 'abciview',
    hostnames: ['iview.abc.net.au'],
    videoSelector: '.jw-video, [data-testid="video-player"] video, video',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/show/'),
    playlistDomSelector: '[data-testid*="episode" i] a, [class*="NextEpisode" i], [aria-label*="Next Episode" i]',
    playlistClickSelector: '[data-testid*="episode" i] a, [class*="NextEpisode" i], [aria-label*="Next Episode" i]',
    playlistClickLabel: 'ABC iview Episode/Next Click'
  },
  {
    id: 'sbsondemand',
    hostnames: ['sbs.com.au'],
    videoSelector: '.video-js video, video.vjs-tech, [class*="player" i] video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '.vjs-ad-playing, [class*="ad-countdown" i], [class*="ad-badge" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/tv-series/'),
    playlistDomSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Next Episode" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Next Episode" i]',
    playlistClickLabel: 'SBS On Demand Episode/Next Click'
  },
  {
    id: 'tvnz',
    hostnames: ['tvnz.co.nz'],
    videoSelector: '.video-js video, video.vjs-tech, [class*="player" i] video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '.vjs-ad-playing, [class*="ad-countdown" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/episodes/'),
    playlistDomSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Next Episode" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Next Episode" i]',
    playlistClickLabel: 'TVNZ+ Episode/Next Click'
  },

  // =========================================================================
  // 🇪🇺🇬🇧 歐洲 (8 站)
  // =========================================================================
  {
    id: 'bbciplayer',
    hostnames: ['bbc.co.uk'],
    videoSelector: '#smphtml5iframe video, smp-toucan-player video, .p_videoPlayer video, video',
    useDeepShadowDom: true,
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/iplayer/episode/'),
    playlistDomSelector: '.play-cta, [data-bbc-content-label*="next" i], .episode-item a',
    playlistClickSelector: '.play-cta, [data-bbc-content-label*="next" i], .episode-item a',
    playlistClickLabel: 'BBC iPlayer Episode/Next Click'
  },
  {
    id: 'itvx',
    hostnames: ['itv.com'],
    videoSelector: '[data-testid="video-player"] video, .player-container video, video',
    adContainerSelector: '[data-testid*="ad-container" i], [class*="ad-container" i]',
    adIndicatorSelector: '[data-testid*="ad-countdown" i], [class*="ad-countdown" i], [class*="ad-badge" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/watch/'),
    playlistDomSelector: '[data-testid*="next-episode" i], [class*="episode" i] a, [aria-label*="Next Episode" i]',
    playlistClickSelector: '[data-testid*="next-episode" i], [class*="episode" i] a, [aria-label*="Next Episode" i]',
    playlistClickLabel: 'ITVX Episode/Next Click'
  },
  {
    id: 'channel4',
    hostnames: ['channel4.com'],
    videoSelector: '.all4-player video, #video-player video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '[class*="ad-countdown" i], [class*="ad-label" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/on-demand/'),
    playlistDomSelector: '[class*="episode" i] a, [class*="up-next" i], [aria-label*="Next Episode" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="up-next" i], [aria-label*="Next Episode" i]',
    playlistClickLabel: 'Channel 4 Episode/Next Click'
  },
  {
    id: 'arte',
    hostnames: ['arte.tv'],
    videoSelector: '.avp-player video, [data-testid="video-player"] video, video',
    playlistDomSelector: '[data-testid*="next" i], [class*="playlist" i] a, [aria-label*="Next" i]',
    playlistClickSelector: '[data-testid*="next" i], [class*="playlist" i] a, [aria-label*="Next" i]',
    playlistClickLabel: 'ARTE Next/Playlist Click'
  },
  {
    id: 'canalplus',
    hostnames: ['canalplus.com'],
    videoSelector: '.cplus-player video, [class*="player" i] video, video',
    playlistDomSelector: '[class*="next-episode" i], [class*="episode" i] a, [aria-label*="Épisode suivant" i]',
    playlistClickSelector: '[class*="next-episode" i], [class*="episode" i] a, [aria-label*="Épisode suivant" i]',
    playlistClickLabel: 'Canal+ Episode/Next Click'
  },
  {
    id: 'joyn',
    hostnames: ['joyn.de'],
    videoSelector: '[data-testid="video-player"] video, .player-container video, video',
    adContainerSelector: '[class*="ad-container" i], .ima-ad-container',
    adIndicatorSelector: '[data-testid*="ad-countdown" i], [class*="ad-countdown" i], [class*="ad-badge" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/play/serien/'),
    playlistDomSelector: '[data-testid*="next-episode" i], [class*="episode" i] a, [aria-label*="Nächste Folge" i]',
    playlistClickSelector: '[data-testid*="next-episode" i], [class*="episode" i] a, [aria-label*="Nächste Folge" i]',
    playlistClickLabel: 'Joyn Episode/Next Click'
  },
  {
    id: 'rtveplay',
    hostnames: ['rtve.es'],
    videoSelector: '.video-js video, video.vjs-tech, #player video, video',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/play/videos/'),
    playlistDomSelector: '[class*="episode" i] a, [class*="next" i], [aria-label*="Siguiente" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="next" i], [aria-label*="Siguiente" i]',
    playlistClickLabel: 'RTVE Play Episode/Next Click'
  },
  {
    id: 'raiplay',
    hostnames: ['raiplay.it'],
    videoSelector: 'rai-player video, .player-container video, video',
    useDeepShadowDom: true,
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '[class*="ad-countdown" i], [class*="pubblicita" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/video/'),
    playlistDomSelector: '[class*="episode" i] a, [class*="next" i], [aria-label*="Prossimo" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="next" i], [aria-label*="Prossimo" i]',
    playlistClickLabel: 'RaiPlay Episode/Next Click'
  },

  // =========================================================================
  // 🌎 中南美洲 (4 站)
  // =========================================================================
  {
    id: 'globoplay',
    hostnames: ['globoplay.globo.com'],
    videoSelector: '.clappr-player video, [data-player] video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '[class*="ad-countdown" i], [class*="ad-badge" i], [class*="advertising" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.startsWith('/v/'),
    playlistDomSelector: '[data-testid*="next-episode" i], [class*="episode" i] a, [aria-label*="Próximo episódio" i]',
    playlistClickSelector: '[data-testid*="next-episode" i], [class*="episode" i] a, [aria-label*="Próximo episódio" i]',
    playlistClickLabel: 'Globoplay Episode/Next Click'
  },
  {
    id: 'vix',
    hostnames: ['vix.com'],
    videoSelector: '[data-testid="video-player"] video, .player-container video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '[class*="ad-countdown" i], [class*="ad-badge" i], [data-testid*="ad-label" i]',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/video/'),
    playlistDomSelector: '[data-testid*="next-episode" i], [class*="episode" i] a, [aria-label*="Siguiente episodio" i]',
    playlistClickSelector: '[data-testid*="next-episode" i], [class*="episode" i] a, [aria-label*="Siguiente episodio" i]',
    playlistClickLabel: 'ViX Episode/Next Click'
  },
  {
    id: 'mercadoplay',
    hostnames: [
      'play.mercadolibre.com',
      'play.mercadolivre.com.br',
      'play.mercadolibre.com.mx',
      'play.mercadolibre.com.ar',
      'play.mercadolibre.com.co',
      'play.mercadolibre.com.cl'
    ],
    videoSelector: '.vcp-player video, [class*="player" i] video, video',
    adContainerSelector: '.ima-ad-container, [class*="ad-container" i]',
    adIndicatorSelector: '[class*="ad-countdown" i], [class*="ad-badge" i], [class*="ad-skip" i]',
    playlistPathOrSearchCheck: (loc) => /^\/(?:ver|assistir)\//i.test(loc.pathname),
    playlistDomSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Siguiente" i], [aria-label*="Próximo" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Siguiente" i], [aria-label*="Próximo" i]',
    playlistClickLabel: 'Mercado Play Episode/Next Click'
  },
  {
    id: 'clarovideo',
    hostnames: ['clarovideo.com'],
    videoSelector: '.player-container video, #video-player video, video',
    playlistPathOrSearchCheck: (loc) => loc.pathname.includes('/player/'),
    playlistDomSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Siguiente" i]',
    playlistClickSelector: '[class*="episode" i] a, [class*="next-episode" i], [aria-label*="Siguiente" i]',
    playlistClickLabel: 'Claro video Episode/Next Click'
  }
];
