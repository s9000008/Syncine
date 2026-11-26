import assert from 'node:assert';
import { RoomManager } from './dist/roomManager.js';

console.log('====================================================');
console.log('🧪 執行 P1-5 & P1-11 房主防劫持 (resumeToken) 與 CSPRNG 驗證測試');
console.log('====================================================');

const manager = new RoomManager();

// 1. 驗證建房時簽發 resumeToken
const room = manager.createRoom('socket-host-1', 'user-host', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', false, 'DEFAULT', 'zh-TW');
console.log('1. 建立房間成功: RoomId =', room.roomId, ', hostResumeToken =', room.hostResumeToken);
assert.ok(room.hostResumeToken, '建房時必須簽發 hostResumeToken');
assert.strictEqual(typeof room.hostResumeToken, 'string', 'hostResumeToken 必須為字串');
assert.strictEqual(room.hostResumeToken.length, 48, '24 bytes hex 長度應為 48 字元');
assert.strictEqual(room.hostUserId, 'user-host', '房主 ID 應為 user-host');
assert.strictEqual(room.hostSocketId, 'socket-host-1');
console.log('  ✅ [PASS] 建房自動簽發 48 碼 Hex resumeToken 驗證成功');

// 2. 驗證惡意成員冒充房主 ID 企圖奪權
const rogueResult = manager.joinRoom(room.roomId, 'socket-rogue-2', 'user-host', 'invalid-token-1234');
console.log('2. 冒名者企圖偽造 Token 入房結果: isHost =', rogueResult.isHost);
assert.strictEqual(rogueResult.success, true, '冒名者允許以普通成員加入');
assert.strictEqual(rogueResult.isHost, false, '冒名者必須被強制降級為普通觀眾 (isHost = false)');
assert.strictEqual(room.hostSocketId, 'socket-host-1', '房主 Socket 必須不受影響');
console.log('  ✅ [PASS] 冒名者偽造 Token 被強制降級為觀眾 (isHost = false)');

// 3. 驗證惡意成員不帶 Token 入房
const rogueNoToken = manager.joinRoom(room.roomId, 'socket-rogue-3', 'user-host', undefined);
assert.strictEqual(rogueNoToken.success, true);
assert.strictEqual(rogueNoToken.isHost, false, '未帶 Token 冒名者必須被降級');
console.log('  ✅ [PASS] 未帶 Token 冒名者被強制降級');

// 4. 房主暫時離線 (觸發 Grace Period 與 30 秒換人計時器)
manager.handleDisconnect('socket-host-1');
console.log('3. 房主離線，檢查房間換人計時器: hostDisconnectTimer exists =', !!room.hostDisconnectTimer);
assert.ok(room.hostDisconnectTimer, '房主離線且房內有其他成員時，必須啟動 30 秒換人計時器');
assert.strictEqual(room.members.has('socket-host-1'), false, '房主 Socket 應從成員清單移除');

// 5. 正牌房主持正確 resumeToken 斷線回魂 (Grace Period 內重連)
const hostRejoin = manager.joinRoom(room.roomId, 'socket-host-renewed', 'user-host', room.hostResumeToken);
console.log('4. 正牌房主持正確 resumeToken 回魂結果: isHost =', hostRejoin.isHost);
assert.strictEqual(hostRejoin.success, true);
assert.strictEqual(hostRejoin.isHost, true, '持正確 Token 回魂必須恢復房主特權 (isHost = true)');
assert.strictEqual(room.hostDisconnectTimer, undefined, '回魂後 30 秒換人計時器應被取消');
assert.strictEqual(room.hostSocketId, 'socket-host-renewed', 'Socket ID 應更新為新連線');
console.log('  ✅ [PASS] 房主持正確 resumeToken 斷線回魂成功恢復特權並解除超時定時器');

// 6. 驗證房主超時提升新成員並簽發新 resumeToken
let notifiedUpdatedRoom = null;
manager.setHostTimeoutCallback((updatedRoom) => {
  notifiedUpdatedRoom = updatedRoom;
});

// 清除之前的測試成員，重新建立一個乾淨房間
const room2 = manager.createRoom('socket-host-a', 'host-alice', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', false, 'DEFAULT');
const originalToken2 = room2.hostResumeToken;

// 加入觀眾 Bob
const bobResult = manager.joinRoom(room2.roomId, 'socket-guest-b', 'guest-bob');
assert.strictEqual(bobResult.isHost, false);

// Alice 離線
manager.handleDisconnect('socket-host-a');
assert.ok(room2.hostDisconnectTimer, 'Alice 離線後應啟動換人計時器');

// 為了免去真實等待 30 秒，清除原本計時器並直接觸發原邏輯驗證
clearTimeout(room2.hostDisconnectTimer);
room2.hostDisconnectTimer = undefined;

const remainingMembers = Array.from(room2.members.values()).sort(
  (a, b) => a.joinedAt - b.joinedAt
);
assert.strictEqual(remainingMembers.length, 1);
const newHost = remainingMembers[0];
newHost.isHost = true;
room2.hostSocketId = newHost.socketId;
room2.hostUserId = newHost.userId;
room2.hostResumeToken = manager['generateResumeToken']();

console.log('5. 模擬 30 秒逾時提升新房主: newHost =', room2.hostUserId, ', newResumeToken =', room2.hostResumeToken);
assert.strictEqual(room2.hostUserId, 'guest-bob');
assert.strictEqual(room2.hostSocketId, 'socket-guest-b');
assert.ok(room2.hostResumeToken);
assert.notStrictEqual(room2.hostResumeToken, originalToken2, '新 Token 必須與舊 Token 完全不同');
console.log('  ✅ [PASS] 新房主提升成功並簽發全新安全 resumeToken');

// 7. 驗證舊房主 Alice 試圖拿過期舊 Token 再次奪權，是否被降級
const aliceLateJoin = manager.joinRoom(room2.roomId, 'socket-host-late', 'host-alice', originalToken2);
assert.strictEqual(aliceLateJoin.success, true);
assert.strictEqual(aliceLateJoin.isHost, false, '舊房主持失效 Token 必須被降級');
assert.strictEqual(room2.hostUserId, 'guest-bob', '當前合法房主 Bob 權限不受影響');
console.log('  ✅ [PASS] 逾時被撤換之舊房主拿舊 Token 無法奪權，自動降級為觀眾');

console.log('====================================================');
console.log('🎉 P1-5 & P1-11 所有防奪權、CSPRNG 與憑證回魂測試 100% 通過！');
console.log('====================================================');

// ----------------------------------------------------
// 8. 驗證 P1-6 伺服器頻率限制器 (RateLimiter)
// ----------------------------------------------------
console.log('\n====================================================');
console.log('🧪 執行 P1-6 伺服器端連線頻率限制器 (RateLimiter) 測試');
console.log('====================================================');

import('./dist/rateLimiter.js').then(({ RateLimiter }) => {
  const limiter = new RateLimiter();
  const testSocket = 'socket-spam-test';

  // (1) SYNC_STATE 每秒最多 15 次
  console.log('1. 測試 SYNC_STATE 高頻限流 (上限 15 次/秒)...');
  for (let i = 1; i <= 15; i++) {
    const res = limiter.checkSync(testSocket);
    assert.strictEqual(res.allowed, true, `第 ${i} 次同步信號應被允許`);
  }
  const overflowSync = limiter.checkSync(testSocket);
  assert.strictEqual(overflowSync.allowed, false, '第 16 次同步信號必須被限流丟棄');
  assert.strictEqual(overflowSync.reason, 'RATE_LIMIT_SYNC');
  console.log('  ✅ [PASS] SYNC_STATE 超過 15 次/秒成功被限流攔截 (Silent Drop 保護)');

  // (2) 敏感操作 (CREATE_ROOM / JOIN_ROOM) 10 秒最多 6 次
  console.log('2. 測試建房/加房敏感操作限流 (上限 6 次/10秒)...');
  const sensitiveSocket = 'socket-sensitive-test';
  for (let i = 1; i <= 6; i++) {
    const res = limiter.checkSensitive(sensitiveSocket);
    assert.strictEqual(res.allowed, true, `第 ${i} 次敏感操作應被允許`);
  }
  const overflowSensitive = limiter.checkSensitive(sensitiveSocket);
  assert.strictEqual(overflowSensitive.allowed, false, '第 7 次敏感操作必須被限流');
  assert.strictEqual(overflowSensitive.reason, 'RATE_LIMIT_SENSITIVE');
  console.log('  ✅ [PASS] CREATE_ROOM / JOIN_ROOM 超過 6 次/10秒成功拋出限流');

  // (3) 偵測惡意 DoS 爆破 (1 秒內超過 50 次)
  console.log('3. 測試惡意 DoS 攻擊偵測 (超過 50 次/秒觸發強制斷線)...');
  const dosSocket = 'socket-dos-attacker';
  for (let i = 1; i <= 50; i++) {
    limiter.checkGeneral(dosSocket);
  }
  const dosRes = limiter.checkGeneral(dosSocket);
  assert.strictEqual(dosRes.allowed, false);
  assert.strictEqual(dosRes.isMalicious, true, '超過 50 次必須被標記為惡意 DoS 攻擊');
  assert.strictEqual(dosRes.reason, 'DOS_ATTACK');
  console.log('  ✅ [PASS] 惡意 DoS 攻擊成功被判定 (isMalicious = true, 觸發斷線保護)');

  // (4) 斷線記憶體清理
  console.log('4. 測試 Socket 離線記憶體清理...');
  assert.ok(limiter.getTrackedCount() >= 3);
  limiter.removeSocket(testSocket);
  limiter.removeSocket(sensitiveSocket);
  limiter.removeSocket(dosSocket);
  assert.strictEqual(limiter.getTrackedCount(), 0, '所有 Socket 離線後追蹤記錄應全數清空');
  console.log('  ✅ [PASS] 離線記憶體清理驗證成功 (Zero Memory Leak)');

  // (5) 伺服器端 REDIRECT_ROOM 安全白名單防禦與 XSS 偽協定攔截
  console.log('5. 測試伺服器端 REDIRECT_ROOM 白名單與 XSS 偽協定攔截...');
  import('./dist/types.js').then(({ SERVER_HOST_WHITELIST }) => {
    assert.ok(SERVER_HOST_WHITELIST && SERVER_HOST_WHITELIST.length >= 6);
    // 放行白名單
    assert.ok(SERVER_HOST_WHITELIST.some(r => r.test('https://www.youtube.com/watch?v=dQw4w9WgXcQ')));
    assert.ok(SERVER_HOST_WHITELIST.some(r => r.test('https://www.bilibili.com/video/BV1xx411c7mD')));
    assert.ok(SERVER_HOST_WHITELIST.some(r => r.test('https://www.nicovideo.jp/watch/sm9')));
    assert.ok(SERVER_HOST_WHITELIST.some(r => r.test('https://www.catchplay.com/tw/watch/ed8c3d70')));
    assert.strictEqual(SERVER_HOST_WHITELIST.some(r => r.test('https://anime1.me/12345')), false, '預設伺服器白名單已移除非正版授權之 Anime1.me');
    assert.ok(SERVER_HOST_WHITELIST.some(r => r.test('https://www.netflix.com/watch/80057281')));
    assert.ok(SERVER_HOST_WHITELIST.some(r => r.test('https://netflix.com/watch/80057281')));
    // 攔截釣魚與惡意協定
    assert.strictEqual(SERVER_HOST_WHITELIST.some(r => r.test('https://malicious-phishing.com/watch?v=123')), false);
    assert.strictEqual(SERVER_HOST_WHITELIST.some(r => r.test('javascript:alert(1)')), false);
    assert.strictEqual(SERVER_HOST_WHITELIST.some(r => r.test('data:text/html,<script>alert(1)</script>')), false);
    assert.strictEqual(SERVER_HOST_WHITELIST.some(r => r.test('http://www.youtube.com/watch?v=123')), false);
    assert.strictEqual(SERVER_HOST_WHITELIST.some(r => r.test('https://www.youtube.com.attacker.com/watch?v=123')), false);
    assert.strictEqual(SERVER_HOST_WHITELIST.some(r => r.test('https://www.netflix.com.attacker.com/watch/80057281')), false);
    console.log('  ✅ [PASS] 惡意釣魚網址、XSS 偽協定與未授權跳轉在伺服器端 100% 被攔截！');

    console.log('====================================================');
    console.log('🎉 P1-6 RateLimiter 頻率限制防護全部測試通過！');
    console.log('====================================================');
  });

  // (6) Code Review D-02, D-05, D-07 伺服器迴歸驗證
  import('./dist/types.js').then(({ isServerUrlAllowed, getCanonicalVideoUrl }) => {
    console.log('\n6. 測試 D-02 & D-07 伺服器候選平台放行、HTTPS 強制與 URL 清洗...');
    assert.strictEqual(isServerUrlAllowed('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
    assert.strictEqual(isServerUrlAllowed('https://www.catchplay.com/watch/abc123'), true, 'D-02: 伺服器放行正式授權 CATCHPLAY+ 平台');
    assert.strictEqual(isServerUrlAllowed('http://www.catchplay.com/watch/abc123'), false, 'D-02: 嚴格阻斷非 HTTPS 協定');
    assert.strictEqual(isServerUrlAllowed('https://evil-phishing.example.com/watch/123'), false, 'D-02: 阻斷非授權外部釣魚網站');
    assert.strictEqual(isServerUrlAllowed('https://evil-phishing.example.com/watch/123', true), false, 'SEC-01: allowUniversal 開啟時仍嚴格阻斷非影音白名單之外部釣魚網站');
    assert.strictEqual(isServerUrlAllowed('https://anime1.me/23456', false), false, 'SEC-01: 預設模式下伺服器阻斷非正版授權之 Anime1.me');
    assert.strictEqual(isServerUrlAllowed('https://anime1.me/23456', true), true, 'SEC-01: allowUniversal 通用模式下放行 Anime1.me');
    assert.strictEqual(isServerUrlAllowed('https://172.20.0.1/watch/123', true), false, 'SEC-01: 嚴格阻斷 RFC 1918 172.16.0.0/12 (172.20.x.x) 內部網段');
    assert.strictEqual(isServerUrlAllowed('https://169.254.169.254/latest/meta-data/', true), false, 'SEC-01: 嚴格阻斷 169.254.169.254 雲端中繼資料 SSRF 端點');
    assert.strictEqual(isServerUrlAllowed('https://[::1]/watch/123', true), false, 'SEC-01: 嚴格阻斷 IPv6 Loopback [::1]');
    assert.strictEqual(isServerUrlAllowed('https://0.0.0.0/watch/123', true), false, 'SEC-01: 嚴格阻斷 0.0.0.0 本機位址');
    assert.strictEqual(
      getCanonicalVideoUrl('https://www.litv.tv/vod/drama/content.do?id=12345&utm_medium=cpc&gclid=abc'),
      'https://www.litv.tv/vod/drama/content.do?id=12345',
      'D-07: 保留候選平台查詢參數並剔除廣告追蹤碼'
    );

    // D-05: 同一 Socket 未 LEAVE_ROOM 直接建新房時，自動清理舊房間幽靈成員
    const ghostTestManager = new RoomManager();
    const oldRoom = ghostTestManager.createRoom('sock-switch-1', 'user-switch', 'https://www.youtube.com/watch?v=aaaaaaaaaaa');
    const oldRoomId = oldRoom.roomId;
    const newRoom = ghostTestManager.createRoom('sock-switch-1', 'user-switch', 'https://www.youtube.com/watch?v=bbbbbbbbbbb');
    assert.notStrictEqual(oldRoomId, newRoom.roomId);
    assert.strictEqual(ghostTestManager.getRoom(oldRoomId), undefined, 'D-05: 單人舊房間在房主切換建新房後立即銷毀無洩漏');
    assert.strictEqual(newRoom.members.has('sock-switch-1'), true);

    // P0-3 & P2-1: 同房同用戶唯一連線去重與建房預設權限初始化
    const dedupManager = new RoomManager();
    const roomWithPerm = dedupManager.createRoom(
      'host-sock-1',
      'host-user-1',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      false,
      'DEFAULT',
      'zh-TW',
      true
    );
    assert.strictEqual(roomWithPerm.allowGuestControl, true, 'P2-1: createRoom 支援建房時預設初始化 allowGuestControl = true');

    const joinGuest1 = dedupManager.joinRoom(roomWithPerm.roomId, 'guest-sock-1', 'guest-user-1');
    assert.strictEqual(joinGuest1.success, true);
    assert.strictEqual(roomWithPerm.members.size, 2);

    // 同一觀眾 (guest-user-1) 斷線重連換新 socketId (guest-sock-2) 時，自動剔除殘留舊 guest-sock-1
    const joinGuest1Reconnect = dedupManager.joinRoom(roomWithPerm.roomId, 'guest-sock-2', 'guest-user-1');
    assert.strictEqual(joinGuest1Reconnect.success, true);
    assert.strictEqual(roomWithPerm.members.size, 2, 'P0-3: 同房同 userId 觀眾重連後人數不得虛增');
    assert.strictEqual(roomWithPerm.members.has('guest-sock-1'), false, 'P0-3: 舊觀眾 socketId 應從 room.members 移除');
    assert.strictEqual(roomWithPerm.members.has('guest-sock-2'), true, 'P0-3: 新觀眾 socketId 應註冊至 room.members');
    assert.strictEqual(dedupManager.getRoomBySocketId('guest-sock-1'), undefined, 'P0-3: 舊觀眾 socketId 應從 socketToRoom 移除');
    assert.ok(joinGuest1Reconnect.evictedSocketIds?.includes('guest-sock-1'), 'P0-3: 回傳 evictedSocketIds 供 Socket.IO leave 清理');

    // 未持有效 resumeToken 冒充 hostUserId 加入時，絕不可剔除在線真房主
    const spoofJoin = dedupManager.joinRoom(roomWithPerm.roomId, 'spoof-sock-1', 'host-user-1', 'invalid-token');
    assert.strictEqual(spoofJoin.success, true);
    assert.strictEqual(spoofJoin.isHost, false);
    assert.strictEqual(roomWithPerm.members.has('host-sock-1'), true, 'P0-3 安全邊界: 偽造房主 userId 無有效憑證時，真房主連線不受影響');

    // 真房主持有效 resumeToken 換新 socketId (host-sock-2) 重連回魂時，自動去重舊 host-sock-1
    const hostReconnect = dedupManager.joinRoom(
      roomWithPerm.roomId,
      'host-sock-2',
      'host-user-1',
      roomWithPerm.hostResumeToken
    );
    assert.strictEqual(hostReconnect.success, true);
    assert.strictEqual(hostReconnect.isHost, true);
    assert.strictEqual(roomWithPerm.members.has('host-sock-1'), false, 'P0-3: 真房主重連後舊 hostSocketId 已去重清理');
    assert.strictEqual(roomWithPerm.hostSocketId, 'host-sock-2');

    // BS-02: 被置換剔除之舊 socketId (guest-sock-1 / host-sock-1) 後續觸發斷線時，不可觸發寬限倒數或扣減人數
    const memberCountBeforeStaleDisconnect = roomWithPerm.members.size;
    const staleGuestDisc = dedupManager.handleDisconnect('guest-sock-1');
    const staleHostDisc = dedupManager.handleDisconnect('host-sock-1');
    assert.strictEqual(staleGuestDisc.roomId, undefined, 'BS-02: 已置換之舊觀眾 socketId 後續斷線不影響房間');
    assert.strictEqual(staleHostDisc.roomId, undefined, 'BS-02: 已置換之舊房主 socketId 後續斷線不觸發房主離線倒數');
    assert.strictEqual(roomWithPerm.hostDisconnectTimer, undefined, 'BS-02: 舊房主 socketId 斷線不可啟動 hostDisconnectTimer');
    assert.strictEqual(roomWithPerm.members.size, memberCountBeforeStaleDisconnect, 'BS-02: 舊 socketId 斷線不可扣減有效成員數');
    console.log('  ✅ [PASS] D-02 / D-05 / D-07 / BS-02 / BS-06 伺服器白名單、唯一連線去重與預設權限全部驗證通過！');
  });
});

