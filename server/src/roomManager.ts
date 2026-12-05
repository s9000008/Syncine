import crypto from 'crypto';
import { RoomState, RoomMember, ConnectionMode, SyncData } from './types';
import { formatVideoLogSummary, logEvent } from './logger';

export const MAX_ROOM_MEMBERS = 100;
export const DEFAULT_MAX_ROOMS = Math.max(
  1,
  Number.parseInt(process.env.MAX_ROOMS || '1000', 10) || 1000
);
export const DEFAULT_ROOM_IDLE_TIMEOUT_MS = Math.max(
  1000,
  Number.parseInt(process.env.ROOM_IDLE_TIMEOUT_MS || String(60 * 60 * 1000), 10) || 60 * 60 * 1000
);

export interface IdleRoomCandidate {
  room: RoomState;
  reason: 'IDLE_ACTIVITY' | 'IDLE_SOLO';
  memberSocketIds: string[];
}

export class RoomManager {
  private rooms: Map<string, RoomState> = new Map();
  private socketToRoom: Map<string, string> = new Map();
  private onHostTimeoutCallback?: (room: RoomState) => void;
  private readonly maxRooms: number;

  constructor(maxRooms: number = DEFAULT_MAX_ROOMS) {
    this.maxRooms = maxRooms;
  }

  /**
   * 檢查目前是否已達伺服器全域最大房間數上限
   */
  public isAtRoomCapacity(): boolean {
    return this.rooms.size >= this.maxRooms;
  }

  /**
   * 取得目前活躍房間總數
   */
  public getRoomCount(): number {
    return this.rooms.size;
  }

  /**
   * 設定房主逾時轉移時的回呼函式
   */
  public setHostTimeoutCallback(cb: (room: RoomState) => void) {
    this.onHostTimeoutCallback = cb;
  }

  /**
   * 查詢特定 Socket 當前所屬房間與成員摘要（供離線／退房日誌關聯使用）
   */
  public getMemberInfo(socketId: string): { roomId: string; userId: string; isHost: boolean } | undefined {
    const roomId = this.socketToRoom.get(socketId);
    if (!roomId) return undefined;
    const room = this.rooms.get(roomId);
    if (!room) return undefined;
    const member = room.members.get(socketId);
    if (!member) return undefined;
    return {
      roomId: room.roomId,
      userId: member.userId,
      isHost: member.isHost || room.hostSocketId === socketId
    };
  }

  /**
   * 刷新房間有效觀影活動時間（僅主動操作、換片、入房與播放中 HEARTBEAT 呼叫；paused=true 心跳不得呼叫）
   */
  public recordRoomActivity(room: RoomState, now: number = Date.now()): void {
    room.lastActivityAt = now;
  }

  /**
   * 產生 6 碼大寫英數字 Room ID (使用密碼學安全隨機亂數)
   */
  private generateRoomId(): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let result = '';
    do {
      result = '';
      for (let i = 0; i < 6; i++) {
        result += chars.charAt(crypto.randomInt(0, chars.length));
      }
    } while (this.rooms.has(result));
    return result;
  }

  /**
   * 簽發不可預測之 48 位元 hex 房主身分安全憑證
   */
  public generateResumeToken(): string {
    return crypto.randomBytes(24).toString('hex');
  }

  /**
   * 若該 Socket 已存在於其他房間中，先將其自舊房間安全退出，防止幽靈成員與記憶體洩漏
   */
  public leavePreviousRoomIfNeeded(
    socketId: string,
    targetRoomId?: string
  ): { previousRoomId?: string; isHost: boolean; roomClosed: boolean } {
    const existingRoomId = this.socketToRoom.get(socketId);
    if (!existingRoomId) return { isHost: false, roomClosed: false };
    if (targetRoomId && existingRoomId === targetRoomId.toUpperCase()) {
      return { isHost: false, roomClosed: false };
    }
    const res = this.handleDisconnect(socketId, undefined, true);
    return {
      previousRoomId: res.roomId,
      isHost: res.isHost,
      roomClosed: res.roomClosed
    };
  }

  /**
   * 建立新房間
   */
  public createRoom(
    socketId: string,
    userId: string,
    currentUrl: string,
    isSelfHosted: boolean,
    mode: ConnectionMode = 'DEFAULT',
    hostLanguage?: string,
    allowGuestControl: boolean = false
  ): RoomState {
    // 若此 Socket 已在舊房間中，先自動退出舊房間以防止跨房廣播與記憶體洩漏
    this.leavePreviousRoomIfNeeded(socketId);

    if (this.rooms.size >= this.maxRooms) {
      logEvent('warn', 'ROOM_CAPACITY_FULL', { maxRooms: this.maxRooms, sid: socketId });
      throw new Error('ERR_ROOM_FULL');
    }

    const now = Date.now();
    const roomId = this.generateRoomId();
    const hostResumeToken = this.generateResumeToken();
    const hostMember: RoomMember = {
      socketId,
      userId,
      isHost: true,
      joinedAt: now
    };

    const room: RoomState = {
      roomId,
      hostSocketId: socketId,
      hostUserId: userId,
      hostResumeToken,
      hostLanguage,
      currentUrl,
      allowGuestControl: Boolean(allowGuestControl),
      isSelfHosted,
      mode,
      stateSeq: 0,
      createdAt: now,
      lastActivityAt: now,
      soloSince: now,
      members: new Map([[socketId, hostMember]])
    };

    this.rooms.set(roomId, room);
    this.socketToRoom.set(socketId, roomId);

    return room;
  }

  /**
   * 觀眾加入或斷線回魂加入房間
   */
  public joinRoom(
    roomId: string,
    socketId: string,
    userId: string,
    resumeToken?: string
  ): { success: boolean; room?: RoomState; error?: string; code?: string; isHost?: boolean; evictedSocketIds?: string[] } {
    const normalizedRoomId = roomId.toUpperCase();
    const room = this.rooms.get(normalizedRoomId);
    if (!room) {
      return { success: false, error: 'ERR_ROOM_NOT_FOUND', code: 'ERR_ROOM_NOT_FOUND' };
    }

    // 若此 Socket 原先屬於其他不同房間，先自動退出舊房間以防幽靈成員洩漏
    this.leavePreviousRoomIfNeeded(socketId, normalizedRoomId);

    // 檢查是否為合法持有效 Token 之 Host 重連回魂
    const isAuthenticHost = Boolean(
      room.hostResumeToken &&
      resumeToken &&
      resumeToken === room.hostResumeToken
    );

    // 檢查是否為同房既有成員重連 (同 socketId、合法房主回魂，或同 userId 觀眾重連)
    const hasSameUserMember = Array.from(room.members.values()).some(
      (m) => m.userId === userId && (!m.isHost || isAuthenticHost)
    );

    // 檢查房間人數上限 (上限 100 人，若為原房成員或合法房主重連回魂則不受限制)
    const isExistingMember = room.members.has(socketId) || isAuthenticHost || hasSameUserMember;
    if (!isExistingMember && room.members.size >= MAX_ROOM_MEMBERS) {
      logEvent('warn', 'ROOM_FULL', { room: room.roomId, user: userId, maxMembers: MAX_ROOM_MEMBERS });
      return { success: false, error: 'ERR_ROOM_FULL', code: 'ERR_ROOM_FULL' };
    }

    // 若房間正在處於全空 60 秒寬限倒數，有成員重連進來時立即解除倒數
    if (room.emptyRoomTimer) {
      clearTimeout(room.emptyRoomTimer);
      room.emptyRoomTimer = undefined;
      logEvent('info', 'ROOM_GRACE', { room: room.roomId, state: 'CANCELLED', user: userId });
    }

    const evictedSocketIds: string[] = [];

    // 同房同用戶唯一連線去重：清理該 userId (或合法房主舊 hostSocketId) 尚未逾時釋放之殘留 Socket，避免重連瞬間人數虛增
    for (const [oldSocketId, existingMember] of Array.from(room.members.entries())) {
      if (oldSocketId === socketId) continue;
      const shouldEvictHostSocket = isAuthenticHost && (oldSocketId === room.hostSocketId || existingMember.userId === userId);
      const shouldEvictGuestSocket = !existingMember.isHost && existingMember.userId === userId;
      if (shouldEvictHostSocket || shouldEvictGuestSocket) {
        room.members.delete(oldSocketId);
        if (this.socketToRoom.get(oldSocketId) === room.roomId) {
          this.socketToRoom.delete(oldSocketId);
        }
        evictedSocketIds.push(oldSocketId);
      }
    }

    // P1 防劫持：只有持有效 resumeToken 者方可申領/恢復 Host 身分
    if (isAuthenticHost) {
      if (room.hostDisconnectTimer) {
        clearTimeout(room.hostDisconnectTimer);
        room.hostDisconnectTimer = undefined;
        logEvent('info', 'ROOM_HOST_RESTORED', { room: room.roomId, user: userId, sid: socketId });
      }
      room.hostSocketId = socketId;
      room.hostUserId = userId;
    } else if (userId === room.hostUserId && !isAuthenticHost) {
      logEvent('warn', 'SEC_REJECT', {
        action: 'JOIN_ROOM',
        room: room.roomId,
        user: userId,
        sid: socketId,
        code: 'HOST_IMPERSONATION_DEMOTED'
      });
      if (!room.members.has(room.hostSocketId) && !room.hostDisconnectTimer) {
        this.startHostDisconnectTimer(room);
      }
    } else if (!room.members.has(room.hostSocketId) && !room.hostDisconnectTimer) {
      // 若原房主不在線且尚未啟動 30 秒替換計時器，啟動 30 秒倒數準備提升 Guest 為 Host
      this.startHostDisconnectTimer(room);
    }

    const now = Date.now();
    const isHost = isAuthenticHost;
    const member: RoomMember = {
      socketId,
      userId,
      isHost,
      joinedAt: now
    };

    room.members.set(socketId, member);
    this.socketToRoom.set(socketId, room.roomId);
    room.lastActivityAt = now;
    room.soloSince = room.members.size === 1 ? (room.soloSince ?? now) : undefined;

    return { success: true, room, isHost, evictedSocketIds };
  }

  /**
   * 取得特定 Socket 所屬房間
   */
  public getRoomBySocketId(socketId: string): RoomState | undefined {
    const roomId = this.socketToRoom.get(socketId);
    if (!roomId) return undefined;
    return this.rooms.get(roomId);
  }

  /**
   * 取得特定 Room ID 之房間
   */
  public getRoom(roomId: string): RoomState | undefined {
    return this.rooms.get(roomId.toUpperCase());
  }

  /**
   * 切換房間權限 (僅 Host 可操作)
   */
  public togglePermission(
    socketId: string,
    allowGuestControl: boolean
  ): { success: boolean; room?: RoomState; error?: string } {
    const room = this.getRoomBySocketId(socketId);
    if (!room) return { success: false, error: 'ERR_ROOM_NOT_FOUND' };

    if (room.hostSocketId !== socketId) {
      logEvent('warn', 'SEC_REJECT', {
        action: 'TOGGLE_PERMISSION',
        room: room.roomId,
        sid: socketId,
        code: 'ERR_HOST_ONLY'
      });
      return { success: false, error: 'ERR_HOST_ONLY' };
    }

    room.allowGuestControl = allowGuestControl;
    room.lastActivityAt = Date.now();
    logEvent('info', 'ROOM_PERM', {
      room: room.roomId,
      host: socketId,
      allowGuestControl
    });
    return { success: true, room };
  }

  /**
   * 驗證 Socket 是否具備操作權限 (Host 或允許 Guest 控制)
   */
  public canExecuteAction(socketId: string): boolean {
    const room = this.getRoomBySocketId(socketId);
    if (!room) return false;
    if (room.hostSocketId === socketId) return true;
    return room.allowGuestControl;
  }

  /**
   * 權威單調定序與過期心跳攔截 (防雙向控制乒乓震盪，規格 4.2.3)
   */
  public applySyncSequence(
    room: RoomState,
    senderSocketId: string,
    data: SyncData,
    isUnicastInit: boolean = false,
    now: number = Date.now()
  ): { forward: boolean; seq: number; shouldAck: boolean } {
    if (isUnicastInit) {
      return { forward: true, seq: room.stateSeq, shouldAck: false };
    }

    if (data.action === 'HEARTBEAT') {
      if (typeof data.seq === 'number' && data.seq < room.stateSeq) {
        return { forward: false, seq: room.stateSeq, shouldAck: false };
      }
      if (
        data.seq === undefined &&
        room.lastActiveActionSocketId &&
        room.lastActiveActionSocketId !== senderSocketId &&
        room.lastActiveActionAt &&
        now - room.lastActiveActionAt < 2500
      ) {
        return { forward: false, seq: room.stateSeq, shouldAck: false };
      }
      return { forward: true, seq: room.stateSeq, shouldAck: false };
    }

    room.stateSeq += 1;
    room.lastActiveActionAt = now;
    room.lastActiveActionSocketId = senderSocketId;
    return { forward: true, seq: room.stateSeq, shouldAck: true };
  }

  /**
   * 掃描達到伺服器保底閒置上限（預設 60 分鐘）之房間（跳過已進入空房寬限期之 0 人房）
   */
  public collectIdleRooms(
    idleTimeoutMs: number = DEFAULT_ROOM_IDLE_TIMEOUT_MS,
    now: number = Date.now()
  ): IdleRoomCandidate[] {
    const results: IdleRoomCandidate[] = [];
    for (const room of this.rooms.values()) {
      if (room.members.size === 0) continue;
      if (now - room.lastActivityAt >= idleTimeoutMs) {
        results.push({
          room,
          reason: 'IDLE_ACTIVITY',
          memberSocketIds: Array.from(room.members.keys())
        });
      } else if (
        room.members.size === 1 &&
        typeof room.soloSince === 'number' &&
        now - room.soloSince >= idleTimeoutMs
      ) {
        results.push({
          room,
          reason: 'IDLE_SOLO',
          memberSocketIds: Array.from(room.members.keys())
        });
      }
    }
    return results;
  }

  /**
   * 強制銷毀逾時閒置房間並清理其成員索引，回傳需主動通知與斷開之 Socket ID 清單
   */
  public destroyRoomForIdle(
    roomId: string,
    reason: 'IDLE_ACTIVITY' | 'IDLE_SOLO' = 'IDLE_ACTIVITY',
    now: number = Date.now()
  ): string[] {
    const normalizedId = roomId.toUpperCase();
    const room = this.rooms.get(normalizedId);
    if (!room) return [];

    if (room.hostDisconnectTimer) {
      clearTimeout(room.hostDisconnectTimer);
      room.hostDisconnectTimer = undefined;
    }
    if (room.emptyRoomTimer) {
      clearTimeout(room.emptyRoomTimer);
      room.emptyRoomTimer = undefined;
    }

    const memberSocketIds = Array.from(room.members.keys());
    for (const sid of memberSocketIds) {
      if (this.socketToRoom.get(sid) === room.roomId) {
        this.socketToRoom.delete(sid);
      }
    }
    room.members.clear();
    this.rooms.delete(room.roomId);

    const lifetimeSec = Math.max(0, Math.round((now - room.createdAt) / 1000));
    logEvent('warn', 'ROOM_DESTROY', {
      room: room.roomId,
      reason,
      membersEvicted: memberSocketIds.length,
      url: formatVideoLogSummary(room.currentUrl),
      lifetimeSec
    });

    return memberSocketIds;
  }

  /**
   * 啟動房主離線 30 秒換人計時器
   */
  private startHostDisconnectTimer(room: RoomState) {
    if (room.hostDisconnectTimer) return;
    logEvent('warn', 'ROOM_HOST_GRACE', { room: room.roomId, graceSec: 30 });
    room.hostDisconnectTimer = setTimeout(() => {
      const currentRoom = this.rooms.get(room.roomId);
      if (!currentRoom) return;

      currentRoom.hostDisconnectTimer = undefined;

      // 若 30 秒內 Host 沒重連，自動尋找最先加入的 Guest 提升為新 Host
      const remainingMembers = Array.from(currentRoom.members.values()).sort(
        (a, b) => a.joinedAt - b.joinedAt
      );

      if (remainingMembers.length > 0) {
        const newHost = remainingMembers[0];
        newHost.isHost = true;
        currentRoom.hostSocketId = newHost.socketId;
        currentRoom.hostUserId = newHost.userId;
        currentRoom.hostResumeToken = this.generateResumeToken();
        logEvent('info', 'ROOM_HOST_TRANSFER', {
          room: currentRoom.roomId,
          newHost: newHost.userId,
          sid: newHost.socketId,
          members: currentRoom.members.size
        });
        if (this.onHostTimeoutCallback) {
          this.onHostTimeoutCallback(currentRoom);
        }
      }
    }, 30000);
    room.hostDisconnectTimer.unref?.();
  }

  /**
   * 處理成員離線邏輯 (支援意外斷線的 60 秒保留寬限期，與主動退出的即時銷毀)
   */
  public handleDisconnect(
    socketId: string,
    onHostTimeout?: (room: RoomState) => void,
    isExplicitLeave = false
  ): { roomId?: string; isHost: boolean; roomClosed: boolean; remainingMembers?: number } {
    if (onHostTimeout) {
      this.onHostTimeoutCallback = onHostTimeout;
    }

    const roomId = this.socketToRoom.get(socketId);
    if (!roomId) return { isHost: false, roomClosed: false };

    const room = this.rooms.get(roomId);
    this.socketToRoom.delete(socketId);

    if (!room) return { roomId, isHost: false, roomClosed: false };

    const member = room.members.get(socketId);
    const isHost = member?.isHost || room.hostSocketId === socketId;
    room.members.delete(socketId);

    // 處理全空狀態
    if (room.members.size === 0) {
      room.soloSince = undefined;
      const lifetimeSec = Math.max(0, Math.round((Date.now() - room.createdAt) / 1000));

      // 若為主動點選退出 (Explicit Leave)，直接立即清理
      if (isExplicitLeave) {
        if (room.hostDisconnectTimer) clearTimeout(room.hostDisconnectTimer);
        if (room.emptyRoomTimer) clearTimeout(room.emptyRoomTimer);
        this.rooms.delete(roomId);
        logEvent('info', 'ROOM_DESTROY', {
          room: roomId,
          reason: 'EXPLICIT_EMPTY',
          lifetimeSec
        });
        return { roomId, isHost, roomClosed: true, remainingMembers: 0 };
      }

      // 若為突發斷線 (網路抖動、伺服器重啟)，啟動 60 秒房間保留寬限期 (Grace Period)
      logEvent('warn', 'ROOM_GRACE', { room: roomId, state: 'START', graceSec: 60 });
      if (room.hostDisconnectTimer) {
        clearTimeout(room.hostDisconnectTimer);
        room.hostDisconnectTimer = undefined;
      }
      if (room.emptyRoomTimer) {
        clearTimeout(room.emptyRoomTimer);
      }
      room.emptyRoomTimer = setTimeout(() => {
        const currentRoom = this.rooms.get(roomId);
        if (currentRoom && currentRoom.members.size === 0) {
          this.rooms.delete(roomId);
          const totalLifetimeSec = Math.max(0, Math.round((Date.now() - currentRoom.createdAt) / 1000));
          logEvent('info', 'ROOM_DESTROY', {
            room: roomId,
            reason: 'GRACE_EXPIRED',
            lifetimeSec: totalLifetimeSec
          });
        }
      }, 60000);
      room.emptyRoomTimer.unref?.();

      return { roomId, isHost, roomClosed: false, remainingMembers: 0 };
    }

    if (room.members.size === 1) {
      room.soloSince = Date.now();
    }

    // 若房主離線且房內還有其他成員，啟動 30 秒換人倒數
    if (isHost) {
      this.startHostDisconnectTimer(room);
    }

    return { roomId, isHost, roomClosed: false, remainingMembers: room.members.size };
  }
}
