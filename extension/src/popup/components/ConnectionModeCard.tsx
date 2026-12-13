import React from 'react';
import { Check, ChevronDown, Loader2, Plus, RefreshCw, Server, Shield, Users, Zap } from 'lucide-react';
import { ConnectionMode, DetectedShareCodeType } from '../../types/protocol';

interface ConnectionModeCardProps {
  activeTab: 'create' | 'join';
  onTabChange: (tab: 'create' | 'join') => void;
  connectionMode: ConnectionMode;
  onConnectionModeChange: (mode: ConnectionMode) => void;
  customServerUrl: string;
  onCustomServerUrlChange: (url: string) => void;
  customIpTestState?: {
    status: 'IDLE' | 'CHECKING' | 'ONLINE' | 'OFFLINE' | 'INVALID';
    latencyMs?: number;
  };
  customIpCooldownSec?: number;
  onTestCustomServer?: () => void;
  shareCodeInput: string;
  onShareCodeChange: (code: string) => void;
  detectedCodeInfo: { detectedType: DetectedShareCodeType; isLegacy: boolean } | null;
  serverHealth: 'CHECKING' | 'ONLINE' | 'OFFLINE';
  p2pServerHealth?: 'CHECKING' | 'ONLINE' | 'OFFLINE';
  onRetryP2PHealth?: () => void;
  loading: boolean;
  onJoinRoom: () => void;
  onCreateRoom: () => void;
  defaultAllowGuestControl?: boolean;
  onDefaultAllowGuestControlChange?: (checked: boolean) => void;
  t: any;
}

export const ConnectionModeCard: React.FC<ConnectionModeCardProps> = ({
  activeTab,
  onTabChange,
  connectionMode,
  onConnectionModeChange,
  customServerUrl,
  onCustomServerUrlChange,
  customIpTestState = { status: 'IDLE' },
  customIpCooldownSec = 0,
  onTestCustomServer,
  shareCodeInput,
  onShareCodeChange,
  detectedCodeInfo,
  serverHealth,
  p2pServerHealth = 'CHECKING',
  onRetryP2PHealth,
  loading,
  onJoinRoom,
  onCreateRoom,
  defaultAllowGuestControl = false,
  onDefaultAllowGuestControlChange,
  t
}) => {
  const renderServerHealthLabel = () => {
    if (serverHealth === 'ONLINE') return t.connectionModes.default.serverOnline;
    if (serverHealth === 'OFFLINE') return t.connectionModes.default.serverOffline;
    return t.connectionModes.default.serverProbing;
  };

  const renderP2PHealthLabel = () => {
    if (p2pServerHealth === 'ONLINE') return t.connectionModes.p2p.serverOnline;
    if (p2pServerHealth === 'OFFLINE') return t.connectionModes.p2p.serverOffline;
    return t.connectionModes.p2p.serverProbing;
  };

  return (
    <div>
      <div className="grid grid-cols-2 p-1 bg-slate-950/60 rounded-xl border border-slate-800 mb-3.5">
        <button
          onClick={() => onTabChange('join')}
          className={`py-2 text-xs font-semibold rounded-lg transition-all flex items-center justify-center gap-1.5 ${
            activeTab === 'join'
              ? 'bg-teal-600 text-white shadow-md shadow-teal-600/30 font-bold'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Users className="w-3.5 h-3.5" />
          {t.roomUi.joinTab}
        </button>

        <button
          onClick={() => onTabChange('create')}
          className={`py-2 text-xs font-semibold rounded-lg transition-all flex items-center justify-center gap-1.5 ${
            activeTab === 'create'
              ? 'bg-emerald-600 text-white shadow-md shadow-emerald-600/30 font-bold'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Plus className="w-3.5 h-3.5" />
          {t.roomUi.createTab}
        </button>
      </div>

      {activeTab === 'join' && (
        <div className="space-y-3 bg-slate-800/50 p-3.5 rounded-xl border border-slate-700/60">
          <div className="p-2.5 bg-slate-950/80 rounded-xl border border-slate-800 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                <Server className="w-3.5 h-3.5 text-teal-400" />
                {t.connectionModes.modeLabel}:
              </span>
            </div>

            <div className="relative">
              <select
                value={connectionMode}
                onChange={(e) => onConnectionModeChange(e.target.value as ConnectionMode)}
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-teal-500 transition appearance-none cursor-pointer pr-8 font-medium"
              >
                <option value="P2P">{t.connectionModes.p2p.selectOptionJoin}</option>
                <option value="DEFAULT">{t.connectionModes.default.selectOption}</option>
                <option value="CUSTOM_IP">{t.connectionModes.customIp.selectOption}</option>
              </select>
              <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-2 pointer-events-none" />
            </div>

            {connectionMode === 'P2P' && (
              <div className="space-y-1 pt-0.5">
                <div className="text-[10px] text-emerald-400/90 flex items-center justify-between gap-1.5">
                  <span className="flex items-center gap-1 min-w-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse flex-shrink-0"></span>
                    <span className="truncate">{t.connectionModes.p2p.joinFeedback}</span>
                  </span>
                  <span
                    data-testid="p2p-server-health-badge"
                    data-health={p2pServerHealth}
                    className={`text-[9px] font-semibold flex items-center gap-1 flex-shrink-0 ${
                      p2pServerHealth === 'ONLINE'
                        ? 'text-emerald-400'
                        : p2pServerHealth === 'OFFLINE'
                        ? 'text-rose-400'
                        : 'text-amber-400'
                    }`}
                  >
                    {p2pServerHealth === 'ONLINE'
                      ? `🟢 ${renderP2PHealthLabel()}`
                      : p2pServerHealth === 'OFFLINE'
                      ? `🔴 ${renderP2PHealthLabel()}`
                      : `🟡 ${renderP2PHealthLabel()}`}
                    {onRetryP2PHealth && (
                      <button
                        type="button"
                        data-testid="p2p-health-retry-btn"
                        onClick={onRetryP2PHealth}
                        disabled={p2pServerHealth === 'CHECKING'}
                        title={t.connectionModes.p2p.retryCheckBtn}
                        className="p-0.5 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 disabled:opacity-40 cursor-pointer transition"
                      >
                        <RefreshCw className={`w-2.5 h-2.5 ${p2pServerHealth === 'CHECKING' ? 'animate-spin' : ''}`} />
                      </button>
                    )}
                  </span>
                </div>
                {p2pServerHealth === 'OFFLINE' && (
                  <div className="flex items-center justify-between gap-2 bg-rose-950/40 border border-rose-700/50 rounded-md px-2 py-1 text-[9.5px] text-rose-200">
                    <span className="truncate">{t.connectionModes.p2p.serverOfflineHint}</span>
                    <button
                      type="button"
                      data-testid="p2p-switch-relay-btn"
                      onClick={() => onConnectionModeChange('DEFAULT')}
                      className="px-1.5 py-0.5 rounded bg-teal-600 hover:bg-teal-500 text-white font-semibold flex-shrink-0 cursor-pointer transition"
                    >
                      {t.connectionModes.p2p.switchToRelayBtn}
                    </button>
                  </div>
                )}
              </div>
            )}
            {connectionMode === 'DEFAULT' && (
              <div className="text-[10px] text-teal-400/90 flex items-center justify-between pt-0.5">
                <span className="flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-teal-400 animate-pulse"></span>
                  <span>{t.connectionModes.default.joinFeedback}</span>
                </span>
                <span className="text-[9px] text-slate-400">
                  {serverHealth === 'ONLINE'
                    ? `🟢 ${renderServerHealthLabel()}`
                    : serverHealth === 'OFFLINE'
                    ? `🔴 ${renderServerHealthLabel()}`
                    : `🟡 ${renderServerHealthLabel()}`}
                </span>
              </div>
            )}
            {connectionMode === 'CUSTOM_IP' && (
              <div className="text-[10px] text-blue-400/90 flex items-center gap-1 pt-0.5">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-pulse"></span>
                <span>{t.connectionModes.customIp.joinFeedback}</span>
              </div>
            )}
          </div>

          <div>
            <label className="text-[11px] font-semibold text-slate-300 block mb-1.5 flex items-center gap-1">
              <Users className="w-3.5 h-3.5 text-teal-400" />
              {t.roomUi.pasteCodeLabel}
            </label>
            <input
              type="text"
              placeholder={
                connectionMode === 'P2P'
                  ? t.connectionModes.p2p.placeholder
                  : connectionMode === 'CUSTOM_IP'
                  ? t.connectionModes.customIp.placeholder
                  : t.connectionModes.default.placeholder
              }
              value={shareCodeInput}
              onChange={(e) => onShareCodeChange(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 placeholder-slate-500 placeholder:font-sans placeholder:tracking-normal placeholder:text-xs focus:outline-none focus:border-teal-500 transition font-mono tracking-wider"
            />
            <p className="text-[10px] text-slate-400 mt-1">
              {connectionMode === 'P2P'
                ? t.connectionModes.p2p.inputHint
                : connectionMode === 'CUSTOM_IP'
                ? t.connectionModes.customIp.inputHint
                : t.connectionModes.default.inputHint}
            </p>

            {detectedCodeInfo && shareCodeInput.trim() && (
              <div className="mt-2 text-[10px] space-y-1">
                {detectedCodeInfo.detectedType === 'P2P' && (
                  <div className="bg-emerald-950/70 border border-emerald-500/40 text-emerald-300 w-full rounded-md p-1.5 flex items-center gap-1.5 shadow-sm">
                    <Zap className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>{t.connectionModes.smartDetection?.p2pDetected}</span>
                  </div>
                )}
                {detectedCodeInfo.detectedType === 'DEFAULT' && (
                  <div className="bg-teal-950/70 border border-teal-500/40 text-teal-300 w-full rounded-md p-1.5 flex items-center gap-1.5 shadow-sm">
                    <Server className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                    <span>{t.connectionModes.smartDetection?.defaultDetected}</span>
                  </div>
                )}
                {detectedCodeInfo.detectedType === 'CUSTOM_IP' && (
                  <div className="bg-blue-950/70 border border-blue-500/40 text-blue-300 w-full rounded-md p-1.5 flex items-center gap-1.5 shadow-sm">
                    <Server className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                    <span>{t.connectionModes.smartDetection?.customIpDetected}</span>
                  </div>
                )}
                {detectedCodeInfo.detectedType === 'LEGACY_COMPOSITE' && (
                  <div className="bg-cyan-950/70 border border-cyan-500/40 text-cyan-300 w-full rounded-md p-1.5 flex items-center gap-1.5 shadow-sm">
                    <Check className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    <span>{t.connectionModes.smartDetection?.legacyCompositeHint}</span>
                  </div>
                )}
                {detectedCodeInfo.detectedType === 'LEGACY_RAW' && (
                  <div className="bg-amber-950/70 border border-amber-500/40 text-amber-300 w-full rounded-md p-1.5 flex items-center gap-1.5 shadow-sm">
                    <Shield className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>
                      {(t.connectionModes.smartDetection?.legacyRawHint || '').replace(
                        '{mode}',
                        connectionMode === 'P2P'
                          ? t.connectionModes.p2p.footerLabel
                          : connectionMode === 'DEFAULT'
                          ? t.connectionModes.default.footerLabel
                          : t.connectionModes.customIp.footerLabel
                      )}
                    </span>
                  </div>
                )}
              </div>
            )}

            <button
              id="btn-join-room"
              onClick={onJoinRoom}
              disabled={loading || !shareCodeInput.trim()}
              className="w-full mt-3 py-2.5 px-4 bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 text-white font-bold rounded-xl text-xs shadow-lg shadow-teal-600/30 transition-all flex items-center justify-center gap-2 border border-teal-400/30 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t.roomUi.joiningRoom}</span>
                </>
              ) : (
                <>
                  <Zap className="w-4 h-4" />
                  <span className="text-sm">{t.roomUi.btnJoin}</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {activeTab === 'create' && (
        <div className="space-y-3 bg-slate-800/50 p-3.5 rounded-xl border border-slate-700/60">
          <div>
            <label className="text-[11px] font-semibold text-slate-300 block mb-1.5 flex items-center justify-between">
              <span className="flex items-center gap-1">
                <Server className="w-3.5 h-3.5 text-emerald-400" />
                {t.connectionModes.modeLabel}
              </span>
            </label>

            <div className="relative">
              <select
                value={connectionMode}
                onChange={(e) => onConnectionModeChange(e.target.value as ConnectionMode)}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-emerald-500 transition appearance-none cursor-pointer pr-8"
              >
                <option value="P2P">{t.connectionModes.p2p.selectOptionCreate}</option>
                <option value="DEFAULT">{t.connectionModes.default.selectOption}</option>
                <option value="CUSTOM_IP">{t.connectionModes.customIp.selectOption}</option>
              </select>
              <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
            </div>
          </div>

          {connectionMode === 'P2P' && (
            <div className="p-2.5 bg-emerald-950/30 border border-emerald-800/50 rounded-lg space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-emerald-400 font-semibold flex items-center gap-1">
                  <Zap className="w-3.5 h-3.5" /> {t.connectionModes.p2p.cardTitle}
                </span>
                <span className="text-[10px] text-emerald-300 bg-emerald-900/60 px-1.5 py-0.5 rounded border border-emerald-700/50">
                  {t.connectionModes.p2p.cardBadge}
                </span>
              </div>
              <div
                data-testid="p2p-server-health-row"
                className="flex items-center justify-between text-[10.5px] bg-slate-950/60 px-2 py-1 rounded border border-slate-800/80"
              >
                <span className="text-slate-400">{t.connectionModes.p2p.serverStatusLabel}</span>
                <span
                  data-testid="p2p-server-health-badge"
                  data-health={p2pServerHealth}
                  className={`text-[10px] font-semibold flex items-center gap-1 ${
                    p2pServerHealth === 'ONLINE'
                      ? 'text-emerald-400'
                      : p2pServerHealth === 'OFFLINE'
                      ? 'text-rose-400'
                      : 'text-amber-400'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      p2pServerHealth === 'ONLINE'
                        ? 'bg-emerald-400 animate-pulse'
                        : p2pServerHealth === 'OFFLINE'
                        ? 'bg-rose-500'
                        : 'bg-amber-400 animate-ping'
                    }`}
                  ></span>
                  <span>{renderP2PHealthLabel()}</span>
                  {onRetryP2PHealth && (
                    <button
                      type="button"
                      data-testid="p2p-health-retry-btn"
                      onClick={onRetryP2PHealth}
                      disabled={p2pServerHealth === 'CHECKING'}
                      title={t.connectionModes.p2p.retryCheckBtn}
                      className="p-0.5 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 disabled:opacity-40 cursor-pointer transition"
                    >
                      <RefreshCw className={`w-2.5 h-2.5 ${p2pServerHealth === 'CHECKING' ? 'animate-spin' : ''}`} />
                    </button>
                  )}
                </span>
              </div>
              {p2pServerHealth === 'OFFLINE' && (
                <div className="flex items-center justify-between gap-2 bg-rose-950/50 border border-rose-700/50 rounded px-2 py-1 text-[10px] text-rose-200">
                  <span className="leading-snug">{t.connectionModes.p2p.serverOfflineHint}</span>
                  <button
                    type="button"
                    data-testid="p2p-switch-relay-btn"
                    onClick={() => onConnectionModeChange('DEFAULT')}
                    className="px-2 py-0.5 rounded bg-teal-600 hover:bg-teal-500 text-white font-semibold flex-shrink-0 cursor-pointer transition"
                  >
                    {t.connectionModes.p2p.switchToRelayBtn}
                  </button>
                </div>
              )}
              <p className="text-[10px] text-slate-300 leading-relaxed">{t.connectionModes.p2p.description}</p>
              <div className="text-[10px] text-amber-300/90 bg-amber-950/40 p-1.5 rounded border border-amber-800/40 mt-1 flex items-start gap-1">
                <span className="flex-shrink-0">💡</span>
                <span>{t.connectionModes.p2p.fallbackHint}</span>
              </div>
            </div>
          )}

          {connectionMode === 'DEFAULT' && (
            <div className="p-2.5 bg-slate-950/70 border border-slate-800 rounded-lg space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-400">{t.connectionModes.default.serverStatusLabel}</span>
                <span
                  className={`text-[10px] font-semibold flex items-center gap-1 ${
                    serverHealth === 'ONLINE'
                      ? 'text-emerald-400'
                      : serverHealth === 'OFFLINE'
                      ? 'text-rose-400'
                      : 'text-amber-400'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      serverHealth === 'ONLINE'
                        ? 'bg-emerald-400 animate-pulse'
                        : serverHealth === 'OFFLINE'
                        ? 'bg-rose-500'
                        : 'bg-amber-400 animate-ping'
                    }`}
                  ></span>
                  {renderServerHealthLabel()}
                </span>
              </div>
              <p className="text-[10px] text-slate-400">{t.connectionModes.default.description}</p>
            </div>
          )}

          {connectionMode === 'CUSTOM_IP' && (
            <div className="p-2.5 bg-slate-950/70 border border-blue-900/40 rounded-lg space-y-1.5">
              <label className="text-[11px] text-slate-300 block font-medium">
                {t.connectionModes.customIp.inputLabel}
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  data-testid="custom-server-url-input"
                  placeholder={t.connectionModes.customIp.inputPlaceholder}
                  value={customServerUrl}
                  onChange={(e) => onCustomServerUrlChange(e.target.value)}
                  className="flex-1 min-w-0 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500 transition"
                />
                {onTestCustomServer && (
                  <button
                    type="button"
                    data-testid="custom-ip-test-btn"
                    onClick={onTestCustomServer}
                    disabled={customIpTestState.status === 'CHECKING' || customIpCooldownSec > 0}
                    className="flex-shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition flex items-center gap-1 cursor-pointer bg-blue-600/80 hover:bg-blue-500 text-white border-blue-400/40 disabled:bg-slate-800 disabled:text-slate-400 disabled:border-slate-700 disabled:cursor-not-allowed"
                  >
                    {customIpTestState.status === 'CHECKING' ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>{t.connectionModes.customIp.testingBtn}</span>
                      </>
                    ) : customIpCooldownSec > 0 ? (
                      <span>{t.connectionModes.customIp.testCooldownBtn(customIpCooldownSec)}</span>
                    ) : (
                      <span>{t.connectionModes.customIp.testConnectionBtn}</span>
                    )}
                  </button>
                )}
              </div>
              {customIpTestState.status !== 'IDLE' && customIpTestState.status !== 'CHECKING' && (
                <div
                  data-testid="custom-ip-test-status"
                  data-status={customIpTestState.status}
                  className={`text-[10px] rounded px-2 py-1 border flex items-center gap-1.5 leading-snug ${
                    customIpTestState.status === 'ONLINE'
                      ? 'bg-emerald-950/50 border-emerald-700/50 text-emerald-300'
                      : customIpTestState.status === 'INVALID'
                      ? 'bg-amber-950/50 border-amber-700/50 text-amber-300'
                      : 'bg-rose-950/50 border-rose-700/50 text-rose-300'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                      customIpTestState.status === 'ONLINE'
                        ? 'bg-emerald-400'
                        : customIpTestState.status === 'INVALID'
                        ? 'bg-amber-400'
                        : 'bg-rose-400'
                    }`}
                  ></span>
                  <span>
                    {customIpTestState.status === 'ONLINE'
                      ? t.connectionModes.customIp.testSuccess(customIpTestState.latencyMs ?? 1)
                      : customIpTestState.status === 'INVALID'
                      ? t.connectionModes.customIp.testInvalidUrl
                      : t.connectionModes.customIp.testFailed}
                  </span>
                </div>
              )}
            </div>
          )}

          <label
            htmlFor="checkbox-default-allow-guest-control"
            data-testid="default-allow-guest-control-label"
            className="flex items-center gap-2 p-2 bg-slate-900/70 rounded-lg border border-slate-800 cursor-pointer select-none hover:border-slate-700 transition"
          >
            <input
              id="checkbox-default-allow-guest-control"
              data-testid="default-allow-guest-control-checkbox"
              type="checkbox"
              checked={Boolean(defaultAllowGuestControl)}
              onChange={(e) => onDefaultAllowGuestControlChange?.(e.target.checked)}
              className="w-3.5 h-3.5 rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500 cursor-pointer accent-emerald-500"
            />
            <span className="text-[11px] text-slate-300">{t.roomUi.defaultAllowGuestControl}</span>
          </label>

          <button
            id="btn-create-room"
            onClick={onCreateRoom}
            disabled={loading}
            className="w-full mt-2 py-2.5 px-4 bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold rounded-xl text-xs shadow-lg shadow-emerald-600/30 transition-all flex items-center justify-center gap-2 border border-emerald-400/30 cursor-pointer disabled:opacity-50"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{t.roomUi.creatingRoom}</span>
              </>
            ) : (
              <>
                <Zap className="w-4 h-4" />
                <span className="text-sm">
                  {connectionMode === 'P2P' ? t.connectionModes.p2p.btnCreate : t.connectionModes.default.btnCreate}
                </span>
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
};
