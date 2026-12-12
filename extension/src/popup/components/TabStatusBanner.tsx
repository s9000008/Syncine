import React, { useState } from 'react';
import { ChevronDown, ChevronUp, KeyRound, MessageSquarePlus, Sparkles, Video } from 'lucide-react';
import { ReportCategory, RoomStateInfo } from '../../types/protocol';
import {
  PLATFORM_REGIONS,
  PlatformDefinition,
  PlatformRegion,
  PlatformSupportTier,
  getActivePlatforms,
  getBetaPlatforms,
  getVerifiedPlatforms
} from '../../platforms';

type RegionFilterValue = 'ALL' | PlatformRegion;

interface TabStatusBannerProps {
  unlockToast: string | null;
  roomState: RoomStateInfo | null;
  isTargetSite: boolean;
  currentPlatformId?: string;
  currentPlatformTier?: PlatformSupportTier;
  currentPlatformRegion?: PlatformRegion;
  optionalPermissionPlatform?: PlatformDefinition | null;
  onOptionalPermissionGranted?: () => void;
  candidatesUnlocked?: boolean;
  tabStatusLabel: string;
  tabStatusTooltip: string;
  bannersText: {
    reconnecting: string;
    disconnected: string;
  };
  tabBadgeText: {
    supported: string;
    unsupported: string;
    betaBadge: string;
    supportedListBtn: string;
    supportedListTitle: string;
    supportedTierVerifiedTitle: string;
    supportedTierBetaTitle: string;
    supportedTierBetaNote: string;
    accessFreeLabel: string;
    accessPaidLabel: string;
    supportedListUniversalNote: string;
    supportedListUniversalActive: string;
    reportSiteCompatBtn: string;
    reportConnectionQuickBtn: string;
    optionalPermissionNeeded: (name: string) => string;
    grantPermissionBtn: string;
    grantPermissionSuccess: (name: string) => string;
    grantPermissionDenied: string;
    optionalBadgeHint: string;
    regionLabels: Record<RegionFilterValue, string>;
  };
  onOpenIssueReporter?: (category: ReportCategory) => void;
}

export const TabStatusBanner: React.FC<TabStatusBannerProps> = ({
  unlockToast,
  roomState,
  isTargetSite,
  currentPlatformId,
  currentPlatformTier,
  currentPlatformRegion,
  optionalPermissionPlatform,
  onOptionalPermissionGranted,
  candidatesUnlocked,
  tabStatusLabel,
  tabStatusTooltip,
  bannersText,
  tabBadgeText,
  onOpenIssueReporter
}) => {
  const [showSupportedList, setShowSupportedList] = useState(false);
  const [selectedRegion, setSelectedRegion] = useState<RegionFilterValue>('ALL');
  const [permToast, setPermToast] = useState<{ kind: 'ok' | 'warn'; text: string } | null>(null);
  const [grantingPerm, setGrantingPerm] = useState(false);

  const activePlatforms = getActivePlatforms();
  const verifiedPlatforms = getVerifiedPlatforms();
  const betaPlatforms = getBetaPlatforms();
  const filteredBetaPlatforms =
    selectedRegion === 'ALL'
      ? betaPlatforms
      : betaPlatforms.filter((p) => p.region === selectedRegion);
  const isCurrentBeta = isTargetSite && currentPlatformTier === 'BETA';

  const handleRequestOptionalPermission = () => {
    if (!optionalPermissionPlatform || grantingPerm) return;
    const origins = optionalPermissionPlatform.optionalHostPatterns || [];
    if (origins.length === 0 || typeof chrome === 'undefined' || !chrome.permissions?.request) return;

    setGrantingPerm(true);
    setPermToast(null);
    // 必須於按鈕點擊之 User Gesture 內同步觸發 chrome.permissions.request
    try {
      chrome.permissions.request({ origins }, (granted) => {
        setGrantingPerm(false);
        if (chrome.runtime?.lastError || !granted) {
          setPermToast({ kind: 'warn', text: tabBadgeText.grantPermissionDenied });
          setTimeout(() => setPermToast(null), 3000);
          return;
        }

        const notifyBackground = (tabId?: number, tabUrl?: string) => {
          chrome.runtime?.sendMessage?.(
            {
              type: 'BG_OPTIONAL_PERMISSION_GRANTED',
              payload: { platformId: optionalPermissionPlatform.id, tabId, tabUrl }
            },
            () => {
              void chrome.runtime?.lastError;
            }
          );
        };

        if (chrome.tabs?.query) {
          chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const activeTab = Array.isArray(tabs) ? tabs[0] : undefined;
            notifyBackground(activeTab?.id, activeTab?.url);
          });
        } else {
          notifyBackground();
        }

        onOptionalPermissionGranted?.();
        setPermToast({
          kind: 'ok',
          text: tabBadgeText.grantPermissionSuccess(optionalPermissionPlatform.name)
        });
        setTimeout(() => setPermToast(null), 3000);
      });
    } catch {
      setGrantingPerm(false);
      setPermToast({ kind: 'warn', text: tabBadgeText.grantPermissionDenied });
      setTimeout(() => setPermToast(null), 3000);
    }
  };

  const regionTabs: RegionFilterValue[] = ['ALL', ...PLATFORM_REGIONS];

  return (
    <>
      {unlockToast && (
        <div className="mb-2.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 border bg-amber-950/50 text-amber-200 border-amber-500/40 shadow-sm">
          <Sparkles className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
          <span className="truncate">{unlockToast}</span>
        </div>
      )}

      {permToast && (
        <div
          data-testid="optional-permission-toast"
          className={`mb-2.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 border shadow-sm ${
            permToast.kind === 'ok'
              ? 'bg-emerald-950/60 text-emerald-200 border-emerald-500/40'
              : 'bg-amber-950/50 text-amber-200 border-amber-500/40'
          }`}
        >
          <KeyRound className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="leading-snug">{permToast.text}</span>
        </div>
      )}

      {optionalPermissionPlatform && (
        <div
          data-testid="optional-permission-banner"
          className="mb-2.5 p-2.5 rounded-lg text-[11px] bg-amber-950/45 text-amber-200 border border-amber-500/45 shadow-sm flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <KeyRound className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
            <span className="leading-snug">{tabBadgeText.optionalPermissionNeeded(optionalPermissionPlatform.name)}</span>
          </div>
          <button
            type="button"
            disabled={grantingPerm}
            data-testid="grant-optional-permission-btn"
            onClick={handleRequestOptionalPermission}
            className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-[10px] font-semibold text-white flex-shrink-0 cursor-pointer transition shadow-sm"
          >
            {tabBadgeText.grantPermissionBtn}
          </button>
        </div>
      )}

      {roomState && roomState.connectionStatus && roomState.connectionStatus !== 'CONNECTED' && (
        <div
          data-testid="connection-status-banner"
          className={`mb-3 p-2.5 rounded-lg text-xs flex items-center justify-between gap-2 border shadow-sm ${
            roomState.connectionStatus === 'RECONNECTING'
              ? 'bg-amber-950/40 text-amber-300 border-amber-600/50'
              : 'bg-rose-950/40 text-rose-300 border-rose-600/50'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span
              className={`w-2 h-2 rounded-full flex-shrink-0 ${
                roomState.connectionStatus === 'RECONNECTING' ? 'bg-amber-400 animate-ping' : 'bg-rose-400'
              }`}
            />
            <span className="leading-snug truncate">
              {roomState.connectionStatus === 'RECONNECTING' ? bannersText.reconnecting : bannersText.disconnected}
            </span>
          </div>
          {onOpenIssueReporter && (
            <button
              type="button"
              data-testid="report-connection-banner-btn"
              onClick={() => onOpenIssueReporter('P2P_CONNECTION')}
              className="px-2 py-0.5 rounded bg-slate-900/80 hover:bg-slate-800 text-[10px] font-semibold text-amber-200 border border-amber-500/40 flex-shrink-0 cursor-pointer transition"
            >
              {tabBadgeText.reportConnectionQuickBtn}
            </button>
          )}
        </div>
      )}

      <div className="mb-3">
        <div
          onClick={() => {
            if (!showSupportedList && currentPlatformRegion) {
              setSelectedRegion(currentPlatformRegion);
            }
            setShowSupportedList((prev) => !prev);
          }}
          data-testid="tab-status-banner"
          className={`p-2 rounded-lg text-[11px] flex items-center justify-between border transition cursor-pointer select-none ${
            isTargetSite
              ? 'bg-emerald-950/40 text-emerald-300 border-emerald-800/50 hover:border-emerald-700/70'
              : 'bg-rose-950/25 text-rose-300 border-rose-900/40 hover:border-rose-800/60'
          }`}
          title={tabStatusTooltip}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span
              className={`w-2 h-2 rounded-full flex-shrink-0 ${
                isTargetSite
                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)] animate-pulse'
                  : 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.9)]'
              }`}
            />
            <Video className="w-3.5 h-3.5 flex-shrink-0" />
            <span className="truncate">{tabStatusLabel}</span>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0 ml-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (!showSupportedList && currentPlatformRegion) {
                  setSelectedRegion(currentPlatformRegion);
                }
                setShowSupportedList((prev) => !prev);
              }}
              data-testid="toggle-supported-list-btn"
              className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-800/80 hover:bg-slate-700/80 text-slate-300 border border-slate-700/70 flex items-center gap-0.5 transition"
            >
              <span>{tabBadgeText.supportedListBtn}</span>
              {showSupportedList ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
            {isCurrentBeta && (
              <span
                data-testid="tab-beta-badge"
                className="text-[9px] font-semibold px-1.5 py-0.5 rounded border text-amber-300 bg-amber-950/70 border-amber-600/50"
              >
                {tabBadgeText.betaBadge}
              </span>
            )}
            <span
              className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                isTargetSite
                  ? 'text-emerald-400 bg-emerald-900/60 border-emerald-700/50'
                  : 'text-rose-400 bg-rose-950/70 border-rose-800/60'
              }`}
            >
              {isTargetSite ? tabBadgeText.supported : tabBadgeText.unsupported}
            </span>
          </div>
        </div>

        {showSupportedList && (
          <div
            data-testid="supported-platforms-panel"
            className="mt-1.5 p-2.5 rounded-lg bg-slate-950/90 border border-slate-800 text-[10px] text-slate-300 shadow-inner space-y-2.5"
          >
            <div className="font-semibold text-slate-200 flex items-center justify-between">
              <span>
                {tabBadgeText.supportedListTitle} ({activePlatforms.length})
              </span>
            </div>

            <div data-testid="verified-platforms-group" className="space-y-1">
              <div className="text-[10px] font-semibold text-emerald-300">
                {tabBadgeText.supportedTierVerifiedTitle} ({verifiedPlatforms.length})
              </div>
              <div className="grid grid-cols-3 gap-1">
                {verifiedPlatforms.map((platform) => {
                  const isCurrent = currentPlatformId === platform.id;
                  const accessLabel =
                    platform.accessType === 'FREE' ? tabBadgeText.accessFreeLabel : tabBadgeText.accessPaidLabel;
                  return (
                    <div
                      key={platform.id}
                      data-platform-tier="VERIFIED"
                      className={`px-1.5 py-1 rounded border truncate text-center font-medium ${
                        isCurrent
                          ? 'bg-emerald-950/80 text-emerald-200 border-emerald-500/70'
                          : 'bg-emerald-950/25 text-emerald-100 border-emerald-800/50'
                      }`}
                      title={`${platform.name} (${accessLabel})`}
                    >
                      {platform.name}
                    </div>
                  );
                })}
              </div>
            </div>

            <div data-testid="beta-platforms-group" className="space-y-1.5 pt-1.5 border-t border-slate-800/80">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold text-amber-300/90">
                  {tabBadgeText.supportedTierBetaTitle} ({filteredBetaPlatforms.length}/{betaPlatforms.length})
                </span>
              </div>

              <div
                data-testid="platform-region-filters"
                className="flex flex-wrap gap-1"
              >
                {regionTabs.map((regionKey) => {
                  const isActiveRegion = selectedRegion === regionKey;
                  return (
                    <button
                      key={regionKey}
                      type="button"
                      data-region-filter={regionKey}
                      onClick={() => setSelectedRegion(regionKey)}
                      className={`px-1.5 py-0.5 rounded text-[9.5px] font-medium border transition cursor-pointer ${
                        isActiveRegion
                          ? 'bg-amber-500/20 text-amber-200 border-amber-500/60'
                          : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-slate-200 hover:border-slate-700'
                      }`}
                    >
                      {tabBadgeText.regionLabels[regionKey]}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-3 gap-1 max-h-44 overflow-y-auto pr-0.5">
                {filteredBetaPlatforms.map((platform) => {
                  const isCurrent = currentPlatformId === platform.id;
                  const accessLabel =
                    platform.accessType === 'FREE' ? tabBadgeText.accessFreeLabel : tabBadgeText.accessPaidLabel;
                  const optHint =
                    platform.permissionMode === 'OPTIONAL' ? ` • ${tabBadgeText.optionalBadgeHint}` : '';
                  return (
                    <div
                      key={platform.id}
                      data-platform-tier="BETA"
                      data-platform-region={platform.region}
                      className={`px-1.5 py-1 rounded border truncate text-center font-medium ${
                        isCurrent
                          ? 'bg-amber-950/75 text-amber-200 border-amber-500/70'
                          : 'bg-slate-900/70 text-slate-400 border-slate-800/80'
                      }`}
                      title={`${platform.name} (${tabBadgeText.betaBadge} • ${accessLabel}${optHint})`}
                    >
                      {platform.name}
                    </div>
                  );
                })}
              </div>
              <div className="text-[9.5px] text-amber-300/80 leading-snug pt-0.5">
                {tabBadgeText.supportedTierBetaNote}
              </div>
            </div>
            <div
              className={`pt-1.5 border-t border-slate-800/80 text-[10px] leading-snug ${
                candidatesUnlocked ? 'text-amber-300' : 'text-slate-400'
              }`}
            >
              {candidatesUnlocked ? tabBadgeText.supportedListUniversalActive : tabBadgeText.supportedListUniversalNote}
            </div>
            {onOpenIssueReporter && (
              <div className="pt-1 border-t border-slate-800/80 flex justify-end">
                <button
                  type="button"
                  data-testid="report-site-compat-btn"
                  onClick={() => onOpenIssueReporter('PLATFORM_COMPAT')}
                  className="text-[10px] text-emerald-400 hover:text-emerald-300 font-medium flex items-center gap-1 cursor-pointer hover:underline"
                >
                  <MessageSquarePlus className="w-3 h-3" />
                  <span>{tabBadgeText.reportSiteCompatBtn}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
};
