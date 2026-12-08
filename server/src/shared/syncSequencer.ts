/**
 * Syncine 前後端共用權威單調定序引擎 (Single Source of Truth)
 * 供中繼伺服器 (RoomManager) 與 P2P 房主節點 (PeerJSWebRTCManager) 共用，
 * 杜絕高延遲雙向控制下舊心跳與主動指令交錯引發之乒乓震盪 (規格 4.2.3)。
 */

export type SyncSequenceAction = 'PLAY' | 'PAUSE' | 'SEEK' | 'HEARTBEAT';

export interface SyncSequenceState {
  stateSeq: number;
  lastActiveActionAt?: number;
  lastActiveActionSenderId?: string;
}

export interface ApplySyncSequenceInput {
  state: SyncSequenceState;
  senderId: string;
  action: SyncSequenceAction;
  incomingSeq?: number;
  isUnicastInit?: boolean;
  now?: number;
  legacyHeartbeatGraceMs?: number;
}

export interface ApplySyncSequenceResult {
  forward: boolean;
  seq: number;
  shouldAck: boolean;
  nextState: SyncSequenceState;
}

/**
 * 權威單調定序與過期心跳攔截純函式
 */
export function applySyncSequence(input: ApplySyncSequenceInput): ApplySyncSequenceResult {
  const {
    state,
    senderId,
    action,
    incomingSeq,
    isUnicastInit = false,
    now = Date.now(),
    legacyHeartbeatGraceMs = 2500
  } = input;

  if (isUnicastInit) {
    return {
      forward: true,
      seq: state.stateSeq,
      shouldAck: false,
      nextState: { ...state }
    };
  }

  if (action === 'HEARTBEAT') {
    if (typeof incomingSeq === 'number' && incomingSeq < state.stateSeq) {
      return {
        forward: false,
        seq: state.stateSeq,
        shouldAck: false,
        nextState: { ...state }
      };
    }
    if (
      incomingSeq === undefined &&
      state.lastActiveActionSenderId &&
      state.lastActiveActionSenderId !== senderId &&
      typeof state.lastActiveActionAt === 'number' &&
      state.lastActiveActionAt > 0 &&
      now - state.lastActiveActionAt < legacyHeartbeatGraceMs
    ) {
      return {
        forward: false,
        seq: state.stateSeq,
        shouldAck: false,
        nextState: { ...state }
      };
    }
    return {
      forward: true,
      seq: state.stateSeq,
      shouldAck: false,
      nextState: { ...state }
    };
  }

  const nextSeq = state.stateSeq + 1;
  return {
    forward: true,
    seq: nextSeq,
    shouldAck: true,
    nextState: {
      stateSeq: nextSeq,
      lastActiveActionAt: now,
      lastActiveActionSenderId: senderId
    }
  };
}
