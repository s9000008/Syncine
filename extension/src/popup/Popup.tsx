import React, { useState, useEffect, useRef } from 'react';
import { Film, MessageSquarePlus, PanelRightOpen } from 'lucide-react';
import {
  RoomStateInfo,
  ConnectionMode,
  DetectedShareCodeType,
  DiagnosticReportRequestPayload,
  ReportCategory,
  UnifiedDiagnosticReport,
  getCanonicalVideoUrl,
  getVideoIdentifier,
  isNonVideoBrowsePage
} from '../types/protocol';
import {
  isPlatformActive,
  isPlatformDomainPermitted,
  isUniversalSupportedUrl,
  getPlatformByUrl,
  getHighRiskPlatform
} from '../platforms';
import { DEFAULT_SERVER_URL } from '../config';
import { useTranslation } from '../locales';
import { LanguageSelector } from '../components/LanguageSelector';
import { ThemeSelector } from '../components/ThemeSelector';
import { parseConnectionCode } from '../utils/connectionParser';
import { CHROME_STORE_URL, PLATFORM_TAB_STATUS_KEY_MAP } from './constants';
import { TabStatusBanner } from './components/TabStatusBanner';
import { DiagnosticActions } from './components/DiagnosticActions';
import { ContentionAlertBanner } from './components/ContentionAlertBanner';
import { ConnectionModeCard } from './components/ConnectionModeCard';
import { ActiveRoomPanel } from './components/ActiveRoomPanel';
import { IssueReportModal } from './components/IssueReportModal';
import { buildUnifiedDiagnosticReport } from '../background/modules/diagnostics';
import { sanitizeLog } from '../utils/sanitize';

export interface PopupProps {
  layout?: 'popup' | 'sidepanel';
  onSwitchToLocalStream?: (joinRoomId?: string) => void;
}

export default function Popup({ layout = 'popup', onSwitchToLocalStream }: PopupProps = {}) {
  const { t, translateReturnCode, language } = useTranslation();
  const isSidePanelLayout = layout === 'sidepanel';

  const [activeTab, setActiveTab] = useState<'create' | 'join'>('join');
  const [roomState, setRoomState] = useState<RoomStateInfo | null>(null);
  const [, setUserId] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  // 連線選項模組狀態 (預設為 P2P 端對端直連)
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>('P2P');
  const [customServerUrl, setCustomServerUrl] = useState<string>('');
  const [shareCodeInput, setShareCodeInput] = useState<string>('');
  const [compositeCode, setCompositeCode] = useState<string>('');
  const [detectedCodeInfo, setDetectedCodeInfo] = useState<{
    detectedType: DetectedShareCodeType;
    isLegacy: boolean;
  } | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastErrorCode, setLastErrorCode] = useState<string | null>(null);
  const [diagnosticToast, setDiagnosticToast] = useState<boolean>(false);
  const [diagnosticTruncated, setDiagnosticTruncated] = useState<boolean>(false);
  const [isReportModalOpen, setIsReportModalOpen] = useState<boolean>(false);
  const [reportModalCategory, setReportModalCategory] = useState<ReportCategory>('P2P_CONNECTION');
  const [reportUserSummary, setReportUserSummary] = useState<string>('');
  const [modalToast, setModalToast] = useState<{ visible: boolean; truncated: boolean }>({
    visible: false,
    truncated: false
  });
  const [activeTabUrl, setActiveTabUrl] = useState<string>('');
  const [activeTabFaviconUrl, setActiveTabFaviconUrl] = useState<string>('');
  const [syncedTabFaviconUrl, setSyncedTabFaviconUrl] = useState<string>('');
  const [headerIconFailed, setHeaderIconFailed] = useState<boolean>(false);
  const [serverHealth, setServerHealth] = useState<'CHECKING' | 'ONLINE' | 'OFFLINE'>('CHECKING');
  const [candidatesUnlocked, setCandidatesUnlocked] = useState<boolean>(false);
  const [defaultAllowGuestControl, setDefaultAllowGuestControl] = useState<boolean>(false);
  const [syncTabStatus, setSyncTabStatus] = useState<'IDLE' | 'SYNCING' | 'SUCCESS'>('IDLE');
  const [syncedVideoSummary, setSyncedVideoSummary] = useState<string>('');
  const [, setVersionClicks] = useState<number>(0);
  const [unlockToast, setUnlockToast] = useState<string | null>(null);
  const [isVersionHovered, setIsVersionHovered] = useState<boolean>(false);

  const versionClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unlockToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncTabCooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome?.storage?.local) {
      chrome.storage.local.get(['syncine_unlock_candidates', 'syncine_default_allow_guest_control'], (res) => {
        if (res && typeof res.syncine_unlock_candidates === 'boolean') {
          setCandidatesUnlocked(res.syncine_unlock_candidates);
        }
        if (res && typeof res.syncine_default_allow_guest_control === 'boolean') {
          setDefaultAllowGuestControl(res.syncine_default_allow_guest_control);
        }
      });
    }
    if (typeof chrome !== 'undefined' && chrome?.storage?.onChanged) {
      const listener = (changes: any, area: string) => {
        if (area === 'local' && changes.syncine_unlock_candidates) {
          setCandidatesUnlocked(Boolean(changes.syncine_unlock_candidates.newValue));
        }
        if (area === 'local' && changes.syncine_default_allow_guest_control) {
          setDefaultAllowGuestControl(Boolean(changes.syncine_default_allow_guest_control.newValue));
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => chrome.storage.onChanged.removeListener(listener);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (versionClickTimerRef.current) clearTimeout(versionClickTimerRef.current);
      if (unlockToastTimerRef.current) clearTimeout(unlockToastTimerRef.current);
      if (syncTabCooldownTimerRef.current) clearTimeout(syncTabCooldownTimerRef.current);
    };
  }, []);

  const handleVersionTripleClick = () => {
    if (versionClickTimerRef.current) {
      clearTimeout(versionClickTimerRef.current);
      versionClickTimerRef.current = null;
    }

    setVersionClicks((prev) => {
      const next = prev + 1;
      if (next >= 3) {
        const newUnlocked = !candidatesUnlocked;
        setCandidatesUnlocked(newUnlocked);
        if (typeof chrome !== 'undefined' && chrome?.storage?.local) {
          chrome.storage.local.set({ syncine_unlock_candidates: newUnlocked });
        }
        setUnlockToast(newUnlocked ? t.tabStatus.unlockToastOn : t.tabStatus.unlockToastOff);
        if (unlockToastTimerRef.current) clearTimeout(unlockToastTimerRef.current);
        unlockToastTimerRef.current = setTimeout(() => {
          setUnlockToast(null);
          unlockToastTimerRef.current = null;
        }, 2500);
        return 0;
      }

      versionClickTimerRef.current = setTimeout(() => {
        setVersionClicks(0);
        versionClickTimerRef.current = null;
      }, 1500);
      return next;
    });
  };

  const getVersion = (): string => {
    if (typeof chrome !== 'undefined' && chrome?.runtime?.getManifest) {
      const manifestVersion = chrome.runtime.getManifest()?.version;
      if (manifestVersion) return `v${manifestVersion}`;
    }
    return t.app.defaultVersion;
  };

  // 僅在使用者選擇「預設中繼伺服器 (DEFAULT)」時才探測官方伺服器健康狀態，杜絕非必要背景連線
  useEffect(() => {
    if (connectionMode !== 'DEFAULT') return;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);
    setServerHealth('CHECKING');

    fetch(`${DEFAULT_SERVER_URL}/health`, { signal: controller.signal })
      .then((res) => {
        setServerHealth(res.ok ? 'ONLINE' : 'OFFLINE');
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setServerHealth('OFFLINE');
        }
      })
      .finally(() => {
        clearTimeout(timeoutId);
      });

    return () => {
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, [connectionMode]);

  useEffect(() => {
    chrome.tabs?.query?.({ active: true, currentWindow: true }, (tabs) => {
      const curTab = tabs[0];
      if (curTab?.favIconUrl) {
        setActiveTabFaviconUrl(curTab.favIconUrl);
      }
      if (curTab?.url) {
        setActiveTabUrl(curTab.url);
        if (curTab.id && (curTab.url.startsWith('http://') || curTab.url.startsWith('https://'))) {
          chrome.storage?.local?.get(['syncine_unlock_candidates'], (res) => {
            if (
              res?.syncine_unlock_candidates &&
              curTab.id &&
              curTab.url &&
              (isUniversalSupportedUrl(curTab.url) || isPlatformDomainPermitted(curTab.url))
            ) {
              chrome.tabs.sendMessage(curTab.id, { type: 'CS_PING' }, (pingRes) => {
                if (chrome.runtime.lastError || !pingRes) {
                  if ((chrome as any)?.scripting?.executeScript) {
                    (chrome as any).scripting
                      .executeScript({
                        target: { tabId: curTab.id },
                        files: ['content.js']
                      })
                      .then(() => {
                        setTimeout(() => {
                          chrome.tabs.sendMessage(curTab.id!, { type: 'CS_ACTIVATE_UNIVERSAL' }).catch(() => {});
                        }, 120);
                      })
                      .catch(() => {});
                  }
                }
              });
            }
          });
        }
      }
    });

    chrome.runtime?.sendMessage?.({ type: 'GET_ROOM_STATE' }, (res) => {
      if (res?.roomState) {
        setRoomState(res.roomState);
        if (res.roomState.compositeCode) {
          setCompositeCode(res.roomState.compositeCode);
        }
      }
      if (res?.compositeCode) {
        setCompositeCode(res.compositeCode);
      }
      if (res?.userId) {
        setUserId(res.userId);
      }
    });

    const handleMessage = (msg: any) => {
      if (msg.type === 'CS_ROOM_STATE_CHANGED') {
        setRoomState(msg.payload);
        if (msg.payload?.compositeCode) {
          setCompositeCode(msg.payload.compositeCode);
        }
      } else if (msg.type === 'CS_CONNECTION_STATUS_CHANGED') {
        if (msg.payload?.error || msg.payload?.code) {
          const code = msg.payload.code || msg.payload.error;
          setLastErrorCode(code);
          setErrorMessage(translateReturnCode(code));
        }
      }
    };
    chrome.runtime?.onMessage?.addListener(handleMessage);
    return () => {
      chrome.runtime?.onMessage?.removeListener(handleMessage);
    };
  }, [translateReturnCode]);

  const currentPlatform = getPlatformByUrl(activeTabUrl);
  const isTargetSite = isPlatformActive(activeTabUrl, candidatesUnlocked);
  const syncedUrl = roomState?.currentUrl || '';
  const isSyncedTargetSite = Boolean(syncedUrl && isPlatformActive(syncedUrl, candidatesUnlocked));

  const sanitizeFaviconUrl = (rawUrl?: string): string => {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (trimmed.startsWith('data:image/')) return trimmed;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.href;
      }
    } catch {
      return '';
    }
    return '';
  };

  useEffect(() => {
    if (!isSyncedTargetSite || !syncedUrl) {
      setSyncedTabFaviconUrl('');
      return;
    }

    let cancelled = false;
    let syncedVideoId: string | null = null;
    let syncedHostname = '';
    let syncedOrigin = '';
    try {
      syncedVideoId = getVideoIdentifier(syncedUrl);
      const parsed = new URL(syncedUrl);
      syncedHostname = parsed.hostname;
      syncedOrigin = parsed.origin;
    } catch {
      setSyncedTabFaviconUrl('');
      return;
    }

    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      chrome.tabs.query({}, (tabs) => {
        if (cancelled || chrome.runtime?.lastError || !Array.isArray(tabs)) return;

        const exactMatch = tabs.find((tab) => {
          if (!tab?.url || !tab?.favIconUrl || !syncedVideoId) return false;
          try {
            return getVideoIdentifier(tab.url) === syncedVideoId;
          } catch {
            return false;
          }
        });
        const hostMatch =
          exactMatch ||
          tabs.find((tab) => {
            if (!tab?.url || !tab?.favIconUrl) return false;
            try {
              return new URL(tab.url).hostname === syncedHostname;
            } catch {
              return false;
            }
          });

        const safeTabIcon = sanitizeFaviconUrl(hostMatch?.favIconUrl);
        if (safeTabIcon) {
          setSyncedTabFaviconUrl(safeTabIcon);
        } else if (syncedOrigin.startsWith('https://')) {
          setSyncedTabFaviconUrl(`${syncedOrigin}/favicon.ico`);
        } else {
          setSyncedTabFaviconUrl('');
        }
      });
    } else if (syncedOrigin.startsWith('https://')) {
      setSyncedTabFaviconUrl(`${syncedOrigin}/favicon.ico`);
    }

    return () => {
      cancelled = true;
    };
  }, [isSyncedTargetSite, syncedUrl]);

  const defaultBrandIconUrl =
    typeof chrome !== 'undefined' && chrome?.runtime?.getURL
      ? chrome.runtime.getURL('icons/icon128.png')
      : '/icons/icon128.png';

  const safeActiveFavicon = isTargetSite ? sanitizeFaviconUrl(activeTabFaviconUrl) : '';
  const safeSyncedFavicon = isSyncedTargetSite ? sanitizeFaviconUrl(syncedTabFaviconUrl) : '';
  const candidateSiteIconUrl = safeActiveFavicon || safeSyncedFavicon;
  const isShowingSiteIcon = Boolean(candidateSiteIconUrl && !headerIconFailed);
  const syncedPlatformName = syncedUrl ? getPlatformByUrl(syncedUrl)?.name : '';

  useEffect(() => {
    setHeaderIconFailed(false);
  }, [candidateSiteIconUrl]);
  const activeStatusKey = isTargetSite && currentPlatform ? PLATFORM_TAB_STATUS_KEY_MAP[currentPlatform.id] : undefined;
  let displaySiteName = currentPlatform ? currentPlatform.name : '';
  if (!displaySiteName && activeTabUrl) {
    const highRisk = getHighRiskPlatform(activeTabUrl);
    if (highRisk) {
      displaySiteName = highRisk.name;
    } else {
      try {
        const parsed = new URL(activeTabUrl);
        displaySiteName = parsed.hostname.replace(/^www\./, '');
      } catch {
        displaySiteName = 'Universal';
      }
    }
  }

  const headerIconTitle = isShowingSiteIcon
    ? (safeActiveFavicon ? displaySiteName : syncedPlatformName) || t.app.name
    : t.app.name;

  const tabStatusLabel = isTargetSite
    ? activeStatusKey
      ? t.tabStatus[activeStatusKey]
      : t.tabStatus.genericModeConnected(displaySiteName)
    : t.tabStatus.notSupported;
  const tabStatusTooltip = isTargetSite ? tabStatusLabel : t.tabStatus.supportedTooltip;

  const safeSendMessage = (message: any, callback?: (res: any) => void) => {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      try {
        chrome.runtime.sendMessage(message, callback);
      } catch (e) {
        console.warn('[Popup] sendMessage 失敗:', e);
        if (callback) callback({ success: false, error: 'ERR_SEND_MESSAGE_FAILED' });
      }
    } else if (callback) {
      callback({ success: true, roomState: null });
    }
  };

  const handleCreateRoom = () => {
    setLoading(true);
    setErrorMessage(null);
    setLastErrorCode(null);

    let targetServerUrl = DEFAULT_SERVER_URL;
    if (connectionMode === 'CUSTOM_IP') {
      let input = customServerUrl.trim();
      if (!input) {
        setLastErrorCode('ERR_CUSTOM_IP_REQUIRED');
        setErrorMessage(translateReturnCode('ERR_CUSTOM_IP_REQUIRED'));
        setLoading(false);
        return;
      }
      if (!input.startsWith('http://') && !input.startsWith('https://')) {
        input = (input.includes('localhost') || input.includes('127.0.0.1') ? 'http://' : 'https://') + input;
      }
      targetServerUrl = input;
    }

    const isValidWebUrl = activeTabUrl && (activeTabUrl.startsWith('http://') || activeTabUrl.startsWith('https://'));
    safeSendMessage(
      {
        type: 'BG_CREATE_ROOM',
        payload: {
          currentUrl: isValidWebUrl ? getCanonicalVideoUrl(activeTabUrl) : '',
          mode: connectionMode,
          customServerUrl: connectionMode === 'CUSTOM_IP' ? targetServerUrl : undefined,
          language,
          allowUniversal: candidatesUnlocked,
          allowGuestControl: defaultAllowGuestControl
        }
      },
      (res) => {
        setLoading(false);
        if (res?.success) {
          setRoomState(res.roomState);
          setCompositeCode(res.compositeCode);
        } else {
          const code = res?.code || res?.error || 'ERR_P2P_SIGNAL_FAILED';
          setLastErrorCode(code);
          setErrorMessage(translateReturnCode(code, t.returnCodes.ERR_P2P_SIGNAL_FAILED));
        }
      }
    );
  };

  const handleShareCodeChange = (input: string) => {
    setShareCodeInput(input);
    if (errorMessage) {
      setErrorMessage(null);
      setLastErrorCode(null);
    }
    if (!input.trim()) {
      setDetectedCodeInfo(null);
      return;
    }

    const parsed = parseConnectionCode(input, connectionMode, DEFAULT_SERVER_URL);
    setDetectedCodeInfo({
      detectedType: parsed.detectedType,
      isLegacy: parsed.isLegacy
    });

    if (parsed.detectedType === 'P2P' || parsed.detectedType === 'P2P_LOCAL_STREAM') {
      if (connectionMode !== 'P2P') setConnectionMode('P2P');
    } else if (parsed.detectedType === 'DEFAULT') {
      if (connectionMode !== 'DEFAULT') setConnectionMode('DEFAULT');
    } else if (parsed.detectedType === 'CUSTOM_IP' || parsed.detectedType === 'LEGACY_COMPOSITE') {
      if (parsed.mode === 'CUSTOM_IP') {
        if (connectionMode !== 'CUSTOM_IP') setConnectionMode('CUSTOM_IP');
        if (parsed.serverUrl && parsed.serverUrl !== DEFAULT_SERVER_URL) {
          setCustomServerUrl(parsed.serverUrl);
        }
      } else if (parsed.mode === 'DEFAULT') {
        if (connectionMode !== 'DEFAULT') setConnectionMode('DEFAULT');
      }
    }
  };

  const handleJoinRoom = () => {
    const input = shareCodeInput.trim();
    if (!input) return;

    const parsed = parseConnectionCode(input, connectionMode, DEFAULT_SERVER_URL);
    if (!parsed.roomId || !/^[A-Z0-9]{6}$/i.test(parsed.roomId)) {
      setLastErrorCode('ERR_INVALID_CODE');
      setErrorMessage(translateReturnCode('ERR_INVALID_CODE'));
      return;
    }

    // Syncine 3.0.0 試驗：識別到 P2P-LS 本地放映室邀請碼時，直接導向本地放映室與右側列
    if (parsed.detectedType === 'P2P_LOCAL_STREAM') {
      if (onSwitchToLocalStream) {
        onSwitchToLocalStream(parsed.roomId);
      } else {
        safeSendMessage({
          type: 'BG_OPEN_THEATER',
          payload: { role: 'guest', roomId: parsed.roomId, forceReload: true }
        });
        openSidePanelFromGesture();
      }
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    setLastErrorCode(null);

    safeSendMessage(
      {
        type: 'BG_JOIN_ROOM',
        payload: { shareCode: input, mode: parsed.mode, language }
      },
      (res) => {
        setLoading(false);
        if (res?.success) {
          setRoomState(res.roomState);
        } else {
          const code = res?.code || res?.error || 'ERR_INVALID_CODE';
          setLastErrorCode(code);
          setErrorMessage(translateReturnCode(code, t.returnCodes.ERR_INVALID_CODE));
        }
      }
    );
  };

  const handleApproveRequest = (requestId: string) => {
    safeSendMessage({ type: 'BG_APPROVE_JOIN_REQUEST', payload: { requestId } });
  };

  const handleRejectRequest = (requestId: string) => {
    safeSendMessage({ type: 'BG_REJECT_JOIN_REQUEST', payload: { requestId } });
  };

  const handleApproveAll = () => {
    if (!roomState?.pendingJoinRequests) return;
    roomState.pendingJoinRequests.forEach((req) => handleApproveRequest(req.requestId));
  };

  const handleLeaveRoom = () => {
    safeSendMessage({ type: 'BG_LEAVE_ROOM' }, () => {
      setRoomState(null);
      setCompositeCode('');
      setShareCodeInput('');
      setErrorMessage(null);
      setLastErrorCode(null);
      setActiveTab('join');
    });
  };

  const handleTogglePermission = (allow: boolean) => {
    safeSendMessage({ type: 'BG_TOGGLE_PERMISSION', payload: { allowGuestControl: allow } }, () => {
      if (roomState) {
        setRoomState({ ...roomState, allowGuestControl: allow });
      }
    });
  };

  const handleDefaultAllowGuestControlChange = (checked: boolean) => {
    setDefaultAllowGuestControl(checked);
    if (typeof chrome !== 'undefined' && chrome?.storage?.local) {
      chrome.storage.local.set({ syncine_default_allow_guest_control: checked });
    }
  };

  const formatDesensitizedVideoSummary = (rawUrl?: string): string => {
    if (!rawUrl || !rawUrl.trim() || isNonVideoBrowsePage(rawUrl)) return '';
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      const matchedPlatform = getPlatformByUrl(rawUrl);
      const siteLabel = matchedPlatform ? matchedPlatform.name : parsed.hostname.replace(/^www\./, '');
      const videoId = getVideoIdentifier(rawUrl);
      if (videoId && videoId.includes(':') && !videoId.startsWith('http://') && !videoId.startsWith('https://')) {
        const cleanId = videoId.slice(videoId.indexOf(':') + 1).slice(0, 28);
        return cleanId ? `${siteLabel} • ${cleanId}` : siteLabel;
      }
      const segments = parsed.pathname.split('/').filter(Boolean);
      const tailSeg = segments.length > 0 ? segments[segments.length - 1].slice(0, 24) : '';
      return tailSeg ? `${siteLabel} • ${tailSeg}` : siteLabel;
    } catch {
      return '';
    }
  };

  const canSyncCurrentTab = Boolean(
    isTargetSite &&
      activeTabUrl &&
      (activeTabUrl.startsWith('http://') || activeTabUrl.startsWith('https://')) &&
      !isNonVideoBrowsePage(activeTabUrl)
  );

  const handleSyncCurrentTab = () => {
    if (!canSyncCurrentTab || syncTabStatus !== 'IDLE') return;
    const cleanTargetUrl = getCanonicalVideoUrl(activeTabUrl);
    const summary = formatDesensitizedVideoSummary(cleanTargetUrl);
    setSyncTabStatus('SYNCING');
    safeSendMessage(
      {
        type: 'BG_REDIRECT_ROOM',
        payload: {
          targetUrl: cleanTargetUrl,
          allowUniversal: candidatesUnlocked
        }
      },
      (res) => {
        if (res?.success === false) {
          setSyncTabStatus('IDLE');
          const code = res?.code || res?.error || 'ERR_UNAUTHORIZED_URL';
          setLastErrorCode(code);
          setErrorMessage(translateReturnCode(code));
          return;
        }
        setSyncedVideoSummary(summary);
        setSyncTabStatus('SUCCESS');
        setRoomState((prev) => (prev ? { ...prev, currentUrl: cleanTargetUrl } : prev));
        if (syncTabCooldownTimerRef.current) clearTimeout(syncTabCooldownTimerRef.current);
        syncTabCooldownTimerRef.current = setTimeout(() => {
          setSyncTabStatus('IDLE');
          syncTabCooldownTimerRef.current = null;
        }, 2000);
      }
    );
  };

  const handleNavigateToRoomVideo = () => {
    if (!roomState?.currentUrl) return;
    safeSendMessage({ type: 'BG_NAVIGATE_TO_ROOM_VIDEO' }, (res) => {
      if (res?.success && res?.targetUrl) {
        setActiveTabUrl(res.targetUrl);
      } else if (res?.success === false) {
        const code = res?.code || res?.error || 'ERR_UNAUTHORIZED_URL';
        setLastErrorCode(code);
        setErrorMessage(translateReturnCode(code));
      }
    });
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const getPureActiveHostname = (): string => {
    if (!activeTabUrl) return 'unknown';
    try {
      const parsed = new URL(activeTabUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'unknown';
      return parsed.hostname.toLowerCase().replace(/[^a-z0-9.-]/g, '').slice(0, 64) || 'unknown';
    } catch {
      return 'unknown';
    }
  };

  const inferCategoryByCode = (code?: string, explicitCat?: ReportCategory): ReportCategory => {
    if (explicitCat) return explicitCat;
    const upper = (code || '').toUpperCase();
    if (upper === 'ERR_PLAYBACK_CONTENTION') return 'PLATFORM_COMPAT';
    if (upper.startsWith('ERR_P2P') || upper.startsWith('ERR_SERVER') || upper === 'ERR_NETWORK_DISCONNECTED') {
      return 'P2P_CONNECTION';
    }
    return 'SYNC_BEHAVIOR';
  };

  const fetchDiagnosticReport = (
    callback: (data: UnifiedDiagnosticReport) => void,
    options?: DiagnosticReportRequestPayload | string
  ) => {
    const reqObj: DiagnosticReportRequestPayload =
      typeof options === 'string' ? { errorCode: options } : options || {};
    const effectiveCode =
      reqObj.errorCode ||
      lastErrorCode ||
      (roomState?.playbackConflict?.detected ? 'ERR_PLAYBACK_CONTENTION' : undefined);
    const activeMode: ConnectionMode = reqObj.mode || roomState?.mode || connectionMode || 'P2P';
    const pureHost = reqObj.hostname || getPureActiveHostname();
    const detectedPlatformId = reqObj.platformId || currentPlatform?.id || (isTargetSite ? 'universal' : 'unknown');
    const effectiveSummary =
      typeof reqObj.userSummary === 'string' ? reqObj.userSummary.trim() : reportUserSummary.trim();
    const sanitizedSummary = effectiveSummary ? sanitizeLog(effectiveSummary, 200) : '';
    const inferredCat = inferCategoryByCode(effectiveCode, reqObj.category);

    const buildLocalGuaranteedReport = (): UnifiedDiagnosticReport => {
      return buildUnifiedDiagnosticReport({
        roomState: roomState ? { ...roomState, mode: roomState.mode || activeMode } : null,
        category: inferredCat,
        mode: activeMode,
        errorCode: effectiveCode,
        hostname: pureHost,
        platformId: detectedPlatformId,
        isSupportedSite: typeof reqObj.isSupportedSite === 'boolean' ? reqObj.isSupportedSite : isTargetSite,
        userSummary: sanitizedSummary,
        extensionVersion: getVersion().replace(/^v/i, '')
      });
    };

    safeSendMessage(
      {
        type: 'GET_DIAGNOSTIC_REPORT',
        payload: {
          category: inferredCat,
          mode: activeMode,
          errorCode: effectiveCode,
          hostname: pureHost,
          platformId: detectedPlatformId,
          isSupportedSite: typeof reqObj.isSupportedSite === 'boolean' ? reqObj.isSupportedSite : isTargetSite,
          userSummary: sanitizedSummary
        }
      },
      (res) => {
        if (res?.success && res.data) {
          const remoteReport = res.data as UnifiedDiagnosticReport;
          const missingSummary =
            Boolean(sanitizedSummary) && !String(remoteReport.markdownReport || '').includes(sanitizedSummary);
          const mismatchedCategory = remoteReport.category !== inferredCat;
          if (missingSummary || mismatchedCategory) {
            callback(buildLocalGuaranteedReport());
            return;
          }
          callback(remoteReport);
        } else {
          callback(buildLocalGuaranteedReport());
        }
      }
    );
  };

  const handleCopyContentionReport = () => {
    fetchDiagnosticReport(
      (data) => {
        navigator.clipboard?.writeText(data.markdownReport).catch(() => {});
      },
      { category: 'PLATFORM_COMPAT', errorCode: 'ERR_PLAYBACK_CONTENTION' }
    );
  };

  const handleReportContentionGithub = () => {
    fetchDiagnosticReport(
      (data) => {
        navigator.clipboard?.writeText(data.markdownReport).catch(() => {});
        chrome.tabs?.create?.({ url: data.githubIssueUrl });
      },
      { category: 'PLATFORM_COMPAT', errorCode: 'ERR_PLAYBACK_CONTENTION' }
    );
  };

  const handleDismissContention = () => {
    safeSendMessage({ type: 'BG_DISMISS_PLAYBACK_CONFLICT' }, () => {
      setRoomState((prev) =>
        prev?.playbackConflict
          ? { ...prev, playbackConflict: { ...prev.playbackConflict, dismissed: true } }
          : prev
      );
    });
  };

  const handleReportToGitHub = () => {
    const autoCat = inferCategoryByCode(lastErrorCode || undefined);
    fetchDiagnosticReport(
      ({ markdownReport, githubIssueUrl, truncated }) => {
        navigator.clipboard?.writeText(markdownReport).catch(() => {});
        chrome.tabs?.create?.({ url: githubIssueUrl });
        setDiagnosticTruncated(Boolean(truncated));
        setDiagnosticToast(true);
        setTimeout(() => setDiagnosticToast(false), 3500);
      },
      { category: autoCat, errorCode: lastErrorCode || undefined }
    );
  };

  const handleCopyDiagnosticReport = () => {
    const autoCat = inferCategoryByCode(lastErrorCode || undefined);
    fetchDiagnosticReport(
      ({ markdownReport }) => {
        navigator.clipboard?.writeText(markdownReport).then(() => {
          setDiagnosticTruncated(false);
          setDiagnosticToast(true);
          setTimeout(() => setDiagnosticToast(false), 2500);
        });
      },
      { category: autoCat, errorCode: lastErrorCode || undefined }
    );
  };

  const resolveDefaultCategoryByMode = (): ReportCategory => {
    if (roomState?.playbackConflict?.detected) return 'PLATFORM_COMPAT';
    if (lastErrorCode) return inferCategoryByCode(lastErrorCode);
    const activeMode = roomState?.mode || connectionMode;
    if (roomState && roomState.connectionStatus === 'CONNECTED' && !roomState.guestAwaitingApproval) {
      return 'SYNC_BEHAVIOR';
    }
    if (activeMode === 'P2P' || activeMode === 'DEFAULT' || activeMode === 'CUSTOM_IP') {
      return 'P2P_CONNECTION';
    }
    return 'SYNC_BEHAVIOR';
  };

  const handleOpenIssueReporter = (preferredCategory?: ReportCategory) => {
    setReportModalCategory(preferredCategory || resolveDefaultCategoryByMode());
    setIsReportModalOpen(true);
  };

  const handleSubmitModalToGitHub = (params: { category: ReportCategory; userSummary: string }) => {
    fetchDiagnosticReport(
      ({ markdownReport, githubIssueUrl, truncated }) => {
        navigator.clipboard?.writeText(markdownReport).catch(() => {});
        chrome.tabs?.create?.({ url: githubIssueUrl });
        setModalToast({ visible: true, truncated: Boolean(truncated) });
        setTimeout(() => {
          setModalToast({ visible: false, truncated: false });
        }, 3500);
      },
      {
        category: params.category,
        userSummary: params.userSummary,
        hostname: getPureActiveHostname(),
        platformId: currentPlatform?.id || (isTargetSite ? 'universal' : 'unknown'),
        isSupportedSite: isTargetSite
      }
    );
  };

  const handleCopyModalReportOnly = (params: { category: ReportCategory; userSummary: string }) => {
    fetchDiagnosticReport(
      ({ markdownReport }) => {
        navigator.clipboard?.writeText(markdownReport).catch(() => {});
        setModalToast({ visible: true, truncated: false });
        setTimeout(() => {
          setModalToast({ visible: false, truncated: false });
        }, 2500);
      },
      {
        category: params.category,
        userSummary: params.userSummary,
        hostname: getPureActiveHostname(),
        platformId: currentPlatform?.id || (isTargetSite ? 'universal' : 'unknown'),
        isSupportedSite: isTargetSite
      }
    );
  };

  const openSidePanelFromGesture = (initialTab?: 'web' | 'local') => {
    if (initialTab && typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ syncine_sidepanel_initial_tab: initialTab });
    }
    const sidePanelApi = typeof chrome !== 'undefined' ? (chrome as any)?.sidePanel : undefined;
    if (sidePanelApi?.open && chrome.windows?.getCurrent) {
      chrome.windows.getCurrent((win) => {
        if (typeof win?.id === 'number') {
          sidePanelApi
            .open({ windowId: win.id })
            .then(() => {
              if (!isSidePanelLayout) {
                window.close();
              }
            })
            .catch(() => {});
        }
      });
    } else if (initialTab === 'local') {
      safeSendMessage({ type: 'BG_OPEN_THEATER', payload: { role: 'host' } });
    }
  };

  const currentFooterMode = roomState ? roomState.mode : connectionMode;
  const sidePanelLabels = (t as any).sidePanel || {
    openSidePanelTooltip: '切換至右側常駐面板',
    launchLocalStreamBtn: 'P2P 本地影片放映室（右側常駐）',
    launchLocalStreamHint: '支援本機影片＋外掛字幕：畫面串流 / P2P 直傳雙模式'
  };

  return (
    <div
      className={
        isSidePanelLayout
          ? 'w-full bg-sc-bg text-sc-text p-3.5 font-sans flex flex-col justify-between flex-1'
          : 'w-[380px] bg-sc-bg text-sc-text p-4 font-sans border border-sc-border rounded-xl shadow-2xl flex flex-col justify-between min-h-[460px]'
      }
    >
      <div>
        <div className="flex items-center justify-between border-b border-sc-border pb-3 mb-3 gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {isShowingSiteIcon ? (
              <div
                data-testid="header-brand-icon"
                data-icon-mode="site"
                className="w-9 h-9 rounded-xl bg-slate-800/90 border border-emerald-500/40 shadow-lg shadow-emerald-500/15 flex items-center justify-center flex-shrink-0 overflow-hidden"
                title={headerIconTitle}
              >
                <img
                  src={candidateSiteIconUrl}
                  alt={headerIconTitle}
                  className="w-5 h-5 object-contain rounded-sm"
                  referrerPolicy="no-referrer"
                  onError={() => setHeaderIconFailed(true)}
                />
              </div>
            ) : (
              <div
                data-testid="header-brand-icon"
                data-icon-mode="brand"
                className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 overflow-hidden drop-shadow-[0_2px_8px_rgba(16,185,129,0.28)]"
                title={t.app.name}
              >
                <img
                  src={defaultBrandIconUrl}
                  alt={t.app.name}
                  className="w-9 h-9 object-contain scale-[1.24]"
                />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h1 className="font-bold text-base tracking-wide sc-brand-gradient truncate">
                  {t.app.name}
                </h1>
                <span
                  onClick={handleVersionTripleClick}
                  onMouseEnter={() => setIsVersionHovered(true)}
                  onMouseLeave={() => setIsVersionHovered(false)}
                  data-testid="version-badge"
                  className={`px-1.5 py-0.5 text-[9px] font-semibold rounded bg-slate-800 border flex-shrink-0 cursor-pointer select-none transition ${
                    candidatesUnlocked
                      ? 'text-amber-300 border-amber-500/80 shadow-[0_0_8px_rgba(245,158,11,0.4)]'
                      : 'text-slate-300 border-slate-700 hover:border-amber-400/60 hover:text-amber-200'
                  }`}
                  title={candidatesUnlocked ? t.tabStatus.unlockBadgeTooltip : t.tabStatus.versionHoverHint}
                >
                  {getVersion()}
                </span>
              </div>
              {isVersionHovered ? (
                <p
                  data-testid="version-hover-hint"
                  className="text-[10px] text-amber-300 flex items-center gap-1 mt-0.5 truncate animate-fade-in"
                >
                  <span className="truncate">
                    {candidatesUnlocked ? t.tabStatus.unlockBadgeTooltip : t.tabStatus.versionHoverHint}
                  </span>
                </p>
              ) : (
                <p className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                  <span
                    className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                      roomState?.connectionStatus === 'RECONNECTING'
                        ? 'bg-amber-400 animate-ping'
                        : roomState?.connectionStatus === 'DISCONNECTED'
                        ? 'bg-rose-500'
                        : 'bg-emerald-400 animate-pulse'
                    }`}
                  ></span>
                  <span
                    className="truncate"
                    title={
                      roomState?.connectionStatus === 'RECONNECTING'
                        ? t.connectionStatus.reconnecting
                        : roomState?.connectionStatus === 'DISCONNECTED'
                        ? t.connectionStatus.disconnected
                        : t.connectionStatus.ready
                    }
                  >
                    {roomState?.connectionStatus === 'RECONNECTING'
                      ? t.connectionStatus.reconnecting
                      : roomState?.connectionStatus === 'DISCONNECTED'
                      ? t.connectionStatus.disconnected
                      : t.connectionStatus.ready}
                  </span>
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            <ThemeSelector />
            <LanguageSelector />
            {!isSidePanelLayout && (
              <button
                type="button"
                data-testid="btn-open-sidepanel"
                onClick={() => openSidePanelFromGesture('web')}
                title={sidePanelLabels.openSidePanelTooltip}
                aria-label={sidePanelLabels.openSidePanelTooltip}
                className="p-1.5 rounded-lg bg-sc-surface hover:bg-sc-surface-2 border border-sc-border text-sc-text-muted hover:text-sc-accent-text transition cursor-pointer shadow-sm"
              >
                <PanelRightOpen className="w-3.5 h-3.5" />
              </button>
            )}
            {roomState && (
              <span
                className={`px-2.5 py-1 text-xs font-semibold rounded-full border shadow-sm ${
                  roomState.isHost
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                    : 'bg-indigo-500/10 text-indigo-400 border-indigo-500/30'
                }`}
              >
                {roomState.isHost ? t.roles.host : t.roles.guest}
              </span>
            )}
          </div>
        </div>

        <TabStatusBanner
          unlockToast={unlockToast}
          roomState={roomState}
          isTargetSite={isTargetSite}
          currentPlatformId={currentPlatform?.id}
          currentPlatformTier={currentPlatform?.supportTier}
          candidatesUnlocked={candidatesUnlocked}
          tabStatusLabel={tabStatusLabel}
          tabStatusTooltip={tabStatusTooltip}
          bannersText={{
            reconnecting: t.banners.reconnecting,
            disconnected: t.banners.disconnected
          }}
          tabBadgeText={{
            supported: t.tabStatus.supportBadge,
            unsupported: t.tabStatus.unsupportedBadge,
            betaBadge: t.tabStatus.betaBadge,
            supportedListBtn: t.tabStatus.supportedListBtn,
            supportedListTitle: t.tabStatus.supportedListTitle,
            supportedTierVerifiedTitle: t.tabStatus.supportedTierVerifiedTitle,
            supportedTierBetaTitle: t.tabStatus.supportedTierBetaTitle,
            supportedTierBetaNote: t.tabStatus.supportedTierBetaNote,
            accessFreeLabel: t.tabStatus.accessFreeLabel,
            accessPaidLabel: t.tabStatus.accessPaidLabel,
            supportedListUniversalNote: t.tabStatus.supportedListUniversalNote,
            supportedListUniversalActive: t.tabStatus.supportedListUniversalActive,
            reportSiteCompatBtn: t.tabStatus.reportSiteCompatBtn,
            reportConnectionQuickBtn: t.tabStatus.reportConnectionQuickBtn
          }}
          onOpenIssueReporter={handleOpenIssueReporter}
        />

        <IssueReportModal
          isOpen={isReportModalOpen}
          selectedCategory={reportModalCategory}
          onSelectCategory={setReportModalCategory}
          userSummary={reportUserSummary}
          onChangeUserSummary={setReportUserSummary}
          onClose={() => setIsReportModalOpen(false)}
          onSubmitToGitHub={handleSubmitModalToGitHub}
          onCopyReportOnly={handleCopyModalReportOnly}
          toastState={modalToast}
          t={t}
        />

        <DiagnosticActions
          errorMessage={errorMessage}
          lastErrorCode={lastErrorCode}
          diagnosticToast={diagnosticToast}
          diagnosticTruncated={diagnosticTruncated}
          onDismiss={() => {
            setErrorMessage(null);
            setLastErrorCode(null);
          }}
          onReportToGitHub={handleReportToGitHub}
          onCopyDiagnosticReport={handleCopyDiagnosticReport}
          labels={{
            reportIssueGithub: t.roomUi.reportIssueGithub,
            copyDiagnosticReport: t.roomUi.copyDiagnosticReport,
            reportCopiedToast: t.roomUi.reportCopiedToast,
            reportTruncatedToast: t.roomUi.reportTruncatedToast
          }}
        />

        {!roomState ? (
          <ConnectionModeCard
            activeTab={activeTab}
            onTabChange={(tab) => {
              setActiveTab(tab);
              setErrorMessage(null);
              setLastErrorCode(null);
            }}
            connectionMode={connectionMode}
            onConnectionModeChange={setConnectionMode}
            customServerUrl={customServerUrl}
            onCustomServerUrlChange={setCustomServerUrl}
            shareCodeInput={shareCodeInput}
            onShareCodeChange={handleShareCodeChange}
            detectedCodeInfo={detectedCodeInfo}
            serverHealth={serverHealth}
            loading={loading}
            onJoinRoom={handleJoinRoom}
            onCreateRoom={handleCreateRoom}
            defaultAllowGuestControl={defaultAllowGuestControl}
            onDefaultAllowGuestControlChange={handleDefaultAllowGuestControlChange}
            t={t}
          />
        ) : (
          <div className="space-y-3">
            {roomState.playbackConflict?.detected && !roomState.playbackConflict.dismissed && (
              <ContentionAlertBanner
                conflict={roomState.playbackConflict}
                onCopyReport={handleCopyContentionReport}
                onReportGithub={handleReportContentionGithub}
                onDismiss={handleDismissContention}
                t={t}
              />
            )}
            <ActiveRoomPanel
              roomState={roomState}
              compositeCode={compositeCode}
              connectionMode={connectionMode}
              customServerUrl={customServerUrl}
              copied={copied}
              onCopyCode={copyToClipboard}
              onApproveRequest={handleApproveRequest}
              onRejectRequest={handleRejectRequest}
              onApproveAll={handleApproveAll}
              onTogglePermission={handleTogglePermission}
              onSyncCurrentTab={handleSyncCurrentTab}
              onLeaveRoom={handleLeaveRoom}
              onReportSyncAnomaly={() => handleOpenIssueReporter('SYNC_BEHAVIOR')}
              roomTargetVideoSummary={formatDesensitizedVideoSummary(roomState.currentUrl)}
              showNavigateToRoomVideo={Boolean(
                !roomState.isHost &&
                  roomState.currentUrl &&
                  !isNonVideoBrowsePage(roomState.currentUrl) &&
                  getVideoIdentifier(activeTabUrl) !== getVideoIdentifier(roomState.currentUrl)
              )}
              onNavigateToRoomVideo={handleNavigateToRoomVideo}
              canSyncCurrentTab={canSyncCurrentTab}
              syncTabStatus={syncTabStatus}
              syncedVideoSummary={syncedVideoSummary}
              t={t}
            />
          </div>
        )}
        {!isSidePanelLayout && !roomState && (
          <button
            type="button"
            data-testid="btn-launch-local-stream"
            onClick={() => openSidePanelFromGesture('local')}
            className="mt-3 w-full p-2.5 rounded-xl bg-sc-surface hover:bg-sc-surface-2 border border-sc-border-strong transition flex items-center justify-between gap-2 text-left cursor-pointer group shadow-sm"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-sc-accent/15 border border-sc-accent/30 flex items-center justify-center flex-shrink-0">
                <Film className="w-4 h-4 text-sc-accent-text" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold text-sc-text group-hover:text-sc-accent-text transition truncate">
                  {sidePanelLabels.launchLocalStreamBtn}
                </div>
                <div className="text-[10px] text-sc-text-subtle truncate">
                  {sidePanelLabels.launchLocalStreamHint}
                </div>
              </div>
            </div>
            <PanelRightOpen className="w-4 h-4 text-sc-accent-text flex-shrink-0" />
          </button>
        )}
      </div>

      <div
        data-store-url={CHROME_STORE_URL}
        className="mt-4 pt-2.5 border-t border-sc-border text-center text-[10px] text-slate-500 flex items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2 min-w-0">
          <button
            data-testid="footer-feedback-btn"
            onClick={() => handleOpenIssueReporter()}
            className="flex items-center gap-1 text-[10px] text-slate-400 hover:text-emerald-300 transition px-2 py-0.5 rounded bg-slate-800/90 hover:bg-slate-700/90 border border-slate-700/60 cursor-pointer flex-shrink-0 shadow-sm"
            title={t.roomUi.footerFeedbackTooltip}
          >
            <MessageSquarePlus className="w-3 h-3 text-slate-400" />
            <span>{t.roomUi.footerFeedbackBtn}</span>
          </button>
        </div>

        <span className="font-mono text-emerald-400 font-semibold text-[10px] flex-shrink-0">
          {t.connectionModes.footerPrefix}
          {currentFooterMode === 'P2P'
            ? t.connectionModes.p2p.footerLabel
            : currentFooterMode === 'CUSTOM_IP'
            ? t.connectionModes.customIp.footerLabel
            : t.connectionModes.default.footerLabel}
        </span>
      </div>
    </div>
  );
}
