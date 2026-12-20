import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Cast,
  Check,
  Copy,
  FileVideo,
  Film,
  HardDriveUpload,
  Loader2,
  LogOut,
  Maximize,
  MonitorUp,
  PictureInPicture2,
  Radio,
  Subtitles,
  UserCheck,
  Users,
  UserX,
  Volume2,
  VolumeX
} from 'lucide-react';
import {
  FileTransferStrategy,
  JoinRequest,
  LocalStreamMode,
  MediaCaptureSource,
  P2PStatus,
  SubtitleCue,
  SyncData
} from '../types/protocol';
import { useTranslation } from '../locales';
import { LanguageSelector } from '../components/LanguageSelector';
import { ThemeSelector } from '../components/ThemeSelector';
import { formatLocalStreamShareCode, parseConnectionCode } from '../utils/connectionParser';
import { SubtitleOverlay } from './SubtitleOverlay';
import { findActiveSubtitleCues, parseSubtitleContent } from './subtitleParser';
import { formatBytes } from './p2p/chunkProtocol';
import {
  captureMediaStream,
  detectVideoAudioSupport,
  stopStreamIfDisplayMedia
} from './p2p/mediaStreamEngine';
import { LocalStreamPeerManager } from './p2p/localStreamPeerManager';
import {
  INITIAL_LOCAL_STREAM_SNAPSHOT,
  LocalStreamBridgeCommand,
  LocalStreamSnapshot,
  PeerTransferSnapshot,
  createLocalStreamBridge,
  loadCustomTurnConfig
} from './localStreamBridge';

function readInitialQueryParams(): {
  role: 'HOST' | 'GUEST';
  mode: LocalStreamMode;
  roomId: string;
} {
  try {
    const params = new URLSearchParams(window.location.search);
    const role = params.get('role') === 'guest' ? 'GUEST' : 'HOST';
    const mode: LocalStreamMode = params.get('mode') === 'FILE_TRANSFER' ? 'FILE_TRANSFER' : 'MEDIA_STREAM';
    const roomId = (params.get('roomId') || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    return { role, mode, roomId };
  } catch {
    return { role: 'HOST', mode: 'MEDIA_STREAM', roomId: '' };
  }
}

export default function TheaterApp() {
  const { t, translateReturnCode } = useTranslation();
  const initialParams = useMemo(() => readInitialQueryParams(), []);

  const [role, setRole] = useState<'HOST' | 'GUEST'>(initialParams.role);
  const [streamMode, setStreamMode] = useState<LocalStreamMode>(initialParams.mode);
  const [fileTransferStrategy, setFileTransferStrategy] = useState<FileTransferStrategy>('BUFFERED_STREAM');
  const [captureSource, setCaptureSource] = useState<MediaCaptureSource>('VIDEO_ELEMENT');
  const [roomId, setRoomId] = useState<string>(initialParams.roomId);
  const [joinCodeInput, setJoinCodeInput] = useState<string>(
    initialParams.roomId ? formatLocalStreamShareCode(initialParams.roomId) : ''
  );
  const [status, setStatus] = useState<P2PStatus>('DISCONNECTED');
  const [allowGuestControl, setAllowGuestControl] = useState<boolean>(false);
  const [connectedPeerCount, setConnectedPeerCount] = useState<number>(1);
  const [pendingJoinRequests, setPendingJoinRequests] = useState<JoinRequest[]>([]);
  const [guestAwaitingApproval, setGuestAwaitingApproval] = useState<boolean>(false);

  // 本地媒體與字幕狀態
  const [videoFileName, setVideoFileName] = useState<string>('');
  const [videoFileSize, setVideoFileSize] = useState<number>(0);
  const [videoObjectUrl, setVideoObjectUrl] = useState<string>('');
  const [subtitleFileName, setSubtitleFileName] = useState<string>('');
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [subtitleEnabled, setSubtitleEnabled] = useState<boolean>(true);
  const [subtitleOffsetSec, setSubtitleOffsetSec] = useState<number>(0);
  const [subtitleFontScale, setSubtitleFontScale] = useState<number>(1);
  const [activeCues, setActiveCues] = useState<SubtitleCue[]>([]);

  // 畫質、音軌警告與傳輸進度
  const [maxBitrateMbps, setMaxBitrateMbps] = useState<2.5 | 5 | 8>(5);
  const [maxResolution, setMaxResolution] = useState<'720p' | '1080p'>('1080p');
  const [audioWarning, setAudioWarning] = useState<boolean>(false);
  const [guestTransferPercent, setGuestTransferPercent] = useState<number>(0);
  const [guestTransferBps, setGuestTransferBps] = useState<number>(0);
  const [guestBufferAheadSec, setGuestBufferAheadSec] = useState<number>(0);
  const [guestTargetBufferSec, setGuestTargetBufferSec] = useState<number>(25);
  const [guestStorageBackend, setGuestStorageBackend] = useState<string>('');
  const [peerTransfers, setPeerTransfers] = useState<PeerTransferSnapshot[]>([]);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [showFfmpegHelper, setShowFfmpegHelper] = useState<boolean>(false);
  const [ffmpegCopiedId, setFfmpegCopiedId] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [isDraggingOver, setIsDraggingOver] = useState<boolean>(false);
  const [guestVolume, setGuestVolume] = useState<number>(1);
  const [guestMuted, setGuestMuted] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const theaterContainerRef = useRef<HTMLDivElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const subtitleInputRef = useRef<HTMLInputElement | null>(null);

  const managerRef = useRef<LocalStreamPeerManager | null>(null);
  const hostMediaStreamRef = useRef<MediaStream | null>(null);
  const hostCaptureSourceRef = useRef<MediaCaptureSource>('VIDEO_ELEMENT');
  const hostFileRef = useRef<File | null>(null);
  const subtitleCuesRef = useRef<SubtitleCue[]>([]);
  const hasManualSubtitleRef = useRef<boolean>(false);
  const subtitleOffsetRef = useRef<number>(0);
  const remoteSubClockRef = useRef<{ currentTime: number; paused: boolean; playbackRate: number; updatedAt: number }>({
    currentTime: 0,
    paused: true,
    playbackRate: 1,
    updatedAt: 0
  });
  const isProgrammaticRef = useRef<boolean>(false);
  const programmaticTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAppliedSeqRef = useRef<number>(0);
  const autoJoinedRef = useRef<boolean>(false);
  const bridgeRef = useRef<ReturnType<typeof createLocalStreamBridge> | null>(null);

  const lsLabels = (t as any).localStream || {
    theaterTitle: 'Syncine P2P 本地放映室',
    experimentalBadge: 'v3.0.0 試驗模式',
    hostRole: '房主放映端',
    guestRole: '觀眾觀影端',
    modeMediaStream: '模式 1：視窗畫面串流',
    modeMediaStreamDesc: '即時分享本地播放畫面與音訊，即點即看免等待',
    modeFileTransfer: '模式 2：P2P 資源直傳',
    modeFileTransferDesc: '透過 DataChannel 直傳原始資源（預設邊緩衝邊播，亦保留全量傳檔）',
    strategyBufferedLabel: '邊緩衝邊播（預設）',
    strategyBufferedHint: '維持約 25 秒前置緩衝並自動回收舊緩衝，快速起播且支援跳轉',
    strategyFullLabel: '完整預載傳檔',
    strategyFullHint: '透過 OPFS 磁碟沙盒完整傳完檔案後無損播放（相容非 MSE 格式）',
    switchToFullFallbackBtn: '改用完整預載傳檔',
    bufferAheadLabel: '前置緩衝',
    pickVideoBtn: '選取本地影片',
    pickSubtitleBtn: '載入外掛字幕 (.srt/.vtt/.ass)',
    dropHint: '拖放本地影片或外掛字幕檔至此處',
    captureVideoSource: '放映室播放器擷取',
    captureDisplaySource: '分享視窗／分頁畫面',
    createRoomBtn: '建立 P2P 放映室',
    joinRoomBtn: '申請加入放映室',
    leaveRoomBtn: '結束並離開',
    copyShareCode: '複製邀請碼',
    copiedShareCode: '已複製',
    awaitingApprovalTitle: '等待房主審核入房...',
    awaitingApprovalDesc: '連線已送出，請等待房主點擊允許。',
    audioWarningBanner: '偵測到本影片可能沒有音訊軌或採用 Chrome 不支援之音訊編碼（如 AC3 / DTS）。建議使用 AAC / Opus 音軌的 MP4 / WebM 檔案。',
    guestWaitingMedia: '等待房主載入影片並開始推流...',
    guestReceivingFile: '正在透過 P2P 接收原始影音檔案...',
    hostOnlyControlBadge: '僅房主控制播放',
    unmuteHint: '點擊開啟聲音',
    pipBtn: '子母畫面',
    fullscreenBtn: '全螢幕'
  };

  useEffect(() => {
    subtitleCuesRef.current = subtitleCues;
  }, [subtitleCues]);

  useEffect(() => {
    subtitleOffsetRef.current = subtitleOffsetSec;
  }, [subtitleOffsetSec]);

  const markProgrammatic = useCallback((durationMs: number = 900) => {
    isProgrammaticRef.current = true;
    if (programmaticTimerRef.current) clearTimeout(programmaticTimerRef.current);
    programmaticTimerRef.current = setTimeout(() => {
      isProgrammaticRef.current = false;
    }, durationMs);
  }, []);

  const applyRemoteSyncToVideo = useCallback(
    (data: SyncData) => {
      const video = videoRef.current;
      if (!video) return;
      if (typeof data.seq === 'number' && data.seq < lastAppliedSeqRef.current) {
        return;
      }
      if (typeof data.seq === 'number') {
        lastAppliedSeqRef.current = data.seq;
      }

      const rawLatency = (Date.now() - data.timestamp) / 2 / 1000;
      const networkLatency = Math.min(1.5, Math.max(0, Number.isFinite(rawLatency) ? rawLatency : 0));
      const serverPaused = data.paused !== undefined ? data.paused : data.action === 'PAUSE';
      const isPlayingUpdate =
        data.action === 'PLAY' ||
        (data.action === 'HEARTBEAT' && !serverPaused) ||
        (data.action === 'SEEK' && !serverPaused);
      const targetTime = data.currentTime + (isPlayingUpdate ? networkLatency : 0);
      const diff = Math.abs(video.currentTime - targetTime);

      markProgrammatic(900);

      if (typeof data.playbackRate === 'number' && Math.abs(video.playbackRate - data.playbackRate) > 0.01) {
        video.playbackRate = data.playbackRate;
      }

      if (data.action !== 'HEARTBEAT' || diff > 3) {
        try {
          video.currentTime = targetTime;
        } catch {
          // ignore unseekable state
        }
      }

      if (serverPaused) {
        if (!video.paused) video.pause();
      } else {
        if (video.paused) {
          video.play().catch(() => {});
        }
      }
    },
    [markProgrammatic]
  );

  // 初始化 P2P Manager
  useEffect(() => {
    const manager = new LocalStreamPeerManager({
      onStatusChange: (nextStatus, nextErr) => {
        setStatus(nextStatus);
        if (nextErr !== undefined) {
          setErrorCode(nextErr);
        }
        if (nextStatus === 'DISCONNECTED') {
          setGuestAwaitingApproval(false);
        }
      },
      onPendingRequestsChange: (reqs) => setPendingJoinRequests(reqs),
      onMemberCountChange: (count) => setConnectedPeerCount(count),
      onGuestApproved: (info) => {
        setRoomId(info.roomId);
        setStreamMode(info.streamMode);
        setFileTransferStrategy(info.fileTransferStrategy || 'BUFFERED_STREAM');
        setAllowGuestControl(false);
        setConnectedPeerCount(info.memberCount);
        setGuestAwaitingApproval(false);
        setErrorCode(null);
      },
      onModeChanged: (nextMode) => {
        setStreamMode(nextMode);
        if (nextMode === 'MEDIA_STREAM') {
          setGuestTransferPercent(0);
          setGuestTransferBps(0);
          setGuestBufferAheadSec(0);
        }
      },
      onStrategyChanged: (nextStrategy) => {
        setFileTransferStrategy(nextStrategy);
        setGuestTransferPercent(0);
        setGuestTransferBps(0);
        setGuestBufferAheadSec(0);
      },
      onPermissionUpdated: () => setAllowGuestControl(false),
      onRemoteStreamReceived: (remoteStream) => {
        const video = videoRef.current;
        if (video) {
          video.src = '';
          video.srcObject = remoteStream;
          video.play().catch(() => {
            // 若瀏覽器自動播放政策阻擋有聲播放，自動靜音起播並讓觀眾一鍵取消靜音
            video.muted = true;
            setGuestMuted(true);
            video.play().catch(() => {});
          });
        }
      },
      onSubtitleReceived: (payload) => {
        if (!payload) {
          setSubtitleFileName('');
          setSubtitleCues([]);
          setActiveCues([]);
          return;
        }
        setSubtitleFileName(payload.title);
        setSubtitleCues(payload.cues);
        setSubtitleOffsetSec(payload.offsetSec || 0);
      },
      onSubtitleTimecodeReceived: (tc) => {
        remoteSubClockRef.current = {
          currentTime: tc.currentTime,
          paused: tc.paused,
          playbackRate: tc.playbackRate || 1,
          updatedAt: Date.now()
        };
      },
      onSyncStateReceived: (syncData) => {
        applyRemoteSyncToVideo(syncData);
      },
      onSyncSeqAckReceived: (ack) => {
        if (ack.seq > lastAppliedSeqRef.current) {
          lastAppliedSeqRef.current = ack.seq;
        }
      },
      onHostTransfersUpdated: (list) => setPeerTransfers(list),
      onGuestTransferProgress: (percent, bps, backend) => {
        setGuestTransferPercent(percent);
        setGuestTransferBps(bps);
        setGuestStorageBackend(backend);
      },
      onGuestBufferStatus: (aheadSec, targetSec) => {
        setGuestBufferAheadSec(aheadSec);
        setGuestTargetBufferSec(targetSec);
        setGuestStorageBackend('MSE_BUFFERED');
      },
      onGuestFileReady: (objectUrl, backend, isComplete) => {
        setGuestStorageBackend(backend);
        if (isComplete) setGuestTransferPercent(100);
        const video = videoRef.current;
        if (video) {
          video.srcObject = null;
          video.src = objectUrl;
          setVideoObjectUrl(objectUrl);
        }
      },
      onAudioUnsupportedDetected: (unsupported) => {
        if (unsupported) setAudioWarning(true);
      },
      onEmbeddedSubtitleExtracted: (cues) => {
        if (!hasManualSubtitleRef.current && cues.length > 0) {
          setSubtitleCues(cues);
          setSubtitleFileName(lsLabels.embeddedSubtitleLoaded || 'MKV Embedded');
          setSubtitleEnabled(true);
        }
      },
      onRoomClosed: () => {
        setStatus('DISCONNECTED');
        setGuestAwaitingApproval(false);
        setErrorCode('ERR_ROOM_CLOSED');
      }
    });

    managerRef.current = manager;

    const handleBeforeUnload = () => {
      stopStreamIfDisplayMedia(hostMediaStreamRef.current, hostCaptureSourceRef.current);
      void manager.close(true);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      stopStreamIfDisplayMedia(hostMediaStreamRef.current, hostCaptureSourceRef.current);
      void manager.close(true);
    };
  }, [applyRemoteSyncToVideo]);

  const refreshHostCaptureStream = useCallback(
    async (sourceOverride?: MediaCaptureSource) => {
      const targetSource = sourceOverride || captureSource;
      if (role !== 'HOST' || streamMode !== 'MEDIA_STREAM') return;
      const video = videoRef.current;
      if (targetSource === 'VIDEO_ELEMENT' && (!video || !video.src)) return;

      try {
        stopStreamIfDisplayMedia(hostMediaStreamRef.current, hostCaptureSourceRef.current);
        const result = await captureMediaStream(targetSource, video);
        hostMediaStreamRef.current = result.stream;
        hostCaptureSourceRef.current = result.source;
        setAudioWarning(!result.hasAudioTrack);
        setErrorCode(null);
        await managerRef.current?.setHostMediaStream(result.stream);
      } catch (err: any) {
        setErrorCode(err?.message || 'ERR_MEDIA_CAPTURE_FAILED');
      }
    },
    [captureSource, role, streamMode]
  );

  const handleSelectVideoFile = useCallback(
    async (file: File) => {
      if (!file) return;
      if (videoObjectUrl) {
        try {
          URL.revokeObjectURL(videoObjectUrl);
        } catch {
          // ignore
        }
      }

      const nextUrl = URL.createObjectURL(file);
      hostFileRef.current = file;
      setVideoObjectUrl(nextUrl);
      setVideoFileName(file.name);
      setVideoFileSize(file.size);
      setAudioWarning(false);
      setErrorCode(null);
      setShowFfmpegHelper(false);
      if (!hasManualSubtitleRef.current) {
        setSubtitleCues([]);
        setSubtitleFileName('');
      }

      const video = videoRef.current;
      if (video) {
        video.srcObject = null;
        video.src = nextUrl;
        video.load();
      }

      managerRef.current?.setHostFile(file);
    },
    [videoObjectUrl]
  );

  const handleSelectSubtitleFile = useCallback(async (file: File) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseSubtitleContent(text, file.name);
      if (parsed.cues.length === 0) {
        setErrorCode('ERR_SUBTITLE_PARSE_FAILED');
        return;
      }
      hasManualSubtitleRef.current = true;
      setSubtitleFileName(file.name);
      setSubtitleCues(parsed.cues);
      setSubtitleEnabled(true);
      setErrorCode(null);
      managerRef.current?.setHostSubtitle({
        title: file.name,
        cues: parsed.cues,
        offsetSec: subtitleOffsetRef.current
      });
    } catch {
      setErrorCode('ERR_SUBTITLE_PARSE_FAILED');
    }
  }, []);

  const handleCreateRoom = useCallback(
    async (
      modeOverride?: LocalStreamMode,
      allowGuestOverride?: boolean,
      strategyOverride?: FileTransferStrategy
    ) => {
      const targetMode = modeOverride || streamMode;
      const targetStrategy = strategyOverride || fileTransferStrategy;
      const targetAllow = allowGuestOverride !== undefined ? allowGuestOverride : allowGuestControl;
      setRole('HOST');
      setStreamMode(targetMode);
      setFileTransferStrategy(targetStrategy);
      setAllowGuestControl(targetAllow);
      setErrorCode(null);

      try {
        const customTurn = await loadCustomTurnConfig();
        const newRoomId = await managerRef.current!.createRoom({
          streamMode: targetMode,
          fileTransferStrategy: targetStrategy,
          allowGuestControl: targetAllow,
          customTurn
        });
        setRoomId(newRoomId);

        if (subtitleCuesRef.current.length > 0) {
          managerRef.current?.setHostSubtitle({
            title: subtitleFileName || 'subtitle',
            cues: subtitleCuesRef.current,
            offsetSec: subtitleOffsetRef.current
          });
        }
        if (hostFileRef.current) {
          managerRef.current?.setHostFile(hostFileRef.current);
        }
        if (targetMode === 'MEDIA_STREAM') {
          await refreshHostCaptureStream();
        }
      } catch (err: any) {
        setErrorCode(err?.message || 'ERR_P2P_SIGNAL_FAILED');
      }
    },
    [allowGuestControl, fileTransferStrategy, refreshHostCaptureStream, streamMode, subtitleFileName]
  );

  const handleJoinRoom = useCallback(async (rawCode?: string) => {
    const input = (rawCode ?? joinCodeInput).trim();
    if (!input) return;
    const parsed = parseConnectionCode(input, 'P2P');
    const cleanId = parsed.roomId;
    if (!cleanId || !/^[A-Z0-9]{6}$/.test(cleanId)) {
      setErrorCode('ERR_INVALID_CODE');
      return;
    }

    setRole('GUEST');
    setRoomId(cleanId);
    setErrorCode(null);
    setGuestAwaitingApproval(true);

    try {
      const customTurn = await loadCustomTurnConfig();
      await managerRef.current!.joinRoom({
        roomId: cleanId,
        guestName: 'Guest',
        customTurn
      });
    } catch (err: any) {
      setGuestAwaitingApproval(false);
      setErrorCode(err?.message || 'ERR_P2P_TIMEOUT');
    }
  }, [joinCodeInput]);

  const handleLeaveRoom = useCallback(async () => {
    stopStreamIfDisplayMedia(hostMediaStreamRef.current, hostCaptureSourceRef.current);
    hostMediaStreamRef.current = null;
    await managerRef.current?.close(true);
    setRoomId('');
    setPendingJoinRequests([]);
    setGuestAwaitingApproval(false);
    setConnectedPeerCount(1);
    setPeerTransfers([]);
    setGuestTransferPercent(0);
    setGuestTransferBps(0);
    setErrorCode(null);
  }, []);

  // 若 URL 帶有 ?role=guest&roomId=XXXXXX 自動發起加入
  useEffect(() => {
    if (!autoJoinedRef.current && initialParams.role === 'GUEST' && initialParams.roomId) {
      autoJoinedRef.current = true;
      void handleJoinRoom(initialParams.roomId);
    }
  }, [handleJoinRoom, initialParams]);

  // 字幕渲染與房主模式 1 時間軸廣播 (200ms) + 模式 2 房主心跳 (3000ms)
  useEffect(() => {
    const subInterval = setInterval(() => {
      const cues = subtitleCuesRef.current;
      const offset = subtitleOffsetRef.current;

      if (role === 'HOST') {
        const video = videoRef.current;
        if (video) {
          setActiveCues(findActiveSubtitleCues(cues, video.currentTime, offset));
          if (status === 'CONNECTED' && streamMode === 'MEDIA_STREAM') {
            managerRef.current?.broadcastSubtitleTimecode(video.currentTime, video.paused, video.playbackRate || 1);
          }
          if (!video.paused && !detectVideoAudioSupport(video)) {
            setAudioWarning(true);
          }
        }
      } else if (streamMode === 'FILE_TRANSFER') {
        const video = videoRef.current;
        if (video) {
          setActiveCues(findActiveSubtitleCues(cues, video.currentTime, offset));
        }
      } else {
        // 觀眾模式 1：以房主最新時間軸為基準平滑內插
        const clk = remoteSubClockRef.current;
        const elapsed = clk.paused || clk.updatedAt === 0 ? 0 : ((Date.now() - clk.updatedAt) / 1000) * clk.playbackRate;
        const estimated = clk.currentTime + Math.min(2.0, Math.max(0, elapsed));
        setActiveCues(findActiveSubtitleCues(cues, estimated, offset));
      }
    }, 180);

    const heartbeatInterval = setInterval(() => {
      const video = videoRef.current;
      if (role === 'HOST' && status === 'CONNECTED' && streamMode === 'FILE_TRANSFER' && video && video.readyState >= 1) {
        managerRef.current?.sendSyncState({
          action: 'HEARTBEAT',
          currentTime: video.currentTime,
          paused: video.paused,
          playbackRate: video.playbackRate || 1,
          timestamp: Date.now()
        });
      }
    }, 3000);

    // 觀眾端模式 2A (BUFFERED_STREAM) 每 500ms 回報滑動緩衝信用視窗並清理舊緩衝
    const bufferCreditInterval = setInterval(() => {
      const video = videoRef.current;
      if (
        role === 'GUEST' &&
        status === 'CONNECTED' &&
        streamMode === 'FILE_TRANSFER' &&
        fileTransferStrategy === 'BUFFERED_STREAM' &&
        video
      ) {
        managerRef.current?.reportGuestBufferStatus(video.currentTime || 0, video.paused);
      }
    }, 500);

    return () => {
      clearInterval(subInterval);
      clearInterval(heartbeatInterval);
      clearInterval(bufferCreditInterval);
    };
  }, [fileTransferStrategy, role, status, streamMode]);

  // 播放器事件同步（模式 2 雙向 / 模式 1 房主本地自動啟動 captureStream）
  const handleVideoLoadedData = () => {
    if (role === 'HOST' && streamMode === 'MEDIA_STREAM' && captureSource === 'VIDEO_ELEMENT' && status === 'CONNECTED') {
      void refreshHostCaptureStream('VIDEO_ELEMENT');
    }
  };

  const emitActiveSync = (action: 'PLAY' | 'PAUSE' | 'SEEK') => {
    if (isProgrammaticRef.current) return;
    if (role !== 'HOST') return;
    if (status !== 'CONNECTED' || streamMode !== 'FILE_TRANSFER') return;
    const video = videoRef.current;
    if (!video) return;

    managerRef.current?.sendSyncState({
      action,
      currentTime: video.currentTime,
      paused: action === 'PAUSE' ? true : action === 'PLAY' ? false : video.paused,
      playbackRate: video.playbackRate || 1,
      timestamp: Date.now()
    });
  };

  // 與 Side Panel 的即時快照廣播與指令監聽
  const currentSnapshot = useMemo<LocalStreamSnapshot>(
    () => ({
      theaterOpen: true,
      role,
      roomId,
      shareCode: roomId ? formatLocalStreamShareCode(roomId) : '',
      status,
      streamMode,
      fileTransferStrategy,
      captureSource,
      allowGuestControl,
      connectedPeerCount,
      pendingJoinRequests,
      guestAwaitingApproval,
      videoFileName,
      videoFileSize,
      subtitleFileName,
      subtitleCueCount: subtitleCues.length,
      subtitleEnabled,
      subtitleOffsetSec,
      subtitleFontScale,
      maxBitrateMbps,
      maxResolution,
      audioWarning,
      guestTransferPercent,
      guestTransferBps,
      guestBufferAheadSec,
      guestTargetBufferSec,
      guestStorageBackend,
      peerTransfers,
      errorCode,
      updatedAt: Date.now()
    }),
    [
      allowGuestControl,
      audioWarning,
      captureSource,
      connectedPeerCount,
      errorCode,
      fileTransferStrategy,
      guestAwaitingApproval,
      guestBufferAheadSec,
      guestStorageBackend,
      guestTargetBufferSec,
      guestTransferBps,
      guestTransferPercent,
      maxBitrateMbps,
      maxResolution,
      peerTransfers,
      pendingJoinRequests,
      role,
      roomId,
      status,
      streamMode,
      subtitleCues.length,
      subtitleEnabled,
      subtitleFileName,
      subtitleFontScale,
      subtitleOffsetSec,
      videoFileName,
      videoFileSize
    ]
  );

  const snapshotRef = useRef<LocalStreamSnapshot>(currentSnapshot);
  snapshotRef.current = currentSnapshot;

  const handleBridgeCommand = useCallback(
    async (cmd: LocalStreamBridgeCommand) => {
      switch (cmd.action) {
        case 'CREATE_ROOM':
          await handleCreateRoom(cmd.streamMode, cmd.allowGuestControl, cmd.fileTransferStrategy);
          break;
        case 'JOIN_ROOM':
          setJoinCodeInput(formatLocalStreamShareCode(cmd.roomId));
          await handleJoinRoom(cmd.roomId);
          break;
        case 'LEAVE_ROOM':
          await handleLeaveRoom();
          break;
        case 'APPROVE_JOIN':
          managerRef.current?.approveJoinRequest(cmd.requestId);
          break;
        case 'REJECT_JOIN':
          managerRef.current?.rejectJoinRequest(cmd.requestId);
          break;
        case 'APPROVE_ALL':
          managerRef.current?.approveAllRequests();
          break;
        case 'SWITCH_MODE':
          setStreamMode(cmd.streamMode);
          await managerRef.current?.switchStreamMode(cmd.streamMode);
          if (cmd.streamMode === 'MEDIA_STREAM') {
            await refreshHostCaptureStream();
          }
          break;
        case 'SET_FILE_STRATEGY':
          setFileTransferStrategy(cmd.strategy);
          await managerRef.current?.switchFileTransferStrategy(cmd.strategy);
          break;
        case 'SET_CAPTURE_SOURCE':
          setCaptureSource(cmd.captureSource);
          await refreshHostCaptureStream(cmd.captureSource);
          break;
        case 'SET_BITRATE':
          setMaxBitrateMbps(cmd.maxBitrateMbps);
          await managerRef.current?.updateQualityOptions({ maxBitrateMbps: cmd.maxBitrateMbps });
          break;
        case 'SET_RESOLUTION':
          setMaxResolution(cmd.maxResolution);
          await managerRef.current?.updateQualityOptions({ maxResolution: cmd.maxResolution });
          break;
        case 'SET_SUBTITLE_OFFSET':
          setSubtitleOffsetSec(cmd.offsetSec);
          if (role === 'HOST' && subtitleCuesRef.current.length > 0) {
            managerRef.current?.setHostSubtitle({
              title: subtitleFileName || 'subtitle',
              cues: subtitleCuesRef.current,
              offsetSec: cmd.offsetSec
            });
          }
          break;
        case 'SET_SUBTITLE_ENABLED':
          setSubtitleEnabled(cmd.enabled);
          break;
        case 'SET_SUBTITLE_FONT_SCALE':
          setSubtitleFontScale(cmd.scale);
          break;
        case 'TOGGLE_PERMISSION':
          // 本地放映室鎖定僅房主控制
          setAllowGuestControl(false);
          managerRef.current?.setAllowGuestControl(false);
          break;
        case 'RESEND_FILE_TO_ALL':
          managerRef.current?.dispatchCurrentFileToAllGuests();
          break;
      }
    },
    [handleCreateRoom, handleJoinRoom, handleLeaveRoom, refreshHostCaptureStream, role, subtitleFileName]
  );

  const handleBridgeCommandRef = useRef(handleBridgeCommand);
  handleBridgeCommandRef.current = handleBridgeCommand;

  useEffect(() => {
    const bridge = createLocalStreamBridge((msg) => {
      if (msg.type === 'LS_BRIDGE_REQUEST_SNAPSHOT') {
        bridge.post({ type: 'LS_BRIDGE_SNAPSHOT', snapshot: snapshotRef.current });
      } else if (msg.type === 'LS_BRIDGE_COMMAND') {
        void handleBridgeCommandRef.current(msg.command);
      }
    });
    bridgeRef.current = bridge;
    bridge.post({ type: 'LS_BRIDGE_SNAPSHOT', snapshot: snapshotRef.current });

    return () => {
      bridge.post({
        type: 'LS_BRIDGE_SNAPSHOT',
        snapshot: { ...INITIAL_LOCAL_STREAM_SNAPSHOT, theaterOpen: false, updatedAt: Date.now() }
      });
      bridge.close();
    };
  }, []);

  useEffect(() => {
    bridgeRef.current?.post({ type: 'LS_BRIDGE_SNAPSHOT', snapshot: currentSnapshot });
  }, [currentSnapshot]);

  const handleDropFiles = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    if (role !== 'HOST') return;
    const files = Array.from(e.dataTransfer.files || []);
    for (const file of files) {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.srt') || lower.endsWith('.vtt') || lower.endsWith('.ass') || lower.endsWith('.ssa')) {
        void handleSelectSubtitleFile(file);
      } else if (file.type.startsWith('video/') || /\.(mp4|webm|mkv|mov|m4v)$/i.test(lower)) {
        void handleSelectVideoFile(file);
      }
    }
  };

  const handleToggleFullscreen = () => {
    const el = theaterContainerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      el.requestFullscreen().catch(() => {});
    }
  };

  const handleTogglePiP = () => {
    const video = videoRef.current as any;
    if (!video || typeof video.requestPictureInPicture !== 'function') return;
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture().catch(() => {});
    } else {
      video.requestPictureInPicture().catch(() => {});
    }
  };

  const shareCode = roomId ? formatLocalStreamShareCode(roomId) : '';

  return (
    <div className="min-h-screen bg-sc-bg text-sc-text flex flex-col">
      {/* 頂部導覽列 */}
      <header className="border-b border-sc-border bg-sc-surface/90 backdrop-blur px-5 py-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-sc-accent/15 border border-sc-accent/35 flex items-center justify-center flex-shrink-0">
            <Film className="w-5 h-5 text-sc-accent-text" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="font-bold text-base sc-brand-gradient truncate">{lsLabels.theaterTitle}</h1>
              <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-sc-accent/15 text-sc-accent-text border border-sc-accent/30">
                {lsLabels.experimentalBadge}
              </span>
              <span className="px-2 py-0.5 text-[10px] font-semibold rounded-full bg-sc-surface-2 text-sc-text-muted border border-sc-border">
                {role === 'HOST' ? lsLabels.hostRole : lsLabels.guestRole}
              </span>
            </div>
            <p className="text-[11px] text-sc-text-subtle truncate">
              {streamMode === 'MEDIA_STREAM' ? lsLabels.modeMediaStream : lsLabels.modeFileTransfer}
              {videoFileName ? ` • ${videoFileName} (${formatBytes(videoFileSize)})` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {shareCode && status === 'CONNECTED' && (
            <button
              type="button"
              data-testid="theater-copy-code-btn"
              onClick={() => {
                navigator.clipboard?.writeText(shareCode).catch(() => {});
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sc-accent/15 hover:bg-sc-accent/25 border border-sc-accent/35 text-sc-accent-text text-xs font-mono font-bold transition cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? lsLabels.copiedShareCode : shareCode}</span>
            </button>
          )}

          {status === 'CONNECTED' && (
            <span className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-sc-surface-2 border border-sc-border text-xs font-semibold text-sc-text-muted">
              <Users className="w-3.5 h-3.5 text-sc-accent-text" />
              {connectedPeerCount}
            </span>
          )}

          <ThemeSelector />
          <LanguageSelector />
        </div>
      </header>

      {/* 主體區塊 */}
      <main className="flex-1 max-w-6xl w-full mx-auto p-4 md:p-6 flex flex-col gap-4">
        {errorCode && (
          <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-400 text-xs space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                <span>{translateReturnCode(errorCode)}</span>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {role === 'HOST' &&
                  (errorCode === 'ERR_MSE_CONTAINER_UNSUPPORTED' || errorCode === 'ERR_MSE_VIDEO_CODEC_UNSUPPORTED') && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setErrorCode(null);
                          setFileTransferStrategy('FULL_DOWNLOAD');
                          void managerRef.current?.switchFileTransferStrategy('FULL_DOWNLOAD');
                        }}
                        className="px-2.5 py-1 rounded-lg bg-sc-accent text-white text-[11px] font-bold cursor-pointer"
                      >
                        {lsLabels.switchToFullFallbackBtn}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setErrorCode(null);
                          setStreamMode('MEDIA_STREAM');
                          void managerRef.current?.switchStreamMode('MEDIA_STREAM').then(() => refreshHostCaptureStream());
                        }}
                        className="px-2.5 py-1 rounded-lg bg-sc-surface-2 border border-sc-border text-sc-text text-[11px] font-semibold cursor-pointer"
                      >
                        {lsLabels.switchToMediaStreamBtn || '改用模式 1 畫面串流'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowFfmpegHelper((prev) => !prev)}
                        className="px-2 py-1 rounded-lg bg-black/25 border border-rose-400/35 text-rose-200 text-[11px] font-mono cursor-pointer"
                      >
                        {lsLabels.ffmpegHelperToggle || 'FFmpeg 快速轉檔指令'}
                      </button>
                    </>
                  )}
                <button type="button" onClick={() => setErrorCode(null)} className="text-xs underline cursor-pointer">
                  ✕
                </button>
              </div>
            </div>

            {showFfmpegHelper &&
              role === 'HOST' &&
              (errorCode === 'ERR_MSE_CONTAINER_UNSUPPORTED' || errorCode === 'ERR_MSE_VIDEO_CODEC_UNSUPPORTED') && (
                <div className="p-2.5 rounded-lg bg-black/40 border border-white/10 space-y-2 text-[11px] font-mono text-slate-200">
                  {[
                    {
                      id: 'remux-aac',
                      cmd: 'ffmpeg -i input.mkv -c:v copy -c:a aac -b:a 192k -movflags frag_keyframe+empty_moov output.mp4'
                    },
                    {
                      id: 'transcode-8bit',
                      cmd: 'ffmpeg -i input.mkv -c:v libx264 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags frag_keyframe+empty_moov output.mp4'
                    }
                  ].map((item) => (
                    <div key={item.id} className="flex items-center justify-between gap-2">
                      <code className="truncate select-all">{item.cmd}</code>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(item.cmd).catch(() => {});
                          setFfmpegCopiedId(item.id);
                          setTimeout(() => setFfmpegCopiedId(null), 1800);
                        }}
                        className="px-2 py-0.5 rounded bg-sc-accent/80 text-white text-[10px] font-sans font-bold flex-shrink-0 cursor-pointer"
                      >
                        {ffmpegCopiedId === item.id
                          ? lsLabels.ffmpegCopied || '已複製'
                          : lsLabels.ffmpegCopyBtn || '複製指令'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
          </div>
        )}

        {audioWarning && (
          <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-400 text-xs flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" />
              <span>{lsLabels.audioWarningBanner}</span>
            </div>
            {role === 'HOST' && (
              <button
                type="button"
                onClick={() => {
                  const cmd = 'ffmpeg -i input.mkv -c:v copy -c:a aac -b:a 192k -movflags frag_keyframe+empty_moov output.mp4';
                  navigator.clipboard?.writeText(cmd).catch(() => {});
                  setFfmpegCopiedId('audio-aac');
                  setTimeout(() => setFfmpegCopiedId(null), 1800);
                }}
                className="px-2.5 py-1 rounded-lg bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[11px] font-semibold cursor-pointer"
              >
                {ffmpegCopiedId === 'audio-aac'
                  ? lsLabels.ffmpegCopied || '已複製'
                  : `FFmpeg (AAC) • ${lsLabels.ffmpegCopyBtn || '複製指令'}`}
              </button>
            )}
          </div>
        )}

        {/* 放映室主播放器視口（含拖放選檔＋向量字幕疊加層） */}
        <div
          ref={theaterContainerRef}
          onDragOver={(e) => {
            e.preventDefault();
            if (role === 'HOST') setIsDraggingOver(true);
          }}
          onDragLeave={() => setIsDraggingOver(false)}
          onDrop={handleDropFiles}
          className={`relative w-full aspect-video max-h-[68vh] rounded-2xl overflow-hidden bg-black border-2 transition shadow-2xl flex items-center justify-center ${
            isDraggingOver ? 'border-sc-accent ring-4 ring-sc-accent/30' : 'border-sc-border-strong'
          }`}
        >
          <video
            ref={videoRef}
            data-testid="theater-video"
            controls={role === 'HOST'}
            playsInline
            onContextMenu={(e) => {
              if (role === 'GUEST') e.preventDefault();
            }}
            onLoadedData={handleVideoLoadedData}
            onPlay={() => emitActiveSync('PLAY')}
            onPause={() => emitActiveSync('PAUSE')}
            onSeeking={() => {
              if (
                role === 'GUEST' &&
                streamMode === 'FILE_TRANSFER' &&
                fileTransferStrategy === 'BUFFERED_STREAM' &&
                videoRef.current
              ) {
                managerRef.current?.requestGuestBufferedSeekIfNeeded(videoRef.current.currentTime);
              }
            }}
            onSeeked={() => emitActiveSync('SEEK')}
            className="w-full h-full object-contain bg-black"
          />

          <SubtitleOverlay cues={activeCues} enabled={subtitleEnabled} fontScale={subtitleFontScale} />

          {/* 觀眾端極簡底部音量列（無進度條、無播放/暫停控制，僅由房主控制） */}
          {role === 'GUEST' && status === 'CONNECTED' && !guestAwaitingApproval && (
            <div
              data-testid="guest-audio-bar"
              className={`absolute bottom-3 left-3 z-20 flex items-center gap-2 px-3 py-1.5 rounded-xl bg-black/65 hover:bg-black/80 border border-white/15 text-white backdrop-blur-sm transition ${
                guestMuted ? 'opacity-100' : 'opacity-75 hover:opacity-100'
              }`}
            >
              <button
                type="button"
                data-testid="guest-mute-toggle-btn"
                onClick={() => {
                  const video = videoRef.current;
                  if (!video) return;
                  const nextMuted = !guestMuted;
                  video.muted = nextMuted;
                  setGuestMuted(nextMuted);
                  if (!nextMuted && video.volume === 0) {
                    video.volume = 0.8;
                    setGuestVolume(0.8);
                  }
                }}
                className="flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
                title={guestMuted ? (lsLabels.unmuteHint || '點擊開啟聲音') : 'Mute'}
              >
                {guestMuted || guestVolume === 0 ? (
                  <VolumeX className="w-4 h-4 text-amber-400" />
                ) : (
                  <Volume2 className="w-4 h-4 text-white" />
                )}
                {guestMuted && (
                  <span className="text-[11px] text-amber-300 font-bold">
                    {lsLabels.unmuteHint || '點擊開啟聲音'}
                  </span>
                )}
              </button>
              <input
                type="range"
                aria-label="Volume"
                min="0"
                max="1"
                step="0.05"
                value={guestMuted ? 0 : guestVolume}
                onChange={(e) => {
                  const nextVol = Number(e.target.value);
                  setGuestVolume(nextVol);
                  const nextMuted = nextVol === 0;
                  setGuestMuted(nextMuted);
                  const video = videoRef.current;
                  if (video) {
                    video.volume = nextVol;
                    video.muted = nextMuted;
                  }
                }}
                className="w-20 accent-emerald-400 cursor-pointer"
              />
              <span className="text-[10px] text-white/70 border-l border-white/20 pl-2 select-none">
                {lsLabels.hostOnlyControlBadge || '僅房主控制播放'}
              </span>
            </div>
          )}

          {/* 空狀態 / 等待畫面提示層 */}
          {role === 'HOST' && !videoObjectUrl && captureSource === 'VIDEO_ELEMENT' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/75 p-6 text-center z-10">
              <div className="w-16 h-16 rounded-2xl bg-sc-accent/15 border border-sc-accent/40 flex items-center justify-center">
                <FileVideo className="w-8 h-8 text-sc-accent-text" />
              </div>
              <p className="text-sm font-semibold text-white">{lsLabels.dropHint}</p>
              <div className="flex items-center gap-2.5 flex-wrap justify-center">
                <button
                  type="button"
                  data-testid="theater-pick-video-btn"
                  onClick={() => videoInputRef.current?.click()}
                  className="px-4 py-2 rounded-xl bg-sc-accent hover:bg-sc-accent-hover text-white text-xs font-bold flex items-center gap-1.5 transition cursor-pointer shadow-lg"
                >
                  <FileVideo className="w-4 h-4" />
                  {lsLabels.pickVideoBtn}
                </button>
                <button
                  type="button"
                  data-testid="theater-pick-subtitle-btn"
                  onClick={() => subtitleInputRef.current?.click()}
                  className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white border border-white/20 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Subtitles className="w-4 h-4" />
                  {lsLabels.pickSubtitleBtn}
                </button>
              </div>
            </div>
          )}

          {role === 'GUEST' && guestAwaitingApproval && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 p-6 text-center z-10">
              <Loader2 className="w-10 h-10 text-sc-accent-text animate-spin" />
              <h2 className="text-base font-bold text-white">{lsLabels.awaitingApprovalTitle}</h2>
              <p className="text-xs text-slate-300 max-w-md">{lsLabels.awaitingApprovalDesc}</p>
            </div>
          )}

          {role === 'GUEST' &&
            status === 'CONNECTED' &&
            streamMode === 'FILE_TRANSFER' &&
            fileTransferStrategy === 'FULL_DOWNLOAD' &&
            guestTransferPercent > 0 &&
            guestTransferPercent < 100 && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 p-6 text-center z-10">
                <HardDriveUpload className="w-9 h-9 text-sc-accent-text animate-pulse" />
                <div className="text-sm font-bold text-white">{lsLabels.guestReceivingFile}</div>
                <div className="w-72 max-w-full h-2.5 rounded-full bg-slate-800 overflow-hidden border border-slate-700">
                  <div
                    className="h-full bg-sc-accent transition-all duration-200"
                    style={{ width: `${guestTransferPercent}%` }}
                  />
                </div>
                <div className="text-xs font-mono text-slate-300">
                  {guestTransferPercent.toFixed(1)}% • {formatBytes(guestTransferBps)}/s ({guestStorageBackend})
                </div>
              </div>
            )}

          {/* 右上角快捷浮動按鈕 (PiP / Fullscreen) */}
          <div className="absolute top-3 right-3 flex items-center gap-1.5 z-20">
            <button
              type="button"
              onClick={handleTogglePiP}
              title={lsLabels.pipBtn}
              className="p-2 rounded-lg bg-black/60 hover:bg-black/80 text-white border border-white/15 transition cursor-pointer"
            >
              <PictureInPicture2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleToggleFullscreen}
              title={lsLabels.fullscreenBtn}
              className="p-2 rounded-lg bg-black/60 hover:bg-black/80 text-white border border-white/15 transition cursor-pointer"
            >
              <Maximize className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 隱藏檔案選擇器 */}
        <input
          ref={videoInputRef}
          type="file"
          accept="video/*,.mkv,.mp4,.webm,.mov"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleSelectVideoFile(f);
            e.target.value = '';
          }}
        />
        <input
          ref={subtitleInputRef}
          type="file"
          accept=".srt,.vtt,.ass,.ssa,text/vtt"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleSelectSubtitleFile(f);
            e.target.value = '';
          }}
        />

        {/* 底部控制控制台 */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* 左欄：模式選擇與資源載入 */}
          <div className="lg:col-span-2 bg-sc-surface border border-sc-border rounded-2xl p-4 space-y-3.5 shadow-sm">
            {role === 'HOST' ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    data-testid="theater-mode-media-btn"
                    onClick={() => {
                      setStreamMode('MEDIA_STREAM');
                      void managerRef.current?.switchStreamMode('MEDIA_STREAM').then(() => refreshHostCaptureStream());
                    }}
                    className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                      streamMode === 'MEDIA_STREAM'
                        ? 'bg-sc-accent/15 border-sc-accent text-sc-text shadow-sm'
                        : 'bg-sc-surface-deep/60 border-sc-border text-sc-text-muted hover:border-sc-border-strong'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-xs mb-1">
                      <Cast className="w-4 h-4 text-sc-accent-text" />
                      <span>{lsLabels.modeMediaStream}</span>
                    </div>
                    <p className="text-[11px] text-sc-text-subtle leading-relaxed">{lsLabels.modeMediaStreamDesc}</p>
                  </button>

                  <button
                    type="button"
                    data-testid="theater-mode-file-btn"
                    onClick={() => {
                      setStreamMode('FILE_TRANSFER');
                      void managerRef.current?.switchStreamMode('FILE_TRANSFER');
                    }}
                    className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                      streamMode === 'FILE_TRANSFER'
                        ? 'bg-sc-accent/15 border-sc-accent text-sc-text shadow-sm'
                        : 'bg-sc-surface-deep/60 border-sc-border text-sc-text-muted hover:border-sc-border-strong'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-xs mb-1">
                      <HardDriveUpload className="w-4 h-4 text-sc-accent-text" />
                      <span>{lsLabels.modeFileTransfer}</span>
                    </div>
                    <p className="text-[11px] text-sc-text-subtle leading-relaxed">{lsLabels.modeFileTransferDesc}</p>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => videoInputRef.current?.click()}
                    className="px-3.5 py-2 rounded-xl bg-sc-surface-2 hover:bg-sc-border text-sc-text text-xs font-semibold flex items-center gap-1.5 border border-sc-border-strong transition cursor-pointer"
                  >
                    <FileVideo className="w-3.5 h-3.5 text-sc-accent-text" />
                    {lsLabels.pickVideoBtn}
                  </button>

                  <button
                    type="button"
                    onClick={() => subtitleInputRef.current?.click()}
                    className="px-3.5 py-2 rounded-xl bg-sc-surface-2 hover:bg-sc-border text-sc-text text-xs font-semibold flex items-center gap-1.5 border border-sc-border-strong transition cursor-pointer"
                  >
                    <Subtitles className="w-3.5 h-3.5 text-sc-accent-text" />
                    {subtitleFileName ? `${subtitleFileName} (${subtitleCues.length})` : lsLabels.pickSubtitleBtn}
                  </button>

                  {streamMode === 'FILE_TRANSFER' && (
                    <div className="w-full p-2.5 rounded-xl bg-sc-surface-deep/80 border border-sc-border space-y-2 mt-1">
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          data-testid="strategy-buffered-btn"
                          onClick={() => {
                            setFileTransferStrategy('BUFFERED_STREAM');
                            void managerRef.current?.switchFileTransferStrategy('BUFFERED_STREAM');
                          }}
                          className={`p-2 rounded-lg border text-left transition cursor-pointer ${
                            fileTransferStrategy === 'BUFFERED_STREAM'
                              ? 'bg-sc-accent/15 border-sc-accent text-sc-text'
                              : 'bg-sc-surface border-sc-border text-sc-text-muted'
                          }`}
                        >
                          <div className="text-[11px] font-bold">{lsLabels.strategyBufferedLabel}</div>
                          <div className="text-[10px] text-sc-text-subtle mt-0.5">{lsLabels.strategyBufferedHint}</div>
                        </button>
                        <button
                          type="button"
                          data-testid="strategy-full-btn"
                          onClick={() => {
                            setFileTransferStrategy('FULL_DOWNLOAD');
                            void managerRef.current?.switchFileTransferStrategy('FULL_DOWNLOAD');
                          }}
                          className={`p-2 rounded-lg border text-left transition cursor-pointer ${
                            fileTransferStrategy === 'FULL_DOWNLOAD'
                              ? 'bg-sc-accent/15 border-sc-accent text-sc-text'
                              : 'bg-sc-surface border-sc-border text-sc-text-muted'
                          }`}
                        >
                          <div className="text-[11px] font-bold">{lsLabels.strategyFullLabel}</div>
                          <div className="text-[10px] text-sc-text-subtle mt-0.5">{lsLabels.strategyFullHint}</div>
                        </button>
                      </div>
                    </div>
                  )}

                  {streamMode === 'MEDIA_STREAM' && (
                    <button
                      type="button"
                      data-testid="theater-toggle-capture-source"
                      onClick={() => {
                        const next: MediaCaptureSource =
                          captureSource === 'VIDEO_ELEMENT' ? 'DISPLAY_MEDIA' : 'VIDEO_ELEMENT';
                        setCaptureSource(next);
                        void refreshHostCaptureStream(next);
                      }}
                      className="px-3.5 py-2 rounded-xl bg-sc-surface-deep hover:bg-sc-surface-2 text-sc-text-muted text-xs font-semibold flex items-center gap-1.5 border border-sc-border transition cursor-pointer"
                    >
                      <MonitorUp className="w-3.5 h-3.5 text-sc-accent-text" />
                      {captureSource === 'VIDEO_ELEMENT' ? lsLabels.captureVideoSource : lsLabels.captureDisplaySource}
                    </button>
                  )}
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={joinCodeInput}
                    onChange={(e) => setJoinCodeInput(e.target.value)}
                    placeholder="P2P-LS:XXXXXX"
                    className="flex-1 bg-sc-surface-deep border border-sc-border-strong rounded-xl px-3 py-2 text-sm font-mono text-sc-text focus:outline-none focus:border-sc-accent"
                  />
                  <button
                    type="button"
                    onClick={() => void handleJoinRoom()}
                    disabled={!joinCodeInput.trim() || status === 'CONNECTING'}
                    className="px-4 py-2 rounded-xl bg-sc-accent hover:bg-sc-accent-hover disabled:opacity-50 text-white text-xs font-bold transition cursor-pointer"
                  >
                    {lsLabels.joinRoomBtn}
                  </button>
                </div>
                {status === 'CONNECTED' && streamMode === 'MEDIA_STREAM' && !videoRef.current?.srcObject && (
                  <p className="text-xs text-sc-text-subtle">{lsLabels.guestWaitingMedia}</p>
                )}
              </div>
            )}
          </div>

          {/* 右欄：房間狀態與審核 */}
          <div className="bg-sc-surface border border-sc-border rounded-2xl p-4 space-y-3 shadow-sm flex flex-col justify-between">
            <div className="space-y-2.5">
              {status !== 'CONNECTED' ? (
                role === 'HOST' ? (
                  <button
                    type="button"
                    data-testid="theater-create-room-btn"
                    onClick={() => void handleCreateRoom()}
                    disabled={status === 'CONNECTING'}
                    className="w-full py-2.5 px-4 rounded-xl bg-sc-accent hover:bg-sc-accent-hover disabled:opacity-60 text-white font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer shadow-md"
                  >
                    {status === 'CONNECTING' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Radio className="w-4 h-4" />
                    )}
                    {lsLabels.createRoomBtn}
                  </button>
                ) : null
              ) : (
                <button
                  type="button"
                  data-testid="theater-leave-room-btn"
                  onClick={() => void handleLeaveRoom()}
                  className="w-full py-2 px-4 rounded-xl bg-rose-600/15 hover:bg-rose-600/25 border border-rose-500/40 text-rose-400 font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  {lsLabels.leaveRoomBtn}
                </button>
              )}

              {/* 待審核觀眾清單 */}
              {role === 'HOST' && pendingJoinRequests.length > 0 && (
                <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 space-y-2">
                  <div className="text-[11px] font-bold text-amber-400">
                    {t.roomUi.auditRequestTitle} ({pendingJoinRequests.length})
                  </div>
                  <div className="space-y-1.5 max-h-32 overflow-y-auto">
                    {pendingJoinRequests.map((req) => (
                      <div
                        key={req.requestId}
                        className="flex items-center justify-between gap-2 p-1.5 rounded-lg bg-sc-surface-deep border border-sc-border"
                      >
                        <span className="text-xs truncate">
                          {t.roomUi.defaultGuestName(req.guestShortId || req.requestId.slice(-4))}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => managerRef.current?.approveJoinRequest(req.requestId)}
                            className="p-1 rounded bg-sc-accent text-white cursor-pointer"
                            title={t.roomUi.approve}
                          >
                            <UserCheck className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => managerRef.current?.rejectJoinRequest(req.requestId)}
                            className="p-1 rounded bg-rose-600 text-white cursor-pointer"
                            title={t.roomUi.reject}
                          >
                            <UserX className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 模式 2 各觀眾緩衝 / 傳輸進度 */}
              {role === 'HOST' && streamMode === 'FILE_TRANSFER' && peerTransfers.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {peerTransfers.map((pt) => (
                    <div key={pt.peerId} className="text-[11px] space-y-1">
                      <div className="flex justify-between text-sc-text-muted font-mono">
                        <span>#{pt.shortId}</span>
                        <span>
                          {fileTransferStrategy === 'BUFFERED_STREAM'
                            ? `${lsLabels.bufferAheadLabel} +${(pt.bufferAheadSec ?? 0).toFixed(1)}s`
                            : `${pt.percent.toFixed(0)}% (${formatBytes(pt.bytesPerSecond)}/s)`}
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-sc-surface-deep overflow-hidden">
                        <div
                          className="h-full bg-sc-accent transition-all"
                          style={{
                            width: `${
                              fileTransferStrategy === 'BUFFERED_STREAM'
                                ? Math.min(100, Math.round(((pt.bufferAheadSec ?? 0) / 25) * 100))
                                : pt.percent
                            }%`
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {role === 'GUEST' &&
                status === 'CONNECTED' &&
                streamMode === 'FILE_TRANSFER' &&
                fileTransferStrategy === 'BUFFERED_STREAM' && (
                  <div className="p-2 rounded-lg bg-sc-surface-deep border border-sc-border text-[11px] space-y-1">
                    <div className="flex justify-between font-mono text-sc-text-muted">
                      <span>{lsLabels.bufferAheadLabel}</span>
                      <span>
                        +{guestBufferAheadSec.toFixed(1)}s / {guestTargetBufferSec}s
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-sc-surface overflow-hidden">
                      <div
                        className="h-full bg-sc-accent transition-all"
                        style={{
                          width: `${Math.min(100, Math.round((guestBufferAheadSec / Math.max(1, guestTargetBufferSec)) * 100))}%`
                        }}
                      />
                    </div>
                  </div>
                )}
            </div>

            {/* 字幕微調快速列 */}
            <div className="pt-2 border-t border-sc-border flex items-center justify-between gap-2 text-[11px] text-sc-text-muted">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={subtitleEnabled}
                  onChange={(e) => setSubtitleEnabled(e.target.checked)}
                />
                <span>CC</span>
              </label>
              <div className="flex items-center gap-1 font-mono">
                <button
                  type="button"
                  onClick={() => {
                    const next = Math.round((subtitleOffsetSec - 0.5) * 10) / 10;
                    setSubtitleOffsetSec(next);
                    if (role === 'HOST' && subtitleCues.length > 0) {
                      managerRef.current?.setHostSubtitle({
                        title: subtitleFileName || 'subtitle',
                        cues: subtitleCues,
                        offsetSec: next
                      });
                    }
                  }}
                  className="px-1.5 py-0.5 rounded bg-sc-surface-2 hover:bg-sc-border cursor-pointer"
                >
                  -0.5s
                </button>
                <span className="min-w-[42px] text-center">{subtitleOffsetSec >= 0 ? `+${subtitleOffsetSec}s` : `${subtitleOffsetSec}s`}</span>
                <button
                  type="button"
                  onClick={() => {
                    const next = Math.round((subtitleOffsetSec + 0.5) * 10) / 10;
                    setSubtitleOffsetSec(next);
                    if (role === 'HOST' && subtitleCues.length > 0) {
                      managerRef.current?.setHostSubtitle({
                        title: subtitleFileName || 'subtitle',
                        cues: subtitleCues,
                        offsetSec: next
                      });
                    }
                  }}
                  className="px-1.5 py-0.5 rounded bg-sc-surface-2 hover:bg-sc-border cursor-pointer"
                >
                  +0.5s
                </button>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
