import {
  CustomIceServerConfig,
  FileTransferStrategy,
  JoinRequest,
  LocalStreamMode,
  MediaCaptureSource,
  P2PStatus
} from '../types/protocol';

/**
 * Side Panel 與獨立放映室 (theater.html) 同 Origin 即時雙向狀態橋接器
 * 透過瀏覽器原生 BroadcastChannel 零延遲溝通，不干擾 Service Worker 或既有 2.x 網頁同步通道
 */

export const LOCAL_STREAM_CHANNEL_NAME = 'syncine-local-stream-v3';
export const CUSTOM_TURN_STORAGE_KEY = 'syncine_custom_turn_config';

export interface PeerTransferSnapshot {
  peerId: string;
  shortId: string;
  percent: number;
  bytesPerSecond: number;
  bufferAheadSec?: number;
  status: 'IDLE' | 'BUFFERING' | 'TRANSFERRING' | 'READY' | 'ERROR';
}

export interface LocalStreamSnapshot {
  theaterOpen: boolean;
  role: 'HOST' | 'GUEST';
  roomId: string;
  shareCode: string;
  status: P2PStatus;
  streamMode: LocalStreamMode;
  fileTransferStrategy: FileTransferStrategy;
  captureSource: MediaCaptureSource;
  allowGuestControl: boolean;
  connectedPeerCount: number;
  pendingJoinRequests: JoinRequest[];
  guestAwaitingApproval: boolean;
  videoFileName: string;
  videoFileSize: number;
  subtitleFileName: string;
  subtitleCueCount: number;
  subtitleEnabled: boolean;
  subtitleOffsetSec: number;
  subtitleFontScale: number;
  maxBitrateMbps: 2.5 | 5 | 8;
  maxResolution: '720p' | '1080p';
  audioWarning: boolean;
  guestTransferPercent: number;
  guestTransferBps: number;
  guestBufferAheadSec: number;
  guestTargetBufferSec: number;
  guestStorageBackend: string;
  peerTransfers: PeerTransferSnapshot[];
  errorCode: string | null;
  updatedAt: number;
}

export type LocalStreamBridgeMessage =
  | { type: 'LS_BRIDGE_REQUEST_SNAPSHOT' }
  | { type: 'LS_BRIDGE_SNAPSHOT'; snapshot: LocalStreamSnapshot }
  | { type: 'LS_BRIDGE_COMMAND'; command: LocalStreamBridgeCommand };

export type LocalStreamBridgeCommand =
  | { action: 'CREATE_ROOM'; streamMode: LocalStreamMode; fileTransferStrategy?: FileTransferStrategy; allowGuestControl?: boolean }
  | { action: 'JOIN_ROOM'; roomId: string }
  | { action: 'LEAVE_ROOM' }
  | { action: 'APPROVE_JOIN'; requestId: string }
  | { action: 'REJECT_JOIN'; requestId: string }
  | { action: 'APPROVE_ALL' }
  | { action: 'SWITCH_MODE'; streamMode: LocalStreamMode }
  | { action: 'SET_FILE_STRATEGY'; strategy: FileTransferStrategy }
  | { action: 'SET_CAPTURE_SOURCE'; captureSource: MediaCaptureSource }
  | { action: 'SET_BITRATE'; maxBitrateMbps: 2.5 | 5 | 8 }
  | { action: 'SET_RESOLUTION'; maxResolution: '720p' | '1080p' }
  | { action: 'SET_SUBTITLE_OFFSET'; offsetSec: number }
  | { action: 'SET_SUBTITLE_ENABLED'; enabled: boolean }
  | { action: 'SET_SUBTITLE_FONT_SCALE'; scale: number }
  | { action: 'TOGGLE_PERMISSION'; allowGuestControl: boolean }
  | { action: 'RESEND_FILE_TO_ALL' };

export const INITIAL_LOCAL_STREAM_SNAPSHOT: LocalStreamSnapshot = {
  theaterOpen: false,
  role: 'HOST',
  roomId: '',
  shareCode: '',
  status: 'DISCONNECTED',
  streamMode: 'MEDIA_STREAM',
  fileTransferStrategy: 'BUFFERED_STREAM',
  captureSource: 'VIDEO_ELEMENT',
  allowGuestControl: false,
  connectedPeerCount: 1,
  pendingJoinRequests: [],
  guestAwaitingApproval: false,
  videoFileName: '',
  videoFileSize: 0,
  subtitleFileName: '',
  subtitleCueCount: 0,
  subtitleEnabled: true,
  subtitleOffsetSec: 0,
  subtitleFontScale: 1,
  maxBitrateMbps: 5,
  maxResolution: '1080p',
  audioWarning: false,
  guestTransferPercent: 0,
  guestTransferBps: 0,
  guestBufferAheadSec: 0,
  guestTargetBufferSec: 25,
  guestStorageBackend: '',
  peerTransfers: [],
  errorCode: null,
  updatedAt: 0
};

export function createLocalStreamBridge(onMessage: (msg: LocalStreamBridgeMessage) => void) {
  if (typeof BroadcastChannel === 'undefined') {
    return {
      post: (_msg: LocalStreamBridgeMessage) => {},
      close: () => {}
    };
  }
  const channel = new BroadcastChannel(LOCAL_STREAM_CHANNEL_NAME);
  channel.onmessage = (event: MessageEvent<LocalStreamBridgeMessage>) => {
    if (event.data && typeof event.data === 'object' && 'type' in event.data) {
      onMessage(event.data);
    }
  };
  return {
    post: (msg: LocalStreamBridgeMessage) => {
      try {
        channel.postMessage(msg);
      } catch {
        // ignore closed channel
      }
    },
    close: () => {
      try {
        channel.close();
      } catch {
        // ignore
      }
    }
  };
}

export async function loadCustomTurnConfig(): Promise<CustomIceServerConfig | null> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([CUSTOM_TURN_STORAGE_KEY], (res) => {
        const cfg = res?.[CUSTOM_TURN_STORAGE_KEY];
        if (cfg && typeof cfg.urls === 'string' && cfg.urls.trim()) {
          resolve({
            urls: cfg.urls.trim(),
            username: typeof cfg.username === 'string' ? cfg.username.trim() : undefined,
            credential: typeof cfg.credential === 'string' ? cfg.credential : undefined
          });
        } else {
          resolve(null);
        }
      });
    });
  }
  return null;
}

export function saveCustomTurnConfig(config: CustomIceServerConfig | null): void {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  if (!config || !config.urls.trim()) {
    chrome.storage.local.remove([CUSTOM_TURN_STORAGE_KEY]);
    return;
  }
  chrome.storage.local.set({
    [CUSTOM_TURN_STORAGE_KEY]: {
      urls: config.urls.trim(),
      username: config.username?.trim() || '',
      credential: config.credential || ''
    }
  });
}
