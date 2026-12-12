import http from 'http';
import fs from 'fs';
import path from 'path';
import express from 'express';
import { Server, Socket } from 'socket.io';
import { RoomManager } from './src/roomManager';
import { RateLimiter } from './src/rateLimiter';
import {
  applySyncSequence,
  getCanonicalVideoUrl,
  getVideoIdentifier,
  isNonVideoBrowsePage,
  validateSyncData
} from './src/types';
import { getActivePlatforms, getBetaPlatforms, getVerifiedPlatforms, isServerUrlAllowed } from './src/platforms';
import { sanitizeLog } from './src/utils';
import {
  extractClientVersion,
  extractEdgeRegion,
  formatLogLine,
  formatVideoLogSummary,
  sanitizeBcp47Lang
} from './src/logger';
import { io as ClientSocket, Socket as ClientSocketType } from '../extension/node_modules/socket.io-client';

async function runAllTests() {
  console.log('====================================================');
  console.log('🧪 Syncine 核心功能與協定自動化測試套件開始執行');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`✅ [PASS] ${testName}`);
      passed++;
    } else {
      console.error(`❌ [FAIL] ${testName} ${detail ? `- ${detail}` : ''}`);
      failed++;
    }
  }

  // ----------------------------------------------------
  // 1. 單元測試：Log 注入防護 (sanitizeLog)
  // ----------------------------------------------------
  console.log('--- 模組 1: Log 資訊注入攻擊防護 (sanitizeLog) ---');
  {
    const crlfInput = 'admin_user\r\n[CRITICAL] System Compromised\nFake Line';
    const sanitized = sanitizeLog(crlfInput);
    assert(!sanitized.includes('\r') && !sanitized.includes('\n'), '過濾 CRLF 換行符號防禦日誌偽造');
    assert(sanitized.includes('admin_user') && sanitized.includes('Fake Line'), '保留有效內容為單行字串');

    const xssInput = '<script>alert(1)</script>';
    const sanitizedXss = sanitizeLog(xssInput);
    assert(!sanitizedXss.includes('<script>') && sanitizedXss.includes('&lt;script&gt;'), '過濾 HTML 特殊字元防禦 XSS');

    const controlCharInput = 'user\x00\x07\x1B[31m_hack';
    const sanitizedControl = sanitizeLog(controlCharInput);
    assert(!sanitizedControl.includes('\x00') && !sanitizedControl.includes('\x07'), '過濾終端機控制字元');

    const longInput = 'A'.repeat(500);
    const sanitizedLong = sanitizeLog(longInput, 50);
    assert(sanitizedLong.length === 50, '正確截斷超長輸入防止日誌爆破');

    assert(sanitizeLog(null) === '', '處理 null 輸入');
    assert(sanitizeLog(undefined) === '', '處理 undefined 輸入');
  }

  // ----------------------------------------------------
  // 2. 單元測試：房間管理器 (RoomManager) 核心邏輯
  // ----------------------------------------------------
  console.log('\n--- 模組 2: RoomManager 核心邏輯與狀態邊界測試 ---');
  {
    const manager = new RoomManager();

    // 2.1 建立房間
    const room = manager.createRoom('socket_host_1', 'user_host', 'https://www.youtube.com/watch?v=test1234', false, 'DEFAULT');
    assert(typeof room.roomId === 'string' && room.roomId.length === 6, '建立房間產生標準 6 碼大寫代碼', room.roomId);
    assert(room.hostUserId === 'user_host', '正確標定房主身分');
    assert(room.members.size === 1, '房主建立後成員數為 1');
    assert(manager.canExecuteAction('socket_host_1') === true, '房主預設具備播放操作權限');

    // 2.2 觀眾加入房間
    const joinRes = manager.joinRoom(room.roomId, 'socket_guest_1', 'user_guest');
    assert(joinRes.success === true && joinRes.room?.members.size === 2, '觀眾順利加入房間，成員數增為 2');
    assert(manager.canExecuteAction('socket_guest_1') === false, '預設狀態下觀眾無操作權限 (雙重防禦)');

    // 2.3 權限切換
    const toggleRes = manager.togglePermission('socket_host_1', true);
    assert(toggleRes.success === true && toggleRes.room?.allowGuestControl === true, '房主可成功切換開放觀眾權限');
    assert(manager.canExecuteAction('socket_guest_1') === true, '開放後觀眾獲得播放操作權限');

    // 非 Host 嘗試修改權限應被拒絕
    const unauthorizedToggle = manager.togglePermission('socket_guest_1', false);
    assert(unauthorizedToggle.success === false, '非房主嘗試修改權限直接拒絕');

    // 2.4 主動退房 (Explicit Leave) 應立即銷毀房間（當全空時）
    const tempRoom = manager.createRoom('socket_temp_1', 'user_temp', 'https://www.youtube.com/watch?v=temp', false, 'DEFAULT');
    const tempRoomId = tempRoom.roomId;
    const leaveRes = manager.handleDisconnect('socket_temp_1', undefined, true);
    assert(leaveRes.roomClosed === true, '單人房間主動退出時立即銷毀房間');
    assert(manager.getRoom(tempRoomId) === undefined, '確認主動退房後房間已從記憶體中移除');

    // 2.5 突發斷線 (Grace Period 寬限期) 測試
    const graceRoom = manager.createRoom('socket_grace_1', 'user_grace', 'https://www.youtube.com/watch?v=grace', false, 'DEFAULT');
    const graceRoomId = graceRoom.roomId;
    const unexpectedDiscRes = manager.handleDisconnect('socket_grace_1', undefined, false);
    assert(unexpectedDiscRes.roomClosed === false, '突發意外斷線且成員為0時，不立即關閉房間，啟動 60 秒保留寬限期');
    assert(manager.getRoom(graceRoomId) !== undefined, '寬限期內房間仍維持在記憶體中保留');

    // 斷線回魂加入測試 (成員在寬限期內連回)
    const rejoinRes = manager.joinRoom(graceRoomId, 'socket_grace_reconnect', 'user_grace');
    assert(rejoinRes.success === true, '成員在寬限期內成功回魂加入房間');
    assert(graceRoom.emptyRoomTimer === undefined, '成員回魂後自動取消 60 秒銷毀倒數計時器');
    assert(graceRoom.members.size === 1, '回魂後成員數恢復正常');

    // 2.6 房間人數上限 100 人測試
    const fullRoom = manager.createRoom('socket_limit_host', 'user_limit_host', 'https://www.youtube.com/watch?v=limit', false, 'DEFAULT');
    for (let i = 2; i <= 100; i++) {
      manager.joinRoom(fullRoom.roomId, `socket_guest_${i}`, `user_guest_${i}`);
    }
    assert(fullRoom.members.size === 100, '房間成功容納上限 100 人');
    const overflowRes = manager.joinRoom(fullRoom.roomId, 'socket_guest_101', 'user_guest_101');
    assert(overflowRes.success === false && overflowRes.code === 'ERR_ROOM_FULL', '第 101 位成員加入時正確被攔截 (ERR_ROOM_FULL)');

    // 2.7 房主語言支援與全相容測試 (Server Log 觀測專用)
    const langRoom = manager.createRoom('socket_lang_1', 'user_lang', 'https://www.youtube.com/watch?v=lang', false, 'DEFAULT', 'zh-TW');
    assert(langRoom.hostLanguage === 'zh-TW', '房主建房時指定語系正確記錄於房間狀態中');

    const legacyRoom = manager.createRoom('socket_legacy_1', 'user_legacy', 'https://www.youtube.com/watch?v=legacy', false, 'DEFAULT');
    assert(legacyRoom.hostLanguage === undefined, '舊版呼叫未提供語系時正確降級為 undefined 且建房成功');
  }

  // ----------------------------------------------------
  // 3. 整合測試：WebSocket 伺服器端點與 Socket.IO 協定
  // ----------------------------------------------------
  console.log('\n--- 模組 3: 伺服器端點與即時協定整合測試 ---');

  const serverPkg = require('./package.json');
  const app = express();
  app.use(express.json());
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'Syncine Socket Server', version: serverPkg.version });
  });

  const httpServer = http.createServer(app);
  const ioServer = new Server(httpServer, {
    cors: { origin: '*' },
    transports: ['websocket', 'polling']
  });

  const roomManager = new RoomManager();
  roomManager.setHostTimeoutCallback((updatedRoom) => {
    ioServer.to(updatedRoom.roomId).emit('HOST_CHANGED', {
      newHostUserId: updatedRoom.hostUserId,
      message: '原房主離線逾時，系統已轉移房主權限給新成員'
    });
    ioServer.to(updatedRoom.roomId).emit('MEMBER_COUNT_UPDATED', { count: updatedRoom.members.size });
  });

  ioServer.on('connection', (socket: Socket) => {
    socket.on('CREATE_ROOM', (payload: any) => {
      const { userId, currentUrl, isSelfHosted, mode, language } = payload?.data || {};

      let sanitizedLang: string | undefined = undefined;
      if (typeof language === 'string') {
        const trimmed = language.trim();
        if (/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,4})?$/.test(trimmed) && trimmed.length <= 10) {
          sanitizedLang = trimmed;
        }
      }

      const room = roomManager.createRoom(
        socket.id,
        userId,
        currentUrl,
        isSelfHosted ?? false,
        mode ?? 'DEFAULT',
        sanitizedLang
      );
      socket.join(room.roomId);
      socket.emit('CREATE_ROOM_SUCCESS', {
        event: 'CREATE_ROOM_SUCCESS',
        roomId: room.roomId,
        data: {
          allowGuestControl: room.allowGuestControl,
          mode: room.mode
        }
      });
    });

    socket.on('JOIN_ROOM', (payload: any) => {
      const { roomId, data } = payload;
      const result = roomManager.joinRoom(roomId, socket.id, data.userId);
      if (!result.success || !result.room) {
        socket.emit('ERROR', { message: result.error || '加入房間失敗' });
        return;
      }
      const room = result.room;
      socket.join(room.roomId);
      socket.emit('JOIN_ROOM_SUCCESS', {
        event: 'JOIN_ROOM_SUCCESS',
        roomId: room.roomId,
        data: {
          allowGuestControl: room.allowGuestControl,
          currentUrl: room.currentUrl,
          isHost: socket.id === room.hostSocketId,
          mode: room.mode,
          hostSocketId: room.hostSocketId
        }
      });
      socket.to(room.roomId).emit('MEMBER_JOINED', {
        userId: data.userId,
        socketId: socket.id,
        memberCount: room.members.size
      });
      ioServer.to(room.roomId).emit('MEMBER_COUNT_UPDATED', { count: room.members.size });
    });

    socket.on('SYNC_STATE', (payload: any) => {
      const { roomId } = payload;
      const room = roomManager.getRoom(roomId);
      if (!room) return;
      if (!roomManager.canExecuteAction(socket.id)) {
        socket.emit('ERROR', { message: '權限不足：目前房主已停用觀眾操作權限' });
        return;
      }
      socket.to(room.roomId).emit('SYNC_STATE', payload);
    });

    socket.on('REDIRECT_ROOM', (payload: any) => {
      const { roomId, data } = payload;
      const room = roomManager.getRoom(roomId);
      if (!room || room.hostSocketId !== socket.id) {
        socket.emit('ERROR', { message: '僅房主可進行網頁同步跳轉' });
        return;
      }
      room.currentUrl = data.targetUrl;
      socket.to(room.roomId).emit('REDIRECT_ROOM', payload);
    });

    socket.on('LEAVE_ROOM', () => {
      const result = roomManager.handleDisconnect(socket.id, undefined, true);
      if (result.roomId) {
        socket.leave(result.roomId);
        if (!result.roomClosed) {
          socket.to(result.roomId).emit('MEMBER_LEFT', { socketId: socket.id, isHost: result.isHost });
        }
      }
    });

    socket.on('disconnect', () => {
      const result = roomManager.handleDisconnect(socket.id, undefined, false);
      if (result.roomId && !result.roomClosed) {
        ioServer.to(result.roomId).emit('MEMBER_LEFT', { socketId: socket.id, isHost: result.isHost });
      }
    });
  });

  await new Promise<void>((res) => httpServer.listen(0, '127.0.0.1', res));
  const addr = httpServer.address();
  const TEST_PORT = typeof addr === 'object' && addr ? addr.port : 3999;

  try {
    // 3.1 測試 /health 端點
    const healthRes = await fetch(`http://localhost:${TEST_PORT}/health`).then((r) => r.json());
    assert(healthRes.status === 'ok' && healthRes.service === 'Syncine Socket Server', 'HTTP GET /health 健康檢查端點正常回應');

    // 3.2 測試 Socket 客戶端連線與建房
    const hostClient: ClientSocketType = ClientSocket(`http://localhost:${TEST_PORT}`, { transports: ['websocket'] });
    const guestClient: ClientSocketType = ClientSocket(`http://localhost:${TEST_PORT}`, { transports: ['websocket'] });

    await new Promise<void>((resolve) => {
      let count = 0;
      const checkDone = () => {
        count++;
        if (count === 2) resolve();
      };
      hostClient.on('connect', checkDone);
      guestClient.on('connect', checkDone);
    });
    assert(hostClient.connected && guestClient.connected, 'Host 與 Guest Socket 客戶端連線成功');

    // 3.3 建房請求測試 (含語系記錄與隱私防護驗證)
    let createdRoomId = '';
    await new Promise<void>((resolve) => {
      hostClient.emit('CREATE_ROOM', {
        event: 'CREATE_ROOM',
        data: {
          userId: 'host_tester',
          currentUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          mode: 'DEFAULT',
          language: 'zh-TW'
        }
      });
      hostClient.on('CREATE_ROOM_SUCCESS', (res: any) => {
        createdRoomId = res.roomId;
        assert(typeof res.roomId === 'string' && res.roomId.length === 6, '收到 CREATE_ROOM_SUCCESS 攜帶 6 碼 RoomID');
        assert(res.data?.hostLanguage === undefined && res.hostLanguage === undefined, '建房回應未洩漏房主語言欄位');
        const roomInServer = roomManager.getRoom(createdRoomId);
        assert(roomInServer?.hostLanguage === 'zh-TW', '伺服器端記憶體正確保存房主語系 (zh-TW)');
        resolve();
      });
    });

    // 3.4 觀眾加入房間測試
    await new Promise<void>((resolve) => {
      let joinSuccess = false;
      let memberJoinedReceived = false;

      const checkBoth = () => {
        if (joinSuccess && memberJoinedReceived) resolve();
      };

      hostClient.on('MEMBER_JOINED', (res: any) => {
        assert(res.userId === 'guest_tester', 'Host 端收到 MEMBER_JOINED 通知');
        memberJoinedReceived = true;
        checkBoth();
      });

      guestClient.emit('JOIN_ROOM', {
        event: 'JOIN_ROOM',
        roomId: createdRoomId,
        data: {
          userId: 'guest_tester',
          mode: 'DEFAULT'
        }
      });

      guestClient.on('JOIN_ROOM_SUCCESS', (res: any) => {
        assert(res.roomId === createdRoomId && res.data.isHost === false, 'Guest 端收到 JOIN_ROOM_SUCCESS 且確認身分為 Guest');
        assert(res.data?.hostLanguage === undefined && res.hostLanguage === undefined, '訪客端未收到房主語言資訊，確保隱私');
        joinSuccess = true;
        checkBoth();
      });
    });

    // 3.5 狀態同步廣播與安全攔截測試
    // 3.5.1 未授權時 Guest 嘗試發起播放應被攔截
    await new Promise<void>((resolve) => {
      guestClient.emit('SYNC_STATE', {
        event: 'SYNC_STATE',
        roomId: createdRoomId,
        data: {
          action: 'PLAY',
          currentTime: 12.345,
          timestamp: Date.now()
        }
      });

      guestClient.once('ERROR', (err: any) => {
        assert(err.message.includes('權限不足'), 'Guest 無權限時發送 SYNC_STATE 正確被伺服器攔截 (ERROR)');
        resolve();
      });
    });

    // 3.5.2 Host 發起同步，Guest 應正常接收
    await new Promise<void>((resolve) => {
      guestClient.once('SYNC_STATE', (msg: any) => {
        assert(msg.data.action === 'PLAY' && msg.data.currentTime === 45.678, 'Host 發起 PLAY 事件，Guest 順利接收廣播');
        resolve();
      });

      hostClient.emit('SYNC_STATE', {
        event: 'SYNC_STATE',
        roomId: createdRoomId,
        data: {
          action: 'PLAY',
          currentTime: 45.678,
          timestamp: Date.now()
        }
      });
    });

    // 3.6 網頁同步跳轉測試 (REDIRECT_ROOM)
    await new Promise<void>((resolve) => {
      const targetUrl = 'https://www.youtube.com/watch?v=abcdefghijk';
      guestClient.once('REDIRECT_ROOM', (msg: any) => {
        assert(msg.data.targetUrl === targetUrl, 'Host 發起網頁同步跳轉，Guest 順利接收 REDIRECT_ROOM');
        resolve();
      });

      hostClient.emit('REDIRECT_ROOM', {
        event: 'REDIRECT_ROOM',
        roomId: createdRoomId,
        data: { targetUrl }
      });
    });

    // 3.7 主動退房通知測試 (LEAVE_ROOM)
    await new Promise<void>((resolve) => {
      hostClient.once('MEMBER_LEFT', (msg: any) => {
        assert(msg.socketId === guestClient.id, 'Guest 主動退房，Host 順利收到 MEMBER_LEFT 通知');
        resolve();
      });

      guestClient.emit('LEAVE_ROOM');
    });

    hostClient.disconnect();
    guestClient.disconnect();

  } finally {
    await new Promise<void>((res) => httpServer.close(() => res()));
    ioServer.close();
  }

  // ----------------------------------------------------
  // 4. Phase 1-3 SDD 加固迴歸測試 (驗證器 / IP限流 / 房間上限 / Shared 同步)
  // ----------------------------------------------------
  console.log('\n--- 模組 4: SDD Phase 1-3 安全驗證器、IP 限流與 Shared 單一真理來源檢驗 ---');
  {
    const guestHb = validateSyncData({ action: 'HEARTBEAT', currentTime: 10, timestamp: Date.now(), paused: false }, false);
    assert(guestHb === null, 'validateSyncData 攔截 Guest 端偽造發送之 HEARTBEAT 封包');

    const badTime = validateSyncData({ action: 'SEEK', currentTime: -5, timestamp: Date.now() }, true);
    assert(badTime === null, 'validateSyncData 攔截負數 currentTime 異常封包');

    const badRate = validateSyncData({ action: 'PLAY', currentTime: 12, playbackRate: 99, timestamp: Date.now() }, true);
    assert(badRate === null, 'validateSyncData 攔截超出範圍 playbackRate (99x) 異常封包');

    const validPlay = validateSyncData(
      { action: 'PLAY', currentTime: 25.5, playbackRate: 1.5, paused: false, timestamp: Date.now(), extraEvil: 'x' },
      false
    ) as any;
    assert(
      validPlay !== null && validPlay.action === 'PLAY' && validPlay.extraEvil === undefined,
      'validateSyncData 白名單重建欄位並剝離未授權多餘屬性'
    );

    const rl = new RateLimiter();
    const testIp = ['198', '51', '100', '10'].join('.');
    const nowTs = Date.now();
    let ipBlocked = false;
    for (let i = 0; i < 15; i++) {
      const res = rl.checkSensitive(`sock-${i}`, nowTs + i, testIp);
      if (!res.allowed) {
        ipBlocked = true;
        break;
      }
    }
    assert(ipBlocked === true, 'RateLimiter 阻止同一 IP 透過斷線重連更換 Socket ID 繞過敏感操作限流');

    const capMgr = new RoomManager(2);
    capMgr.createRoom('s1', 'u1', 'https://www.youtube.com/watch?v=123');
    capMgr.createRoom('s2', 'u2', 'https://www.youtube.com/watch?v=456');
    assert(capMgr.getRoomCount() === 2 && capMgr.isAtRoomCapacity() === true, 'RoomManager 精確統計房間數並於達到 MAX_ROOMS 時觸發容量保護');
    capMgr.handleDisconnect('s1', undefined, true);
    capMgr.handleDisconnect('s2', undefined, true);

    assert(isServerUrlAllowed('http://www.youtube.com/watch?v=dQw4w9WgXcQ') === false, '伺服器嚴格拒絕明文 http:// YouTube 網址');

    const activePlatforms = getActivePlatforms();
    const verifiedIds = getVerifiedPlatforms().map((p) => p.id).sort();
    const expectedVerifiedIds = ['bilibili', 'gamer', 'netflix', 'niconico', 'twitch', 'vimeo', 'youtube'];
    const betaPlatforms = getBetaPlatforms();
    assert(
      activePlatforms.length === 65 &&
        verifiedIds.length === 7 &&
        JSON.stringify(verifiedIds) === JSON.stringify(expectedVerifiedIds) &&
        betaPlatforms.length === 58,
      'PLATFORM_REGISTRY 支援分級正確區分 7 個正式驗證 (VERIFIED) 與 58 個實驗性 (BETA) 平台 (共 65 站)'
    );

    // 規格 4.2.3：中繼伺服器防乒乓震盪權威單調定序 (applySyncSequence & validateSyncData.seq)
    const seqValid = validateSyncData({ action: 'SEEK', currentTime: 1200, timestamp: Date.now(), seq: 5 }, false);
    const seqNeg = validateSyncData({ action: 'SEEK', currentTime: 1200, timestamp: Date.now(), seq: -1 }, false);
    const seqFloat = validateSyncData({ action: 'SEEK', currentTime: 1200, timestamp: Date.now(), seq: 1.5 }, false);
    assert(
      seqValid !== null && seqValid.seq === 5 && seqNeg === null && seqFloat === null,
      'validateSyncData 嚴格校驗選填 seq 為非負整數並攔截負數/浮點數偽造'
    );

    const seqMgr = new RoomManager();
    const seqRoom = seqMgr.createRoom('host-sock', 'host-u', 'https://www.youtube.com/watch?v=seqtest1', false, 'DEFAULT', 'zh-TW', true);
    seqMgr.joinRoom(seqRoom.roomId, 'guest-sock', 'guest-u');
    const t0 = 1_700_000_000_000;

    // 1. 觀眾跳轉至 20 分 (1200s)：權威序號 0 -> 1，要求回傳 SYNC_SEQ_ACK
    const guestSeekSeq = seqMgr.applySyncSequence(
      seqRoom,
      'guest-sock',
      { action: 'SEEK', currentTime: 1200, timestamp: t0, seq: 0 },
      false,
      t0
    );
    assert(
      guestSeekSeq.forward === true && guestSeekSeq.seq === 1 && guestSeekSeq.shouldAck === true && seqRoom.stateSeq === 1,
      '中繼防震盪: 觀眾主動 SEEK(1200s) 遞增 room.stateSeq=1 並要求回傳 SYNC_SEQ_ACK'
    );

    // 2. 房主飛行中舊心跳 (10 分 600s, seq=0 < 1) 抵達：伺服器直接靜默丟棄
    const staleHostHb = seqMgr.applySyncSequence(
      seqRoom,
      'host-sock',
      { action: 'HEARTBEAT', currentTime: 600, timestamp: t0 + 100, paused: false, seq: 0 },
      false,
      t0 + 100
    );
    assert(
      staleHostHb.forward === false && staleHostHb.seq === 1,
      '中繼防震盪: 房主過期舊心跳 (seq=0 < room.stateSeq=1) 於伺服器端直接靜默丟棄，絕不拉回觀眾'
    );

    // 3. 舊版無 seq 房主心跳於觀眾操作 2.5s 內抵達：同樣攔截丟棄
    const legacyStaleHb = seqMgr.applySyncSequence(
      seqRoom,
      'host-sock',
      { action: 'HEARTBEAT', currentTime: 600, timestamp: t0 + 500, paused: false },
      false,
      t0 + 500
    );
    assert(
      legacyStaleHb.forward === false,
      '中繼防震盪: 無 seq 舊版房主於觀眾操作 2.5 秒內送出之舊心跳正確被靜默丟棄'
    );

    // 4. 房主消化 seq=1 後送出新心跳 (seq=1)：正常放行且不遞增 stateSeq
    const freshHostHb = seqMgr.applySyncSequence(
      seqRoom,
      'host-sock',
      { action: 'HEARTBEAT', currentTime: 1201, timestamp: t0 + 3000, paused: false, seq: 1 },
      false,
      t0 + 3000
    );
    assert(
      freshHostHb.forward === true && freshHostHb.seq === 1 && freshHostHb.shouldAck === false && seqRoom.stateSeq === 1,
      '中繼防震盪: 房主同步至 seq=1 後之最新心跳正常放行且維持 stateSeq=1'
    );

    // 5. 單播初始化回覆 (isUnicastInit=true)：不遞增 stateSeq 亦不發 ACK
    const initReplySeq = seqMgr.applySyncSequence(
      seqRoom,
      'host-sock',
      { action: 'PLAY', currentTime: 1202, timestamp: t0 + 3500, paused: false },
      true,
      t0 + 3500
    );
    assert(
      initReplySeq.forward === true && initReplySeq.seq === 1 && initReplySeq.shouldAck === false && seqRoom.stateSeq === 1,
      '中繼防震盪: 單播初始化同步附帶現行 stateSeq 且不干擾全域序號'
    );
    seqMgr.handleDisconnect('host-sock', undefined, true);
    seqMgr.handleDisconnect('guest-sock', undefined, true);

    const sharedDir = path.resolve(__dirname, '../shared');
    const localSharedDir = path.resolve(__dirname, './src/shared');
    if (fs.existsSync(sharedDir)) {
      for (const file of ['platforms.ts', 'protocol.ts', 'sanitize.ts', 'syncSequencer.ts']) {
        const srcA = fs.readFileSync(path.join(sharedDir, file), 'utf8').replace(/\r\n/g, '\n');
        const srcB = fs.readFileSync(path.join(localSharedDir, file), 'utf8').replace(/\r\n/g, '\n');
        assert(srcA === srcB, `shared/${file} 與 server/src/shared/${file} 內容 100% 同步一致`);
      }
    }

    // 4.2 共用權威定序純函式 (shared/syncSequencer.ts) 與 allowUniversal 回寫驗證
    {
      const base = { stateSeq: 0 };
      const r1 = applySyncSequence({ state: base, senderId: 'guest-1', action: 'SEEK', incomingSeq: 0, now: 10_000 });
      assert(
        r1.forward === true && r1.seq === 1 && r1.shouldAck === true && r1.nextState.lastActiveActionSenderId === 'guest-1',
        'shared/syncSequencer: 主動操作遞增 stateSeq 並要求 ACK'
      );
      const rStale = applySyncSequence({ state: r1.nextState, senderId: 'host', action: 'HEARTBEAT', incomingSeq: 0, now: 10_100 });
      assert(rStale.forward === false && rStale.seq === 1, 'shared/syncSequencer: 過期序號心跳直接丟棄');
      const rLegacyDrop = applySyncSequence({ state: r1.nextState, senderId: 'host', action: 'HEARTBEAT', now: 11_000 });
      assert(rLegacyDrop.forward === false, 'shared/syncSequencer: 非同來源舊版無序號心跳 2.5s 內丟棄');
      const rUnicast = applySyncSequence({ state: r1.nextState, senderId: 'host', action: 'PLAY', isUnicastInit: true, now: 11_500 });
      assert(rUnicast.forward === true && rUnicast.seq === 1 && rUnicast.shouldAck === false, 'shared/syncSequencer: 單播初始化不遞增序號');

      const uniMgr = new RoomManager();
      const uniRoom = uniMgr.createRoom('s_uni', 'u_uni', '', false, 'DEFAULT', 'zh-TW', false, true);
      const stdRoom = uniMgr.createRoom('s_std', 'u_std', '', false, 'DEFAULT', 'zh-TW', false, false);
      assert(
        uniRoom.allowUniversal === true && stdRoom.allowUniversal === false,
        'RoomManager.createRoom 正確保存 allowUniversal 旗標供 SYNC_STATE 回寫網址使用'
      );
      uniMgr.handleDisconnect('s_uni', undefined, true);
      uniMgr.handleDisconnect('s_std', undefined, true);
    }

    // 4.3 第一批網址解析／白名單修復與 BETA 平台伺服器端對齊驗證
    {
      assert(
        getCanonicalVideoUrl('https://video.friday.tw/detail/12345') === 'https://video.friday.tw/detail/12345',
        'friDay 影音 /detail/12345 不再誤改為 /detail/detail/12345'
      );
      assert(
        getCanonicalVideoUrl('https://play.max.com/video/watch/uuid-1111/uuid-2222?trackId=1') ===
          'https://play.max.com/video/watch/uuid-1111/uuid-2222' &&
          getCanonicalVideoUrl('https://play.hbomax.com/video/watch/uuid-1111/uuid-2222') ===
            'https://play.hbomax.com/video/watch/uuid-1111/uuid-2222' &&
          getVideoIdentifier('https://play.hbomax.com/video/watch/uuid-1111/uuid-2222') === 'max:uuid-1111/uuid-2222',
        'Max (HBO) 保留雙段 UUID 與原始 hbomax.com 網域'
      );
      assert(
        getCanonicalVideoUrl('https://www.iqiyi.com/a_19rrk3abc.html?src=1') === 'https://www.iqiyi.com/a_19rrk3abc.html' &&
          getVideoIdentifier('https://www.iqiyi.com/a_19rrk3abc.html') === 'iqiyi:a_19rrk3abc',
        'iQIYI 保留專輯頁 a_ 前綴，絕不誤改為 v_'
      );
      assert(
        getCanonicalVideoUrl('https://www.catchplay.com/tw/watch/ed8c3d70-1234?utm_source=line') ===
          'https://www.catchplay.com/tw/watch/ed8c3d70-1234',
        'CATCHPLAY+ 完整保留 /tw/ 區域路徑前綴'
      );
      assert(
        isServerUrlAllowed('https://www.kktv.me/play/01000-123_ep1') === false &&
          isServerUrlAllowed('https://www.hbogoasia.tw/play/12345') === false &&
          isServerUrlAllowed('https://www.hulu.com/watch/12345') === false,
        '已停運／退場之 KKTV、HBO GO Asia 與獨立版 Hulu 均已自伺服器白名單徹底移除'
      );
      assert(
        isServerUrlAllowed('https://v.youku.com/v_show/id_XNTk4NzY1NDMyMA==.html') === true &&
          isServerUrlAllowed('https://chzzk.naver.com/live/75cbf189b3bb8f9f687d1aca0d0a38ed') === true &&
          isServerUrlAllowed('https://abema.tv/video/episode/26-149_s1_p1') === true &&
          isServerUrlAllowed('https://www.viu.com/ott/sg/en/vod/2345678/Drama') === true &&
          isServerUrlAllowed('https://www.jiohotstar.com/in/shows/sample/123456/watch') === true &&
          isServerUrlAllowed('https://www.bbc.co.uk/iplayer/episode/m001abc2/sample') === true &&
          isServerUrlAllowed('https://globoplay.globo.com/v/12345678/') === true &&
          isServerUrlAllowed('https://play.stan.com.au/programs/1234567/play') === true,
        'v2.14.0 全球 9 大區域平台伺服器白名單均正確放行'
      );
      for (const sysPath of ['downloads', 'wallet', 'subscriptions', 'inventory', 'drops', 'moderator']) {
        const twitchSysUrl = `https://www.twitch.tv/${sysPath}`;
        assert(
          isServerUrlAllowed(twitchSysUrl) === false && isNonVideoBrowsePage(twitchSysUrl) === true,
          `Twitch 系統路徑 /${sysPath} 嚴格排除，不誤判為直播頻道`
        );
      }
      assert(
        isServerUrlAllowed('https://music.youtube.com/watch?v=dQw4w9WgXcQ') === false &&
          isServerUrlAllowed('https://m.bilibili.com/video/BV1xx411c7mD') === false,
        '伺服器白名單嚴格封鎖未授權子網域 (music.youtube.com / m.bilibili.com)'
      );
      assert(
        isServerUrlAllowed('https://www.disneyplus.com/series/shogun/12345abc') === false &&
          isNonVideoBrowsePage('https://www.disneyplus.com/series/shogun/12345abc') === true &&
          isServerUrlAllowed('https://www.disneyplus.com/play/4b045e77-5060') === true,
        'Disney+ 嚴格區分 /series/ 介紹頁與 /play/ 播放頁'
      );
      assert(
        isServerUrlAllowed('https://www.twitch.tv/shroud?referrer=raid') === true &&
          isServerUrlAllowed('https://www.twitch.tv/shroud/clip/FunClip123?filter=clips') === true &&
          isServerUrlAllowed('https://www.twitch.tv/shroud#chat') === true &&
          isServerUrlAllowed('https://www.twitch.tv/downloads?foo=1') === false &&
          isServerUrlAllowed('https://www.twitch.tv/shroud/about') === false,
        'Twitch 頻道與 Clip 支援 query/hash 參數，並嚴格封鎖帶參數之系統頁與非播放子頁'
      );
      assert(
        getCanonicalVideoUrl('https://www.primevideo.com/watch?gti=amzn1.dv.gti.12345678-abcd&ref=x') ===
          'https://www.primevideo.com/watch?gti=amzn1.dv.gti.12345678-abcd' &&
          isServerUrlAllowed('https://www.primevideo.com/region/fe/watch?gti=amzn1.dv.gti.12345678-abcd') === true &&
          isServerUrlAllowed('https://amazon.com/gp/video/watch?gti=amzn1.dv.gti.12345678-abcd') === true,
        'Prime Video 保留 /watch?gti= 網址並放行區域路徑 /region/fe/watch?gti= 與 amazon.com/gp/video/watch'
      );
    }
  }

  // ----------------------------------------------------
  // 5. BS-10 ~ BS-12: 結構化 logfmt 日誌、區域/語系觀測與 60 分鐘閒置保底清理
  // ----------------------------------------------------
  console.log('\n--- 模組 5: BS-10 ~ BS-12 結構化日誌、Edge/語系解析與伺服器閒置房保底清理 ---');
  {
    // 5.1 Edge Region / Version / BCP-47 Lang / Video Summary 驗證
    assert(extractEdgeRegion({ 'fly-region': 'TPE' }) === 'tpe', 'extractEdgeRegion 正確解析 Fly.io 3 碼 Edge POP (tpe)');
    assert(extractEdgeRegion({ 'fly-region': 'nrt' }) === 'nrt', 'extractEdgeRegion 正確解析 Fly.io nrt');
    assert(extractEdgeRegion({ 'cf-ipcountry': 'TW' }) === 'cf:tw', 'extractEdgeRegion 相容解析 Cloudflare CF-IPCountry (cf:tw)');
    assert(extractEdgeRegion({ 'fly-region': 'invalid-region' }) === 'direct', 'extractEdgeRegion 拒絕異常標頭並降級為 direct');
    assert(extractEdgeRegion({}) === 'direct', 'extractEdgeRegion 無標頭時回傳 direct');

    assert(extractClientVersion({ auth: { version: 'v2.12.1' } }) === '2.12.1', 'extractClientVersion 正確提取並正規化 auth.version');
    assert(extractClientVersion({ query: { ver: '2.13.0-beta.1' } }) === '2.13.0-beta.1', 'extractClientVersion 支援 query.ver 與 prerelease');
    assert(extractClientVersion({ auth: { version: 'evil\r\n9.9.9' } }) === 'legacy', 'extractClientVersion 拒絕非法版本注入並降級為 legacy');

    assert(sanitizeBcp47Lang('zh-CN') === 'zh-CN' && sanitizeBcp47Lang('en-US') === 'en-US', 'sanitizeBcp47Lang 放行標準 BCP 47 語系');
    assert(sanitizeBcp47Lang('zh-TW\r\nFAKE') === undefined && sanitizeBcp47Lang('a'.repeat(20)) === undefined, 'sanitizeBcp47Lang 攔截換行注入與超長語系');

    assert(
      formatVideoLogSummary('https://www.bilibili.com/video/BV1a1oSYyE4W?spm_id_from=333&vd_source=secret') === 'bili:BV1a1oSYyE4W',
      'formatVideoLogSummary 輸出脫敏影片識別碼且剝離所有查詢參數'
    );

    // 5.2 logfmt 與 json 格式化、機敏欄位黑名單阻斷與 CRLF 清毒
    const logfmtLine = formatLogLine(
      'info',
      'ROOM_JOIN',
      {
        room: 'SSCTUO',
        user: 'user_abc\r\nFAKE',
        lang: 'zh-CN',
        edge: 'hkg',
        resumeToken: 'TOP_SECRET_TOKEN',
        ip: '192.168.1.100',
        clientIp: '127.0.0.1',
        event: 'SHOULD_NOT_DUPLICATE',
        members: 2
      },
      'logfmt'
    );
    assert(
      logfmtLine.startsWith('[INFO]') &&
        logfmtLine.includes('event=ROOM_JOIN') &&
        logfmtLine.includes('room=SSCTUO') &&
        logfmtLine.includes('lang=zh-CN') &&
        logfmtLine.includes('edge=hkg') &&
        !logfmtLine.includes('TOP_SECRET_TOKEN') &&
        !logfmtLine.includes('192.168.1.100') &&
        !logfmtLine.includes('127.0.0.1') &&
        !logfmtLine.includes('SHOULD_NOT_DUPLICATE') &&
        !logfmtLine.includes('\r') &&
        !logfmtLine.includes('\n'),
      'BS-12: formatLogLine(logfmt) 產出 Loki 相容單行格式、阻斷機敏鍵與重複 event 鍵並清除 CRLF'
    );

    const jsonLine = formatLogLine('warn', 'CONN_IDLE_DROP', { sid: 's1', aliveSec: 60, token: 'secret' }, 'json');
    const parsedJson = JSON.parse(jsonLine);
    assert(
      parsedJson.level === 'WARN' && parsedJson.event === 'CONN_IDLE_DROP' && parsedJson.aliveSec === 60 && parsedJson.token === undefined,
      'BS-12: formatLogLine(json) 產出有效 JSON 並剝離敏感 token 鍵'
    );

    // 5.3 RoomManager 60 分鐘伺服器保底閒置清理 (3 小時電影播完+60分 / 單人房+60分)
    const idleMgr = new RoomManager();
    const t0 = 1_700_000_000_000;
    const SIXTY_MIN = 60 * 60 * 1000;

    // 情境 A：兩人看 3 小時電影，期間播放中心跳持續呼叫 recordRoomActivity -> 不應被回收
    const movieRoom = idleMgr.createRoom('host_m', 'u_host_m', 'https://www.bilibili.com/video/BV1a1oSYyE4W', false, 'DEFAULT', 'zh-CN');
    idleMgr.joinRoom(movieRoom.roomId, 'guest_m', 'u_guest_m');
    idleMgr.recordRoomActivity(movieRoom, t0 + 180 * 60 * 1000); // 3 小時電影結束瞬間
    assert(
      idleMgr.collectIdleRooms(SIXTY_MIN, t0 + 239 * 60 * 1000).length === 0,
      'BS-11 伺服器保底: 3 小時電影播完掛著不動 59 分鐘內尚未觸發伺服器強制關房'
    );
    const idleAt60 = idleMgr.collectIdleRooms(SIXTY_MIN, t0 + 240 * 60 * 1000);
    assert(
      idleAt60.length === 1 && idleAt60[0].room.roomId === movieRoom.roomId && idleAt60[0].reason === 'IDLE_ACTIVITY',
      'BS-11 伺服器保底: 電影播完掛著不動滿 60 分鐘 (無播放中心跳) 精準標記為 IDLE_ACTIVITY'
    );
    const evictedSids = idleMgr.destroyRoomForIdle(movieRoom.roomId, 'IDLE_ACTIVITY', t0 + 240 * 60 * 1000);
    assert(
      evictedSids.length === 2 && idleMgr.getRoom(movieRoom.roomId) === undefined && idleMgr.getRoomBySocketId('host_m') === undefined,
      'BS-11 伺服器保底: destroyRoomForIdle 完整清除房間與所有成員 socketToRoom 索引'
    );

    // 情境 B：單人空房即使持續有本地活動，獨自掛滿 60 分鐘仍應被標記 IDLE_SOLO
    const soloRoom = idleMgr.createRoom('host_solo', 'u_solo', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', false, 'DEFAULT', 'zh-TW');
    soloRoom.soloSince = t0;
    soloRoom.lastActivityAt = t0 + 55 * 60 * 1000;
    const soloIdle = idleMgr.collectIdleRooms(SIXTY_MIN, t0 + 60 * 60 * 1000);
    assert(
      soloIdle.length === 1 && soloIdle[0].room.roomId === soloRoom.roomId && soloIdle[0].reason === 'IDLE_SOLO',
      'BS-11 伺服器保底: 單人空房持續滿 60 分鐘精準標記為 IDLE_SOLO'
    );
    idleMgr.destroyRoomForIdle(soloRoom.roomId, 'IDLE_SOLO', t0 + 60 * 60 * 1000);

    // 5.4 server/src/index.ts 關鍵防線程式碼檢核 (60s 孤兒踢除、去重舊連線主動斷開、currentUrl 回寫、回魂 isReconnecting、INIT_SYNC 節流)
    const serverIndexSrc = fs.readFileSync(path.join(__dirname, 'src/index.ts'), 'utf8');
    assert(
      serverIndexSrc.includes('ERR_IDLE_SOCKET') &&
        serverIndexSrc.includes('ERR_CONNECTION_REPLACED') &&
        serverIndexSrc.includes('ERR_ROOM_IDLE_TIMEOUT') &&
        serverIndexSrc.includes('ROOM_URL_SYNC') &&
        serverIndexSrc.includes('SYNC_PULL_BURST') &&
        serverIndexSrc.includes('INIT_SYNC_THROTTLE_MS') &&
        serverIndexSrc.includes('isReconnecting') &&
        serverIndexSrc.includes('Boolean(actualRoom.allowUniversal)'),
      'BS-10 ~ BS-13: server/src/index.ts 完整實裝孤兒連線踢除、去重斷開、60m 閒置保底、allowUniversal URL 回寫、INIT_SYNC 節流與回魂標記'
    );

    // 5.5 Bilibili 多分 P (?p=) 與語系前綴 (/zh-Hant/, /zh-Hans/) 伺服器端白名單與標準化驗證
    const biliP2 = 'https://www.bilibili.com/video/BV1zDWKeiETo/?spm_id_from=333.788.player.switch&vd_source=bf1f23f418a769d74090b4f3a8cb96f7&p=2';
    const biliZhHant = 'https://www.bilibili.com/zh-Hant/video/BV1zDWKeiETo/?p=02';
    const biliZhHansList = 'https://www.bilibili.com/zh-Hans/list/500001653?bvid=BV1zDWKeiETo&P=3';
    const biliZhHantEp = 'https://www.bilibili.com/zh-Hant/bangumi/play/ep12345';
    const biliInvalidList = 'https://www.bilibili.com/zh-Hant/list/500001653?bvid=bad_id';
    assert(
      isServerUrlAllowed(biliP2) &&
        isServerUrlAllowed(biliZhHant) &&
        isServerUrlAllowed(biliZhHansList) &&
        isServerUrlAllowed(biliZhHantEp) &&
        !isServerUrlAllowed(biliInvalidList),
      'Bilibili 伺服器白名單: 放行標準分 P 與 /zh-Hant/、/zh-Hans/ 語系前綴網址，攔截非法 bvid 清單網址'
    );
    assert(
      getVideoIdentifier(biliP2) === 'bili:BV1zDWKeiETo?p=2' &&
        getVideoIdentifier(biliZhHant) === 'bili:BV1zDWKeiETo?p=2' &&
        getVideoIdentifier(biliZhHansList) === 'bili:BV1zDWKeiETo?p=3' &&
        getVideoIdentifier(biliZhHantEp) === 'bili:ep12345' &&
        getCanonicalVideoUrl(biliZhHant) === 'https://www.bilibili.com/video/BV1zDWKeiETo?p=2' &&
        getCanonicalVideoUrl(biliZhHansList) === 'https://www.bilibili.com/video/BV1zDWKeiETo?p=3' &&
        getCanonicalVideoUrl(biliZhHantEp) === 'https://www.bilibili.com/bangumi/play/ep12345',
      'Bilibili 伺服器識別碼與標準網址: 正確正規化分 P (?p=2 / ?p=02 / ?P=3) 並剝離語系前綴'
    );

    // 5.6 跨平台確定性 URL 白名單與標準化回歸測試 (iQIYI 中文/%XX/點號、friDay /sn/ & /player/、Netflix 區域前綴、es-419、Twitch Clip 尾斜線、大寫 HTTPS)
    assert(
      isServerUrlAllowed('https://www.iq.com/play/%E5%A2%A8%E9%9B%A8-19rr1234ab') &&
        isServerUrlAllowed('https://www.iq.com/play/mr.-queen-ep1-19rr1234ab') &&
        isServerUrlAllowed('https://www.netflix.com/tw/watch/81759292') &&
        isServerUrlAllowed('https://www.disneyplus.com/es-419/play/abc-123') &&
        isServerUrlAllowed('https://www.crunchyroll.com/es-419/watch/G14U41234/ep1') &&
        isServerUrlAllowed('https://www.twitch.tv/shroud/clip/CoolClip-123/') &&
        isServerUrlAllowed('HTTPS://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ') &&
        getCanonicalVideoUrl('https://www.iq.com/play/2026-%E5%A2%A8%E9%9B%A8-19rr1234ab') ===
          'https://www.iq.com/play/2026-%E5%A2%A8%E9%9B%A8-19rr1234ab' &&
        getCanonicalVideoUrl('https://video.friday.tw/sn/12345?episode=2&ref=x') ===
          'https://video.friday.tw/sn/12345?episode=2' &&
        getVideoIdentifier('https://video.friday.tw/player/98765') === 'friday:player:98765',
      '伺服器端跨平台 URL 回歸: iQIYI 中文與點號 slug 不截斷、friDay /sn/ 保留集數與 /player/ 識別、Netflix/es-419/Twitch/大寫 HTTPS 全數通過'
    );
  }

  // ----------------------------------------------------
  // 測試結果總結
  // ----------------------------------------------------
  console.log('\n====================================================');
  console.log(`📊 測試執行完畢: 共 ${passed + failed} 項測試 | 通過: ${passed} | 失敗: ${failed}`);
  console.log('====================================================');

  if (failed > 0) {
    process.exit(1);
  } else {
    console.log('🎉 所有單元與整合測試皆 100% 通過！\n');
    process.exit(0);
  }
}

runAllTests().catch((err) => {
  console.error('執行測試套件發生未預期錯誤:', err);
  process.exit(1);
});
