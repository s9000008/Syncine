import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { Server, Socket } from 'socket.io';
import dotenv from 'dotenv';
import cors from 'cors';
import { RoomManager, DEFAULT_ROOM_IDLE_TIMEOUT_MS } from './roomManager';
import { RateLimiter } from './rateLimiter';
import { sanitizeLog, checkNodeSecurityVersion, extractClientIp } from './utils';
import {
  extractClientVersion,
  extractEdgeRegion,
  formatVideoLogSummary,
  logEvent,
  sanitizeBcp47Lang
} from './logger';
import {
  CreateRoomReq,
  JoinRoomReq,
  SyncStateMsg,
  RedirectRoomMsg,
  TogglePermissionMsg,
  CreateRoomRes,
  validateSyncData,
  isServerUrlAllowed,
  getCanonicalVideoUrl,
  isNonVideoBrowsePage
} from './types';

dotenv.config();

const serverPkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf-8')
);
const SERVER_VERSION: string = serverPkg.version;

const app = express();
const PORT = process.env.PORT || 8080;
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const ALLOWED_ORIGINS = CORS_ORIGIN === '*'
  ? null
  : CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean);

const IDLE_SOCKET_TIMEOUT_MS = Math.max(
  1000,
  Number.parseInt(process.env.IDLE_SOCKET_TIMEOUT_MS || '60000', 10) || 60000
);
const ROOM_IDLE_TIMEOUT_MS = DEFAULT_ROOM_IDLE_TIMEOUT_MS;
const INIT_SYNC_THROTTLE_MS = 400;
const INIT_SYNC_BURST_WINDOW_MS = 10_000;
const INIT_SYNC_BURST_THRESHOLD = 3;

interface SocketTelemetry {
  connectedAt: number;
  edge: string;
  ver: string;
  userId?: string;
  lang?: string;
  idleTimer?: ReturnType<typeof setTimeout>;
  lastInitSyncAt?: number;
  initSyncTimestamps: number[];
}

function validateCorsOrigin(
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void
) {
  if (!origin || !ALLOWED_ORIGINS) {
    callback(null, true);
    return;
  }
  if (
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('moz-extension://') ||
    ALLOWED_ORIGINS.includes(origin)
  ) {
    callback(null, true);
    return;
  }
  callback(new Error('ERR_CORS_FORBIDDEN'));
}

app.use(cors({ origin: validateCorsOrigin }));

// 資安防禦中介軟體 (防範 CVE-2026-111497 Brotli 邊界外損毀與壓縮炸彈攻擊)
app.use((req, res, next) => {
  const encoding = req.headers['content-encoding'];
  if (encoding) {
    logEvent('warn', 'SEC_REJECT', {
      action: 'HTTP_REQUEST',
      code: 'ERR_COMPRESSED_PAYLOAD_FORBIDDEN',
      encoding: sanitizeLog(String(encoding), 32),
      edge: extractEdgeRegion(req.headers)
    });
    return res.status(415).json({
      error: 'Unsupported Media Type',
      code: 'ERR_COMPRESSED_PAYLOAD_FORBIDDEN',
      message: 'Incoming compressed payloads (br, gzip, deflate) are strictly forbidden to mitigate decompression vulnerabilities (CVE-2026-111497).'
    });
  }
  next();
});

// 限制 JSON 請求大小至 64KB，阻斷超大記憶體配置 DoS
app.use(express.json({ limit: '64kb' }));

// 健康檢查 Endpoint
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'Syncine Socket Server', version: SERVER_VERSION });
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: validateCorsOrigin,
    methods: ['GET', 'POST'],
    credentials: true
  },
  transports: ['websocket', 'polling'],
  // 資安防護：關閉 HTTP 與 WebSocket 壓縮，防範 Brotli / zlib 解碼器邊界外損毀 (CVE-2026-111497) 與記憶體溢位
  httpCompression: false,
  perMessageDeflate: false,
  maxHttpBufferSize: 64 * 1024 // 限制單一訊息上限為 64KB
});

const roomManager = new RoomManager();
const rateLimiter = new RateLimiter();
const socketTelemetry = new Map<string, SocketTelemetry>();
const pendingPullReqAt = new Map<string, number>();

function clearIdleSocketTimer(socketId: string): void {
  const meta = socketTelemetry.get(socketId);
  if (meta?.idleTimer) {
    clearTimeout(meta.idleTimer);
    meta.idleTimer = undefined;
  }
}

function armIdleSocketTimer(socket: Socket): void {
  clearIdleSocketTimer(socket.id);
  const meta = socketTelemetry.get(socket.id);
  if (!meta) return;
  meta.idleTimer = setTimeout(() => {
    meta.idleTimer = undefined;
    if (!socket.connected) return;
    if (roomManager.getRoomBySocketId(socket.id)) return;
    const aliveSec = Math.max(0, Math.round((Date.now() - meta.connectedAt) / 1000));
    logEvent('warn', 'CONN_IDLE_DROP', {
      sid: socket.id,
      edge: meta.edge,
      ver: meta.ver,
      reason: 'NO_ROOM_TIMEOUT',
      aliveSec
    });
    socket.emit('ERROR', { code: 'ERR_IDLE_SOCKET', message: 'ERR_IDLE_SOCKET' });
    setTimeout(() => {
      if (socket.connected) socket.disconnect(true);
    }, 50).unref();
  }, IDLE_SOCKET_TIMEOUT_MS);
  meta.idleTimer.unref?.();
}

function recordPullRequestStart(roomId: string, targetGuestSocketId: string): void {
  if (pendingPullReqAt.size > 1000) {
    const cutoff = Date.now() - 30_000;
    for (const [k, ts] of pendingPullReqAt.entries()) {
      if (ts < cutoff) pendingPullReqAt.delete(k);
    }
  }
  pendingPullReqAt.set(`${roomId}:${targetGuestSocketId}`, Date.now());
}

function consumePullRequestRtt(roomId: string, targetGuestSocketId: string): number | undefined {
  const key = `${roomId}:${targetGuestSocketId}`;
  const start = pendingPullReqAt.get(key);
  if (typeof start !== 'number') return undefined;
  pendingPullReqAt.delete(key);
  const rttMs = Date.now() - start;
  return rttMs >= 0 && rttMs <= 30_000 ? rttMs : undefined;
}

roomManager.setHostTimeoutCallback((updatedRoom) => {
  io.to(updatedRoom.roomId).emit('HOST_CHANGED', {
    newHostUserId: updatedRoom.hostUserId,
    code: 'HOST_CHANGED'
  });
  io.to(updatedRoom.roomId).emit('MEMBER_COUNT_UPDATED', { count: updatedRoom.members.size });

  // P1: 私下通知新房主被提升為房主，並發送新生成的 resumeToken (單播發送，絕不公開廣播)
  if (updatedRoom.hostResumeToken && updatedRoom.hostSocketId) {
    io.to(updatedRoom.hostSocketId).emit('HOST_PRIVILEGE_GRANTED', {
      resumeToken: updatedRoom.hostResumeToken
    });
  }
});

// 定期掃描逾時閒置房間（伺服器端 60 分鐘保底安全網，防止舊版客戶端長期佔用資源）
const roomIdleSweepTimer = setInterval(() => {
  const idleRooms = roomManager.collectIdleRooms(ROOM_IDLE_TIMEOUT_MS);
  for (const candidate of idleRooms) {
    const roomId = candidate.room.roomId;
    const evictedSids = roomManager.destroyRoomForIdle(roomId, candidate.reason);
    for (const sid of evictedSids) {
      const targetSocket = io.sockets.sockets.get(sid);
      if (targetSocket) {
        targetSocket.leave(roomId);
        targetSocket.emit('ERROR', {
          code: 'ERR_ROOM_IDLE_TIMEOUT',
          message: 'ERR_ROOM_IDLE_TIMEOUT'
        });
        setTimeout(() => {
          if (targetSocket.connected) targetSocket.disconnect(true);
        }, 50).unref();
      }
    }
  }
}, 60_000);
roomIdleSweepTimer.unref?.();

// ----------------------------------------------------
// 安全事件註冊輔助函式 (P0: 防畸形崩潰 + P1: 頻率限制防洪)
// ----------------------------------------------------
type RateLimitType = 'GENERAL' | 'SYNC' | 'SENSITIVE';

function registerSafeHandler<T>(
  socket: Socket,
  eventName: string,
  handler: (payload: T) => void | Promise<void>,
  requirePayloadObject: boolean = true,
  rateLimitType: RateLimitType = 'GENERAL'
) {
  socket.on(eventName, async (payload: any) => {
    try {
      // 1. 頻率限制 (Rate Limiting) 與 DoS 防洪保護
      const check = rateLimitType === 'SYNC'
        ? rateLimiter.checkSync(socket.id)
        : rateLimitType === 'SENSITIVE'
        ? rateLimiter.checkSensitive(socket.id)
        : rateLimiter.checkGeneral(socket.id);

      const meta = socketTelemetry.get(socket.id);

      if (check.isMalicious) {
        logEvent('warn', 'RATE_DOS_BAN', {
          action: eventName,
          sid: socket.id,
          edge: meta?.edge,
          code: 'ERR_RATE_LIMITED'
        });
        socket.emit('ERROR', { code: 'ERR_RATE_LIMITED', message: 'ERR_RATE_LIMITED' });
        socket.disconnect(true);
        return;
      }

      if (!check.allowed) {
        if (rateLimitType === 'SYNC') {
          // 高頻同步信號超限採取靜默丟棄 (Silent Drop)，杜絕廣播風暴
          return;
        }
        logEvent('warn', 'RATE_LIMIT', {
          action: eventName,
          sid: socket.id,
          edge: meta?.edge,
          code: 'ERR_RATE_LIMITED'
        });
        socket.emit('ERROR', { code: 'ERR_RATE_LIMITED', message: 'ERR_RATE_LIMITED' });
        return;
      }

      // 2. 畸形 Payload 校驗
      if (requirePayloadObject && (!payload || typeof payload !== 'object')) {
        logEvent('warn', 'SEC_REJECT', {
          action: eventName,
          sid: socket.id,
          edge: meta?.edge,
          code: 'ERR_INVALID_CODE'
        });
        socket.emit('ERROR', { code: 'ERR_INVALID_CODE', message: 'ERR_INVALID_CODE' });
        return;
      }
      await handler(payload);
    } catch (err: any) {
      logEvent('error', 'HANDLER_ERROR', {
        action: eventName,
        sid: socket.id,
        err: err?.message || String(err)
      });
      socket.emit('ERROR', { code: 'ERR_UNKNOWN', message: 'ERR_UNKNOWN' });
    }
  });
}

io.on('connection', (socket: Socket) => {
  const clientIp = extractClientIp(
    socket.handshake.headers['x-forwarded-for'],
    socket.handshake.address
  );
  rateLimiter.registerSocketIp(socket.id, clientIp);

  const edge = extractEdgeRegion(socket.handshake.headers);
  const ver = extractClientVersion(socket.handshake as any);
  const transport = socket.conn?.transport?.name || 'unknown';
  socketTelemetry.set(socket.id, {
    connectedAt: Date.now(),
    edge,
    ver,
    initSyncTimestamps: []
  });
  armIdleSocketTimer(socket);

  logEvent('info', 'CONN_OPEN', {
    sid: socket.id,
    ver,
    edge,
    transport
  });

  const cleanupPreviousSocketRoom = (targetRoomId?: string) => {
    const prev = roomManager.leavePreviousRoomIfNeeded(socket.id, targetRoomId);
    if (prev.previousRoomId) {
      socket.leave(prev.previousRoomId);
      if (!prev.roomClosed) {
        const oldRoom = roomManager.getRoom(prev.previousRoomId);
        io.to(prev.previousRoomId).emit('MEMBER_LEFT', {
          socketId: socket.id,
          isHost: prev.isHost
        });
        if (oldRoom) {
          io.to(prev.previousRoomId).emit('MEMBER_COUNT_UPDATED', { count: oldRoom.members.size });
        }
      }
    }
  };

  // 1. 建立房間
  registerSafeHandler<CreateRoomReq>(socket, 'CREATE_ROOM', (payload) => {
    const { userId, currentUrl, isSelfHosted, mode, language } = payload?.data || {};
    const allowUniversal = Boolean((payload?.data as any)?.allowUniversal);
    const candidateUrl = typeof currentUrl === 'string' && currentUrl.trim() ? getCanonicalVideoUrl(currentUrl) : '';
    const cleanUrl = candidateUrl && isServerUrlAllowed(candidateUrl, allowUniversal) ? candidateUrl : '';
    cleanupPreviousSocketRoom();

    const sanitizedLang = sanitizeBcp47Lang(language);

    if (roomManager.isAtRoomCapacity()) {
      socket.emit('ERROR', { code: 'ERR_ROOM_FULL', message: 'ERR_ROOM_FULL' });
      return;
    }

    const room = roomManager.createRoom(
      socket.id,
      userId,
      cleanUrl,
      isSelfHosted ?? false,
      mode ?? 'DEFAULT',
      sanitizedLang,
      Boolean((payload?.data as any)?.allowGuestControl),
      allowUniversal
    );

    clearIdleSocketTimer(socket.id);
    const meta = socketTelemetry.get(socket.id);
    if (meta) {
      meta.userId = userId;
      meta.lang = sanitizedLang;
    }

    socket.join(room.roomId);

    logEvent('info', 'ROOM_CREATE', {
      room: room.roomId,
      user: userId,
      sid: socket.id,
      mode: room.mode,
      lang: sanitizedLang || 'unknown',
      edge: meta?.edge || 'direct',
      ver: meta?.ver || 'legacy',
      url: formatVideoLogSummary(cleanUrl),
      rooms: roomManager.getRoomCount()
    });

    const response: CreateRoomRes = {
      event: 'CREATE_ROOM_SUCCESS',
      roomId: room.roomId,
      data: {
        allowGuestControl: room.allowGuestControl,
        mode: room.mode,
        resumeToken: room.hostResumeToken
      }
    };

    socket.emit('CREATE_ROOM_SUCCESS', response);
  }, true, 'SENSITIVE');

  // 2. 加入房間
  registerSafeHandler<JoinRoomReq>(socket, 'JOIN_ROOM', (payload) => {
    const { roomId, data } = payload;
    if (!roomId || typeof roomId !== 'string' || !data || typeof data.userId !== 'string') {
      socket.emit('ERROR', {
        message: 'ERR_INVALID_CODE',
        code: 'ERR_INVALID_CODE'
      });
      return;
    }

    const isReconnecting = Boolean((data as any)?.isReconnecting);
    const sanitizedLang = sanitizeBcp47Lang(data.language);

    cleanupPreviousSocketRoom(roomId);
    const result = roomManager.joinRoom(roomId, socket.id, data.userId, data.resumeToken);

    if (!result.success || !result.room) {
      const errCode = result.code || 'ERR_ROOM_NOT_FOUND';
      const meta = socketTelemetry.get(socket.id);
      logEvent('info', 'ROOM_JOIN_DENIED', {
        room: roomId.toUpperCase(),
        user: data.userId,
        sid: socket.id,
        edge: meta?.edge || 'direct',
        rejoin: isReconnecting,
        code: errCode
      });
      socket.emit('ERROR', {
        message: errCode,
        code: errCode
      });
      return;
    }

    clearIdleSocketTimer(socket.id);
    const meta = socketTelemetry.get(socket.id);
    if (meta) {
      meta.userId = data.userId;
      if (sanitizedLang) meta.lang = sanitizedLang;
    }

    const room = result.room;
    const evictedCount = result.evictedSocketIds?.length || 0;
    const isConnectionReplacement = evictedCount > 0;
    if (result.evictedSocketIds && result.evictedSocketIds.length > 0) {
      for (const oldSocketId of result.evictedSocketIds) {
        const oldSocket = io.sockets.sockets.get(oldSocketId);
        if (oldSocket) {
          oldSocket.leave(room.roomId);
          oldSocket.emit('ERROR', {
            code: 'ERR_CONNECTION_REPLACED',
            message: 'ERR_CONNECTION_REPLACED'
          });
          setTimeout(() => {
            if (oldSocket.connected) oldSocket.disconnect(true);
          }, 50).unref();
        }
        logEvent('info', 'CONN_REPLACED', {
          room: room.roomId,
          user: data.userId,
          oldSid: oldSocketId,
          newSid: socket.id
        });
      }
    }
    socket.join(room.roomId);

    logEvent('info', 'ROOM_JOIN', {
      room: room.roomId,
      user: data.userId,
      role: result.isHost ? 'HOST' : 'GUEST',
      sid: socket.id,
      lang: sanitizedLang || meta?.lang || 'unknown',
      edge: meta?.edge || 'direct',
      ver: meta?.ver || 'legacy',
      rejoin: isReconnecting,
      replaced: evictedCount,
      members: room.members.size
    });

    socket.emit('JOIN_ROOM_SUCCESS', {
      event: 'JOIN_ROOM_SUCCESS',
      roomId: room.roomId,
      data: {
        allowGuestControl: room.allowGuestControl,
        currentUrl: room.currentUrl,
        isHost: result.isHost,
        mode: room.mode,
        hostSocketId: room.hostSocketId,
        resumeToken: result.isHost ? room.hostResumeToken : undefined
      }
    });

    // 若非同 userId 連線置換，才通知房間其他成員有新進人員；同用戶重連置換略過 MEMBER_JOINED 廣播以避免事件語意混淆
    if (!isConnectionReplacement) {
      socket.to(room.roomId).emit('MEMBER_JOINED', {
        userId: data.userId,
        socketId: socket.id,
        memberCount: room.members.size,
        mode: room.mode
      });
    }

    // 廣播最新人數給全房
    io.to(room.roomId).emit('MEMBER_COUNT_UPDATED', { count: room.members.size });

    // 規格 4.1 & BS-10：僅當新進人員為 Guest 時，向 Host 發送 REQUEST_CURRENT_STATE（回魂附帶 isReconnecting 以採容差對齊）
    if (socket.id !== room.hostSocketId) {
      recordPullRequestStart(room.roomId, socket.id);
      logEvent('info', 'SYNC_PULL_REQ', {
        room: room.roomId,
        from: socket.id,
        toHost: room.hostSocketId,
        trigger: isReconnecting ? 'REJOIN' : 'JOIN_ROOM'
      });
      io.to(room.hostSocketId).emit('REQUEST_CURRENT_STATE', {
        event: 'REQUEST_CURRENT_STATE',
        roomId: room.roomId,
        targetGuestSocketId: socket.id,
        isReconnecting
      });
    }
  }, true, 'SENSITIVE');

  // 人數校準查詢
  registerSafeHandler<{ roomId: string }>(socket, 'GET_ROOM_MEMBER_COUNT', ({ roomId }) => {
    if (!roomId || typeof roomId !== 'string') return;
    const room = roomManager.getRoom(roomId);
    if (room) {
      socket.emit('MEMBER_COUNT_UPDATED', { count: room.members.size });
    } else {
      socket.emit('ERROR', { code: 'ERR_ROOM_NOT_FOUND', message: 'ERR_ROOM_NOT_FOUND' });
    }
  });

  // 觀眾頁面載入完成後主動拉取房主最新狀態 (含 400ms 節流與 10s 突發告警)
  registerSafeHandler<{ roomId?: string }>(socket, 'REQUEST_INIT_SYNC', (payload) => {
    const actualRoom = roomManager.getRoomBySocketId(socket.id);
    if (!actualRoom) return;
    if (payload?.roomId && payload.roomId.toUpperCase() !== actualRoom.roomId) return;
    if (socket.id === actualRoom.hostSocketId) return;

    const now = Date.now();
    const meta = socketTelemetry.get(socket.id);
    if (meta) {
      if (meta.lastInitSyncAt && now - meta.lastInitSyncAt < INIT_SYNC_THROTTLE_MS) {
        logEvent('debug', 'SYNC_PULL_THROTTLED', {
          room: actualRoom.roomId,
          from: socket.id,
          deltaMs: now - meta.lastInitSyncAt
        });
        return;
      }
      meta.lastInitSyncAt = now;
      meta.initSyncTimestamps = meta.initSyncTimestamps.filter((ts) => now - ts < INIT_SYNC_BURST_WINDOW_MS);
      meta.initSyncTimestamps.push(now);
      if (meta.initSyncTimestamps.length >= INIT_SYNC_BURST_THRESHOLD) {
        logEvent('warn', 'SYNC_PULL_BURST', {
          room: actualRoom.roomId,
          from: socket.id,
          count: meta.initSyncTimestamps.length,
          windowSec: Math.round(INIT_SYNC_BURST_WINDOW_MS / 1000)
        });
      }
    }

    recordPullRequestStart(actualRoom.roomId, socket.id);
    logEvent('info', 'SYNC_PULL_REQ', {
      room: actualRoom.roomId,
      from: socket.id,
      toHost: actualRoom.hostSocketId,
      trigger: 'INIT_SYNC'
    });
    io.to(actualRoom.hostSocketId).emit('REQUEST_CURRENT_STATE', {
      event: 'REQUEST_CURRENT_STATE',
      roomId: actualRoom.roomId,
      targetGuestSocketId: socket.id,
      isReconnecting: false
    });
  }, true, 'GENERAL');

  // 3. 狀態同步廣播 (PLAY / PAUSE / SEEK / HEARTBEAT)
  // P0 防禦：嚴格以伺服器端 socketToRoom 為準，杜絕跨房注入攻擊
  registerSafeHandler<SyncStateMsg>(socket, 'SYNC_STATE', (payload) => {
    const actualRoom = roomManager.getRoomBySocketId(socket.id);
    if (!actualRoom) {
      socket.emit('ERROR', { code: 'ERR_ROOM_NOT_FOUND', message: 'ERR_ROOM_NOT_FOUND' });
      return;
    }

    if (payload.roomId && payload.roomId.toUpperCase() !== actualRoom.roomId) {
      logEvent('warn', 'SEC_REJECT', {
        action: 'SYNC_STATE',
        sid: socket.id,
        room: actualRoom.roomId,
        targetRoom: payload.roomId,
        code: 'ERR_PERMISSION_DENIED'
      });
      socket.emit('ERROR', { code: 'ERR_PERMISSION_DENIED', message: 'ERR_PERMISSION_DENIED' });
      return;
    }

    // 後端二重安全檢查：未授權之 Guest 廣播直接 Drop
    if (!roomManager.canExecuteAction(socket.id)) {
      logEvent('warn', 'SEC_REJECT', {
        action: 'SYNC_STATE',
        sid: socket.id,
        room: actualRoom.roomId,
        code: 'ERR_PERMISSION_DENIED'
      });
      socket.emit('ERROR', { code: 'ERR_PERMISSION_DENIED', message: 'ERR_PERMISSION_DENIED' });
      return;
    }

    // 嚴格執行期 Schema 與角色校驗 + 僅重組白名單欄位轉發，防範畸形數值與 Guest 偽造 HEARTBEAT
    const isHost = actualRoom.hostSocketId === socket.id;
    const validatedData = validateSyncData(payload.data, isHost);
    if (!validatedData) {
      logEvent('warn', 'SEC_REJECT', {
        action: 'SYNC_STATE',
        sid: socket.id,
        room: actualRoom.roomId,
        code: 'ERR_INVALID_SYNC_PAYLOAD'
      });
      return;
    }

    // 規格 BS-10 / BS-13：房主於非影片頁建房後開播時，依建房 allowUniversal 權限自動將合法影片網址回寫至伺服器房間 currentUrl
    if (
      isHost &&
      validatedData.videoUrl &&
      !isNonVideoBrowsePage(validatedData.videoUrl) &&
      (!actualRoom.currentUrl || isNonVideoBrowsePage(actualRoom.currentUrl)) &&
      isServerUrlAllowed(validatedData.videoUrl, Boolean(actualRoom.allowUniversal))
    ) {
      actualRoom.currentUrl = validatedData.videoUrl;
      logEvent('info', 'ROOM_URL_SYNC', {
        room: actualRoom.roomId,
        host: socket.id,
        url: formatVideoLogSummary(validatedData.videoUrl)
      });
    }

    // 規格 BS-11：僅主動操作與播放中心跳 (paused === false) 刷新伺服器房間活躍時間；paused=true 心跳不重置閒置計時
    if (validatedData.action !== 'HEARTBEAT' || validatedData.paused === false) {
      roomManager.recordRoomActivity(actualRoom);
    }

    const targetId = (payload as any).targetGuestSocketId;
    const isUnicastInit = Boolean(targetId);

    // 規格 4.2.3：權威單調定序與過期心跳靜默丟棄，杜絕高延遲雙向控制時間交換震盪
    const seqResult = roomManager.applySyncSequence(actualRoom, socket.id, validatedData, isUnicastInit);
    if (!seqResult.forward) {
      return;
    }

    const cleanOutboundPayload: SyncStateMsg = {
      event: 'SYNC_STATE',
      roomId: actualRoom.roomId,
      data: {
        ...validatedData,
        seq: seqResult.seq
      }
    };

    // 若包含目標 Guest Socket ID，代表是單向回傳狀態給新進觀眾
    if (isUnicastInit) {
      const targetRoom = roomManager.getRoomBySocketId(targetId);
      if (!targetRoom || targetRoom.roomId !== actualRoom.roomId) {
        logEvent('warn', 'SEC_REJECT', {
          action: 'SYNC_STATE_UNICAST',
          sid: socket.id,
          room: actualRoom.roomId,
          targetSid: targetId,
          code: 'CROSS_ROOM_UNICAST'
        });
        return;
      }
      cleanOutboundPayload.targetGuestSocketId = targetId;
      const rttMs = consumePullRequestRtt(actualRoom.roomId, targetId);
      logEvent('info', 'SYNC_PULL_RES', {
        room: actualRoom.roomId,
        host: socket.id,
        to: targetId,
        action: validatedData.action,
        paused: Boolean(validatedData.paused),
        rttMs
      });
      io.to(targetId).emit('SYNC_STATE', cleanOutboundPayload);
    } else {
      // 廣播給房間內其他所有成員
      socket.to(actualRoom.roomId).emit('SYNC_STATE', cleanOutboundPayload);
      // 主動操作回傳權威序號 ACK 給發起方，避免發起方被較舊心跳拉回或併發衝突未收斂
      if (seqResult.shouldAck) {
        socket.emit('SYNC_SEQ_ACK', {
          roomId: actualRoom.roomId,
          seq: seqResult.seq,
          action: validatedData.action,
          currentTime: validatedData.currentTime,
          paused: validatedData.paused
        });
      }
    }
  }, true, 'SYNC');

  // 4. 強制網頁跳轉廣播 (REDIRECT_ROOM)
  registerSafeHandler<RedirectRoomMsg>(socket, 'REDIRECT_ROOM', (payload) => {
    const actualRoom = roomManager.getRoomBySocketId(socket.id);
    if (!actualRoom) return;

    if (payload.roomId && payload.roomId.toUpperCase() !== actualRoom.roomId) {
      logEvent('warn', 'SEC_REJECT', {
        action: 'REDIRECT_ROOM',
        sid: socket.id,
        room: actualRoom.roomId,
        targetRoom: payload.roomId,
        code: 'ERR_PERMISSION_DENIED'
      });
      return;
    }

    // 僅 Host 可發起網頁跳轉
    if (actualRoom.hostSocketId !== socket.id) {
      logEvent('warn', 'SEC_REJECT', {
        action: 'REDIRECT_ROOM',
        sid: socket.id,
        room: actualRoom.roomId,
        code: 'ERR_HOST_ONLY'
      });
      socket.emit('ERROR', { code: 'ERR_HOST_ONLY', message: 'ERR_HOST_ONLY' });
      return;
    }

    if (!payload.data?.targetUrl || typeof payload.data.targetUrl !== 'string') {
      return;
    }

    const targetUrl = getCanonicalVideoUrl(payload.data.targetUrl);
    payload.data.targetUrl = targetUrl;
    const isSafe = isServerUrlAllowed(targetUrl, Boolean((payload?.data as any)?.allowUniversal));
    if (!isSafe) {
      logEvent('warn', 'SEC_REJECT', {
        action: 'REDIRECT_ROOM',
        sid: socket.id,
        room: actualRoom.roomId,
        url: formatVideoLogSummary(targetUrl),
        code: 'ERR_UNAUTHORIZED_URL'
      });
      socket.emit('ERROR', { code: 'ERR_UNAUTHORIZED_URL', message: 'ERR_UNAUTHORIZED_URL' });
      return;
    }

    actualRoom.currentUrl = targetUrl;
    roomManager.recordRoomActivity(actualRoom);
    logEvent('info', 'ROOM_REDIRECT', {
      room: actualRoom.roomId,
      host: socket.id,
      url: formatVideoLogSummary(targetUrl),
      members: actualRoom.members.size
    });
    socket.to(actualRoom.roomId).emit('REDIRECT_ROOM', payload);
  });

  // 5. 房主權限變更廣播 (TOGGLE_PERMISSION)
  registerSafeHandler<TogglePermissionMsg>(socket, 'TOGGLE_PERMISSION', (payload) => {
    const actualRoom = roomManager.getRoomBySocketId(socket.id);
    if (!actualRoom || actualRoom.hostSocketId !== socket.id) {
      socket.emit('ERROR', { code: 'ERR_HOST_ONLY', message: 'ERR_HOST_ONLY' });
      return;
    }

    const allowGuestControl = Boolean(payload?.data?.allowGuestControl);
    const result = roomManager.togglePermission(socket.id, allowGuestControl);

    if (!result.success || !result.room) {
      socket.emit('ERROR', { code: 'ERR_UNKNOWN', message: result.error || 'ERR_UNKNOWN' });
      return;
    }

    io.to(result.room.roomId).emit('TOGGLE_PERMISSION', {
      event: 'TOGGLE_PERMISSION',
      roomId: result.room.roomId,
      data: { allowGuestControl }
    });
  });

  // 6. 主動退出房間 (用戶手動點擊退房或客戶端閒置 30 分鐘優雅退房)
  registerSafeHandler<void>(socket, 'LEAVE_ROOM', () => {
    const memberInfo = roomManager.getMemberInfo(socket.id);
    const meta = socketTelemetry.get(socket.id);
    const aliveSec = meta ? Math.max(0, Math.round((Date.now() - meta.connectedAt) / 1000)) : 0;

    const result = roomManager.handleDisconnect(socket.id, undefined, true);
    if (result.roomId) {
      logEvent('info', 'ROOM_LEAVE', {
        room: result.roomId,
        user: memberInfo?.userId || meta?.userId,
        role: result.isHost ? 'HOST' : 'GUEST',
        sid: socket.id,
        edge: meta?.edge || 'direct',
        kind: 'EXPLICIT',
        members: result.remainingMembers ?? 0,
        aliveSec
      });
      socket.leave(result.roomId);
      if (!result.roomClosed) {
        const room = roomManager.getRoom(result.roomId);
        io.to(result.roomId).emit('MEMBER_LEFT', {
          socketId: socket.id,
          isHost: result.isHost
        });
        if (room) {
          io.to(result.roomId).emit('MEMBER_COUNT_UPDATED', { count: room.members.size });
        }
      }
    }
    // 退房後若客戶端未於 60 秒內斷線或重新入房，自動踢除閒置連線
    armIdleSocketTimer(socket);
  }, false);

  // 9. 離線處理 (非主動，支援 60 秒寬限期)
  socket.on('disconnect', (reason: string) => {
    try {
      clearIdleSocketTimer(socket.id);
      const memberInfo = roomManager.getMemberInfo(socket.id);
      const meta = socketTelemetry.get(socket.id);
      const aliveSec = meta ? Math.max(0, Math.round((Date.now() - meta.connectedAt) / 1000)) : 0;

      rateLimiter.removeSocket(socket.id);
      const result = roomManager.handleDisconnect(socket.id, undefined, false);

      logEvent('info', 'CONN_CLOSE', {
        sid: socket.id,
        room: result.roomId || memberInfo?.roomId,
        user: memberInfo?.userId || meta?.userId,
        role: result.roomId ? (result.isHost ? 'HOST' : 'GUEST') : undefined,
        edge: meta?.edge || 'direct',
        ver: meta?.ver || 'legacy',
        reason: String(reason || 'unknown').replace(/\s+/g, '_'),
        members: result.roomId ? (result.remainingMembers ?? 0) : undefined,
        aliveSec
      });

      socketTelemetry.delete(socket.id);

      if (result.roomId && !result.roomClosed) {
        const room = roomManager.getRoom(result.roomId);
        io.to(result.roomId).emit('MEMBER_LEFT', {
          socketId: socket.id,
          isHost: result.isHost
        });
        if (room) {
          io.to(result.roomId).emit('MEMBER_COUNT_UPDATED', { count: room.members.size });
        }
      }
    } catch (err: any) {
      logEvent('error', 'HANDLER_ERROR', {
        action: 'disconnect',
        sid: socket.id,
        err: err?.message || String(err)
      });
    }
  });
});

server.on('error', (err: any) => {
  if (err.code === 'EADDRINUSE') {
    logEvent('error', 'SERVER_ERROR', { code: 'EADDRINUSE', port: String(PORT) });
  } else {
    logEvent('error', 'SERVER_ERROR', { err: err?.message || String(err) });
  }
});

server.listen(PORT, () => {
  const audit = checkNodeSecurityVersion();
  logEvent('info', 'SERVER_START', {
    version: SERVER_VERSION,
    port: String(PORT),
    region: process.env.FLY_REGION || 'local',
    node: audit.currentVersion,
    idleSocketMs: IDLE_SOCKET_TIMEOUT_MS,
    roomIdleMs: ROOM_IDLE_TIMEOUT_MS
  });
  if (audit.isVulnerable) {
    logEvent('warn', 'SECURITY_AUDIT', {
      status: 'VULNERABLE',
      node: audit.currentVersion,
      cve: 'CVE-2026-111497'
    });
  } else {
    logEvent('info', 'SECURITY_AUDIT', {
      status: 'PASS',
      node: audit.currentVersion
    });
  }
});

// ----------------------------------------------------
// 優雅停機 (Graceful Shutdown) 信號監聽 (適配 Docker / Fly.io 容器生命週期)
// ----------------------------------------------------
function handleGracefulShutdown(signal: string) {
  logEvent('warn', 'SERVER_SHUTDOWN', { signal, rooms: roomManager.getRoomCount() });
  clearInterval(roomIdleSweepTimer);

  // 1. 廣播停機通知給全體在線 Socket 客戶端
  io.emit('SERVER_SHUTDOWN', { code: 'ERR_NETWORK_DISCONNECTED', message: 'ERR_NETWORK_DISCONNECTED' });

  // 2. 停止接受新的 HTTP / WebSocket 連線
  server.close(() => {
    io.close(() => {
      logEvent('info', 'SERVER_SHUTDOWN_COMPLETE', { signal });
      process.exit(0);
    });
  });

  // 4. 設定 8 秒超時強制退出，避免程序阻塞無響應
  setTimeout(() => {
    logEvent('error', 'SERVER_SHUTDOWN_TIMEOUT', { signal, timeoutSec: 8 });
    process.exit(1);
  }, 8000).unref();
}

process.on('SIGTERM', () => handleGracefulShutdown('SIGTERM'));
process.on('SIGINT', () => handleGracefulShutdown('SIGINT'));

// ----------------------------------------------------
// 全域例外防護 (P0: 防止任何未預期例外擊垮 Node.js 程序)
// ----------------------------------------------------
process.on('uncaughtException', (err) => {
  logEvent('error', 'UNCAUGHT_EXCEPTION', { err: err?.message || String(err) });
});
process.on('unhandledRejection', (reason: any) => {
  logEvent('error', 'UNHANDLED_REJECTION', { err: reason?.message || String(reason) });
});
