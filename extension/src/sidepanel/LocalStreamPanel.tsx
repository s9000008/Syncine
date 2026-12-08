import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Cast,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Film,
  HardDriveUpload,
  LogOut,
  MonitorUp,
  Radio,
  RefreshCw,
  Shield,
  Sliders,
  Subtitles,
  UserCheck,
  Users,
  UserX
} from 'lucide-react';
import { FileTransferStrategy, LocalStreamMode, MediaCaptureSource } from '../types/protocol';
import { useTranslation } from '../locales';
import { parseConnectionCode } from '../utils/connectionParser';
import { formatBytes } from '../theater/p2p/chunkProtocol';
import {
  INITIAL_LOCAL_STREAM_SNAPSHOT,
  LocalStreamBridgeCommand,
  LocalStreamSnapshot,
  createLocalStreamBridge,
  loadCustomTurnConfig,
  saveCustomTurnConfig
} from '../theater/localStreamBridge';

interface LocalStreamPanelProps {
  pendingJoinRoomId?: string;
  onConsumePendingJoin?: () => void;
}

export const LocalStreamPanel: React.FC<LocalStreamPanelProps> = ({
  pendingJoinRoomId,
  onConsumePendingJoin
}) => {
  const { t, translateReturnCode } = useTranslation();
  const [snapshot, setSnapshot] = useState<LocalStreamSnapshot>(INITIAL_LOCAL_STREAM_SNAPSHOT);
  const [selectedMode, setSelectedMode] = useState<LocalStreamMode>('MEDIA_STREAM');
  const [selectedStrategy, setSelectedStrategy] = useState<FileTransferStrategy>('BUFFERED_STREAM');
  const [joinCodeInput, setJoinCodeInput] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);
  const [showAdvancedTurn, setShowAdvancedTurn] = useState<boolean>(false);
  const [turnUrl, setTurnUrl] = useState<string>('');
  const [turnUser, setTurnUser] = useState<string>('');
  const [turnCred, setTurnCred] = useState<string>('');
  const [turnSavedToast, setTurnSavedToast] = useState<boolean>(false);

  const bridgeRef = useRef<ReturnType<typeof createLocalStreamBridge> | null>(null);

  const lsLabels = (t as any).localStream || {
    panelTitle: 'P2P 本地影片放映室',
    panelSubtitle: '純 P2P 點對點傳輸（絕不經由官方中繼伺服器）',
    openTheaterHostBtn: '開啟／切換至房主放映室',
    joinSectionTitle: '加入好友的本地放映室',
    joinPlaceholder: '貼入邀請碼 (P2P-LS:XXXXXX)',
    joinRoomBtn: '開啟放映室並加入',
    modeMediaStream: '模式 1：視窗畫面串流',
    modeMediaStreamDesc: '分享放映室播放器或視窗畫面，即點即看免等整檔傳輸',
    modeFileTransfer: '模式 2：P2P 資源直傳',
    modeFileTransferDesc: '透過 P2P DataChannel 直傳原始資源（預設邊緩衝邊播，保留全量傳檔）',
    strategyBufferedLabel: '邊緩衝邊播（預設）',
    strategyFullLabel: '完整預載傳檔',
    bufferAheadLabel: '前置緩衝',
    theaterOnline: '放映室連線中',
    theaterOffline: '尚未開啟放映室分頁',
    createRoomBtn: '建立 P2P 放映室',
    leaveRoomBtn: '結束並離開',
    copyShareCode: '複製邀請碼',
    copiedShareCode: '已複製',
    qualitySectionTitle: '串流畫質與碼率上限',
    captureSourceTitle: '擷取來源',
    captureVideoSource: '播放器直串',
    captureDisplaySource: '視窗／分頁畫面',
    subtitleSectionTitle: '外掛字幕控制',
    subtitleSizeLabel: '字級',
    subtitleOffsetLabel: '時間偏移',
    resendFileBtn: '重新推送檔案給全房',
    recommendedPeersHint: '星狀拓撲建議同時 2–5 人觀看以確保流暢頻寬',
    turnAdvancedTitle: '進階網路：自訂 TURN 伺服器（選配）',
    turnAdvancedDesc: '若雙方皆在對稱型 NAT 無法直連，可自填私有 TURN 憑證（僅存於本機，絕不上傳）。',
    turnSaveBtn: '儲存設定',
    turnSaved: '已儲存'
  };

  useEffect(() => {
    const bridge = createLocalStreamBridge((msg) => {
      if (msg.type === 'LS_BRIDGE_SNAPSHOT') {
        setSnapshot(msg.snapshot);
        if (msg.snapshot.theaterOpen) {
          setSelectedMode(msg.snapshot.streamMode);
          setSelectedStrategy(msg.snapshot.fileTransferStrategy || 'BUFFERED_STREAM');
        }
      }
    });
    bridgeRef.current = bridge;
    bridge.post({ type: 'LS_BRIDGE_REQUEST_SNAPSHOT' });

    loadCustomTurnConfig().then((cfg) => {
      if (cfg) {
        setTurnUrl(cfg.urls || '');
        setTurnUser(cfg.username || '');
        setTurnCred(cfg.credential || '');
      }
    });

    return () => {
      bridge.close();
    };
  }, []);

  useEffect(() => {
    if (pendingJoinRoomId) {
      setJoinCodeInput(`P2P-LS:${pendingJoinRoomId}`);
      openTheaterPage({ role: 'guest', roomId: pendingJoinRoomId, forceReload: true });
      onConsumePendingJoin?.();
    }
  }, [pendingJoinRoomId, onConsumePendingJoin]);

  const sendCommand = (command: LocalStreamBridgeCommand) => {
    bridgeRef.current?.post({ type: 'LS_BRIDGE_COMMAND', command });
  };

  const openTheaterPage = (payload: {
    role: 'host' | 'guest';
    streamMode?: LocalStreamMode;
    roomId?: string;
    forceReload?: boolean;
  }) => {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'BG_OPEN_THEATER', payload }, () => {});
    }
  };

  const handleJoinLocalRoom = () => {
    const trimmed = joinCodeInput.trim();
    if (!trimmed) return;
    const parsed = parseConnectionCode(trimmed, 'P2P');
    if (!parsed.roomId || !/^[A-Z0-9]{6}$/.test(parsed.roomId)) return;

    if (snapshot.theaterOpen && snapshot.status !== 'CONNECTED') {
      sendCommand({ action: 'JOIN_ROOM', roomId: parsed.roomId });
      openTheaterPage({ role: 'guest', roomId: parsed.roomId, forceReload: false });
    } else {
      openTheaterPage({ role: 'guest', roomId: parsed.roomId, forceReload: true });
    }
  };

  const handleSaveTurn = () => {
    if (!turnUrl.trim()) {
      saveCustomTurnConfig(null);
    } else {
      saveCustomTurnConfig({ urls: turnUrl.trim(), username: turnUser.trim(), credential: turnCred });
    }
    setTurnSavedToast(true);
    setTimeout(() => setTurnSavedToast(false), 2000);
  };

  const isInRoom = snapshot.theaterOpen && (snapshot.status === 'CONNECTED' || snapshot.guestAwaitingApproval);

  return (
    <div className="p-3.5 space-y-3.5 text-sc-text">
      {/* 標題與狀態卡 */}
      <div className="p-3 rounded-xl bg-sc-surface border border-sc-border space-y-2 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Film className="w-4 h-4 text-sc-accent-text flex-shrink-0" />
            <h2 className="text-xs font-bold truncate">{lsLabels.panelTitle}</h2>
          </div>
          <span
            className={`px-2 py-0.5 text-[10px] font-semibold rounded-full border flex-shrink-0 ${
              snapshot.theaterOpen
                ? 'bg-sc-accent/15 text-sc-accent-text border-sc-accent/35'
                : 'bg-sc-surface-2 text-sc-text-subtle border-sc-border'
            }`}
          >
            {snapshot.theaterOpen ? lsLabels.theaterOnline : lsLabels.theaterOffline}
          </span>
        </div>
        <p className="text-[10px] text-sc-text-subtle leading-relaxed">{lsLabels.panelSubtitle}</p>

        <button
          type="button"
          data-testid="sidepanel-open-theater-btn"
          onClick={() => openTheaterPage({ role: 'host', streamMode: selectedMode })}
          className="w-full py-2 px-3 rounded-lg bg-sc-accent hover:bg-sc-accent-hover text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-sm"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          <span>{lsLabels.openTheaterHostBtn}</span>
        </button>
      </div>

      {snapshot.errorCode && (
        <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-400 text-[11px] flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
          <span>{translateReturnCode(snapshot.errorCode)}</span>
        </div>
      )}

      {/* 雙模式切換卡 */}
      <div className="space-y-2">
        <button
          type="button"
          data-testid="sidepanel-mode-media"
          onClick={() => {
            setSelectedMode('MEDIA_STREAM');
            if (snapshot.theaterOpen && snapshot.role === 'HOST') {
              sendCommand({ action: 'SWITCH_MODE', streamMode: 'MEDIA_STREAM' });
            }
          }}
          className={`w-full p-2.5 rounded-xl border text-left transition cursor-pointer ${
            selectedMode === 'MEDIA_STREAM'
              ? 'bg-sc-accent/15 border-sc-accent shadow-sm'
              : 'bg-sc-surface border-sc-border hover:border-sc-border-strong'
          }`}
        >
          <div className="flex items-center gap-1.5 text-xs font-bold text-sc-text">
            <Cast className="w-3.5 h-3.5 text-sc-accent-text" />
            <span>{lsLabels.modeMediaStream}</span>
          </div>
          <p className="text-[10px] text-sc-text-subtle mt-0.5 leading-relaxed">{lsLabels.modeMediaStreamDesc}</p>
        </button>

        <button
          type="button"
          data-testid="sidepanel-mode-file"
          onClick={() => {
            setSelectedMode('FILE_TRANSFER');
            if (snapshot.theaterOpen && snapshot.role === 'HOST') {
              sendCommand({ action: 'SWITCH_MODE', streamMode: 'FILE_TRANSFER' });
            }
          }}
          className={`w-full p-2.5 rounded-xl border text-left transition cursor-pointer ${
            selectedMode === 'FILE_TRANSFER'
              ? 'bg-sc-accent/15 border-sc-accent shadow-sm'
              : 'bg-sc-surface border-sc-border hover:border-sc-border-strong'
          }`}
        >
          <div className="flex items-center gap-1.5 text-xs font-bold text-sc-text">
            <HardDriveUpload className="w-3.5 h-3.5 text-sc-accent-text" />
            <span>{lsLabels.modeFileTransfer}</span>
          </div>
          <p className="text-[10px] text-sc-text-subtle mt-0.5 leading-relaxed">{lsLabels.modeFileTransferDesc}</p>
        </button>

        {selectedMode === 'FILE_TRANSFER' && (
          <div className="grid grid-cols-2 gap-1.5 p-1.5 rounded-xl bg-sc-surface-deep border border-sc-border">
            <button
              type="button"
              data-testid="sidepanel-strategy-buffered"
              onClick={() => {
                setSelectedStrategy('BUFFERED_STREAM');
                if (snapshot.theaterOpen && snapshot.role === 'HOST') {
                  sendCommand({ action: 'SET_FILE_STRATEGY', strategy: 'BUFFERED_STREAM' });
                }
              }}
              className={`py-1.5 px-2 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                selectedStrategy === 'BUFFERED_STREAM'
                  ? 'bg-sc-accent text-white border-sc-accent'
                  : 'bg-sc-surface text-sc-text-muted border-sc-border'
              }`}
            >
              {lsLabels.strategyBufferedLabel}
            </button>
            <button
              type="button"
              data-testid="sidepanel-strategy-full"
              onClick={() => {
                setSelectedStrategy('FULL_DOWNLOAD');
                if (snapshot.theaterOpen && snapshot.role === 'HOST') {
                  sendCommand({ action: 'SET_FILE_STRATEGY', strategy: 'FULL_DOWNLOAD' });
                }
              }}
              className={`py-1.5 px-2 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                selectedStrategy === 'FULL_DOWNLOAD'
                  ? 'bg-sc-accent text-white border-sc-accent'
                  : 'bg-sc-surface text-sc-text-muted border-sc-border'
              }`}
            >
              {lsLabels.strategyFullLabel}
            </button>
          </div>
        )}
      </div>

      {/* 房間連線控制 */}
      {isInRoom ? (
        <div className="p-3 rounded-xl bg-sc-surface border border-sc-border space-y-3 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[10px] text-sc-text-subtle font-bold uppercase">{t.roomUi.roomCodeLabel}</div>
              <div className="text-lg font-mono font-extrabold text-sc-accent-text tracking-wider">
                {snapshot.roomId}
              </div>
            </div>
            {snapshot.shareCode && (
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(snapshot.shareCode).catch(() => {});
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-sc-accent/15 hover:bg-sc-accent/25 border border-sc-accent/35 text-sc-accent-text text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? lsLabels.copiedShareCode : lsLabels.copyShareCode}</span>
              </button>
            )}
          </div>

          <div className="flex items-center justify-between text-[11px] text-sc-text-muted border-t border-sc-border pt-2">
            <span className="flex items-center gap-1">
              <Users className="w-3.5 h-3.5 text-sc-accent-text" />
              {t.roomUi.membersCount(snapshot.connectedPeerCount)}
            </span>
            <span className="text-[10px] text-sc-text-subtle truncate max-w-[160px]">
              {snapshot.videoFileName || '—'}
            </span>
          </div>

          {/* 房主待審核佇列 */}
          {snapshot.role === 'HOST' && snapshot.pendingJoinRequests.length > 0 && (
            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/35 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-bold text-amber-400">
                <span>
                  {t.roomUi.auditRequestTitle} ({snapshot.pendingJoinRequests.length})
                </span>
                {snapshot.pendingJoinRequests.length > 1 && (
                  <button
                    type="button"
                    onClick={() => sendCommand({ action: 'APPROVE_ALL' })}
                    className="text-[10px] underline cursor-pointer"
                  >
                    {t.roomUi.approveAll}
                  </button>
                )}
              </div>
              <div className="space-y-1.5">
                {snapshot.pendingJoinRequests.map((req) => (
                  <div
                    key={req.requestId}
                    className="flex items-center justify-between p-1.5 rounded bg-sc-surface-deep border border-sc-border"
                  >
                    <span className="text-xs truncate">
                      {t.roomUi.defaultGuestName(req.guestShortId || req.requestId.slice(-4))}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => sendCommand({ action: 'APPROVE_JOIN', requestId: req.requestId })}
                        className="px-2 py-0.5 rounded bg-sc-accent text-white text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                      >
                        <UserCheck className="w-3 h-3" />
                        {t.roomUi.approve}
                      </button>
                      <button
                        type="button"
                        onClick={() => sendCommand({ action: 'REJECT_JOIN', requestId: req.requestId })}
                        className="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                      >
                        <UserX className="w-3 h-3" />
                        {t.roomUi.reject}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 房主模式 1 專屬控制：擷取來源 + 碼率/解析度 */}
          {snapshot.role === 'HOST' && snapshot.streamMode === 'MEDIA_STREAM' && (
            <div className="space-y-2 pt-2 border-t border-sc-border">
              <div className="text-[11px] font-semibold text-sc-text-muted flex items-center gap-1.5">
                <MonitorUp className="w-3.5 h-3.5 text-sc-accent-text" />
                <span>{lsLabels.captureSourceTitle}</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {(['VIDEO_ELEMENT', 'DISPLAY_MEDIA'] as MediaCaptureSource[]).map((src) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => sendCommand({ action: 'SET_CAPTURE_SOURCE', captureSource: src })}
                    className={`py-1.5 px-2 rounded-lg text-[10px] font-semibold border transition cursor-pointer ${
                      snapshot.captureSource === src
                        ? 'bg-sc-accent text-white border-sc-accent'
                        : 'bg-sc-surface-deep text-sc-text-muted border-sc-border'
                    }`}
                  >
                    {src === 'VIDEO_ELEMENT' ? lsLabels.captureVideoSource : lsLabels.captureDisplaySource}
                  </button>
                ))}
              </div>

              <div className="text-[11px] font-semibold text-sc-text-muted flex items-center gap-1.5 pt-1">
                <Sliders className="w-3.5 h-3.5 text-sc-accent-text" />
                <span>{lsLabels.qualitySectionTitle}</span>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {([2.5, 5, 8] as const).map((mbps) => (
                  <button
                    key={mbps}
                    type="button"
                    onClick={() => sendCommand({ action: 'SET_BITRATE', maxBitrateMbps: mbps })}
                    className={`py-1 rounded-md text-[10px] font-mono font-bold border cursor-pointer ${
                      snapshot.maxBitrateMbps === mbps
                        ? 'bg-sc-accent text-white border-sc-accent'
                        : 'bg-sc-surface-deep text-sc-text-muted border-sc-border'
                    }`}
                  >
                    {mbps} Mbps
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-1">
                {(['720p', '1080p'] as const).map((res) => (
                  <button
                    key={res}
                    type="button"
                    onClick={() => sendCommand({ action: 'SET_RESOLUTION', maxResolution: res })}
                    className={`py-1 rounded-md text-[10px] font-mono font-bold border cursor-pointer ${
                      snapshot.maxResolution === res
                        ? 'bg-sc-accent text-white border-sc-accent'
                        : 'bg-sc-surface-deep text-sc-text-muted border-sc-border'
                    }`}
                  >
                    {res}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-sc-text-subtle">{lsLabels.recommendedPeersHint}</p>
            </div>
          )}

          {/* 模式 2 專屬控制：傳輸進度與權限 */}
          {snapshot.streamMode === 'FILE_TRANSFER' && (
            <div className="space-y-2 pt-2 border-t border-sc-border">
              {snapshot.role === 'HOST' ? (
                <>
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-1.5 text-sc-text-muted">
                      <Shield className="w-3.5 h-3.5 text-sc-accent-text" />
                      {t.roomUi.allowGuestControl}
                    </span>
                    <input
                      type="checkbox"
                      checked={snapshot.allowGuestControl}
                      onChange={(e) =>
                        sendCommand({ action: 'TOGGLE_PERMISSION', allowGuestControl: e.target.checked })
                      }
                    />
                  </div>
                  {snapshot.peerTransfers.map((pt) => (
                    <div key={pt.peerId} className="space-y-1 text-[10px]">
                      <div className="flex justify-between font-mono text-sc-text-muted">
                        <span>#{pt.shortId}</span>
                        <span>
                          {snapshot.fileTransferStrategy === 'BUFFERED_STREAM'
                            ? `${lsLabels.bufferAheadLabel} +${(pt.bufferAheadSec ?? 0).toFixed(1)}s`
                            : `${pt.percent.toFixed(0)}% • ${formatBytes(pt.bytesPerSecond)}/s`}
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-sc-surface-deep overflow-hidden">
                        <div
                          className="h-full bg-sc-accent transition-all"
                          style={{
                            width: `${
                              snapshot.fileTransferStrategy === 'BUFFERED_STREAM'
                                ? Math.min(100, Math.round(((pt.bufferAheadSec ?? 0) / 25) * 100))
                                : pt.percent
                            }%`
                          }}
                        />
                      </div>
                    </div>
                  ))}
                  {snapshot.videoFileName && (
                    <button
                      type="button"
                      onClick={() => sendCommand({ action: 'RESEND_FILE_TO_ALL' })}
                      className="w-full py-1.5 px-2.5 rounded-lg bg-sc-surface-2 hover:bg-sc-border text-sc-text text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      {lsLabels.resendFileBtn}
                    </button>
                  )}
                </>
              ) : (
                <div className="space-y-1 text-[11px]">
                  <div className="flex justify-between font-mono text-sc-text-muted">
                    <span>
                      {snapshot.fileTransferStrategy === 'BUFFERED_STREAM'
                        ? lsLabels.bufferAheadLabel
                        : snapshot.guestStorageBackend || 'P2P'}
                    </span>
                    <span>
                      {snapshot.fileTransferStrategy === 'BUFFERED_STREAM'
                        ? `+${snapshot.guestBufferAheadSec.toFixed(1)}s / ${snapshot.guestTargetBufferSec}s`
                        : `${snapshot.guestTransferPercent.toFixed(1)}% • ${formatBytes(snapshot.guestTransferBps)}/s`}
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-sc-surface-deep overflow-hidden">
                    <div
                      className="h-full bg-sc-accent transition-all"
                      style={{
                        width: `${
                          snapshot.fileTransferStrategy === 'BUFFERED_STREAM'
                            ? Math.min(
                                100,
                                Math.round(
                                  (snapshot.guestBufferAheadSec / Math.max(1, snapshot.guestTargetBufferSec)) * 100
                                )
                              )
                            : snapshot.guestTransferPercent
                        }%`
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 外掛字幕微調區 */}
          <div className="space-y-2 pt-2 border-t border-sc-border">
            <div className="flex items-center justify-between text-[11px] font-semibold text-sc-text-muted">
              <span className="flex items-center gap-1.5">
                <Subtitles className="w-3.5 h-3.5 text-sc-accent-text" />
                {lsLabels.subtitleSectionTitle}
              </span>
              <input
                type="checkbox"
                checked={snapshot.subtitleEnabled}
                onChange={(e) => sendCommand({ action: 'SET_SUBTITLE_ENABLED', enabled: e.target.checked })}
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-sc-text-subtle">{lsLabels.subtitleSizeLabel}</span>
              <input
                type="range"
                min="0.7"
                max="1.8"
                step="0.1"
                value={snapshot.subtitleFontScale}
                onChange={(e) =>
                  sendCommand({ action: 'SET_SUBTITLE_FONT_SCALE', scale: Number(e.target.value) })
                }
                className="w-28"
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-sc-text-subtle">{lsLabels.subtitleOffsetLabel}</span>
              <div className="flex items-center gap-1 font-mono">
                <button
                  type="button"
                  onClick={() =>
                    sendCommand({
                      action: 'SET_SUBTITLE_OFFSET',
                      offsetSec: Math.round((snapshot.subtitleOffsetSec - 0.5) * 10) / 10
                    })
                  }
                  className="px-1.5 py-0.5 rounded bg-sc-surface-2 cursor-pointer"
                >
                  -0.5s
                </button>
                <span className="min-w-[40px] text-center">
                  {snapshot.subtitleOffsetSec >= 0
                    ? `+${snapshot.subtitleOffsetSec}s`
                    : `${snapshot.subtitleOffsetSec}s`}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    sendCommand({
                      action: 'SET_SUBTITLE_OFFSET',
                      offsetSec: Math.round((snapshot.subtitleOffsetSec + 0.5) * 10) / 10
                    })
                  }
                  className="px-1.5 py-0.5 rounded bg-sc-surface-2 cursor-pointer"
                >
                  +0.5s
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => sendCommand({ action: 'LEAVE_ROOM' })}
            className="w-full py-2 px-3 rounded-lg bg-rose-600/15 hover:bg-rose-600/25 border border-rose-500/40 text-rose-400 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            {lsLabels.leaveRoomBtn}
          </button>
        </div>
      ) : (
        <>
          {snapshot.theaterOpen && snapshot.role === 'HOST' && (
            <button
              type="button"
              onClick={() =>
                sendCommand({
                  action: 'CREATE_ROOM',
                  streamMode: selectedMode,
                  fileTransferStrategy: selectedStrategy
                })
              }
              className="w-full py-2.5 px-3 rounded-xl bg-sc-accent hover:bg-sc-accent-hover text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
            >
              <Radio className="w-3.5 h-3.5" />
              {lsLabels.createRoomBtn}
            </button>
          )}

          {/* 觀眾加入本地放映室卡片 */}
          <div className="p-3 rounded-xl bg-sc-surface border border-sc-border space-y-2.5 shadow-sm">
            <div className="text-xs font-bold text-sc-text">{lsLabels.joinSectionTitle}</div>
            <input
              type="text"
              data-testid="sidepanel-local-join-input"
              value={joinCodeInput}
              onChange={(e) => setJoinCodeInput(e.target.value)}
              placeholder={lsLabels.joinPlaceholder}
              className="w-full bg-sc-surface-deep border border-sc-border-strong rounded-lg px-2.5 py-2 text-xs font-mono text-sc-text focus:outline-none focus:border-sc-accent"
            />
            <button
              type="button"
              data-testid="sidepanel-local-join-btn"
              onClick={handleJoinLocalRoom}
              disabled={!joinCodeInput.trim()}
              className="w-full py-2 rounded-lg bg-sc-accent-2 hover:opacity-90 disabled:opacity-50 text-white text-xs font-bold transition cursor-pointer"
            >
              {lsLabels.joinRoomBtn}
            </button>
          </div>
        </>
      )}

      {/* 進階選配：自訂 TURN 伺服器 */}
      <div className="rounded-xl bg-sc-surface border border-sc-border overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvancedTurn((prev) => !prev)}
          className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold text-sc-text-muted hover:text-sc-text cursor-pointer"
        >
          <span>{lsLabels.turnAdvancedTitle}</span>
          {showAdvancedTurn ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>

        {showAdvancedTurn && (
          <div className="px-3 pb-3 space-y-2 border-t border-sc-border pt-2">
            <p className="text-[10px] text-sc-text-subtle leading-relaxed">{lsLabels.turnAdvancedDesc}</p>
            <input
              type="text"
              placeholder="turn:your-turn.example.com:3478"
              value={turnUrl}
              onChange={(e) => setTurnUrl(e.target.value)}
              className="w-full bg-sc-surface-deep border border-sc-border-strong rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-sc-text"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                placeholder="Username"
                value={turnUser}
                onChange={(e) => setTurnUser(e.target.value)}
                className="w-full bg-sc-surface-deep border border-sc-border-strong rounded-lg px-2.5 py-1.5 text-[11px] text-sc-text"
              />
              <input
                type="password"
                placeholder="Credential"
                value={turnCred}
                onChange={(e) => setTurnCred(e.target.value)}
                className="w-full bg-sc-surface-deep border border-sc-border-strong rounded-lg px-2.5 py-1.5 text-[11px] text-sc-text"
              />
            </div>
            <button
              type="button"
              onClick={handleSaveTurn}
              className="w-full py-1.5 rounded-lg bg-sc-surface-2 hover:bg-sc-border text-sc-text text-[11px] font-semibold cursor-pointer"
            >
              {turnSavedToast ? lsLabels.turnSaved : lsLabels.turnSaveBtn}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
