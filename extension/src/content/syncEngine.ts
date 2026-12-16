import {
  PlaybackConflictState,
  SyncData,
  SyncSeqAckMsg,
  getVideoIdentifier,
  getCanonicalVideoUrl,
  isSameVideoOrWebsite,
  isNonVideoBrowsePage
} from '../types/protocol';
import { PlaybackContentionDetector } from './contentionDetector';
import {
  isPlatformActive,
  isPlatformDomainActive,
  isPlatformDomainPermitted,
  isPlatformPermitted,
  isUniversalSupportedUrl
} from '../platforms';
import { getStandaloneText } from '../locales/standalone';
import {
  PlaybackStateProvider,
  findGenericVideoElement,
  isAdVideoElement,
  resolvePlatformAdapter,
  safePlayVideo
} from './adapters';

const hasDom = typeof window !== 'undefined' && typeof document !== 'undefined';

// 頂層視窗防禦守衛 (防止注入廣告/沙盒 iframe；僅特例放行 Crunchyroll Vilos 與 Dailymotion 官方播放器專用子框架)
const isTopFrame = hasDom ? window.self === window.top : false;
const isAllowedPlayerFrame = hasDom
  ? window.location.hostname === 'static.crunchyroll.com' || window.location.hostname === 'geo.dailymotion.com'
  : false;
const isEligibleFrame = isTopFrame || isAllowedPlayerFrame;
let parentTabUrl = isAllowedPlayerFrame && hasDom ? document.referrer || '' : '';

export function getEffectivePageUrl(): string {
  if (!hasDom) return '';
  return isAllowedPlayerFrame && parentTabUrl ? parentTabUrl : window.location.href;
}

// 局部開放守衛：依據已開放網域判定 (支援從平台首頁透過 SPA 導航進入播放頁；未解鎖候選網站維持 100% 靜默休眠)
let isSiteActive = hasDom
  ? isAllowedPlayerFrame || isPlatformDomainActive(window.location.href) || isPlatformActive(window.location.href)
  : false;

// ----------------------------------------------------
// 1. MV3 長連接 Port 保活與 bfcache 生命週期管理
// ----------------------------------------------------
let keepAlivePort: chrome.runtime.Port | null = null;
const instanceAttachedSymbol = Symbol('syncine_attached');

function isExtensionContextValid(): boolean {
  try {
    return typeof chrome !== 'undefined' && Boolean(chrome.runtime && chrome.runtime.id);
  } catch {
    return false;
  }
}

/**
 * 安全發送 MV3 Runtime 單向訊息，吸收無回應通道之 Promise Rejection，避免頁面 Console 出現未捕獲錯誤
 */
function safeSendRuntimeMessage(message: Record<string, unknown>): void {
  if (!isExtensionContextValid() || !chrome.runtime?.sendMessage) return;
  try {
    const res = chrome.runtime.sendMessage(message) as unknown as Promise<unknown> | undefined;
    if (res && typeof (res as any).catch === 'function') {
      (res as Promise<unknown>).catch(() => {});
    }
  } catch {
    // 忽略 Extension Context 卸載瞬間之傳送異常
  }
}

function setupKeepAlivePort(): void {
  if (!hasDom || window.self !== window.top || !isExtensionContextValid()) return;
  try {
    if (keepAlivePort) {
      try {
        keepAlivePort.disconnect();
      } catch {
        // 忽略舊 Port 釋放異常
      }
      keepAlivePort = null;
    }
    keepAlivePort = chrome.runtime.connect({ name: 'syncine-keepalive' });
    keepAlivePort.onDisconnect.addListener((port) => {
      if (!isExtensionContextValid()) {
        keepAlivePort = null;
        deactivateContentScript();
        return;
      }
      const lastError = chrome.runtime.lastError;
      const portError = (port as any)?.error;
      if (lastError || portError) {
        console.log(
          '[Syncine ContentScript] Keep-Alive Port 正常釋放或因 bfcache 凍結切斷:',
          lastError?.message || portError?.message
        );
      }
      keepAlivePort = null;
    });
  } catch (e) {
    console.warn('[Syncine] 建立 Keep-Alive Port 失敗:', e);
  }
}

// ----------------------------------------------------
// 2. 全域狀態變數
// ----------------------------------------------------
let targetVideo: HTMLVideoElement | null = null;
let programmaticUntilTimestamp = 0;
let roomState: {
  roomId?: string;
  isInRoom: boolean;
  isHost: boolean;
  allowGuestControl: boolean;
  currentUrl?: string;
  guestAwaitingApproval?: boolean;
} = {
  isInRoom: false,
  isHost: false,
  allowGuestControl: false,
  guestAwaitingApproval: false
};
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let bufferingTimer: ReturnType<typeof setTimeout> | null = null;
// 房主「已確認卡頓 (>5s)」旗標：期間心跳一律回報 paused:true，避免暫停被下一次心跳抵銷 (規格 9.1)
let hostStallActive = false;
let seekDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let seekedBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
let userSeekingResetTimer: ReturnType<typeof setTimeout> | null = null;
let isUserSeeking = false;
let wasPlayingBeforeSeek = false;
let lastSyncedTime = 0;
let lastRemoteCommandTime = 0;
// 規格 4.2.3：防雙向控制乒乓震盪狀態追蹤
let lastAppliedSeq = 0;
let lastLocalActiveActionTime = 0;
let hadRemoteOverwriteSinceLocalAction = false;
let pendingRemoteSeek: { targetTime: number; expiresAt: number } | null = null;
let roomPlaybackState: 'PLAYING' | 'PAUSED' | 'IDLE' = 'IDLE';
let lastInitSyncKey = '';
let hasReceivedInitialSync = false;
let initSyncRetryTimer1: ReturnType<typeof setTimeout> | null = null;
let initSyncRetryTimer2: ReturnType<typeof setTimeout> | null = null;
let syncWatchdogTimer: ReturnType<typeof setInterval> | null = null;
// 規格 4.2.4：跨平台廣告保護 v2 狀態追蹤與廣告後自動回拉防抖
let wasAdPlaying = false;
let lastPostAdResyncAt = 0;
let postAdHostPushTimer: ReturnType<typeof setTimeout> | null = null;
let isShowingSecurityAlert = false;
let lastAlertedSecurityUrl = '';
let lastAlertedSecurityTime = 0;

let lastPlaylistActionTime = 0;
let lastPlaylistActionSupported = false;
let lastAutoRedirectedUrl = '';
let playlistCheckDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let postUrlChangeTimer: ReturnType<typeof setTimeout> | null = null;
let playlistClickListenerBound = false;
let domObserver: MutationObserver | null = null;
let lastObservedUrl = hasDom ? window.location.href : '';
let isInitialized = false;
let userInteractionListenerBound = false;
const contentionDetector = new PlaybackContentionDetector();

function syncContentionContext(): void {
  if (!hasDom) return;
  const adapter = resolvePlatformAdapter(window.location.hostname);
  contentionDetector.updateContext(adapter?.id || 'universal', window.location.hostname);
}

function reportPlaybackContention(conflict: PlaybackConflictState | null): void {
  if (!conflict || typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  try {
    chrome.runtime.sendMessage(
      {
        type: 'BG_PLAYBACK_CONFLICT_DETECTED',
        payload: conflict
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  } catch {
    // 忽略 Extension Context 卸載瞬間之傳送異常
  }
}

function markProgrammatic(durationMs = 800): void {
  programmaticUntilTimestamp = Date.now() + durationMs;
}

function isProgrammatic(): boolean {
  return Date.now() < programmaticUntilTimestamp;
}

function clearPendingSeekBroadcastTimers(): void {
  if (seekDebounceTimer) {
    clearTimeout(seekDebounceTimer);
    seekDebounceTimer = null;
  }
  if (seekedBroadcastTimer) {
    clearTimeout(seekedBroadcastTimer);
    seekedBroadcastTimer = null;
  }
}

function registerPendingRemoteSeek(targetTime: number): void {
  pendingRemoteSeek = {
    targetTime,
    expiresAt: Date.now() + 8000
  };
}

function isSuppressedByPendingRemoteSeek(video: HTMLVideoElement, consumeOnSeeked: boolean): boolean {
  if (!pendingRemoteSeek) return false;
  if (Date.now() > pendingRemoteSeek.expiresAt) {
    pendingRemoteSeek = null;
    return false;
  }
  const nearTarget = Math.abs(video.currentTime - pendingRemoteSeek.targetTime) <= 3.0;
  if (nearTarget) {
    if (consumeOnSeeked) {
      pendingRemoteSeek = null;
      markProgrammatic(400);
    }
    return true;
  }
  // 目標時間已遠離遠端跳轉落點 (>3s)，代表已發生新的本地跳轉，解除舊的 pendingRemoteSeek 並放行
  pendingRemoteSeek = null;
  return false;
}

function markLocalActiveAction(): void {
  lastLocalActiveActionTime = Date.now();
  hadRemoteOverwriteSinceLocalAction = false;
}

function resetAntiOscillationState(): void {
  clearPendingSeekBroadcastTimers();
  lastAppliedSeq = 0;
  lastLocalActiveActionTime = 0;
  hadRemoteOverwriteSinceLocalAction = false;
  pendingRemoteSeek = null;
}

function setUserSeekingState(seeking: boolean): void {
  isUserSeeking = seeking;
  if (userSeekingResetTimer) {
    clearTimeout(userSeekingResetTimer);
    userSeekingResetTimer = null;
  }
  if (seeking) {
    userSeekingResetTimer = setTimeout(() => {
      isUserSeeking = false;
      userSeekingResetTimer = null;
    }, 1200);
  }
}

function getCurrentTabCanonicalUrl(): string | undefined {
  const url = getEffectivePageUrl();
  if (!url || isNonVideoBrowsePage(url)) return undefined;
  return getCanonicalVideoUrl(url);
}

const playbackCtxProvider: PlaybackStateProvider = () => ({
  isInRoom: roomState.isInRoom,
  roomPlaybackState,
  lastSyncedTime,
  setLastSyncedTime: (t: number) => {
    lastSyncedTime = t;
  },
  markProgrammatic,
  safePlayVideo
});

function isCurrentActiveVideoTab(incomingVideoUrl?: string): boolean {
  if (!roomState.isInRoom) return false;
  const effectiveUrl = getEffectivePageUrl();
  if (incomingVideoUrl && !isNonVideoBrowsePage(incomingVideoUrl)) {
    return isSameVideoOrWebsite(effectiveUrl, incomingVideoUrl);
  }
  if (!roomState.currentUrl || isNonVideoBrowsePage(roomState.currentUrl)) {
    return !isNonVideoBrowsePage(effectiveUrl);
  }
  if (isSameVideoOrWebsite(effectiveUrl, roomState.currentUrl)) {
    return true;
  }
  if (roomState.isHost && hasDom && !document.hidden && !isNonVideoBrowsePage(effectiveUrl)) {
    return true;
  }
  return false;
}

function clearInitSyncRetries(): void {
  if (initSyncRetryTimer1) {
    clearTimeout(initSyncRetryTimer1);
    initSyncRetryTimer1 = null;
  }
  if (initSyncRetryTimer2) {
    clearTimeout(initSyncRetryTimer2);
    initSyncRetryTimer2 = null;
  }
}

function requestInitialSyncIfNeeded(): void {
  if (!roomState.isInRoom || roomState.isHost || !targetVideo) return;
  if (roomState.guestAwaitingApproval) return;
  if (!isCurrentActiveVideoTab()) return;
  // 規格 BS-10：房間尚未鎖定具體影片時，背景隱藏分頁不得主動拉取，避免多開影片分頁引發同步拉取風暴
  if ((!roomState.currentUrl || isNonVideoBrowsePage(roomState.currentUrl)) && hasDom && document.hidden) {
    return;
  }

  const effectiveUrl = getEffectivePageUrl();
  const key = `${roomState.currentUrl || ''}::${getVideoIdentifier(effectiveUrl) || effectiveUrl}`;
  if (!key || key === lastInitSyncKey) return;
  lastInitSyncKey = key;
  hasReceivedInitialSync = false;
  clearInitSyncRetries();

  const sendInitReq = () => {
    if (!roomState.isInRoom || roomState.isHost || roomState.guestAwaitingApproval || !isExtensionContextValid()) return;
    if (hasReceivedInitialSync) return;
    safeSendRuntimeMessage({ type: 'BG_REQUEST_INIT_SYNC' });
  };

  // 規格 BS-10：待播放器就緒 (readyState >= 1) 再拉取，杜絕 readyState===0 無效寫入與 loadedmetadata 重複拉取
  if (targetVideo.readyState >= 1) {
    sendInitReq();
  } else {
    targetVideo.addEventListener(
      'loadedmetadata',
      () => {
        if (!hasReceivedInitialSync) sendInitReq();
      },
      { once: true }
    );
  }
  initSyncRetryTimer1 = setTimeout(() => {
    if (!hasReceivedInitialSync && targetVideo && targetVideo.readyState >= 1) sendInitReq();
  }, 1200);
  initSyncRetryTimer2 = setTimeout(() => {
    if (!hasReceivedInitialSync) sendInitReq();
  }, 2500);
}

function findVideoElement(): HTMLVideoElement | null {
  if (!hasDom) return null;
  const adapter = resolvePlatformAdapter(window.location.hostname);
  return adapter ? adapter.findVideo(targetVideo) : findGenericVideoElement();
}

function isCurrentPlatformAdPlaying(): boolean {
  if (!hasDom) return false;
  const adapter = resolvePlatformAdapter(window.location.hostname);
  return adapter?.isAdPlaying ? adapter.isAdPlaying() : false;
}

function clearPostAdHostPushTimer(): void {
  if (postAdHostPushTimer) {
    clearTimeout(postAdHostPushTimer);
    postAdHostPushTimer = null;
  }
}

/**
 * 規格 4.2.4：監測廣告播放結束瞬間 (true -> false) 並執行自動重綁與即刻回拉/補推同步
 */
export function evaluateAdTransitionAndResync(triggerSource: string): void {
  if (!hasDom) return;
  const adNow = isCurrentPlatformAdPlaying();
  if (adNow) {
    wasAdPlaying = true;
    clearPostAdHostPushTimer();
    return;
  }

  if (!wasAdPlaying) return;
  wasAdPlaying = false;

  if (!roomState.isInRoom || !isCurrentActiveVideoTab()) return;

  const freshVideo = findVideoElement();
  if (freshVideo && freshVideo !== targetVideo) {
    attachVideoListeners(freshVideo);
  }

  const now = Date.now();
  if (now - lastPostAdResyncAt < 2000) return;
  lastPostAdResyncAt = now;

  if (!roomState.isHost) {
    if (roomState.guestAwaitingApproval) return;
    console.log(`[Syncine AdGuard] 廣告結束 (${triggerSource})，觀眾立即向房主拉取精確進度`);
    hasReceivedInitialSync = false;
    safeSendRuntimeMessage({ type: 'BG_REQUEST_INIT_SYNC' });
    return;
  }

  clearPostAdHostPushTimer();
  postAdHostPushTimer = setTimeout(() => {
    postAdHostPushTimer = null;
    if (!roomState.isInRoom || !roomState.isHost || !isCurrentActiveVideoTab()) return;
    if (!targetVideo || isCurrentPlatformAdPlaying() || targetVideo.seeking || isUserSeeking) return;
    console.log(`[Syncine AdGuard] 房主廣告結束 (${triggerSource})，主動補發權威心跳協助全房收斂`);
    safeSendRuntimeMessage({
      type: 'BG_SYNC_STATE',
      data: {
        action: 'HEARTBEAT',
        currentTime: targetVideo.currentTime,
        playbackRate: targetVideo.playbackRate,
        paused: targetVideo.paused || hostStallActive,
        timestamp: Date.now(),
        videoUrl: getCurrentTabCanonicalUrl(),
        seq: lastAppliedSeq
      }
    });
  }, 400);
}

// ----------------------------------------------------
// 3. 定時心跳 (Host 端 3 秒發送一次)
// ----------------------------------------------------
function startHeartbeat(): void {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (!targetVideo || !roomState.isInRoom || !roomState.isHost) return;

    if (!isCurrentActiveVideoTab()) {
      console.log('[Syncine Heartbeat] 偵測到本分頁影片已過期 (非當前房間目標影片)，自動靜音心跳');
      stopHeartbeat();
      return;
    }

    if (isCurrentPlatformAdPlaying()) return;
    // 規格 4.2.3：房主處於跳轉緩衝或剛執行遠端指令期間暫停發送心跳，避免送出尚未更新之舊進度引發時間對調
    if (targetVideo.seeking || isUserSeeking || isProgrammatic()) return;
    if (pendingRemoteSeek) {
      if (Date.now() <= pendingRemoteSeek.expiresAt) return;
      pendingRemoteSeek = null;
    }

    safeSendRuntimeMessage({
      type: 'BG_SYNC_STATE',
      data: {
        action: 'HEARTBEAT',
        currentTime: targetVideo.currentTime,
        playbackRate: targetVideo.playbackRate,
        paused: targetVideo.paused || hostStallActive,
        timestamp: Date.now(),
        videoUrl: getCurrentTabCanonicalUrl(),
        seq: lastAppliedSeq
      }
    });
  }, 3000);
}

function stopHeartbeat(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

// ----------------------------------------------------
// 4. 跨平台播放控制轉派與 5 秒容差延遲補償演算法
// ----------------------------------------------------
function applySeek(video: HTMLVideoElement, targetTime: number): void {
  const adapter = hasDom ? resolvePlatformAdapter(window.location.hostname) : null;
  if (adapter?.applySeek?.(video, targetTime)) return;
  video.currentTime = targetTime;
}

function applyPlay(video: HTMLVideoElement): void {
  const adapter = hasDom ? resolvePlatformAdapter(window.location.hostname) : null;
  if (adapter?.applyPlay?.(video, playbackCtxProvider)) return;
  safePlayVideo(video);
}

function applyPause(video: HTMLVideoElement): void {
  const adapter = hasDom ? resolvePlatformAdapter(window.location.hostname) : null;
  if (adapter?.applyPause?.(video)) return;
  video.pause();
}

function applySyncState(data: SyncData): void {
  if (!targetVideo) {
    const v = findVideoElement();
    if (v) attachVideoListeners(v);
  }
  if (!targetVideo) {
    console.warn('[Syncine] applySyncState 略過: 未能鎖定 Target Video DOM');
    return;
  }
  if (!roomState.isInRoom) {
    console.warn('[Syncine] applySyncState 略過: 本分頁尚未處於房間中 (isInRoom=false)');
    return;
  }
  if (!isCurrentActiveVideoTab(data.videoUrl)) {
    console.log(
      `[Syncine] 當前分頁影片與房間目標不符，略過時間軸同步 (myId: ${getVideoIdentifier(window.location.href)}, roomId: ${getVideoIdentifier(data.videoUrl || roomState.currentUrl)})`
    );
    return;
  }

  if (data.videoUrl && isSameVideoOrWebsite(getEffectivePageUrl(), data.videoUrl)) {
    roomState.currentUrl = data.videoUrl;
  }

  if (isCurrentPlatformAdPlaying()) {
    console.log('[Syncine] 廣告播放中，忽略同步事件');
    return;
  }

  const { action, currentTime: serverSentTime, timestamp: clientSentTimestamp, paused: serverPaused, seq } = data;
  const clientReceiveTimestamp = Date.now();

  // 規格 4.2.3：權威單調序號與主動操作心跳寬限窗，防止飛行中舊心跳拉回本地剛發起之主動進度
  if (typeof seq === 'number') {
    if (seq < lastAppliedSeq) {
      console.log(`[Syncine Seq Guard] 捨棄過期封包 (action=${action}, seq=${seq} < lastAppliedSeq=${lastAppliedSeq})`);
      return;
    }
    if (action === 'HEARTBEAT' && seq === lastAppliedSeq && clientReceiveTimestamp - lastLocalActiveActionTime < 3500) {
      console.log(`[Syncine Seq Guard] 本地剛發起主動操作 (<3.5s)，略過同世代舊心跳 (seq=${seq})`);
      return;
    }
    lastAppliedSeq = seq;
  } else if (action === 'HEARTBEAT' && clientReceiveTimestamp - lastLocalActiveActionTime < 3500) {
    console.log('[Syncine Guard] 本地剛發起主動操作 (<3.5s)，略過舊版心跳避免回彈');
    return;
  }

  if (action !== 'HEARTBEAT') {
    hadRemoteOverwriteSinceLocalAction = true;
  }

  // 延遲補償夾制於 [0, 1.5s]，防範跨電腦系統時鐘誤差導致反覆超標重跳
  const rawLatency = (clientReceiveTimestamp - clientSentTimestamp) / 2 / 1000;
  const networkLatency = Math.min(1.5, Math.max(0, Number.isFinite(rawLatency) ? rawLatency : 0));
  const isTargetPaused = action === 'PAUSE' || (action === 'HEARTBEAT' && serverPaused);
  const targetServerTime = serverSentTime + (isTargetPaused ? 0 : networkLatency);
  const localTime = targetVideo.currentTime;
  const timeDiff = Math.abs(localTime - targetServerTime);

  const adapter = hasDom ? resolvePlatformAdapter(window.location.hostname) : null;
  syncContentionContext();
  const needsSource = action === 'PLAY' || action === 'SEEK' || (action === 'HEARTBEAT' && !serverPaused);
  if (needsSource && adapter?.prepareSourceForSync) {
    if (!adapter.prepareSourceForSync(targetVideo, targetServerTime, !isTargetPaused, playbackCtxProvider)) {
      return;
    }
  }

  // 收到遠端權威狀態時立即清除本地排隊中之 seek 廣播計時器，杜絕覆寫後反彈廣播
  clearPendingSeekBroadcastTimers();
  lastRemoteCommandTime = Date.now();
  hasReceivedInitialSync = true;
  clearInitSyncRetries();
  setUserSeekingState(false);
  markProgrammatic(1000);

  if (
    typeof data.playbackRate === 'number' &&
    data.playbackRate >= 0.25 &&
    data.playbackRate <= 4 &&
    Math.abs(targetVideo.playbackRate - data.playbackRate) > 0.01
  ) {
    try {
      targetVideo.playbackRate = data.playbackRate;
      adapter?.applyPlaybackRate?.(targetVideo, data.playbackRate);
    } catch {
      // 忽略瀏覽器倍速設定異常
    }
  }

  const activeSeekThreshold = adapter?.id === 'netflix' ? 1.0 : 0.5;

  if (action === 'PLAY') {
    roomPlaybackState = 'PLAYING';
    if (timeDiff > activeSeekThreshold) {
      registerPendingRemoteSeek(targetServerTime);
      applySeek(targetVideo, targetServerTime);
    }
    lastSyncedTime = targetServerTime;
    if (adapter?.id !== 'netflix' || targetVideo.paused) {
      applyPlay(targetVideo);
    }
  } else if (action === 'PAUSE') {
    roomPlaybackState = 'PAUSED';
    if (timeDiff > activeSeekThreshold) {
      registerPendingRemoteSeek(targetServerTime);
      applySeek(targetVideo, targetServerTime);
    }
    lastSyncedTime = targetServerTime;
    if (adapter?.id !== 'netflix' || !targetVideo.paused) {
      applyPause(targetVideo);
    }
  } else if (action === 'SEEK') {
    registerPendingRemoteSeek(targetServerTime);
    applySeek(targetVideo, targetServerTime);
    lastSyncedTime = targetServerTime;
    if (serverPaused === false) {
      roomPlaybackState = 'PLAYING';
      if (adapter?.id !== 'netflix' || targetVideo.paused) {
        applyPlay(targetVideo);
      }
    } else if (serverPaused === true) {
      roomPlaybackState = 'PAUSED';
      if (adapter?.id !== 'netflix' || !targetVideo.paused) {
        applyPause(targetVideo);
      }
    }
  } else if (action === 'HEARTBEAT') {
    if (typeof serverPaused === 'boolean') {
      roomPlaybackState = serverPaused ? 'PAUSED' : 'PLAYING';
      if (serverPaused && !targetVideo.paused) {
        applyPause(targetVideo);
      } else if (!serverPaused && targetVideo.paused) {
        applyPlay(targetVideo);
      }
    }

    if (timeDiff > 3) {
      console.log(`[Syncine Heartbeat] 時間差為 ${timeDiff.toFixed(2)} 秒 (>3秒)，強制同步位移至: ${targetServerTime}`);
      registerPendingRemoteSeek(targetServerTime);
      applySeek(targetVideo, targetServerTime);
      lastSyncedTime = targetServerTime;
    } else {
      lastSyncedTime = targetVideo.currentTime;
    }
  }

  // 若房主收到觀眾的主動操作，重新起算 3 秒心跳週期，避免剛切進度立即發出過期心跳
  if (roomState.isHost && action !== 'HEARTBEAT' && isCurrentActiveVideoTab()) {
    startHeartbeat();
  }

  contentionDetector.recordSyncineEnforcement(roomPlaybackState, false);
}

function applySyncSeqAck(ack?: SyncSeqAckMsg): void {
  if (!ack || typeof ack.seq !== 'number' || !roomState.isInRoom) return;
  const prevSeq = lastAppliedSeq;
  if (ack.seq <= prevSeq) return;
  lastAppliedSeq = ack.seq;

  // 若在本機送出主動操作至收到中心 ACK 期間曾遭低序號遠端指令暫時覆寫，收到較高勝出序號時立即無反彈收斂回勝出位置
  if (
    hadRemoteOverwriteSinceLocalAction &&
    targetVideo &&
    isCurrentActiveVideoTab() &&
    typeof ack.currentTime === 'number' &&
    Math.abs(targetVideo.currentTime - ack.currentTime) > 1.5
  ) {
    clearPendingSeekBroadcastTimers();
    markProgrammatic(1500);
    registerPendingRemoteSeek(ack.currentTime);
    applySeek(targetVideo, ack.currentTime);
    lastSyncedTime = ack.currentTime;
    if (ack.paused === true) {
      roomPlaybackState = 'PAUSED';
      applyPause(targetVideo);
    } else if (ack.paused === false) {
      roomPlaybackState = 'PLAYING';
      applyPlay(targetVideo);
    }
  }
  hadRemoteOverwriteSinceLocalAction = false;
}

// ----------------------------------------------------
// 5. 綁定 Video DOM 事件監聽
// ----------------------------------------------------
function attachVideoListeners(video: HTMLVideoElement): void {
  if (!isExtensionContextValid()) {
    deactivateContentScript();
    return;
  }
  if (targetVideo !== video) {
    targetVideo = video;
    lastSyncedTime = video.currentTime || 0;
  }
  if (roomState.isInRoom && roomState.isHost && isCurrentActiveVideoTab() && !heartbeatTimer) {
    startHeartbeat();
  }
  requestInitialSyncIfNeeded();
  if ((video as any)[instanceAttachedSymbol]) return;
  (video as any)[instanceAttachedSymbol] = true;
  (video as any).__syncine_attached = true;

  console.log('[Syncine] 成功綁定 Target Video DOM');

  video.addEventListener('timeupdate', () => {
    if (!isExtensionContextValid()) {
      deactivateContentScript();
      return;
    }
    if (!video.seeking && !isUserSeeking) {
      const isGuestWithoutControl = roomState.isInRoom && !roomState.isHost && !roomState.allowGuestControl;
      if (
        !isGuestWithoutControl ||
        !contentionDetector.hasRecentUserInteraction() ||
        Math.abs(video.currentTime - lastSyncedTime) < 1.5
      ) {
        lastSyncedTime = video.currentTime;
      }
    }
  });

  video.addEventListener('play', () => {
    if (!isExtensionContextValid()) {
      deactivateContentScript();
      return;
    }
    if (!roomState.isInRoom || !isCurrentActiveVideoTab()) return;
    if (isCurrentPlatformAdPlaying()) return;
    const isGuestWithoutControl = !roomState.isHost && !roomState.allowGuestControl;
    // 規格 4.2.3：程式化保護窗內反向衝突穿透僅限無控制權觀眾；房主與具控制權觀眾一律靜默吸收，避免 Netflix Cadmium 內部緩衝恢復 play 反彈廣播
    if (isProgrammatic() && !(isGuestWithoutControl && roomPlaybackState === 'PAUSED')) return;
    // 遠端跳轉緩衝期間無鍵鼠互動引發之播放器內部 play 一律吸收，避免引發雙端震盪
    if (
      !isGuestWithoutControl &&
      pendingRemoteSeek &&
      Date.now() <= pendingRemoteSeek.expiresAt &&
      !contentionDetector.hasRecentUserInteraction()
    ) {
      return;
    }

    if (isGuestWithoutControl) {
      if (roomPlaybackState === 'PAUSED') {
        const hadUserInput = contentionDetector.hasRecentUserInteraction();
        syncContentionContext();
        const flipState = contentionDetector.recordObservedMediaFlip('PLAY', !hadUserInput);
        const currentConflict = contentionDetector.getConflictState();
        reportPlaybackContention(flipState || (currentConflict.reversalCount > 0 ? currentConflict : null));
        if (contentionDetector.shouldThrottleRollback()) {
          console.warn('[Syncine Contention] 偵測到控制權拉扯衝突，暫時節流被動回滾 (PAUSE)');
          return;
        }
        if (!hadUserInput && Date.now() - lastRemoteCommandTime >= 2500) {
          return;
        }
        console.warn('[Syncine Intercept] 觀眾無權限發起播放，回滾狀態至暫停');
        markProgrammatic(400);
        contentionDetector.recordSyncineEnforcement('PAUSED', true);
        applyPause(video);
      }
      return;
    }

    syncContentionContext();
    const hostPlayFlip = contentionDetector.recordObservedMediaFlip('PLAY', false);
    const hostPlayConflict = contentionDetector.getConflictState();
    reportPlaybackContention(hostPlayFlip || (hostPlayConflict.reversalCount > 0 ? hostPlayConflict : null));

    roomPlaybackState = 'PLAYING';
    contentionDetector.recordSyncineEnforcement('PLAYING', false);
    markLocalActiveAction();
    safeSendRuntimeMessage({
      type: 'BG_SYNC_STATE',
      data: {
        action: 'PLAY',
        currentTime: video.currentTime,
        playbackRate: video.playbackRate,
        paused: false,
        timestamp: Date.now(),
        videoUrl: getCurrentTabCanonicalUrl(),
        seq: lastAppliedSeq
      }
    });
  });

  video.addEventListener('pause', () => {
    if (!isExtensionContextValid()) {
      deactivateContentScript();
      return;
    }
    if (!roomState.isInRoom || !isCurrentActiveVideoTab()) return;
    if (isCurrentPlatformAdPlaying()) return;
    if (video.seeking || isUserSeeking) return;
    const isGuestWithoutControl = !roomState.isHost && !roomState.allowGuestControl;
    // 規格 4.2.3：程式化保護窗內反向衝突穿透僅限無控制權觀眾；房主與具控制權觀眾一律靜默吸收，杜絕 Netflix Cadmium 250ms 緩衝 pause 反彈成假暫停廣播
    if (isProgrammatic() && !(isGuestWithoutControl && roomPlaybackState === 'PLAYING')) return;
    if (
      !isGuestWithoutControl &&
      pendingRemoteSeek &&
      Date.now() <= pendingRemoteSeek.expiresAt &&
      !contentionDetector.hasRecentUserInteraction()
    ) {
      return;
    }

    hostStallActive = false;

    if (isGuestWithoutControl) {
      if (roomPlaybackState === 'PLAYING') {
        const hadUserInput = contentionDetector.hasRecentUserInteraction();
        syncContentionContext();
        const flipState = contentionDetector.recordObservedMediaFlip('PAUSE', !hadUserInput);
        const currentConflict = contentionDetector.getConflictState();
        reportPlaybackContention(flipState || (currentConflict.reversalCount > 0 ? currentConflict : null));
        if (contentionDetector.shouldThrottleRollback()) {
          console.warn('[Syncine Contention] 偵測到控制權拉扯衝突，暫時節流被動回滾 (PLAY)');
          return;
        }
        if (!hadUserInput && Date.now() - lastRemoteCommandTime >= 2500) {
          return;
        }
        console.warn('[Syncine Intercept] 觀眾無權限發起暫停，回滾狀態至播放');
        markProgrammatic(400);
        contentionDetector.recordSyncineEnforcement('PLAYING', true);
        applyPlay(video);
      }
      return;
    }

    syncContentionContext();
    const hostPauseFlip = contentionDetector.recordObservedMediaFlip('PAUSE', false);
    const hostPauseConflict = contentionDetector.getConflictState();
    reportPlaybackContention(hostPauseFlip || (hostPauseConflict.reversalCount > 0 ? hostPauseConflict : null));

    roomPlaybackState = 'PAUSED';
    contentionDetector.recordSyncineEnforcement('PAUSED', false);
    markLocalActiveAction();
    safeSendRuntimeMessage({
      type: 'BG_SYNC_STATE',
      data: {
        action: 'PAUSE',
        currentTime: video.currentTime,
        playbackRate: video.playbackRate,
        paused: true,
        timestamp: Date.now(),
        videoUrl: getCurrentTabCanonicalUrl(),
        seq: lastAppliedSeq
      }
    });
  });

  function broadcastSeek(): void {
    if (!isExtensionContextValid()) {
      deactivateContentScript();
      return;
    }
    if (!targetVideo || !roomState.isInRoom || !isCurrentActiveVideoTab()) return;
    if (isCurrentPlatformAdPlaying()) return;
    if (isSuppressedByPendingRemoteSeek(targetVideo, false)) return;
    lastSyncedTime = targetVideo.currentTime;
    const isPaused = wasPlayingBeforeSeek ? false : targetVideo.paused;
    markLocalActiveAction();

    safeSendRuntimeMessage({
      type: 'BG_SYNC_STATE',
      data: {
        action: 'SEEK',
        currentTime: targetVideo.currentTime,
        playbackRate: targetVideo.playbackRate,
        paused: isPaused,
        timestamp: Date.now(),
        videoUrl: getCurrentTabCanonicalUrl(),
        seq: lastAppliedSeq
      }
    });
  }

  video.addEventListener('seeking', () => {
    if (!isExtensionContextValid()) {
      deactivateContentScript();
      return;
    }
    if (!roomState.isInRoom || !isCurrentActiveVideoTab()) return;
    if (isCurrentPlatformAdPlaying()) return;

    const isGuestWithoutControl = !roomState.isHost && !roomState.allowGuestControl;
    const isDeviatedFromSyncedTime = lastSyncedTime >= 0 && Math.abs(video.currentTime - lastSyncedTime) > 1.5;
    if (isProgrammatic() && !(isGuestWithoutControl && isDeviatedFromSyncedTime)) return;

    if (isGuestWithoutControl) {
      if (isDeviatedFromSyncedTime) {
        const hadUserInput = contentionDetector.hasRecentUserInteraction();
        syncContentionContext();
        const flipState = contentionDetector.recordObservedMediaFlip('SEEK', !hadUserInput);
        const currentConflict = contentionDetector.getConflictState();
        reportPlaybackContention(flipState || (currentConflict.reversalCount > 0 ? currentConflict : null));
        if (contentionDetector.shouldThrottleRollback()) {
          console.warn('[Syncine Contention] 偵測到控制權拉扯衝突，暫時節流被動進度回滾');
          return;
        }
        if (!hadUserInput && Date.now() - lastRemoteCommandTime >= 2500) {
          lastSyncedTime = video.currentTime;
          return;
        }
        console.warn(`[Syncine Intercept] 觀眾無權限拖曳進度條，強制回滾至同步時間: ${lastSyncedTime.toFixed(2)}s`);
        markProgrammatic(400);
        contentionDetector.recordSyncineEnforcement(roomPlaybackState, true);
        if (window.location.hostname.includes('netflix.com')) {
          applySeek(video, lastSyncedTime);
        } else {
          applySeek(video, lastSyncedTime);
          video.currentTime = lastSyncedTime;
        }
      }
      return;
    }

    if (isSuppressedByPendingRemoteSeek(video, false)) return;

    if (!isUserSeeking) {
      syncContentionContext();
      reportPlaybackContention(contentionDetector.recordObservedMediaFlip('SEEK', false));
      setUserSeekingState(true);
      wasPlayingBeforeSeek = !video.paused || roomPlaybackState === 'PLAYING';
    } else {
      setUserSeekingState(true);
    }

    clearPendingSeekBroadcastTimers();
    seekDebounceTimer = setTimeout(() => {
      seekDebounceTimer = null;
      broadcastSeek();
    }, 150);
  });

  video.addEventListener('seeked', () => {
    setUserSeekingState(false);
    if (!isExtensionContextValid()) {
      deactivateContentScript();
      return;
    }
    if (!roomState.isInRoom || !isCurrentActiveVideoTab()) return;
    if (isSuppressedByPendingRemoteSeek(video, true)) return;
    if (isProgrammatic() || isCurrentPlatformAdPlaying()) return;
    if (!roomState.isHost && !roomState.allowGuestControl) return;

    clearPendingSeekBroadcastTimers();
    seekedBroadcastTimer = setTimeout(() => {
      seekedBroadcastTimer = null;
      broadcastSeek();
      setUserSeekingState(false);
    }, 50);
  });

  video.addEventListener('waiting', () => {
    if (!isExtensionContextValid()) {
      deactivateContentScript();
      return;
    }
    if (!roomState.isInRoom || !roomState.isHost || !isCurrentActiveVideoTab()) return;
    if (isProgrammatic() || isCurrentPlatformAdPlaying() || video.paused) return;

    if (bufferingTimer) clearTimeout(bufferingTimer);
    bufferingTimer = setTimeout(() => {
      bufferingTimer = null;
      if (!roomState.isInRoom || !roomState.isHost) return;
      if (video.paused || isProgrammatic() || isCurrentPlatformAdPlaying()) return;

      console.log('[Syncine] 房主偵測到嚴重網路卡頓 (>5s)，廣播全房暫停');
      hostStallActive = true;
      roomPlaybackState = 'PAUSED';
      markLocalActiveAction();
      safeSendRuntimeMessage({
        type: 'BG_SYNC_STATE',
        data: {
          action: 'PAUSE',
          currentTime: video.currentTime,
          playbackRate: video.playbackRate,
          paused: true,
          timestamp: Date.now(),
          videoUrl: getCurrentTabCanonicalUrl(),
          seq: lastAppliedSeq
        }
      });
    }, 5000);
  });

  video.addEventListener('playing', () => {
    if (bufferingTimer) {
      clearTimeout(bufferingTimer);
      bufferingTimer = null;
    }

    evaluateAdTransitionAndResync('playing');

    if (hostStallActive) {
      hostStallActive = false;
      if (
        roomState.isInRoom &&
        roomState.isHost &&
        isCurrentActiveVideoTab() &&
        !video.paused &&
        !isCurrentPlatformAdPlaying()
      ) {
        console.log('[Syncine] 房主卡頓恢復，發送 PLAY 恢復全房');
        roomPlaybackState = 'PLAYING';
        markLocalActiveAction();
        safeSendRuntimeMessage({
          type: 'BG_SYNC_STATE',
          data: {
            action: 'PLAY',
            currentTime: video.currentTime,
            playbackRate: video.playbackRate,
            paused: false,
            timestamp: Date.now(),
            videoUrl: getCurrentTabCanonicalUrl(),
            seq: lastAppliedSeq
          }
        });
      }
    }
  });

  video.addEventListener('canplay', () => {
    if (bufferingTimer) {
      clearTimeout(bufferingTimer);
      bufferingTimer = null;
    }
  });

  video.addEventListener('ratechange', () => {
    if (!isExtensionContextValid()) {
      deactivateContentScript();
      return;
    }
    if (!roomState.isInRoom || !isCurrentActiveVideoTab()) return;
    if (isProgrammatic() || isCurrentPlatformAdPlaying()) return;
    if (!roomState.isHost && !roomState.allowGuestControl) return;

    markLocalActiveAction();
    safeSendRuntimeMessage({
      type: 'BG_SYNC_STATE',
      data: {
        action: video.paused ? 'PAUSE' : 'PLAY',
        currentTime: video.currentTime,
        playbackRate: video.playbackRate,
        paused: video.paused,
        timestamp: Date.now(),
        videoUrl: getCurrentTabCanonicalUrl(),
        seq: lastAppliedSeq
      }
    });
  });

  video.addEventListener('ended', () => {
    if (roomState.isInRoom && roomState.isHost && isPlaylistOrEpisodeSupported()) {
      markPlaylistActionTriggered('Video Ended (Auto-Play Next Trigger)', true);
    }
  });
}

// ----------------------------------------------------
// 6. 清單與上下集 (Next/Prev Episode) 自動跳轉同步管理 (嚴格依網域隔離，含 Shadow DOM / MPA / 跨 Frame 意圖保留)
// ----------------------------------------------------
function getEffectiveLocation(): Location {
  if (isAllowedPlayerFrame && parentTabUrl) {
    try {
      const parsed = new URL(parentTabUrl);
      return parsed as unknown as Location;
    } catch {
      // 降級回 window.location
    }
  }
  return window.location;
}

export function isPlaylistOrEpisodeSupported(): boolean {
  if (!hasDom) return false;
  try {
    const loc = getEffectiveLocation();
    const adapter = resolvePlatformAdapter(loc.hostname || window.location.hostname);
    return adapter?.isPlaylistSupported ? adapter.isPlaylistSupported(loc) : false;
  } catch {
    return false;
  }
}

export function markPlaylistActionTriggered(source: string, confirmedSupportedOverride?: boolean): void {
  const now = Date.now();
  const confirmedSupported =
    typeof confirmedSupportedOverride === 'boolean' ? confirmedSupportedOverride : isPlaylistOrEpisodeSupported();
  lastPlaylistActionTime = now;
  lastPlaylistActionSupported = confirmedSupported;
  console.log(`[Syncine Playlist] 捕捉到換集/切片觸發信號 (${source}, supported=${confirmedSupported})`);

  // 持久化至 Background 專屬 chrome.storage.session（支援 MPA 整頁重載與 Crunchyroll 跨 Frame 同步）
  if (roomState.isInRoom && roomState.isHost) {
    const effectiveHost = hasDom ? getEffectiveLocation().hostname || window.location.hostname : '';
    safeSendRuntimeMessage({
      type: 'BG_MARK_PLAYLIST_INTENT',
      payload: {
        source,
        hostname: effectiveHost,
        timestamp: now,
        confirmedSupported
      }
    });
  }
}

export function clearPlaylistActionTrigger(): void {
  lastPlaylistActionTime = 0;
  lastPlaylistActionSupported = false;
  if (roomState.isInRoom && roomState.isHost) {
    safeSendRuntimeMessage({ type: 'BG_CLEAR_PLAYLIST_INTENT' });
  }
}

function elementMatchesSelector(el: any, selector: string): boolean {
  if (!el) return false;
  try {
    if (typeof el.matches === 'function' && el.matches(selector)) return true;
    if (typeof el.closest === 'function' && el.closest(selector)) return true;
  } catch {
    // 忽略非元素節點或無效選擇器例外
  }
  return false;
}

/**
 * 依據當前網站 hostname 匹配對應的上下集與清單 DOM 點擊事件（杜絕跨平台通用 class 誤觸，支援 e.composedPath() 穿透 Shadow DOM）
 */
export function matchPlaylistClickForHostname(
  hostname: string,
  target: HTMLElement | null,
  composedPath?: EventTarget[]
): { matched: boolean; ignored: boolean; label?: string } {
  const adapter = resolvePlatformAdapter(hostname);
  if (!adapter) {
    return { matched: false, ignored: false };
  }

  // 優先檢查 e.composedPath() 穿透開放式 Shadow DOM（解決 Disney+ / Apple TV+ 事件 retargeting）
  if (Array.isArray(composedPath) && composedPath.length > 0) {
    for (const node of composedPath) {
      if (!node || typeof node !== 'object') continue;
      if (adapter.playlistClickSelector && elementMatchesSelector(node, adapter.playlistClickSelector)) {
        return { matched: true, ignored: false, label: adapter.playlistClickLabel };
      }
      if (adapter.playlistIgnoreSelector && elementMatchesSelector(node, adapter.playlistIgnoreSelector)) {
        return { matched: false, ignored: true };
      }
    }
  }

  if (!target || (typeof target.closest !== 'function' && typeof target.matches !== 'function')) {
    return { matched: false, ignored: false };
  }
  if (adapter.playlistClickSelector && elementMatchesSelector(target, adapter.playlistClickSelector)) {
    return { matched: true, ignored: false, label: adapter.playlistClickLabel };
  }
  if (adapter.playlistIgnoreSelector && elementMatchesSelector(target, adapter.playlistIgnoreSelector)) {
    return { matched: false, ignored: true };
  }
  return { matched: false, ignored: false };
}

function initPlaylistClickListeners(): void {
  if (!hasDom || playlistClickListenerBound) return;
  playlistClickListenerBound = true;

  document.addEventListener(
    'click',
    (e) => {
      if (!isSiteActive || !roomState.isInRoom || !roomState.isHost) return;
      const target = e.target as HTMLElement | null;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : undefined;
      const effectiveHost = getEffectiveLocation().hostname || window.location.hostname;
      const result = matchPlaylistClickForHostname(effectiveHost, target, path);
      if (result.matched && result.label) {
        // 明確命中該平台之上下集／選集按鈕選擇器，即確認來源具備換集支援
        markPlaylistActionTriggered(result.label, true);
      } else if (result.ignored) {
        clearPlaylistActionTrigger();
      }
    },
    true
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (!isSiteActive || !roomState.isInRoom || !roomState.isHost) return;
      if (
        window.location.hostname.includes('youtube.com') &&
        e.shiftKey &&
        (e.key === 'N' || e.key === 'n' || e.key === 'P' || e.key === 'p') &&
        isPlaylistOrEpisodeSupported()
      ) {
        markPlaylistActionTriggered('YouTube Shift+N/P Shortcut', true);
      }
    },
    true
  );
}

export function checkAndBroadcastPlaylistNavigation(source: string): void {
  if (!hasDom || !roomState.isInRoom || !roomState.isHost) return;

  const currentHref = window.location.href;
  if (!isPlatformPermitted(currentHref) && !isUniversalSupportedUrl(currentHref)) return;

  const currentVideoId = getVideoIdentifier(currentHref);
  const roomVideoId = getVideoIdentifier(roomState.currentUrl);
  if (!currentVideoId || currentVideoId === roomVideoId || isSameVideoOrWebsite(currentHref, roomState.currentUrl)) {
    return;
  }

  const hasSupport = isPlaylistOrEpisodeSupported();
  // 若房間建立時位於平台首頁/目錄頁 (尚未鎖定任何具體影片)，房主點入第一部具體影片時應自動鎖定為房間目標並帶領觀眾進入
  const isInitialVideoLock = isNonVideoBrowsePage(roomState.currentUrl) && !isNonVideoBrowsePage(currentHref);
  const hasRecentIntent = Date.now() - lastPlaylistActionTime < 15000;
  // 嚴格條件化生效守衛：非首次鎖定時必須同時滿足「15 秒內觸發換集動作」且「來源頁或目標頁具備清單／選集支援」
  const isRecentAction = (hasRecentIntent && (hasSupport || lastPlaylistActionSupported)) || isInitialVideoLock;
  if (!isRecentAction) {
    console.log(
      `[Syncine Playlist] 忽略自動跳轉 (${source})：未偵測到有效上下集或播放清單選集觸發 (hasSupport=${hasSupport}, confirmed=${lastPlaylistActionSupported})，需透過手動推送切換`
    );
    return;
  }

  lastPlaylistActionTime = 0;
  lastPlaylistActionSupported = false;
  safeSendRuntimeMessage({ type: 'BG_CLEAR_PLAYLIST_INTENT' });

  const cleanTarget = getCanonicalVideoUrl(currentHref);
  if (!cleanTarget || cleanTarget === lastAutoRedirectedUrl) return;
  lastAutoRedirectedUrl = cleanTarget;

  console.log(`[Syncine Playlist] 🎬 房主觸發清單/上下集跳轉 (${source}): ${cleanTarget}，即時廣播全房同步！`);
  chrome.runtime
    .sendMessage({
      type: 'BG_REDIRECT_ROOM',
      payload: { targetUrl: cleanTarget }
    })
    .then((res) => {
      if (res?.success) {
        roomState.currentUrl = cleanTarget;
        console.log(`[Syncine Playlist] ✅ 全房換集跳轉廣播成功: ${cleanTarget}`);
      } else if (lastAutoRedirectedUrl === cleanTarget) {
        lastAutoRedirectedUrl = '';
      }
    })
    .catch((err) => {
      if (lastAutoRedirectedUrl === cleanTarget) {
        lastAutoRedirectedUrl = '';
      }
      console.warn('[Syncine Playlist] 跳轉廣播失敗:', err);
    });
}

function handleUrlOrVideoChange(triggerSource: string): void {
  if (!roomState.isInRoom || !roomState.isHost) return;

  if (playlistCheckDebounceTimer) clearTimeout(playlistCheckDebounceTimer);
  playlistCheckDebounceTimer = setTimeout(() => {
    checkAndBroadcastPlaylistNavigation(triggerSource);
  }, 400);
}

// ----------------------------------------------------
// 7. MutationObserver、Watchdog 與生命週期啟動
// ----------------------------------------------------
function schedulePostUrlChangeReconcile(): void {
  if (postUrlChangeTimer) clearTimeout(postUrlChangeTimer);
  postUrlChangeTimer = setTimeout(() => {
    postUrlChangeTimer = null;
    if (!isSiteActive) return;
    const nextVideo = findVideoElement();
    if (nextVideo) attachVideoListeners(nextVideo);
    if (roomState.isInRoom) {
      if (roomState.isHost) {
        if (isCurrentActiveVideoTab()) {
          startHeartbeat();
        } else {
          stopHeartbeat();
        }
      } else {
        requestInitialSyncIfNeeded();
      }
    }
  }, 800);
}

function initObserver(): void {
  if (!hasDom) return;
  const v = findVideoElement();
  if (v) {
    attachVideoListeners(v);
  }

  if (!domObserver && document.body) {
    domObserver = new MutationObserver(() => {
      if (!isSiteActive) return;
      if (window.location.href !== lastObservedUrl) {
        lastObservedUrl = window.location.href;
        handleUrlOrVideoChange('MutationObserver URL Change');
        schedulePostUrlChangeReconcile();
      }

      const video = findVideoElement();
      if (video && video !== targetVideo) {
        attachVideoListeners(video);
      }
    });

    domObserver.observe(document.body, { childList: true, subtree: true });
  }
}

function queryInitialRoomState(): void {
  if (!hasDom || typeof chrome === 'undefined') return;
  if ((window.self !== window.top && !isAllowedPlayerFrame) || !isSiteActive) return;

  chrome.runtime.sendMessage({ type: 'GET_ROOM_STATE' }, (res) => {
    if (chrome.runtime.lastError) {
      console.warn('[Syncine ContentScript] queryInitialRoomState 異常:', chrome.runtime.lastError.message);
      return;
    }
    if (isAllowedPlayerFrame && res?.tabUrl) {
      parentTabUrl = res.tabUrl;
    }
    if (res?.roomState) {
      roomState = {
        roomId: res.roomState.roomId,
        isInRoom: true,
        isHost: res.roomState.isHost,
        allowGuestControl: res.roomState.allowGuestControl,
        currentUrl: res.roomState.currentUrl,
        guestAwaitingApproval: Boolean(res.roomState.guestAwaitingApproval)
      };
      // MPA 整頁重載意圖還原（如巴哈姆特動畫瘋換集刷新後自 chrome.storage.session 還原並自動廣播）
      if (
        isTopFrame &&
        roomState.isHost &&
        res.pendingPlaylistIntent &&
        typeof res.pendingPlaylistIntent.timestamp === 'number'
      ) {
        lastPlaylistActionTime = res.pendingPlaylistIntent.timestamp;
        lastPlaylistActionSupported = Boolean(res.pendingPlaylistIntent.confirmedSupported ?? true);
        handleUrlOrVideoChange(`MPA Restored Intent (${res.pendingPlaylistIntent.source || 'session'})`);
      }
      if (roomState.isHost && isCurrentActiveVideoTab()) {
        startHeartbeat();
      } else {
        stopHeartbeat();
        requestInitialSyncIfNeeded();
      }
    } else {
      roomState = { isInRoom: false, isHost: false, allowGuestControl: false, guestAwaitingApproval: false };
      lastInitSyncKey = '';
      lastAutoRedirectedUrl = '';
      hasReceivedInitialSync = false;
      clearInitSyncRetries();
      contentionDetector.reset();
      stopHeartbeat();
    }
  });
}

function startSyncWatchdog(): void {
  if (!hasDom) return;
  if (syncWatchdogTimer) clearInterval(syncWatchdogTimer);
  syncWatchdogTimer = setInterval(() => {
    if (!isExtensionContextValid()) {
      deactivateContentScript();
      return;
    }
    if (!isSiteActive) return;

    evaluateAdTransitionAndResync('watchdog');

    if (isTopFrame && window.location.href !== lastObservedUrl) {
      lastObservedUrl = window.location.href;
      handleUrlOrVideoChange('Watchdog URL Change');
      schedulePostUrlChangeReconcile();
    }

    const isTargetHidden = Boolean(
      targetVideo && (targetVideo.offsetWidth === 0 || targetVideo.offsetHeight === 0)
    );
    const needsRebind =
      !targetVideo ||
      !targetVideo.isConnected ||
      isAdVideoElement(targetVideo) ||
      (!targetVideo.currentSrc && !targetVideo.getAttribute('src') && targetVideo.readyState === 0);

    // 實證確認：Open ShadowRoot 內新增 <video> 不會觸發 document.body MutationObserver，且 play 事件 composed=false。
    // 當既有 targetVideo 處於暫停或隱藏狀態（如背景預覽片殘留 DOM），Watchdog 主動探測是否有更佳之可見播放中/已載入正片可安全切綁。
    const shouldProbeShadowUpgrade = !needsRebind && Boolean(targetVideo && (targetVideo.paused || isTargetHidden));

    if (needsRebind || shouldProbeShadowUpgrade) {
      const v = findVideoElement();
      const isStrictlyBetterCandidate =
        Boolean(v && v !== targetVideo) &&
        (needsRebind ||
          Boolean(
            v &&
              !v.paused &&
              v.readyState >= 1 &&
              v.offsetWidth > 0 &&
              v.offsetHeight > 0
          ) ||
          Boolean(
            v &&
              isTargetHidden &&
              v.offsetWidth > 0 &&
              v.offsetHeight > 0 &&
              (v.readyState >= 1 || Boolean(v.currentSrc || v.getAttribute('src')))
          ));

      if (v && isStrictlyBetterCandidate) {
        attachVideoListeners(v);
        if (roomState.isInRoom && roomState.isHost && isCurrentActiveVideoTab() && !heartbeatTimer) {
          startHeartbeat();
        }
      }
    }
  }, 1000);
}

function initPassiveInteractionListeners(): void {
  if (!hasDom || userInteractionListenerBound) return;
  userInteractionListenerBound = true;
  const markInput = () => {
    contentionDetector.markUserInteraction();
  };
  document.addEventListener('pointerdown', markInput, { capture: true, passive: true });
  document.addEventListener('keydown', markInput, { capture: true, passive: true });
}

function activateContentScript(): void {
  if (isInitialized || !isEligibleFrame) return;
  isInitialized = true;
  console.log('[Syncine ContentScript] 啟動同步服務');
  initPassiveInteractionListeners();
  if (isTopFrame) {
    setupKeepAlivePort();
  }
  if (isTopFrame || isAllowedPlayerFrame) {
    initPlaylistClickListeners();
  }
  initObserver();
  startSyncWatchdog();
  queryInitialRoomState();
}

function deactivateContentScript(): void {
  isSiteActive = false;
  isInitialized = false;
  lastInitSyncKey = '';
  lastAutoRedirectedUrl = '';
  hasReceivedInitialSync = false;
  clearInitSyncRetries();
  wasAdPlaying = false;
  lastPostAdResyncAt = 0;
  clearPostAdHostPushTimer();
  if (postUrlChangeTimer) {
    clearTimeout(postUrlChangeTimer);
    postUrlChangeTimer = null;
  }
  setUserSeekingState(false);
  contentionDetector.reset();
  stopHeartbeat();
  resetAntiOscillationState();
  if (syncWatchdogTimer) {
    clearInterval(syncWatchdogTimer);
    syncWatchdogTimer = null;
  }
  if (bufferingTimer) {
    clearTimeout(bufferingTimer);
    bufferingTimer = null;
  }
  if (domObserver) {
    domObserver.disconnect();
    domObserver = null;
  }
  if (keepAlivePort) {
    try {
      keepAlivePort.disconnect();
    } catch {
      // 忽略 Port 斷開異常
    }
    keepAlivePort = null;
  }
  roomState = { isInRoom: false, isHost: false, allowGuestControl: false, guestAwaitingApproval: false };
}

export function bootstrapContentScript(): void {
  if (!hasDom || typeof chrome === 'undefined') return;

  // 同擴充套件執行期防重複注入守衛：避免 manifest 注入與 SW 啟動/onInstalled 熱重注在同分頁重複註冊監聽器
  const currentRuntimeId = isExtensionContextValid() ? chrome.runtime.id : '';
  const winAny = window as any;
  if (
    currentRuntimeId &&
    winAny.__syncineBootstrappedRuntimeId === currentRuntimeId &&
    typeof winAny.__syncineIsAlive === 'function' &&
    winAny.__syncineIsAlive()
  ) {
    return;
  }
  if (currentRuntimeId) {
    winAny.__syncineBootstrappedRuntimeId = currentRuntimeId;
    winAny.__syncineIsAlive = () => isExtensionContextValid();
  }

  window.addEventListener('pagehide', (event) => {
    if (event.persisted && keepAlivePort) {
      try {
        keepAlivePort.disconnect();
      } catch {
        // 忽略斷開異常
      }
      keepAlivePort = null;
    }
  });

  window.addEventListener('pageshow', (event) => {
    if (event.persisted && isEligibleFrame && isSiteActive) {
      if (isTopFrame) setupKeepAlivePort();
      queryInitialRoomState();
    }
  });

  window.addEventListener('yt-navigate-finish', () => {
    if (!isSiteActive) return;
    handleUrlOrVideoChange('YouTube yt-navigate-finish');
    if (isTopFrame) {
      setTimeout(() => {
        if (!isTopFrame || !isSiteActive) return;
        initObserver();
        if (roomState.isInRoom) {
          if (roomState.isHost) {
            if (isCurrentActiveVideoTab()) {
              startHeartbeat();
            } else {
              stopHeartbeat();
            }
          } else {
            requestInitialSyncIfNeeded();
          }
        }
      }, 1000);
    }
  });

  window.addEventListener('popstate', () => {
    if (!isSiteActive) return;
    handleUrlOrVideoChange('popstate');
  });

  window.addEventListener('hashchange', () => {
    if (!isSiteActive) return;
    handleUrlOrVideoChange('hashchange');
  });

  const currentAdapter = resolvePlatformAdapter(window.location.hostname);
  if (currentAdapter?.enablePlayCaptureLock) {
    document.addEventListener(
      'play',
      (e) => {
        const el = e.target;
        if (el instanceof HTMLVideoElement) {
          if (currentAdapter.shouldIgnoreCapturePlay?.(el, window.location)) {
            return;
          }
          if (el !== targetVideo) {
            attachVideoListeners(el);
          }
        }
      },
      true
    );
  }

  chrome.runtime?.onMessage?.addListener((request, _sender, sendResponse) => {
    const { type, payload } = request || {};
    if (isAllowedPlayerFrame && typeof request?.parentTabUrl === 'string' && request.parentTabUrl) {
      parentTabUrl = request.parentTabUrl;
    }

    if (type === 'CS_PING') {
      sendResponse({ success: true, isSiteActive, url: window.location.href });
      return true;
    }
    if (type === 'CS_ACTIVATE_UNIVERSAL') {
      isSiteActive = true;
      activateContentScript();
      sendResponse({ success: true, isSiteActive: true });
      return true;
    }

    if (!isSiteActive && type !== 'SHOW_SECURITY_ALERT') {
      return false;
    }

    if (type === 'CS_SYNC_RECEIVED') {
      applySyncState(payload.data);
    } else if (type === 'CS_SYNC_SEQ_ACK') {
      applySyncSeqAck(payload);
    } else if (type === 'CS_ROOM_STATE_CHANGED') {
      if (payload) {
        const wasAwaitingApproval = Boolean(roomState.guestAwaitingApproval);
        const roomChanged = Boolean(roomState.roomId && payload.roomId && roomState.roomId !== payload.roomId);
        const roleChanged = roomState.isInRoom && roomState.isHost !== Boolean(payload.isHost);
        if (roomChanged) {
          lastAutoRedirectedUrl = '';
          resetAntiOscillationState();
        } else if (roleChanged) {
          pendingRemoteSeek = null;
        }
        if (lastAutoRedirectedUrl && payload.currentUrl && !isSameVideoOrWebsite(payload.currentUrl, lastAutoRedirectedUrl)) {
          lastAutoRedirectedUrl = '';
        }
        roomState = {
          roomId: payload.roomId,
          isInRoom: true,
          isHost: payload.isHost,
          allowGuestControl: payload.allowGuestControl,
          currentUrl: payload.currentUrl,
          guestAwaitingApproval: Boolean(payload.guestAwaitingApproval)
        };
        if (wasAwaitingApproval && !roomState.guestAwaitingApproval) {
          lastInitSyncKey = '';
        }
        if (!targetVideo || !targetVideo.isConnected) {
          const v = findVideoElement();
          if (v) attachVideoListeners(v);
        }
        if (roomState.isHost && isCurrentActiveVideoTab()) {
          startHeartbeat();
        } else {
          stopHeartbeat();
          requestInitialSyncIfNeeded();
        }
      } else {
        roomState = { isInRoom: false, isHost: false, allowGuestControl: false, guestAwaitingApproval: false };
        roomPlaybackState = 'IDLE';
        lastSyncedTime = 0;
        lastInitSyncKey = '';
        lastAutoRedirectedUrl = '';
        hasReceivedInitialSync = false;
        clearInitSyncRetries();
        wasAdPlaying = false;
        lastPostAdResyncAt = 0;
        clearPostAdHostPushTimer();
        hostStallActive = false;
        resetAntiOscillationState();
        contentionDetector.reset();
        if (bufferingTimer) {
          clearTimeout(bufferingTimer);
          bufferingTimer = null;
        }
        stopHeartbeat();
      }
    } else if (type === 'CS_REQUEST_CURRENT_STATE') {
      if (!targetVideo || !targetVideo.isConnected) {
        const v = findVideoElement();
        if (v) attachVideoListeners(v);
      }
      // 規格 BS-10：若房間已鎖定目標影片，僅允許該目標影片分頁回覆，杜絕房主雙分頁同時回覆打架
      const effectiveUrl = getEffectivePageUrl();
      const hasLockedRoomVideo = Boolean(roomState.currentUrl && !isNonVideoBrowsePage(roomState.currentUrl));
      const matchesLockedTarget = hasLockedRoomVideo
        ? isSameVideoOrWebsite(effectiveUrl, roomState.currentUrl)
        : isCurrentActiveVideoTab();
      if (targetVideo && roomState.isHost && matchesLockedTarget) {
        const isReconnectingPull = Boolean(payload?.isReconnecting);
        const effectivePaused = targetVideo.paused || hostStallActive;
        safeSendRuntimeMessage({
          type: 'BG_SYNC_STATE',
          targetGuestSocketId: payload?.targetGuestSocketId,
          data: {
            // 規格 BS-10：觀眾斷線回魂改以 HEARTBEAT 容差對齊，避免 0.5s 強制 Seek 造成觀影卡頓
            action: isReconnectingPull ? 'HEARTBEAT' : effectivePaused ? 'PAUSE' : 'PLAY',
            currentTime: targetVideo.currentTime,
            playbackRate: targetVideo.playbackRate,
            paused: effectivePaused,
            timestamp: Date.now(),
            videoUrl: getCurrentTabCanonicalUrl(),
            seq: lastAppliedSeq
          }
        });
      }
    } else if (type === 'CS_PERMISSION_UPDATED') {
      roomState.allowGuestControl = payload.allowGuestControl;
    } else if (type === 'CS_PLAYLIST_INTENT_SYNCED') {
      if (isTopFrame && roomState.isInRoom && roomState.isHost && typeof payload?.timestamp === 'number') {
        lastPlaylistActionTime = Math.max(lastPlaylistActionTime, payload.timestamp);
        lastPlaylistActionSupported = Boolean(payload?.confirmedSupported ?? true);
        // 若頂層 SPA 網址已先於跨 Frame 意圖切換完成，立即補觸發導航檢查；若尚未切換則因 currentVideoId === roomVideoId 無副作用
        handleUrlOrVideoChange('Cross-Frame Playlist Intent Synced');
      }
    } else if (type === 'CS_PARENT_URL_UPDATED') {
      const nextParentUrl = payload?.parentTabUrl || request?.parentTabUrl;
      if (isAllowedPlayerFrame && typeof nextParentUrl === 'string' && nextParentUrl) {
        parentTabUrl = nextParentUrl;
        if (roomState.isInRoom) {
          if (roomState.isHost) {
            if (isCurrentActiveVideoTab()) {
              startHeartbeat();
            } else {
              stopHeartbeat();
            }
          } else {
            lastInitSyncKey = '';
            requestInitialSyncIfNeeded();
          }
        }
      }
    } else if (type === 'SHOW_SECURITY_ALERT') {
      if (!isTopFrame) return false;
      const targetUrl = payload?.url || '';
      const now = Date.now();
      if (isShowingSecurityAlert || (targetUrl === lastAlertedSecurityUrl && now - lastAlertedSecurityTime < 15000)) {
        console.warn('[Syncine ContentScript] 抑制重複彈出之資安警告視窗:', targetUrl);
        sendResponse?.({ received: true, suppressed: true });
        return true;
      }

      isShowingSecurityAlert = true;
      lastAlertedSecurityUrl = targetUrl;
      lastAlertedSecurityTime = now;

      try {
        const alertMsg = getStandaloneText('ERR_UNAUTHORIZED_URL');
        const rawVer = typeof payload?.version === 'string' ? payload.version.replace(/^v+/, '') : '';
        const ver = rawVer ? ` [Syncine v${rawVer}]` : '';
        alert(`${alertMsg}${ver}\n(${targetUrl})`);
      } finally {
        setTimeout(() => {
          isShowingSecurityAlert = false;
        }, 500);
      }
    }

    sendResponse?.({ received: true });
    return true;
  });

  if (isEligibleFrame) {
    if (isSiteActive) {
      activateContentScript();
    } else if (isTopFrame) {
      chrome.storage?.local?.get(['syncine_unlock_candidates'], (res) => {
        if (
          res?.syncine_unlock_candidates &&
          (isPlatformDomainPermitted(window.location.href) ||
            isPlatformPermitted(window.location.href) ||
            isUniversalSupportedUrl(window.location.href))
        ) {
          isSiteActive = true;
          activateContentScript();
        }
      });
    }

    if (isTopFrame && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.syncine_unlock_candidates) {
          const unlocked = Boolean(changes.syncine_unlock_candidates.newValue);
          if (
            unlocked &&
            (isPlatformDomainPermitted(window.location.href) ||
              isPlatformPermitted(window.location.href) ||
              isUniversalSupportedUrl(window.location.href))
          ) {
            isSiteActive = true;
            activateContentScript();
          } else if (!unlocked && !isPlatformDomainActive(window.location.href, false)) {
            deactivateContentScript();
          }
        }
      });
    }
  }
}
