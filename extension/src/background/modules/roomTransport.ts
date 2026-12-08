import {
  ConnectionMode,
  ConnectionStatus,
  JoinRequest,
  P2PStatus,
  RoomStateInfo,
  SyncData,
  SyncSeqAckMsg
} from '../../types/protocol';

export interface TransportCapabilities {
  requiresJoinApproval: boolean;
  supportsReconnection: boolean;
  supportsHostTransfer: boolean;
}

export interface TransportCreateRoomParams {
  mode: ConnectionMode;
  serverUrl: string;
  userId: string;
  currentUrl: string;
  isSelfHosted: boolean;
  allowUniversal: boolean;
  allowGuestControl: boolean;
  language?: string;
}

export interface TransportCreateRoomResult {
  success: boolean;
  roomId?: string;
  allowGuestControl?: boolean;
  resumeToken?: string;
  mode?: ConnectionMode;
  p2pStatus?: P2PStatus;
  error?: string;
  code?: string;
}

export interface TransportJoinRoomParams {
  mode: ConnectionMode;
  serverUrl: string;
  roomId: string;
  userId: string;
  language?: string;
  resumeToken?: string;
}

export interface TransportJoinRoomResult {
  success: boolean;
  roomId?: string;
  isHost?: boolean;
  allowGuestControl?: boolean;
  currentUrl?: string;
  mode?: ConnectionMode;
  p2pStatus?: P2PStatus;
  guestAwaitingApproval?: boolean;
  resumeToken?: string;
  error?: string;
  code?: string;
}

export interface TransportHealthResult {
  healthy: boolean;
  reconnecting?: boolean;
  shouldTeardown?: boolean;
  shouldReconnect?: boolean;
}

export interface TransportEventCallbacks {
  onSyncState: (syncData: SyncData, rawEnvelope?: any) => void;
  onSyncSeqAck: (ack: SyncSeqAckMsg) => void;
  onRedirectRoom: (targetUrl: string) => void;
  onPermissionUpdated: (allowGuestControl: boolean) => void;
  onRequestCurrentState: (payload: { targetGuestSocketId?: string; isReconnecting?: boolean }) => void;
  onMemberCountUpdated: (count: number, p2pStatus?: P2PStatus) => void;
  onJoinRequestsUpdated?: (requests: JoinRequest[]) => void;
  onGuestApproved?: (payload: {
    roomId?: string;
    hostCurrentUrl?: string;
    allowGuestControl?: boolean;
    memberCount?: number;
  }) => void;
  onRejoinSuccess?: (payload: {
    roomId: string;
    isHost: boolean;
    allowGuestControl: boolean;
    currentUrl?: string;
    resumeToken?: string;
  }) => void;
  onHostPrivilegeGranted?: (resumeToken?: string) => void;
  onHostChanged?: (newHostUserId: string) => void;
  onConnectionStatusChanged: (status: ConnectionStatus) => void;
  onTerminalDisconnect: (code?: string, notifyPopup?: boolean) => void;
}

/**
 * 統一房間傳輸層抽象介面 (Connection Layer)
 * 隔離底層 Socket.IO 中繼與 Offscreen WebRTC P2P，使業務協調器 (RoomCoordinator) 零耦合於連線模式。
 */
export interface IRoomTransport {
  readonly kind: 'RELAY' | 'P2P';
  readonly capabilities: TransportCapabilities;
  bindEvents(callbacks: TransportEventCallbacks): void;
  createRoom(params: TransportCreateRoomParams): Promise<TransportCreateRoomResult>;
  joinRoom(params: TransportJoinRoomParams): Promise<TransportJoinRoomResult>;
  sendSyncState(roomId: string, syncData: SyncData, targetGuestSocketId?: string): void;
  sendRedirectRoom(roomId: string, targetUrl: string, allowUniversal: boolean): void;
  sendTogglePermission(roomId: string, allowGuestControl: boolean, isConnected: boolean): void;
  sendRequestInitSync(roomId: string): void;
  approveJoinRequest?(requestId: string, hostCurrentUrl?: string): Promise<void>;
  rejectJoinRequest?(requestId: string): Promise<void>;
  disconnect(graceful: boolean): Promise<void>;
  checkHealth(room: RoomStateInfo, now?: number): Promise<TransportHealthResult>;
  reconnect?(room: RoomStateInfo): Promise<void>;
}
