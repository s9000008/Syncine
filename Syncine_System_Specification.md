# Syncine (同映) - 跨平台網頁影片同步播放系統完整開發規格書 (v3.0.0)

> **環境與用途說明**：本文件專為 **Google Antigravity** 及 AI 開發助理設計。內含三模彈性連線架構（預設官方中繼 / 自架 IP 模式 / WebRTC P2P 直連）、核心同步演算法、MV3 Offscreen 載體、保活防禦、邊界條件、WebSocket 通訊協定（Type Definitions）以及未來預期功能規劃。請嚴格依據此規格書進行前後端程式碼生成與維護。

---

## 1. 專案概述與核心範疇

### 1.1 系統目標
本專案旨在開發一款瀏覽器擴充套件（Chrome Extension V3），配合彈性連線機制（預設中繼、自架伺服器、WebRTC P2P 直連），實現跨地理位置、跨網頁、低延遲的網頁影片「即時同步播放」服務。

### 1.2 支援目標網站（當前版本正式支援 18 大正版影音串流平台）
1. **YouTube**：標準網頁版影片播放頁（處理 SPA 網頁架構、廣告過濾，並以 MV3 `world: "MAIN"` 橋接調用原生 `#movie_player` API 進行安全 Seek/Play/Pause/Rate 控制，搭配 `video.seeking` 互斥防線杜絕進度條拖曳偽暫停與 DASH/MSE 分片卡頓）。
2. **Bilibili (嗶哩嗶哩)**：標準網頁版影片與番劇播放頁（處理動態載入 DOM、分 P 與番劇 ep/ss）。
3. **Niconico (ニコニコ動画)**：`nicovideo.jp/watch/*` 播放頁（處理多重 `<video>` 篩選、廣告容器隔離與 SPA 導航）。
4. **CATCHPLAY+**：`catchplay.com/watch/*`、`catchplay.com/*/watch/*` 等正版隨選串流播放頁（處理 SPA 選集導航與連播偵測）。
5. **Netflix**：`netflix.com/watch/*` 播放頁（處理 SPA 路由導航、專屬播放容器 `.watch-video video` 選擇器、影片唯一識別碼 `netflix:<numericId>` 提取，並以 MV3 `world: "MAIN"` 橋接調用 Cadmium VideoPlayer API 進行安全 Seek/Play/Pause，防範直接修改 `currentTime` 觸發 DRM/播放器崩潰）。
6. **Vimeo**：標準影片與 Showcase 展示集、頻道播放頁（處理 `.vp-video-wrapper video`、播放清單與 Next video）。
7. **巴哈姆特動畫瘋**：`ani.gamer.com.tw/animeVideo.php?sn=*`（處理 Video.js 播放器與選集季別切換）。
8. **Twitch**：VOD 隨選影片、Clips 剪輯與直播頻道頁。
9. **Disney+**：`disneyplus.com/video/*`、`/play/*`（`/series/*` 歸類為劇集介紹瀏覽頁而非播放頁，點擊 `episode-card` 進入 `/play/*` 後自動鎖定同步；處理 Shadow DOM 穿透、BTM 播放器與 Next Episode 連播）。
10. **Prime Video / Amazon**：`primevideo.com/detail/*`、`primevideo.com/watch?gti=*` 與 `amazon.com/gp/video/(detail/*|watch?gti=*)`（含背景預告片 `<video>` 過濾與選集連播）。
11. **MyVideo**：`myvideo.net.tw/details/*` 與 `/player/*` 繁中優質串流。
12. **LINE TV**：`linetv.tw/drama/*` 台灣與亞洲戲劇/綜藝/動漫串流。
13. **KKTV**：`kktv.me/play/*` 日劇動漫第一品牌串流。
14. **Crunchyroll**：`crunchyroll.com/watch/*` 全球動漫旗艦平台（含嵌入式播放器來源 `static.crunchyroll.com`）。
15. **遠傳 friDay 影音**：`video.friday.tw/(drama|movie|anime|show)/detail/*` 台灣院線與日韓獨家平台。
16. **Max (HBO Max)**：`play.max.com/video/watch/*` 全球頂級影集電影平台。
17. **愛奇藝 (iQIYI)**：`iq.com/play/*` 與 `iqiyi.com/v_*.html` 亞洲頂級華語與動漫串流。
18. **Apple TV+**：`tv.apple.com/...` 全球頂級原創影集電影串流平台。

> [!NOTE]
> **功能範疇與非官方站台隔離說明**：
> 1. **WebRTC P2P 點對點直連架構**：採用 Chrome MV3 官方推薦之 `chrome.offscreen` Document 承載 PeerJS 與原生 `RTCPeerConnection` / `RTCDataChannel`，以統一 6 碼邀請碼 (`P2P:<RoomID>`) 搭配房主入房審核佇列實現星狀拓撲加密直連。
> 2. **18 大正式開放平台與預授權解耦架構**：現行版本正式實裝上述 18 大正版串流平台專屬適配器（`VideoPlatformAdapter`）與選集連播同步，並透過統一之 `shared/platforms.ts` 中央登錄表實現「Manifest 權限預授權」與「實際開放支援名單」完全解耦（詳見第 5.4 節）。
> 3. **非官方／高風險站台隔離**：`Anime1.me` 等未授權影視網站已完全移出 `manifest.json` 靜態授權與正式支援清單，僅收錄於 `HIGH_RISK_STREAMING_CATALOG` 作為開發測試彩蛋解鎖後之 `activeTab` 非正式支援示範（預設鎖定狀態下不予支援）。

---

## 2. 系統架構與技術棧 (Tech Stack)

### 2.1 整體系統拓撲架構
系統支援兩大傳輸架構：
1. **伺服器中繼架構 (Default Relay & Self-Hosted IP)**：
   `[影片 DOM] <--> [Content Script] <--> [Background SW] <--> [WebSocket Server] <--> [其餘成員 Background SW]`
2. **WebRTC P2P 端對端直連架構 (DataChannel Mode)**：
   `[影片 DOM] <--> [Content Script] <--> [Background SW] <--> [Offscreen Document (WebRTC)] === [DataChannel 直連] === [其餘成員 Offscreen]`

### 2.2 前端套件 (Chrome Extension V3)
* **核心框架**: React 18 + TypeScript + Vite
* **模組化結構**: 共用契約層 `shared/`（含共用權威定序引擎 `shared/syncSequencer.ts`）、平台適配器 `content/adapters/`、背景服務模組 `background/modules/`（採用 `IRoomTransport` + `RelayTransport` + `P2PTransport` + `RoomCoordinator` 連線層與業務層完全解耦架構）與介面子元件 `popup/components/`
* **編譯工具**: `@crxjs/vite-plugin` + `esbuild` 靜態打包管線（產出 100% 本地 IIFE Content/Bridge 腳本並清理冗餘未引用 chunk）
* **樣式庫**: Tailwind CSS
* **通訊客戶端**: `socket.io-client`（WebSocket 傳輸，封裝於 `RelayTransport`）與 PeerJS / `RTCDataChannel`（位於 Offscreen Document，封裝於 `P2PTransport`）
* **載體架構**: `chrome.offscreen` API（解決 MV3 Background Service Worker 不支援 WebRTC 原生 API 之限制）

### 2.3 後端伺服器 (Official & Self-Hosted Server)
* **執行環境**: Node.js 22+ (官方容器鏡像基準 `node:26-alpine`，`engines.node >= 22.22.0`) / TypeScript
* **預設監聽埠**: `PORT=8080`（對齊線上 Fly.io `fly.toml` `internal_port = 8080`，開發環境可透過 `.env` 覆寫）
* **核心框架**: Express + Socket.IO
* **核心功能**:
  1. **房間狀態中繼 (Room Relay)**：管理房間生命週期、單房人數上限（100 人）與全域房間數上限（`MAX_ROOMS`），進行心跳與播放指令廣播。
  2. **二重安全驗證與邊界過濾**: 房主權限控制（未經授權之 Guest 指令與 Guest 偽造之 `HEARTBEAT` 直接 Drop）、Strict Payload Schema 校驗與來源 IP + Socket 雙維度頻率限制。
* **狀態儲存**: 記憶體儲存 (Memory Object)，預留 Redis 介面供叢集化擴展。

---

## 3. 連線方式核心模式規格 (Connection Modes)

系統提供三種兼顧零伺服器直連、官方開箱即用與私有自架掌控之彈性連線選項：

```text
┌───────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                      Syncine 三模彈性連線選項                                     │
├─────────────────────────────────┬─────────────────────────────────┬───────────────────────────────┤
│ 1. ⚡ WebRTC P2P 端對端直連      │ 2. 🏢 預設中繼模式 (Official)   │ 3. 🌐 自行輸入 IP (Self-Host) │
├─────────────────────────────────┼─────────────────────────────────┼───────────────────────────────┤
│ 統一 6 碼邀請碼 + 房主審核佇列  │ 官方託管雲端中繼 (Fly.io)       │ 自建私有主機 / VPS / NAS / LAN│
│ 星狀拓撲 DataChannel 加密直連   │ 穿透嚴格防火牆、開箱即用免設定  │ 複合分享碼無感自動對接        │
└─────────────────────────────────┴─────────────────────────────────┴───────────────────────────────┘
```

### 3.1 選項一：預設中繼連線模式 (Default Relay Mode)
* **定位**：適合受嚴格企業防火牆限制之網路環境，開箱即用、零配置（控制面板預設選中為 WebRTC P2P 直連模式，可一鍵切換至此模式）。
* **連線端點**：套件依建置設定連線至中繼伺服器（生產環境預設為官方託管端點 `https://syncine.fly.dev`，本地開發可透過 `VITE_DEFAULT_SERVER_URL` 切換為 `http://localhost:8080`）。控制面板僅在使用者切換至本模式時才探測 `/health` 狀態，避免非必要背景請求。
* **傳輸機制**：WebSocket (Socket.IO) 集中式房間中繼轉發。
* **房間代碼**：標準前綴複合碼 `DEF:<RoomID>|<Base64(ServerURL)>`（向下相容純 6 碼代碼如 `X7A9B2`）。
* **房間與資源限制**：單房成員上限 **100 人**，伺服器全域最大併發房間數受 `MAX_ROOMS`（預設 **1,000** 房）保護以防範記憶體耗竭。
* **優點**：無需任何額外配置，即使處於對稱型 NAT 或嚴格防火牆皆可穩定同步。

### 3.2 選項二：自行輸入 IP 模式 (Custom IP / Self-Hosted Mode)
* **定位**：適合自架愛好者、內部區域網路（LAN）、私有雲 VPS 或 NAS 使用者。
* **連線端點**：房主在建立房間時，控制面板 UI 提供「自訂伺服器網址/IP」輸入欄位（例如：`http://192.168.1.100:8080` 或 `https://syncine.myhome.net:8443`）。
* **複合型分享碼無感對接機制**：
  1. 房主在自訂伺服器建房成功後，套件將「6 碼 Room ID」與「Base64 編碼後的自訂伺服器網址」透過管道符號 `|` 組裝成最終分享碼：
     - *格式*：`IP:RoomID|Base64(ServerURL)`（向下相容舊版 `RoomID|Base64(ServerURL)`）
     - *範例*：`IP:X7A9B2|aHR0cDovLzE5Mi4xNjguMS4xMDA6ODA4MA==`
  2. 觀眾在套件中貼入該分享碼時，前端與 Background 自動解析拆解該字串。
  3. 觀眾端套件自動將 WebSocket 連線位置動態切換至解碼後的自訂 IP 並發送加房請求，觀眾**完全不需要手動輸入 IP**。
* **優點**：資料完全自主掌控、區域網路內極低延遲、不受外部伺服器維護限制。

### 3.3 選項三：WebRTC 純端對端直連模式 (Unified Invite Code P2P Mode - 預設模式)
* **定位**：UI 預設選定模式，免自建伺服器、極致低延遲、多人星狀拓撲加密直連。
* **NAT 穿透與信令發現**：配置 Google (`stun:stun.l.google.com:19302`) 與 Cloudflare (`stun:stun.cloudflare.com:3478`) 多節點公共 STUN 伺服器，並透過 PeerJS 公用信令代理 (`0.peerjs.com`) 完成初始房間代碼尋址（PeerID 命名空間為 `syncine-<6碼>`）。
* **統一邀請碼與房主審核握手流程**：
  1. **步驟 1 (房主建房)**：房主點擊建立 P2P 房間，Offscreen Document 生成密碼學安全隨機 6 碼房號並註冊 Host Peer (`syncine-<RoomID>`)，產出統一分享碼 `P2P:<RoomID>`（同一組代碼可同時分享給多位好友）。
  2. **步驟 2 (觀眾申請)**：觀眾貼入邀請碼後建立 DataChannel 連線並送出 `JOIN_REQUEST`（連線握手逾時 10 秒並支援最多 2 次指數退避重試；進入審核等待後，審核等待逾時為 15 秒；房主端待審佇列容量上限為 30 筆，並以**房主本機接收時間 `receivedAt`** 計算 30 秒過期自動清理，不信任遠端時間戳）。
  3. **步驟 3 (房主一鍵審核)**：房主面板即時彈出審核通知，點擊「允許」後對該連線單次確定送出 `JOIN_APPROVED` 與房間初始狀態（避免重複觸發廣播），雙方立即啟動低延遲同步，並由房主每 30 秒廣播 `MEMBER_COUNT_UPDATE` 動態校準全房在線人數；點擊「拒絕」則回傳 `JOIN_REJECTED` 並斷開該訪客連線。

### 3.4 複合分享碼協定標準化與全版本向下相容矩陣 (Share Code Schema & Backward Compatibility)

為徹底解決「房主使用伺服器模式，但觀眾預設停在 P2P 模式導致無法加入」之連線衝突，系統自 v2.2 起導入「自描述語意分享碼（Self-Describing Share Code）」與「全版本向下相容智慧解析機制」：

#### 3.4.1 分享碼格式與版本相容矩陣

| 分類 | 格式規則 | 範例 | 判定模式 (Resolved Mode) | 向下相容處理策略 |
| :--- | :--- | :--- | :--- | :--- |
| **新版 P2P 直連** | `P2P:<RoomID>` | `P2P:X7A9B2` | `P2P` | 權威前綴優先，前端自動切換為 P2P 模式 |
| **新版 預設伺服器** | `DEF:<RoomID>\|<Base64Url>` 或 `DEF:<RoomID>` | `DEF:X7A9B2\|aHR0cDovL2xvY2FsaG9zdDozMDAw` | `DEFAULT` | 權威前綴優先，前端自動切換為預設伺服器 |
| **新版/自架主機** | `IP:<RoomID>\|<Base64Url>` | `IP:X7A9B2\|aHR0cDovLzE5Mi4xNjguMS4xMDA6MzAwMA==` | `CUSTOM_IP` | 權威前綴優先，前端自動切換並填入解碼網址 |
| **舊版 複合分享碼** | `<RoomID>\|<Base64Url>` | `X7A9B2\|aHR0cDovL2xvY2FsaG9zdDozMDAw` | `DEFAULT` 或 `CUSTOM_IP` | 依解碼網址是否等同預設伺服器自動分流，覆蓋選單設定 |
| **舊版 純 6 碼代碼** | `<RoomID>` (6 碼英數) | `X7A9B2` | 遵從當前 UI 選定模式 (`P2P` / `DEFAULT`) | 前端顯示舊版提示；若連線失敗提供雙向一鍵重試引導 |

#### 3.4.2 觀眾端「智慧輸入偵測 (Smart Auto-Detection)」行為規範
1. **即時解析切換**：觀眾於輸入框輸入或貼上字串時，前端即時執行非破壞性解析。若偵測到 `P2P:`、`DEF:`、`IP:` 或包含 `|` 之複合碼，自動鎖定或切換上方模式選單，並展示即時識別徽章（⚡ P2P 直連 / 🌐 預設伺服器 / 🖥️ 自架主機）。
2. **乾淨 Room ID 提取**：前後端提取 Room ID 時，一律過濾 `P2P:` / `DEF:` / `IP:` 前綴並截取管道符號前段，保證送入 PeerJS 與 Socket.IO 之房間識別碼均為標準大寫 6 碼英數字。
3. **舊版代碼容錯引導**：針對純 6 碼無前綴字串，前端允許使用者手動自由切換連線模式；若 P2P 逾時或伺服器查無房間，回饋貼心之雙向模式互換重試建議。

### 3.5 三種連線選項特性對比表

| 比較項目 | 1. ⚡ WebRTC P2P 直連 (預設) | 2. 🏢 預設中繼模式 (Official) | 3. 🌐 自行輸入 IP (自架) |
| :--- | :--- | :--- | :--- |
| **自建主機需求** | **免自架主機** | 免自架（使用官方雲端中繼） | 需使用者自建 Node.js 伺服器 |
| **信令與穿透** | PeerJS 6 碼信令 + Google/Cloudflare STUN | WebSocket (Socket.IO) 中繼 | WebSocket (Socket.IO) / LAN |
| **同步傳輸通道** | **加密星狀拓撲 `RTCDataChannel` 直連** | 雲端伺服器中繼廣播 | 自架伺服器中繼廣播 |
| **入房安全機制** | **房主即時審核佇列 (允許 / 拒絕)** | 6 碼房間代碼配對 | 複合分享碼配對 |
| **同步延遲** | **極佳 (~10-40ms 端對端直連)** | 良好 (~50-150ms) | 極佳 (內網 ~5-20ms) |
| **防火牆穿透力** | 適用於一般家用與行動網路 | **最高（支援對稱型 NAT / 企業網路）** | 依自架主機網路配置而定 |

---

## 4. 核心同步演算法與防禦機制

### 4.1 新進人員狀態初始化拉取機制（Pull Mechanism）
為解決新成員加入房間時，需等待下一次心跳而產生的體驗脫節（Stale State Problem）：
* **實作邏輯**：當新觀影者（Guest）成功加入房間（或 P2P DataChannel 開啟）時，向房主（Host）發送 `REQUEST_CURRENT_STATE` 請求。
* 房主端收到後，立刻回傳當前的精確進度與播放狀態，再轉發給該新 Guest，實現秒級同步初始化。

### 4.2 5 秒時間容差與網路延遲補償演算法
同步邏輯必須嚴格區分「主動操作事件」與「被動定時心跳」。

#### 4.2.1 主動操作事件（無視容差，強制作業）
* 當 **房主**（或獲授權的 Guest）手動點擊觸發 `play`、`pause`、`seek`（拖曳進度條）時，Content Script 捕捉事件並立即發送。
* **觀眾端收到此明確操作指令後，必須無視時間差距，立即強制執行狀態與進度同步。**

#### 4.2.2 被動定時心跳同步（5 秒容差與單程延遲補償）
* **房主端**：每隔 3 秒（`Heartbeat_Interval`），自動獲取影片 `video.currentTime`，連同當前時間戳 `timestamp` 進行心跳廣播。
* **觀影者端**：收到心跳廣播後，結合單程網路延遲（Ping 值補償）執行以下判斷演算法：

```typescript
// AI 實作：5秒容差與延遲補償虛擬碼
const serverSentTime = message.data.currentTime;
const serverPaused = message.data.paused !== undefined ? message.data.paused : (message.data.action === 'PAUSE');
const clientReceiveTimestamp = Date.now();
const clientSentTimestamp = message.data.timestamp; // 發送端時間戳

// 計算單程網路延遲 (毫秒轉秒)，夾制上限 1.5s 防範跨裝置系統時鐘偏移，異常或負數時歸零
const rawLatency = (clientReceiveTimestamp - clientSentTimestamp) / 2 / 1000;
const networkLatency = Math.min(1.5, Math.max(0, Number.isFinite(rawLatency) ? rawLatency : 0));

// 播放狀態下的 PLAY、HEARTBEAT 與 SEEK 均補償單程網路延遲
const isPlayingUpdate =
  message.data.action === 'PLAY' ||
  (message.data.action === 'HEARTBEAT' && !serverPaused) ||
  (message.data.action === 'SEEK' && !serverPaused);
const targetServerTime = serverSentTime + (isPlayingUpdate ? networkLatency : 0);
const localTime = video.currentTime;
const timeDiff = Math.abs(localTime - targetServerTime);

if (message.data.action !== 'HEARTBEAT' || timeDiff > 3) {
    // 主動指令無視容差，或被動心跳差距大於容差時強制校準時間
    seekPlayer(targetServerTime);
}
```

#### 4.2.3 雙向控制防乒乓震盪與權威單調定序機制 (Anti-Oscillation & Monotonic Sequencing)
當房主開啟「允許觀眾控制 (`allowGuestControl = true`)」時，高延遲網路或大跨度跳轉緩衝（>1 秒）可能導致舊心跳交錯覆寫、或遠端 `applySeek` 的延遲 `seeked` 事件反彈成新的 `SEEK` 廣播，造成房主與觀眾彼此時間不斷交換（Ping-Pong Oscillation）。系統必須於 **中繼伺服器 (`DEFAULT` / `CUSTOM_IP`)** 與 **WebRTC P2P (`P2P`)** 雙路徑同步落實四層縱深防護：

1. **權威單調序號 (`stateSeq` / `seq`) 與定序回執 (`SYNC_SEQ_ACK`)**：
   - **前後端共用定序引擎 (`shared/syncSequencer.ts`)**：伺服器端 `RoomManager.applySyncSequence` 與 P2P 房主端 `PeerJSWebRTCManager` 一律共用純函式 `applySyncSequence()`，消除雙軌行為漂移。
   - **中繼模式**：伺服器端 `RoomState.stateSeq`（初始 `0`）為唯一權威定序點。凡收到合法主動控制（`PLAY` / `PAUSE` / `SEEK`，非單播初始化回傳），伺服器執行 `stateSeq += 1`、於廣播封包寫入 `data.seq = stateSeq`，並向發送者單播回傳 `SYNC_SEQ_ACK`（含 `seq`、`action`、`currentTime`、`paused`）。
   - **P2P 模式**：房主端 Offscreen `PeerJSWebRTCManager.roomStateSeq`（初始 `0`）為唯一權威定序點。房主接收具權限觀眾主動控制或自身發送非單播主動控制時皆執行 `roomStateSeq += 1`、於轉發封包寫入 `seq`，並回傳 `SYNC_SEQ_ACK` 給發起方（觀眾或房主本機 Content Script）；初始化狀態回覆（含核准入房後延遲推播 `BG_APPROVE_JOIN_REQUEST` 必帶 `targetGuestSocketId: payload.requestId`）則採單播發送並維持現行 `roomStateSeq` 不遞增，絕不干擾既有已同步觀眾。
   - **過期心跳伺服器／房主端靜默丟棄**：中心點收到 `HEARTBEAT` 時，若 `data.seq < room.stateSeq`（或無 `seq` 之舊版房主於非房主主動操作後 `2500ms` 內送出心跳），**直接靜默丟棄、不轉發**。
   - **客戶端收斂與併發衝突修正**：客戶端維護 `lastAppliedSeq`：
     - 凡收到 `data.seq < lastAppliedSeq` 之封包一律丟棄。
     - 收到 `SYNC_SEQ_ACK` 時推進 `lastAppliedSeq = Math.max(lastAppliedSeq, ack.seq)`；若在本機送出主動操作後至收到 `SYNC_SEQ_ACK` 期間，曾遭較低序號之遠端主動指令暫時覆寫，且 `ack.seq > prevSeq` 確認本機操作勝出，則直接以程式化無反彈方式收斂回 `ack.currentTime`。
2. **主動操作心跳寬限窗 & 房主緩衝心跳靜音**：
   - 本機送出主動指令 (`PLAY` / `PAUSE` / `SEEK`) 時記錄 `lastLocalActiveActionTime`。收到 `HEARTBEAT` 且距離 `lastLocalActiveActionTime < 3500ms` 時（且 `seq` 不高於本機已知世代），直接略過該次舊心跳。
   - 房主心跳迴圈 (`startHeartbeat`) 於 `targetVideo.seeking`、`isUserSeeking`、`pendingRemoteSeek !== null` 或 `isProgrammatic()` 期間必須跳過發送，並在房主收到觀眾主動操作時立即重置 3 秒心跳週期。
3. **遠端跳轉回彈抑制 (`pendingRemoteSeek` & 計時器清理)**：
   - `applySyncState` 收到遠端指令時必須立即清除所有排隊中的本地防抖計時器（`seekDebounceTimer` 與 `seekedBroadcastTimer`），避免殘留計時器把剛被覆寫的時間反彈廣播。
   - 凡執行遠端 `applySeek(targetServerTime)`，註冊 `pendingRemoteSeek = { targetTime, expiresAt: now + 8000 }`（最長覆蓋 8 秒慢網速分片緩衝），搭配 `1000ms` 即時程式化保護窗。
   - `seeking` / `seeked` 期間若命中 `pendingRemoteSeek`（落點誤差 `<= 3.0s`），直接吸收該事件並於 `seeked` 時清除 `pendingRemoteSeek` 同時附加 `400ms` 程式化保護窗吸收尾隨 `play` 事件，**嚴禁再次呼叫 `broadcastSeek()`**；若進度已遠離遠端目標（`> 3.0s`），則立即解除並正常廣播新操作。
   - **程式化保護窗嚴格角色隔離 (Programmatic Guard Isolation)**：`play` 與 `pause` 監聽器中的 `isProgrammatic()` 反向衝突穿透僅限「無控制權觀眾 (`isGuestWithoutControl`)」偵測外部擴充套件搶奪時生效；**房主 (`isHost = true`) 與具控制權觀眾 (`allowGuestControl = true`) 於 `isProgrammatic()` 或 `pendingRemoteSeek`（無近期使用者鍵鼠互動）期間，一律嚴格靜默吸收播放器內部緩衝引發之 `pause`／`play` 事件**，杜絕 Netflix Cadmium 換片緩衝（約 `250ms` `pause` → `350~480ms` `play`）被誤判為人工暫停／播放並反向廣播造成雙端 30+ 次震盪與誤報 `ERR_PLAYBACK_CONTENTION`。
   - **Netflix Cadmium Bridge 零原生回退原則**：當 `SYNCINE_NETFLIX_CMD` 已由 Cadmium API 成功處理 `PLAY` 時，嚴禁於 `250ms` 後對底層 HTML5 `<video>` 直接呼叫 `safePlayVideo(video)`，避免與 Cadmium 內部狀態機互搶；同時 Netflix 收到 `PLAY`/`PAUSE` 時將隱式微調門檻放寬至 `1.0s`，減少不必要的 DRM 緩衝重建。
4. **延遲補償夾制 (Clock-Skew Guard)**：
   - 單程延遲補償嚴格限制於 `[0, 1.5]` 秒，避免跨電腦系統時間誤差導致每次心跳反覆觸發強制跳轉。

---

## 5. 安全防禦與權限管理

### 5.1 強制跳轉功能與 Host 安全白名單防禦
* 當房主切換新影片並點擊「同步此網頁」或觸發連播換集時，系統發送 `REDIRECT_ROOM` 事件。
* **資安防禦（防範惡意釣魚跳轉）**：
  * `REDIRECT_ROOM` 必須**先完成 `isUrlAllowed` 白名單檢查，通過後才更新 `currentRoomState.currentUrl` 與執行分頁導航**；未通過檢查時立即中止並保留既有房間網址，透過多語系警示防轟炸機制提示使用者。
  * 所有網址白名單規則統一收斂於單一宣告式註冊表 [`shared/platforms.ts`](shared/platforms.ts)，嚴禁多處重複撰寫正規表達式造成規則漂移。

```typescript
// 共用宣告式平台檢查（節錄自 shared/platforms.ts 與 background/verifyAndRedirect）
if (!isUrlAllowed(cleanTargetUrl, allowHttp, unlocked)) {
  console.warn('[Syncine Security] 已攔截未授權之重導向網址:', sanitizeLog(cleanTargetUrl));
  return; // 阻斷執行，絕不更新 currentUrl 或呼叫 chrome.tabs.update
}
```

#### 5.1.1 跨平台純淨標準網址轉換 (getCanonicalVideoUrl)
在建房 (`CREATE_ROOM`)、加入 (`JOIN_ROOM`)、綁定目標分頁與強制跳轉 (`REDIRECT_ROOM`) 前，全系統強制調用 `getCanonicalVideoUrl(rawUrl)`，徹底剔除各串流平台夾帶之冗餘追蹤標籤與上下文參數：
* **Netflix**：支援選用區域語系前綴（如 `/tw/watch/<id>`），剔除 `trackId` 與包含 Base64 推薦狀態之長字串 `tctx`，收斂至標準 `https://www.netflix.com/watch/<id>`。
* **YouTube**：剔除推薦來源、播放清單與頻道參數 (`ab_channel`, `list`, `index`, `si`, `pp` 等)，支援標準 `/watch?v=`、`/shorts/`、`/live/` 與 `youtu.be` 短網址標準化。
* **Bilibili**：剔除來源追蹤碼 (`spm_id_from` 等)，保留純淨 `/video/BV...`（若為分 P 則保留 `?p=`，`p=1` 略過）或 `/bangumi/play/ep...`。
* **Niconico / Disney+ / Prime Video / OTT 平台精準正規化**：
  * **Niconico**：剔除 `ref` 檢索參數僅保留 `/watch/<id>`（URL 白名單與正規化兼容 `sp.nicovideo.jp` 轉為 `www.nicovideo.jp`，Manifest 維持 `www.nicovideo.jp` 與 `nicovideo.jp` 以確保舊用戶靜默更新）。
  * **Disney+ & Crunchyroll**：區域語系前綴支援含數字區域碼（如拉美 `/es-419/`）。Disney+ `/video/<id>` 與 `/play/<id>` 正規化並識別為有效播放頁；`/series/<slug>/<id>` 保留正規化但於 `isNonVideoBrowsePage` 與 `matchUrl` 視為介紹瀏覽頁；Crunchyroll 熱重注時對 `crunchyroll.com` 啟用 `allFrames: true` 確保 `static.crunchyroll.com` 播放器子框架同步恢復。
  * **Prime Video**：保留 `/watch?gti=<gti>` 與 `/gp/video/watch?gti=<gti>` 播放網址，不強制改寫為 `/detail/...`（URL 白名單與正規化兼容 `amazon.com` 轉為 `www.amazon.com`，Manifest 維持 `www.primevideo.com`、`primevideo.com`、`www.amazon.com` 以確保舊用戶靜默更新）。
  * **friDay 影音**：修正 `/detail/<id>` 避免重複拼接 `/detail/detail/<id>`；`/sn/<id>?episode=N` 同步保留 `?episode=` 集數參數避免換集誤判同片；`/player/<id>` 與 `/player?sn=<id>` 納入有效識別碼解析。
  * **Max (HBO)**：保留雙段 UUID（`/video/watch/<uuid1>/<uuid2>`）、原始網域與區域語系前綴（不將 `hbomax.com` 強轉為 `play.max.com`，亦不剝除 `/tw/zh` 前綴）。
  * **愛奇藝 (iQIYI)**：`iq.com/play/<slug>` 白名單與正規化完整支援 URL 編碼（`%XX` 中文片名）與 `.` 字元且精準錨定路徑段，杜絕截斷為 404 死連結；識別碼優先提取尾段固定影片 ID（8 碼以上英數）確保跨語系同片一致；`iqiyi.com` 區分並保留 `v_<id>.html` 與 `a_<id>.html` 前綴。
  * **Apple TV+**：保留 `?episodeId=` 查詢參數於識別碼與標準網址，確保 `/show/` 覆蓋層換集正確區分不同集數；單部電影 `/movie/` 不再因 `umc.cmc.` 誤開自動連播。
  * **CATCHPLAY+**：保留區域路徑前綴（如 `/tw/`、`/id/`、`/sg/`）與 `?ep=` 集數參數。
  * **KKTV**：`/play/<id>` 完整支援含 `-` 與 `_` 之劇集識別碼，杜絕截斷。
  * **Twitch**：`platforms.ts` 與 `protocol.ts` 共用同一份系統保留路徑排除清單（含 `downloads`、`wallet`、`subscriptions`、`inventory`、`drops`、`moderator`），且 `/clip/<id>` 容許尾斜線 `/`。
* **安全白名單零繞過原則 (`isUrlAllowed`)**：正式支援平台必須同時滿足 `getPlatformByUrl`（對小寫正規化 `url.href` 執行 `whitelistPatterns` 嚴格子網域驗證，容許大寫 Scheme/Host），徹底移除 `|| matched.matchUrl(...)` 短路漏洞，防範未列於 Manifest 之子網域繞過。
* **通用與候選平台參數保護 (`buildCleanGenericUrl`)**：針對依賴查詢參數定位劇集之平台（如 `?id=`、`?ep=`），精準剝離常見廣告追蹤參數（`utm_*`, `fbclid`, `gclid`, `spm*`, `from*`, `track*`, `tctx`, `ref`, `share*`），同時完整保留非追蹤之必要業務參數。
* **效益**：杜絕龐大追蹤標籤造成 URL 解析異常、降低網路通訊負擔、防止個人推薦 Token 洩漏，並保證跳轉白名單比對 100% 精準。

### 5.2 房主權限控制與雙重攔截機制
房主控制面板設有 `[允許觀眾操作播放器]`（`allow_guest_control: boolean`）開關（預設為關閉）。
* **當開關為 False（禁用觀眾操作）時**：
    1. **前端防線**：當 Guest 嘗試點擊或操作播放器（包含播放 `play`、暫停 `pause` 與拖曳進度條 `seeking`）時，Content Script 捕捉到本地事件，立即將影片播放狀態與時間軸（回滾至 `lastSyncedTime`）強制還原，阻止私自快轉或暫停脫節。
    2. **後端/通道防線（核心安全）**：
       - **伺服器模式**：若 Guest 強行發送 `SYNC_STATE` 請求，後端伺服器校驗其 Socket 身分。若發送者非 Host，後端**直接丟棄（Drop）該請求**。
       - **P2P 模式**：房主端（Host Peer）在 DataChannel 監聽來自 Guest 的事件時，若 `allow_guest_control === false`，房主直接丟棄該訊息，不予本地執行與轉發。
* **Strict Payload Schema 與角色欄位過濾（即使開啟 `allow_guest_control === true`）**：
  - 後端與 P2P Host 接收 `SYNC_STATE` 時**必須先執行 `validateSyncData(data, isHost)`**：
    1. `action` 僅允許 `'PLAY' | 'PAUSE' | 'SEEK' | 'HEARTBEAT'`；**僅限房主 (`isHost === true`) 可發送 `HEARTBEAT`**，任何 Guest 嘗試發送 `HEARTBEAT` 一律 Drop。
    2. `currentTime` 必須為有限數值且 `>= 0`；`playbackRate` 若存在必須為有限數值且介於 `[0.25, 4.0]`；`timestamp` 必須為有效數值。
    3. 重新組裝僅包含白名單欄位（`action`, `currentTime`, `paused`, `playbackRate`, `timestamp`）之物件後再轉發，杜絕透傳未定義欄位。

---

### 5.3 跨平台播放清單與上下集 (Next/Prev Episode) 自動連播跳轉同步規範

為解決使用者觀看播放清單、影集或番劇時需頻繁手動換片推播的問題，系統實裝「播放清單與上下集連播自動跳轉同步」標準架構。本規範為所有支援影音串流平台之標準適配模板：

#### 5.3.1 嚴格條件化生效守衛 (Strict Conditional Guard)
為杜絕一般獨立單部影片因非預期導航產生誤跳轉，跳轉同步必須滿足嚴格的條件閘道：
1. **畫面能力偵測 (`isPlaylistOrEpisodeSupported()`)**：
   - 僅當當前頁面或播放器具備「播放清單、分集選集抽屜、或可用的上下集按鈕」時，方判定為支援環境。
   - 若為普通單支影片（無清單、無選集），此判定回傳 `false`，系統保持純進度同步，不觸發換片廣播。
2. **行為捕捉時間戳記 (`markPlaylistActionTriggered`) 與 MPA / 跨 Frame 意圖保留**：
   - 在捕獲階段 (Capture phase) 監聽使用者的換集／清單點擊行為（透過 `e.composedPath()` 穿透 Open Shadow DOM，突破 Disney+ 與 Apple TV+ 的事件 retargeting），並記錄時間戳記 `lastPlaylistActionTime` 與來源頁支援狀態。
   - 當影片播放完畢觸發 `<video>` 的 `ended` 事件且當前處於清單／影集頁面時，自動登記換集信號（時間窗口有效期 15 秒）。
   - **MPA 跨頁與 Crunchyroll 跨 Frame 意圖保留**：透過 `BG_MARK_PLAYLIST_INTENT` 將換集意圖暫存於 Background 專屬 `chrome.storage.session`（TTL 15 秒、綁定 `tabId` 與 `roomId`，不對 Content Script 開放 `chrome.storage.session` 以保護 `resumeToken`），使巴哈姆特動畫瘋等整頁重載平台於新頁面載入完成後可自 `GET_ROOM_STATE` 還原換集意圖並自動廣播；同時支援 Crunchyroll `static.crunchyroll.com` 子框架將點擊與 `ended` 意圖同步回頂層頁面，並由 Background 監聽 `chrome.tabs.onUpdated` 的 `changeInfo.url` 即時推送 `CS_PARENT_URL_UPDATED` 維持 `parentTabUrl` 最新。
3. **雙重門檻**：網址切換時，必須符合 `currentVideoId !== roomVideoId` 且為「首次影片鎖定 (`isInitialVideoLock`)」或「15 秒內有效換集操作且來源頁或目標頁具備清單／選集支援 (`hasSupport || confirmedSupported`)」，方會啟動廣播。

#### 5.3.2 房主本地無重整與全房無縫跳轉 (Host Seamless Navigation)
- **問題**：房主在網頁上點擊「下一集」或自動連播時，瀏覽器分頁已由平台前端完成換片與播放器更新。若 Background 接獲廣播後再次對房主分頁呼叫 `chrome.tabs.update`，會導致房主分頁被強制重整、影片重頭載入與畫面閃爍。
- **標準解決方案**：
  - Background 在 `verifyAndRedirect(targetUrl)` 中比對：
```typescript
const activeVideoId = getVideoIdentifier(activeTab.url);
const targetVideoId = getVideoIdentifier(cleanUrl);
const isAlreadyOnVideo = (activeTab.url && activeTab.url === cleanUrl) || 
                        (activeVideoId && targetVideoId && activeVideoId === targetVideoId);
if (isAlreadyOnVideo) {
  // 房主分頁已處於目標影片，僅發送狀態變更通知，略過 tabs.update
  chrome.tabs.sendMessage(tabId, { type: 'CS_ROOM_STATE_CHANGED', payload: currentRoomState });
} else {
  // 觀眾端分頁執行跳轉導航
  chrome.tabs.update(tabId, { url: cleanUrl });
}
```

#### 5.3.3 劇集與分 P 唯一識別碼與標準網址規範
各平台換集判定必須依賴標準化唯一識別碼：
- **YouTube**：`yt:<id>`。播放清單切換時 ID 變更即觸發跳轉。
- **Bilibili**：
  - 支援選用 BCP-47 語系路徑前綴（如 `/zh-Hant/`、`/zh-Hans/`），白名單與識別碼提取皆須先正規化語系前綴，並統一輸出無前綴之標準網址，確保跨語系瀏覽器房間成員識別碼完全一致。
  - 普通影片（單 P）：`bili:<BV>`
  - 多 P 影片：`bili:<BV>?p=<part>`（大小寫兼容 `p` / `P` 並移除正整數前導零；當正規化後 `p !== '1'` 時保留參數，確保分 P 切換正確辨識為不同視頻目標）
  - 清單播放頁（`/[locale/]list/<id>?bvid=BV...`）：依有效 `bvid`（`/^(BV[a-zA-Z0-9]+|av[0-9]+)$/i`）與分 P 參數規整為同構識別碼與標準網址
  - 番劇劇集：`bili:<ep_id>`（如 `bili:ep12345`）
- **Netflix**：`netflix:<watch_id>`（提取 `/watch/12345678`），徹底過濾 `tctx` 等追蹤參數。

#### 5.3.4 防抖、全域導航事件監聽與防重狀態生命週期
為相容各串流平台之單頁應用（SPA）與前端路由，Content Script 必須建立防抖導航監聽器（Debounce 400ms），統一彙整以下事件：
1. 平台專屬導航事件（如 YouTube `yt-navigate-finish`）
2. 瀏覽器歷史導航（`popstate` 與 `hashchange`）
3. 頂層 DOM 監聽（`MutationObserver` 與 `Watchdog` 監控 `window.location.href` 變更，兩者皆須於變更後 800ms 執行影片節點重綁與房主心跳／觀眾初始化同步收斂，確保重用同一 `<video>` 節點換集如 Bilibili `?p=` 時不漏接）。針對雙 `<video>` 暫停平手與 Shadow DOM 內動態插入正片 `<video>`（實證 Chromium `MutationObserver` 與 `play` 事件不跨 ShadowRoot），`pickBestNonAdVideo` 必須優先挑選非背景預覽（如排除 `AMP-BACKGROUND-VIDEO`）且已載入媒體（`readyState > 0 || duration > 0 || currentSrc`）之節點，且 `Watchdog` 於目前 `targetVideo` 處於暫停或隱藏狀態時，若探測到另一支可見且正在播放（或已載入）之正片 `<video>` 應主動安全切綁。
4. **`lastAutoRedirectedUrl` 生命週期重置**：換集廣播去重快取 `lastAutoRedirectedUrl` 必須於「`BG_REDIRECT_ROOM` 失敗或拋錯」、「離開房間（`payload === null`）」、「切換房間」、「房間目標 `currentUrl` 變更為其他影片（如手動退回上一集後再切下一集）」及「`deactivateContentScript()`」時立即重置，避免永久攔截合法重試或往返切集。
5. **跨 Frame 換集意圖同步守衛**：Background 收到 `BG_MARK_PLAYLIST_INTENT` 後，僅當發送端為非頂層子框架（`sender.frameId !== 0`）時才向頂層分頁回推 `CS_PLAYLIST_INTENT_SYNCED`，防止頂層分頁自身發送意圖後因 SW 非同步延遲回推而誤復燃已消費之意圖。

### 5.4 權限宣告與支援名單解耦架構 (Permission Scope vs. Platform Registry)

為防止未來每新增一個支援網站就導致 Chrome Web Store 觸發「擴充功能已停用，需要接受新權限」之彈跳警告並中斷使用者體驗，自 **v2.10.0** 起全面導入「權限預授權與支援名單解耦架構」：

```text
┌────────────────────────────────────────────────────────────────────────┐
│                        權限宣告與支援名單解耦分層                        │
├────────────────────────────────────────────────────────────────────────┤
│ 1. 廣義權限預授權層 (Manifest Level)                                  │
│    manifest.json 中的 host_permissions 與 content_scripts.matches      │
│    一次性宣告所有現行 (18個) 與潛在候選 (8個) 合法串流影音網域          │
├────────────────────────────────────────────────────────────────────────┤
│ 2. 中央平台登錄表 (Central Platform Registry - shared/platforms.ts)   │
│    單一宣告式 PLATFORM_REGISTRY（含 domains, enabled, supportTier）    │
│    唯一衍生 isPlatformActive / isPlatformPermitted / isUrlAllowed      │
├────────────────────────────────────────────────────────────────────────┤
│ 3. 執行期動態控制 (Runtime Early Bailout & Strict Filtering)          │
│    - Content Script: 未啟用網域立即 early return，零 DOM/Port 開銷     │
│    - Background & Server: 嚴格檢驗 SSRF 內網封鎖與合法平台白名單        │
│    - 高風險/盜版站台 (如 Anime1.me): 移出 manifest 與正式清單，僅供彩蛋│
└────────────────────────────────────────────────────────────────────────┘
```

#### 5.4.1 設計動機與 Chrome MV3 權限規範
- **痛點**：Chrome 擴充套件若在版本更新中於 `host_permissions` 新增先前未宣告之 Host，Chrome 瀏覽器會自動停用該擴充套件，並向使用者展示高度戒備之安全權限授權對話框，嚴重影響用戶留存率與更新體驗。
- **解法**：預先在 `manifest.json` 宣告 8 大潛在合法候選平台網域（LiTV、WeTV、Bilibili 國際版、Dailymotion、Hulu、Peacock、Paramount+、HBO GO Asia）；`CATCHPLAY+` 已完成驗證並轉正納入 18 大正式平台。

#### 5.4.2 中央平台登錄表 (`shared/platforms.ts`) 與支援分級規範
前後端共用 `shared/platforms.ts` 單一真理來源（後端透過同步檢查確保 `server/src/shared/platforms.ts` 與根目錄 `shared/platforms.ts` 位元組級完全一致）。每個平台定義須明確標註 `supportTier: 'VERIFIED' | 'BETA'` 與 `accessType: 'FREE' | 'PAID'`：
- **`enabled: true` 且 `supportTier: 'VERIFIED'`（正式驗證支援，共 7 個）**：原則上必須確認核心播放與同步相容性通過後方可標註為正式驗證支援：
  - **免費平台（`accessType: 'FREE'`，5 個）**：YouTube、Bilibili、Niconico、Vimeo、Twitch。
  - **付費／訂閱平台（`accessType: 'PAID'`，2 個）**：Netflix、巴哈姆特動畫瘋。
- **`enabled: true` 且 `supportTier: 'BETA'`（實驗性支援 Beta，共 11 個）**：Disney+、Prime Video、MyVideo、LINE TV、KKTV、Crunchyroll、遠傳 friDay 影音、Max (HBO)、愛奇藝 iQIYI、Apple TV+、CATCHPLAY+（維持啟用與白名單放行，但於 UI 明確標註 `Beta` 標籤，鼓勵使用者遇相容性異常時回報）。
- **`enabled: false` 且 `supportTier: 'BETA'`（候選預宣告平台，共 8 個）**：LiTV、WeTV、Bilibili 國際版 (bilibili.tv)、Dailymotion、Hulu、Peacock、Paramount+、HBO GO Asia（已在 Manifest 註冊授權，尚未開放，處於靜默停用狀態）。
- **`HIGH_RISK_STREAMING_CATALOG` (非官方／高風險影視清單)**：包含 `Anime1.me`、Gimy 劇迷、楓林網等盜版／高風險網站；完全移出 `manifest.json` 靜態授權與正式支援清單，僅在手動啟用隱藏彩蛋且處於當前使用中分頁 (`activeTab`) 時由使用者手動注入通用播放器支援。
- **單一衍生輔助查詢**：`shared/platforms.ts` 提供 `getVerifiedPlatforms()` 與 `getBetaPlatforms()` 供 UI 與測試套件直接依單一真理來源分組呈現。

#### 5.4.3 執行期零負載提早返回與 SPA 首頁導航相容 (Zero-Overhead Early Bailout)
Content Script 注入目標網頁頂層時，以網域級啟用守衛 `isPlatformDomainActive` 搭配路徑級守衛 `isPlatformActive` 控制生命週期：
```typescript
const isSiteActive = isPlatformDomainActive(location.href, unlocked) || isPlatformActive(location.href, unlocked);
if ((isTopFrame || isDedicatedIframe) && isSiteActive) {
  activateContentScript(); // 啟動 Port 保活、SPA 導航與 Video 觀察器
}
// 若為未啟用之候選網域 (isSiteActive === false)，100% 靜默退出，零 DOM 監聽、零 Port、零 Console 輸出
```
此設計同時確保使用者從已開放平台首頁（如 `/browse`、`/`）透過 SPA 路由點進播放頁時能無縫掛載播放器，且未解鎖之候選平台保持絕對靜默。

#### 5.4.4 前後端雙重安全白名單與 SSRF 防禦
- **客戶端 Background SW (`isUrlAllowed`)**：所有發起跳轉或廣播之 URL 先透過 `isPrivateOrInternalHost` 封鎖內網 IP 與特殊本機位址，並依 `https:`（或開發自訂環境允許之 `http:`）校驗 `isPlatformActive(targetUrl, unlocked)`。
- **後端伺服器 (`isServerUrlAllowed`)**：中繼伺服器在 `CREATE_ROOM` 與 `REDIRECT_ROOM` 強制驗證 `https:`（開發例外可由統一函式判斷）、執行 `isPrivateOrInternalHost` SSRF 防禦，並放行 `isPlatformPermitted(targetUrl)`（18 大正式 + 8 大預授權候選平台）或當 `allowUniversal === true` 時經 `isUniversalSupportedUrl(url, allowHttp)` 驗證為公開合法之 HTTP(S) 網址。

#### 5.4.5 控制面板 (Popup UI) 二元狀態原則與支援分級展示
1. **針對未啟用候選網站 (`enabled: false`) 嚴格維持二元狀態 (Strict Bi-State)**：
   - 僅提供「綠燈（已啟用支援）」與「紅燈（不支援）」。
   - 不得展示黃燈或「即將推出／籌備中」特權標籤，一律退回標準未支援之紅燈警告，避免干擾使用者判斷。
2. **針對已啟用平台 (`enabled: true`) 實施明確之分級展示**：
   - 頂部狀態列：維持綠燈 `支援` 徽章；若當前分頁命中 `supportTier === 'BETA'` 平台，於狀態列附加 `Beta` 輔助標籤以校準使用者預期。
   - 展開式「支援清單」面板 (`supported-platforms-panel`)：分為 **「正式驗證支援 (7)」** 與 **「實驗性支援 Beta (11)」** 兩大區塊呈現，並於 Beta 區塊附註相容性回報引導，完整串接第 5.6 節 `PLATFORM_COMPAT` 問題回報機制。

#### 5.4.6 隱藏測試彩蛋 (Triple-Click Easter Egg) 與通用影片方案 (Generic Fallback)
為便於內部測試與先導體驗，系統實裝隱藏式全開開關：
1. **版本號 3 次連擊觸發**：使用者於 Popup 控制面板右上角之版本號標籤連續點擊 3 次，即可切換儲存旗標 `syncine_unlock_candidates`。
2. **全開預授權與通用模式**：解鎖狀態下，8 大預授權候選串流平台（LiTV、WeTV、Bilibili 國際版、Dailymotion、Hulu、Peacock、Paramount+、HBO GO）與手動透過 `activeTab` 點擊開啟之非官方站台（如 Anime1.me）轉為通用同步支援；背景自動分頁跳轉僅在具備 `activeTab` 手勢或預授權網域下生效。
3. **標準影片通用方案 (`findGenericVideoElement`)**：針對通用支援網站，Content Script 自動以 HTML5 `<video>` 元素的可見面積、播放時長與已載入來源進行智能探測，並調用原生 `play()`, `pause()`, `currentTime` 執行標準同步控制。

### 5.5 跨平台原生播放器安全控制適配器 (Cross-Platform Native Player Bridge Specification)

為徹底解決大型影音串流平台（如 Netflix、YouTube）採用 DASH/MSE 分片緩衝、DRM 授權保護或專屬狀態機所引發之控制遲滯與播放器崩潰問題，系統實施「雙層環境安全調用適配器 (Dual-Layer Bridge Adapter)」標準規範：

#### 5.5.1 執行環境職責分工 (World Isolation & Bridging Architecture)
1. **Isolated World (Content Script)**：
   - 負責房間狀態管理、P2P / Background 通訊、DOM 節點監視與通用事件捕捉。
   - 不得直接操作具備專屬播放引擎之 HTML5 `<video>` 元素（嚴禁直接賦值 `video.currentTime`、`video.play()`、`video.pause()`），改為派發具備安全資料結構之 `CustomEvent`。
2. **MAIN World (Dedicated Bridge Script)**：
   - 於 Manifest 宣告 `world: "MAIN"`, `run_at: "document_start"`，直接運行於目標頁面全域 JavaScript 執行環境。
   - 監聽自訂控制事件，直接調用平台官方內部 API，並於執行完畢後標記 `document.documentElement.dataset` 作為握手狀態回執。

#### 5.5.2 核心平台適配器標準實裝
1. **Netflix Cadmium Bridge (`netflix_bridge.ts`)**：
   - 監聽 `SYNCINE_NETFLIX_CMD`。
   - 透過 `window.netflix.appContext.state.playerApp.getAPI().videoPlayer` 調用 `seek(ms)`、`play()`、`pause()`。
   - 必須將秒數精確換算為毫秒 (`Math.floor(currentTime * 1000)`)，杜絕直接修改 `currentTime` 導致 Cadmium 崩潰。
2. **YouTube MoviePlayer Bridge (`youtube_bridge.ts`)**：
   - 監聽 `SYNCINE_YOUTUBE_CMD`。
   - 鎖定原生 `#movie_player` API：
     - **跳轉 (SEEK)**：呼叫 `player.seekTo(detail.currentTime, true)`，強制開啟 `allowSeekAhead` 預拉取遠端影音分片，杜絕黑屏卡頓。
     - **播放/暫停 (PLAY/PAUSE)**：呼叫原生 `player.playVideo()` 與 `player.pauseVideo()`，徹底繞過 Chrome Autoplay 阻攔與內部播放狀態脫節。
     - **倍速 (RATE)**：呼叫 `player.setPlaybackRate(detail.playbackRate)`。
   - **底層事件互斥防線**：
     - 在 Content Script 之 `pause` 監聽器中，嚴格設置 `if (video.seeking || isUserSeeking) return;`，阻斷 YouTube 進度條拖曳時底層瞬態暫停所外發的偽 `PAUSE` 廣播。
     - 跳轉狀態認定依據：`const isPaused = wasPlayingBeforeSeek ? false : targetVideo.paused;`，防止跳轉中斷播放。

### 5.6 行為級播放控制權衝突偵測與隱私安全診斷規範 (Playback Contention Detection & Zero-Permission Diagnostic Logging)

為防範使用者瀏覽器同時安裝其他同類同步擴充套件或第三方播放腳本，於同一支影片上搶奪控制權導致反覆拉扯、閃爍或使用者誤判故障，系統實施「**零額外權限之行為級衝突偵測與脫敏回報**」標準規範：

#### 5.6.1 最低權限與隱私零洩漏核心原則 (Zero-Permission & Privacy First)
1. **嚴禁新增權限與全域 Console 劫持**：
   - `manifest.json` 嚴禁加入 `management`、`debugger`、`<all_urls>` 或其他擴充套件列舉權限，確保舊用戶更新不受停用影響。
   - **禁止監聽、截取或上傳網頁原始 `console.log`/`console.warn`/`console.error`**，防範意外記錄頁面帳號、Token、播放網址查詢參數或第三方隱私訊息。
2. **純內部狀態機結構化紀錄**：
   - 衝突紀錄僅由 Syncine 內部狀態機 (`PlaybackContentionDetector`) 自行產生，欄位僅限：時間戳、平台 ID 與純網域（僅保留 `hostname`，徹底剝離 `pathname`/`search`/`hash`）、期望與觀測狀態翻轉（如 `PAUSED -> PLAY`）、距前次指令之毫秒差、近期有無使用者輸入標記、計數與角色/模式。
   - 全數紀錄皆須通過 `sanitizeLog` / `sanitizeIp` / `sanitizeDetails` 管線濾除敏感鍵值與識別碼（`roomId` 遮蔽中間碼）。

#### 5.6.2 行為級打架偵測與斷路器 (Ping-Pong Detector & Circuit Breaker)
1. **事件歸因**：被動監聽 `pointerdown` 與 `keydown` 時間戳作為「是否為使用者手動交互」之參考信號（**絕對不可用來阻擋鍵盤媒體鍵、子母畫面 PiP 或自動化測試正常播放操作**）。
2. **衝突門檻**：當 Syncine 剛執行完權限回滾或同步控制（`expectedState`），若於 6 秒滑動視窗內發生 $\ge 3$ 次間隔 $\le 2500\text{ms}$ 且無房主新指令之反向狀態跳變（例如剛強制暫停隨即被外部腳本拉回播放），即觸發衝突偵測 (`conflictDetected = true`)。
3. **斷路器保護 (Circuit Breaker)**：進入衝突狀態後，針對被連續搶奪之重複觀眾權限回滾實施漸進式冷卻退避（`2000ms`），避免每 400ms 互搶導致解碼器卡頓閃爍；**房主發出之任何新同步指令仍享有最高優先權即時執行，不影響正常同步功能**。

#### 5.6.3 跨模式統一診斷回報與 UI 非阻斷引導
- Background 維護跨模式（`DEFAULT` / `CUSTOM_IP` / `P2P`）通用脫敏事件環形緩衝區（FIFO 40 筆），與 Offscreen P2P 診斷日誌合併匯出至統一診斷報告 (`GET_P2P_DIAGNOSTIC` / `GET_DIAGNOSTIC_REPORT`)。
- 當偵測到衝突時，Content Script 透過 `BG_PLAYBACK_CONFLICT_DETECTED` 通知 Background 更新 `roomState.playbackConflict`，Popup 控制面板動態呈現溫和之琥珀色衝突提示橫幅，引導使用者停用同類擴充套件，並可一鍵「複製脫敏衝突報告」或「回報問題至 GitHub」。

#### 5.6.4 分類化問題回報契約、GitHub 統一格式與 UI 進入點規範 (目標版本: v2.11.0)
為使所有異常反應皆能精準歸檔並統一導向官方 GitHub Issues (`https://github.com/s9000008/Syncine/issues/new`) 處理，系統定義三大業務問題分類與標準化遙測格式：

1. **問題分類與 GitHub Label 映射 (`ReportCategory`)**：
   - **`PLATFORM_COMPAT`（平台支援與適配異常）**：支援網站無法偵測 `<video>`、選集／上下集連播失效、控制權衝突 (`ERR_PLAYBACK_CONTENTION`)、申請支援新串流平台。
     - Title：`[Platform Compat] <hostname> - <errorCode | 平台適配問題>` | Labels：`bug,compatibility`
   - **`SYNC_BEHAVIOR`（影音同步與房間異常）**：Play / Pause / Seek 未同步、心跳 5 秒容差未拉齊、緩衝／廣告保護異常、換集跳轉失敗、60 秒寬限回魂或 30 秒房主轉移異常。
     - Title：`[Sync Behavior] [<mode>] <errorCode | 同步行為異常>` | Labels：`bug,sync`
   - **`P2P_CONNECTION`（P2P 與網路連線異常）**：PeerJS 信令失敗 (`ERR_P2P_SIGNAL_FAILED`)、ICE 打洞逾時 (`ERR_P2P_TIMEOUT`)、連線中斷 (`ERR_P2P_CONNECTION_LOST`)、中繼或自架伺服器無法連線 (`ERR_SERVER_*`)。
     - Title：`[P2P Connection] <errorCode> 連線異常回報` | Labels：`bug,p2p`
   - **防無效誤報邊界**：`NON_REPORTABLE_ERROR_CODES`（如 `ERR_AUDIT_REJECTED`、`ERR_INVALID_CODE`、`ERR_ROOM_NOT_FOUND`、`ERR_ROOM_FULL` 等正常業務校驗提示）不主動呈現錯誤回報按鈕。

2. **GitHub Issue 統一 Markdown 報告骨架與分類專屬遙測**：
   - **共同基礎區段**：
     1. `### 📌 問題分類與現象描述`：回報類別（`ReportCategory`）、選填使用者簡述（經 `sanitizeLog` 脫敏，上限 200 字元）、重現步驟模板、預期與實際現象空白欄。
     2. `### 🧩 執行環境與系統摘要`：套件版本（`Syncine vX.Y.Z`）、瀏覽器與 OS 大類（不含精細指紋）、連線模式、房間角色與遮蔽後房號（`X7***B2`）、觸發代碼、ISO-8601 時間戳。
   - **分類專屬遙測區段 (`### 🔍 分類專屬診斷遙測`)**：
     - `PLATFORM_COMPAT`：僅保留目前分頁 `hostname`（**嚴禁夾帶 pathname / search / hash**）、`platformId` 與支援狀態（正式／通用彩蛋／未收錄）、`playbackConflict` 衝突狀態與近 10 筆 `CONTENTION` 事件。
     - `SYNC_BEHAVIOR`：房間成員狀態與近 15 筆 `SYNC` / `SESSION` / `CONTENTION` 背景狀態機脫敏事件軌跡（含 `deltaMs` 與狀態翻轉）。
     - `P2P_CONNECTION`：重試次數、`P2PStatus`、ICE 候選者計數摘要（`host` / `srflx` / `relay`）、近 15 筆 `p2pLogger` 分階段脫敏日誌與背景 `SESSION` 事件。
   - **URL 長度安全截斷與剪貼簿備援**：預填 URL 之 `body` 參數若超過 `3500` 字元，URL 內自動截斷日誌僅保留摘要與最後 8 筆關鍵事件（標記 `truncated: true`），同時仍將**完整未截斷脫敏報告**寫入剪貼簿並於 Popup 提示使用者可 `Ctrl+V` 補貼。
   - **GitHub 儲存庫配套**：於 `.github/ISSUE_TEMPLATE/` 建置對應範本（`platform-compat.yml`、`sync-behavior.yml`、`p2p-connection.yml`）以統一人工開單與擴充套件跳轉格式。

3. **Popup UI 五大回報進入點規範（1 常駐分流 ＋ 4 情境快捷）**：
   - **入口 1（常駐）— 底部 `footerFeedbackBtn`（「問題回報」）**：點擊開啟輕量級「回報分類選擇器」，提供上述 3 大分類單選與 1 欄選填簡述，送出後依選擇組裝對應格式並開啟 GitHub Issue。
   - **入口 2（情境）— `TabStatusBanner` 展開後之「支援平台清單」底部**：提供「回報此網站支援／適配問題」小型連結，點擊直接預選 `PLATFORM_COMPAT` 並自動注入當前分頁之脫敏 `hostname` 與 `platformId`。
   - **入口 3（情境）— `TabStatusBanner` 重連／斷線橫幅 (`RECONNECTING` / `DISCONNECTED`)**：橫幅右側配置「回報連線」快捷鈕，點擊直接預選 `P2P_CONNECTION`。
   - **入口 4（情境）— `ActiveRoomPanel` 房間狀態列**：提供低侵入性「同步異常？」快捷連結（系統未跳錯誤但體感不同步時使用），點擊開啟分類器並預設高亮 `SYNC_BEHAVIOR`。
   - **入口 5（自動分流）— `DiagnosticActions` 與 `ContentionAlertBanner`**：依 `lastErrorCode` 自動映射分類直達 GitHub（`ERR_P2P_*` / `ERR_SERVER_*` → `P2P_CONNECTION`；`ERR_PLAYBACK_CONTENTION` → `PLATFORM_COMPAT`；其餘同步異常 → `SYNC_BEHAVIOR`），無需二次選擇。

---

## 6. Chrome Extension MV3 限制與保活架構 (Keep-Alive)

由於 Chrome Manifest V3 的 Background Service Worker 會在不活動 30 秒後自動休眠，導致長連接中斷，AI 實作時必須包含以下**保活與工作階段還原機制**：

1. **Port 長連接保活**：當任何支援的影片網頁開啟且套件啟用時，Content Script 必須與 Background Script 建立 `chrome.runtime.connect({ name: "syncine-keepalive" })` 通道。只要此通道維持開啟狀態，Service Worker 就不會進入休眠。
2. **合規 Alarm 喚醒備援**：Background Script 僅於**活躍房間連線期間**註冊 `chrome.alarms`（週期 `periodInMinutes: 0.5`，符合 MV3 最小 0.5 分鐘規範），離開房間或連線結束後立即 `chrome.alarms.clear()`；觸發時必須先 `await ensureSessionHydrated()` 完成本機工作階段還原後，再執行本機連線狀態健康巡檢與重連補償（依賴 Socket.IO 內建 Engine.IO ping/pong，不向後端發送無接收端之冗餘自訂事件），防止 SW 冷啟動時誤清保活定時器。
3. **SW 喚醒非同步 Hydration 防競爭與工作階段生命週期隔離**：
   - 活躍房間狀態 (`syncine_active_session`) 統一持久化於 MV3 原生 **`chrome.storage.session`**（同次瀏覽器開啟期間跨 SW 休眠保留，關閉整個瀏覽器後自動由引擎清除），並附加 `lastActiveAt` 活躍時間戳；`chrome.runtime.onStartup` 啟動時同步清除任何舊版殘留於 `chrome.storage.local` 的 `syncine_active_session`、Badge 與 Alarm。所有依賴 `currentRoomState` 之關鍵訊息處理器（含 `BG_REDIRECT_ROOM`、`BG_NAVIGATE_TO_ROOM_VIDEO`、`BG_TOGGLE_PERMISSION`、`BG_REQUEST_INIT_SYNC`）及 `chrome.alarms.onAlarm` 巡檢均必須先 `await ensureSessionHydrated()`，且所有房內狀態異動均須呼叫 `persistRoomSession()`。
   - **中繼模式喚醒與斷線復連自動核銷 (BS-01)**：當 Service Worker 喚醒還原中繼工作階段（一律進入 `connectionStatus === 'RECONNECTING'`）或網路斷線後（`connectionStatus === 'DISCONNECTED'`）經由 `chrome.alarms`／Socket 重連新建連線時，**首次 `connect` 事件即必須維持 `connectionStatus = 'RECONNECTING'` 並主動發送 `JOIN_ROOM`（`isReconnecting: true`）核驗房間存活**（不可僅依 `connectCount > 1` 判斷，亦不可於收到 `JOIN_ROOM_SUCCESS` 前提前轉為 `'CONNECTED'` 避免出現短暫假連線綠燈或未入房假在線）；僅於收到 `JOIN_ROOM_SUCCESS` 確認房間存活後才轉移為 `'CONNECTED'` 並持久化。當收到伺服器回傳 `ERR_ROOM_NOT_FOUND` 或 `ERR_ROOM_CLOSED`（包含 `GET_ROOM_MEMBER_COUNT` 查無房間時主動回傳之 `ERR_ROOM_NOT_FOUND`），或喚醒復連失敗／逾時 8 秒未獲 `JOIN_ROOM_SUCCESS`，客戶端必須立即完成「清空 `roomState` 記憶體與 storage → `syncKeepAliveAlarm(false)` → 清除定時器 → `disconnectSocket(false)` 斷開無效 Socket → 廣播重置 UI 回首頁」。
   - **瀏覽器關閉、背景常駐與休眠四層清理防護 (BS-09)**：監聽 `chrome.windows.onRemoved`，當最後一個瀏覽器視窗關閉（`windows.length === 0`）時自動觸發優雅退房（P2P 通知對方 `ROOM_CLOSED`/`GUEST_LEFT`、中繼發送 `LEAVE_ROOM`）；斷線／重連超過 **3 分鐘 (`SESSION_STALE_TTL_MS = 180000`)** 未恢復活躍時自動靜默清除過期工作階段；開啟 Popup (`GET_ROOM_STATE`) 或 Alarm 巡檢時若為 P2P 模式且 `chrome.offscreen.hasDocument()` 為 `false`，立即清除殘留狀態回首頁。
   - 若還原之工作階段為 `P2P` 模式且底層 Peer 連線已隨休眠或斷網失效，應立即清理本地房間狀態並回到初始開房／入房畫面，避免房主誤以為仍在開房狀態；同時 Offscreen Peer 管理器於 `close()` 與 `OFFSCREEN_PEER_CREATE_ROOM` 建房時皆須強制重置／同步 `allowGuestControl`，於 `sendApprovalSignal()` 發送 `JOIN_APPROVED` 時必帶最新 `allowGuestControl` 供觀眾初始化權限，且 Offscreen `chrome.runtime.onMessage` 監聽器對未匹配之訊息一律回傳 `false`，杜絕 MV3 訊息通道掛起報錯。

---

## 7. 目標平台整合指南 (DOM 選擇器)

AI 在編寫 Content Script 時，請針對當前核心支援平台採用以下選擇器與注入策略：

### 7.1 YouTube
* **Video 選擇器**：`document.querySelector('video.html5-main-video')`
* **整合重點**：
  - YouTube 屬於 SPA（單頁應用）架構，切換影片時網頁不重新整理。必須監聽 `yt-navigate-finish` 事件，並搭配 `MutationObserver`，一旦偵測到 URL 改變，立即重新綁定 Video 監聽器。
  - **廣告過濾**：當頁面偵測到廣告元素（如 `.video-ads`、`.ytp-ad-player-overlay`）存在時，進入「廣告靜默狀態」，期間暫停發送與接收所有進度同步信號。

### 7.2 Bilibili (嗶哩嗶哩)
* **Video 選擇器**：`document.querySelector('.bpx-player-video-wrap video')`
* **整合重點**：影片 DOM 元素採非同步動態載入。Content Script 啟動時元素可能尚未生成，必須使用 `MutationObserver` 監聽父節點，直到目標 `<video>` 出現在 DOM 中再行綁定。

---

### 7.3 Netflix
* **Video 選擇器**：`document.querySelector('video')`
* **原生播放器控制**：透過 Main World Bridge 調用 `netflix.appContext.state.playerApp.getAPI().videoPlayer.getVideoPlayerBySessionId(...)`。
* **整合重點**：
  - 由於 React 內部合成事件封鎖，直接修改 `video.currentTime` 不會生效，必須使用 Bridge 調用 `player.seek(ms)`。
  - 下一集按鈕：`[data-uia="control-next"]`、`[data-uia*="next-episode"]`、`.button-nfVideos-next`。
  - 劇集選集面板：`[data-uia="control-episodes"]`。

### 7.4 播放清單與上下集按鈕選擇器與適配器規範 (Platform Adapters & DOM Selectors)
Content Script 採模組化 `VideoPlatformAdapter` 架構（`extension/src/content/adapters/`），各平台定義獨立的網域比對 (`matchesUrl`)、影片探測 (`findVideo`)、廣告檢查 (`isAdPlaying`)、連播支援偵測 (`isPlaylistSupported`) 與點擊選擇器 (`playlistClickSelectors`)，嚴格確保泛用 CSS class 不得跨站誤觸：

| 平台 | 清單/選集容器能力偵測選擇器 | 下一部 / 下一集按鈕選擇器 |
| :--- | :--- | :--- |
| **YouTube** | `ytd-playlist-panel-renderer, #playlist, .ytd-playlist-panel-renderer, #playlist-items` | `.ytp-next-button, .ytp-prev-button, ytd-playlist-panel-video-renderer, .ytp-autonav-endscreen-upnext-button` |
| **Bilibili** | `#multi_page, .multi-page-v1, .cur-list, .ep-list-wrapper, .section-ep-wrapper, .video-pod, .video-pod__list, .base-video-sections-v1, .video-sections-content-list, .bpx-player-ctrl-eplist, [class*="EpisodeVirtualList_"]`（含 `/bangumi/play/`、`/list/`、`URLSearchParams.has('p'/'P')` 路由；不將 `.bpx-player-ctrl-next` 列入容器能力判定以維持單部影片防誤跳守衛） | `.bpx-player-ctrl-next, .bpx-player-ctrl-prev, .bpx-player-ctrl-eplist li, .bpx-player-ctrl-eplist-multi-menu-item, .bpx-player-ctrl-eplist-flat-item, .bpx-player-ctrl-btn-next, .bpx-player-ctrl-btn-prev, .squirtle-video-next, .squirtle-video-prev, .ep-item, a[href*="/bangumi/play/ep"], .section-ep-wrapper li, #multi_page .cur-list li, .multi-page-v1 .cur-list li, .part-item, .video-pod__item, .pod-item, .video-sections-item, .action-list-item, .multip-list-item, .multip-list-item-inner, .singlep-list-item-inner`（忽略右側推薦 `.rec-list .video-page-card-small, .next-play .video-page-card-small` 且不直接匹配外層 `.bpx-player-ctrl-eplist` 展開鈕） |
| **Niconico** (`niconico`) | `[class*="Playlist"], [class*="Series"], [data-anchor-area="playlist"], [data-anchor-area="next_video"], [data-anchor-area="prev_video"], [aria-label*="Next" i]` | `[data-anchor-area="next_video"], [data-anchor-area="prev_video"], [aria-label*="次の動画"], [aria-label*="前の動画"], [aria-label*="Next" i], [aria-label*="Previous" i], [class*="Series"] a, [class*="Playlist"] a` |
| **CATCHPLAY+** (`catchplay`) | `.episode-list, [class*="episode" i], [data-testid*="episode"]` | `.episode-item, .next-episode, [class*="episode" i], [aria-label*="Next" i], [aria-label*="下一集"]` |
| **Netflix** (`netflix`) | `[data-uia="control-episodes"], [data-uia*="postplay"]` | `[data-uia="control-next"], [data-uia*="next-episode"], .button-nfVideos-next, [data-uia="next-episode-seamless-button"]` |
| **巴哈姆特動畫瘋** (`gamer`) | `section.season, .ani-tabs, .season ul li, .ani-episode__item, .ani-control__btn--next` | `.ani-control__btn--next, section.season a, .ani-tabs a, .season ul li a, .ani-episode__item a` |
| **Vimeo** (`vimeo`) | `.playlist-container, .showcase-item, .vp-teleport-tray` | `[aria-label*="Next video"], .vp-teleport-tray a, .showcase-item a` |
| **Twitch** (`twitch`) | `[data-a-target="collection-item"], [data-a-target="player-next-video-button"]` | `[data-a-target="player-next-video-button"], [data-a-target="collection-item"]` |
| **Disney+** (`disney`) | Shadow DOM 穿透查詢：`[data-testid*="next-episode"], [data-testid*="up-next"], [data-testid="episode-card"], [data-testid*="episode-card"], .up-next-card` | `e.composedPath()` 穿透 Shadow DOM：`[data-testid*="next-episode"], [data-testid*="up-next"], [data-testid="episode-card"], [data-testid*="episode-card"], .up-next-card, [aria-label*="Next Episode" i], [aria-label*="下一集"]` |
| **Prime Video** (`prime`) | `[data-testid="next-episode-button"], .next-episode, .dv-player-next-episode, .nextUpCard, [data-testid*="episode-list"], [data-automation-id*="ep-"]` | `[data-testid="next-episode-button"], .next-episode, .dv-player-next-episode, .nextUpCard, [data-testid*="episode-list"] a, [data-automation-id*="ep-"], [data-testid="episode-item"], [aria-label*="Next Episode" i], [aria-label*="下一集"]` |
| **MyVideo** | `.episode-item, .episode_list, .drama-episode, .season-list` | `.episode-item, .drama-episode, .season-list a, .episode_list a` |
| **LINE TV** | `.eps-item, .ep-btn, [data-testid="next-episode"], .episode_li, .eps_item` | `.eps-item, .ep-btn, [data-testid="next-episode"], .episode_li, .eps_item` |
| **KKTV** | `.play-series-item, .next-episode-btn, .series-item, [data-testid*="next-episode"]` | `.play-series-item, .next-episode-btn, .series-item, [data-testid*="next-episode"]` |
| **Crunchyroll** | `[data-t="next-episode-btn"], .playable-card, [data-t="episode-card"], .next-episode-btn` | `[data-t="next-episode-btn"], .playable-card, [data-t="episode-card"], .next-episode-btn` |
| **遠傳 friDay 影音** | `.episode-item, .drama-item, .item-episode, [data-episode]` | `.episode-item, .drama-item, .item-episode, [data-episode]` |
| **Max (HBO Max)** | `[data-testid*="next-episode"], [data-testid*="up-next"], [aria-label*="Next Episode"]` | `[data-testid*="next-episode"], [data-testid*="up-next"], [aria-label*="Next Episode"]` |
| **愛奇藝 (iQIYI)** | `.album-item, .episode-item, .iqp-btn-next, [data-player-hook="next-btn"]` | `.album-item, .episode-item, .iqp-btn-next, [data-player-hook="next-btn"]` |
| **Apple TV+** | `[data-testid*="next-episode"], .upstream-next-item, [aria-label*="Next Episode"]` | `[data-testid*="next-episode"], .upstream-next-item, [aria-label*="Next Episode"]` |

---

## 8. 通訊協定與信令規格 (Protocol Schema)

請嚴格按照 `shared/protocol.ts` 定義之以下 TypeScript 型別來實作前後端與 P2P 通訊及嚴格欄位校驗邏輯：

```typescript
// 連線模式列舉
export type ConnectionMode = 'DEFAULT' | 'CUSTOM_IP' | 'P2P';

// 分享碼解析結果結構 (全版本向下相容)
export type DetectedShareCodeType = 'P2P' | 'DEFAULT' | 'CUSTOM_IP' | 'LEGACY_RAW' | 'LEGACY_COMPOSITE';

export interface ParsedConnectionInfo {
  roomId: string;             // 6 碼大寫 Room ID (例如 "IW7OL7")
  mode: ConnectionMode;       // 判定之連線模式
  serverUrl: string;          // 目標伺服器網址 (一律填值；P2P 時保留預設或空值佔位)
  isLegacy: boolean;          // 是否為舊版格式 (無前綴純 6 碼或舊版複合碼)
  detectedType: DetectedShareCodeType;
}

export type SyncineEvent =
  | 'CREATE_ROOM'
  | 'CREATE_ROOM_SUCCESS'
  | 'JOIN_ROOM'
  | 'JOIN_ROOM_SUCCESS'
  | 'LEAVE_ROOM'
  | 'REQUEST_CURRENT_STATE'
  | 'REQUEST_INIT_SYNC'
  | 'SYNC_STATE'
  | 'SYNC_SEQ_ACK'
  | 'REDIRECT_ROOM'
  | 'TOGGLE_PERMISSION'
  | 'GET_ROOM_MEMBER_COUNT'
  | 'MEMBER_COUNT_UPDATED'
  | 'HOST_CHANGED'
  | 'HOST_PRIVILEGE_GRANTED'
  | 'ERROR';

export interface SyncData {
  action: 'PLAY' | 'PAUSE' | 'SEEK' | 'HEARTBEAT';
  currentTime: number;   // 必須為有限數值且 >= 0
  timestamp: number;     // 發送端 Date.now()
  paused?: boolean;      // 播放/暫停旗標
  playbackRate?: number; // 倍速限制範圍: 0.25 <= playbackRate <= 4.0
  videoUrl?: string;     // 標準化目標影片網址
  seq?: number;          // 選填：房間權威單調狀態序號（防乒乓震盪與過期心跳覆寫）
}

export interface SyncSeqAckMsg {
  roomId?: string;
  seq: number;
  action?: 'PLAY' | 'PAUSE' | 'SEEK';
  currentTime?: number;
  paused?: boolean;
}

// 嚴格執行期 Payload 校驗與白名單欄位清理 (前後端共用)
export function validateSyncData(raw: unknown, isHost: boolean): SyncData | null;

// 1. 建立房間請求 (Client -> Server)
export interface CreateRoomReq {
  userId: string;
  currentUrl: string;
  mode: ConnectionMode;
  allowUniversal?: boolean;
  language?: string; // 選填，長度 <= 10，僅供伺服器運行日誌統計，不廣播給其他成員
  allowGuestControl?: boolean; // 選填，建房時預設是否允許觀眾控制播放/暫停
}

// 2. 建立房間成功 (Server -> Client) — 前端依 mode / serverUrl 組裝分享碼
export interface CreateRoomRes {
  roomId: string;
  allowGuestControl: boolean;
  resumeToken: string; // 房主專屬安全憑證，防冒名劫持
}

// 3. 加入房間請求 (Client -> Server)
export interface JoinRoomReq {
  roomId: string;
  userId: string;
  allowUniversal?: boolean;
  isReconnecting?: boolean; // 斷線回魂標記（觸發房主以被動 HEARTBEAT 容差對齊）
  resumeToken?: string;     // 斷線回魂申領房主權限之憑證
  language?: string;        // 選填，BCP 47 長度 <= 10，僅供伺服器運行日誌觀測，絕不廣播給其他成員
}

// 4. 加入房間成功 (Server -> Client)
export interface JoinRoomRes {
  roomId: string;
  isHost: boolean;
  allowGuestControl: boolean;
  currentUrl: string;
  memberCount: number;
  resumeToken?: string; // 僅當以房主身分回魂時回傳
}

// 5. 狀態同步信號 (Client <-> Server)
export interface SyncStateMsg {
  roomId: string;
  targetGuestSocketId?: string;
  data: SyncData;
}

// 6. 強制網頁跳轉廣播 (Host -> Server -> Guest)
export interface RedirectRoomMsg {
  roomId: string;
  targetUrl: string;
}

// 7. 房主權限變更廣播
export interface TogglePermissionMsg {
  roomId: string;
  allowGuestControl: boolean;
}

// 8. P2P DataChannel 專屬信令聯合型別
export type P2PDataMessage =
  | { type: 'JOIN_REQUEST'; guestName: string; timestamp?: number }
  | { type: 'JOIN_APPROVED'; roomId: string; currentUrl: string; allowGuestControl: boolean; memberCount: number }
  | { type: 'JOIN_REJECTED'; reason: string }
  | { type: 'REQUEST_INIT_SYNC' }
  | { type: 'REQUEST_CURRENT_STATE' }
  | { type: 'SYNC_STATE'; data: SyncData }
  | { type: 'SYNC_SEQ_ACK'; seq: number; action?: 'PLAY' | 'PAUSE' | 'SEEK'; currentTime?: number; paused?: boolean }
  | { type: 'REDIRECT_ROOM'; targetUrl: string }
  | { type: 'TOGGLE_PERMISSION'; allowGuestControl: boolean }
  | { type: 'ROOM_CLOSED'; reason?: 'HOST_LEFT' }
  | { type: 'GUEST_LEFT' }
  | { type: 'MEMBER_COUNT_UPDATE'; count: number };

// 9. 分類化問題回報與診斷匯出契約 (v2.11.0 規格)
export type ReportCategory = 'PLATFORM_COMPAT' | 'SYNC_BEHAVIOR' | 'P2P_CONNECTION';

export interface DiagnosticReportRequestPayload {
  category?: ReportCategory; // 未指定時由 Background 依 errorCode 自動推斷
  errorCode?: string;
  hostname?: string;         // 僅限純網域 (不含 path/query/hash)
  platformId?: string;
  isSupportedSite?: boolean;
  userSummary?: string;      // 選填一句話現象簡述 (經 sanitizeLog 處理，上限 200 字元)
}

export interface UnifiedDiagnosticReport {
  category: ReportCategory;
  markdownReport: string;    // 完整脫敏 Markdown (供寫入剪貼簿)
  githubIssueUrl: string;    // 含長度安全截斷保護之 GitHub pre-filled URL
  errorCode: string;
  contentionDetected: boolean;
  truncated?: boolean;       // 當 URL body 超過 3500 字元自動精簡時標記為 true
}

// 10. 擴充套件內部觀眾一鍵前往房主目標影片訊息契約 (v2.11.1 規格)
// 邊界規範：僅限觀眾本機當前分頁經 isUrlAllowed 白名單驗證後執行 verifyAndRedirect 本地導航，嚴禁向全房廣播 REDIRECT_ROOM
export interface NavigateToRoomVideoMsg {
  type: 'BG_NAVIGATE_TO_ROOM_VIDEO';
}

export interface NavigateToRoomVideoRes {
  success: boolean;
  targetUrl?: string;
  error?: string;
  code?: string;
}
```

---

## 9. 異常處理與短中期優化項目

### 9.1 核心異常邊界條件 (已實裝覆蓋)
* [x] **緩衝卡頓處理（僅房主觸發，v2.3.1 修訂）**：
    1. **觸發條件**：僅當 **房主 (Host)** 的 `<video>` 觸發 `waiting` (Buffering) 並持續超過 5 秒（防抖，且非廣告期間、非程式化操作）時，向房間發送 `PAUSE`，讓全房等待房主，避免觀眾進度領先過多。
    2. **觀眾端卡頓不外發任何指令**（含已獲授權操作之觀眾）：觀眾自身網路卡頓僅在本機緩衝，不得暫停全房；落後進度由心跳之 5 秒容差機制校正。
    3. **心跳一致性**：房主處於「已確認卡頓」期間，心跳 `HEARTBEAT.paused` 一律回報 `true`，避免觀眾被下一次心跳（`paused:false`）立即恢復播放而使暫停失效。
    4. **自動恢復**：房主影片恢復（`playing` 事件）且未被手動暫停時，房主主動發送一次 `PLAY`（附當前 `currentTime`）以恢復全房；若房主於卡頓期間手動暫停，則不發送 `PLAY`。
* [x] **時間軸跳轉對齊**：主動 SEEK 事件除校準時間戳外，雙向同步發送端之 `paused` 狀態，避免跳轉後接收端定格暫停。
* [x] **伺服器執行期異常防護與邊界驗證 (P0 防崩潰)**：全面以 `safeHandler` 包裝所有 Socket 事件回呼函式，嚴格校驗 Payload 為非空物件，並配置全域 `uncaughtException` 與 `unhandledRejection` 保護，防止單一惡意/畸形封包崩潰整個 Node.js 伺服器程序。
* [x] **嚴格房間隔離與防跨房廣播注入 (P0 房間安全)**：伺服器處理 `SYNC_STATE`、`REDIRECT_ROOM`、`TOGGLE_PERMISSION` 與信令轉發時，一律以 `socketToRoom` 映射為唯一房間真理來源，嚴格比對客戶端上報之 `roomId`；若帶有 `targetGuestSocketId`，必須確認目標連線同處於同一房間，徹底杜絕跨房操作與指令注入。
* [x] **P2P 多人連線競爭修復與雙階段逾時機制 (P0 連線穩定)**：觀眾端修復核准狀態輪詢，握手逾時為 **10 秒**（支援最多 2 次指數退避重試，間隔 1.5s / 3s），連線建立後等待房主審核逾時為 **15 秒**；逾時主動觸發 `ERR_P2P_TIMEOUT` 解鎖介面轉圈並引導改用中繼模式。房主端待審佇列容量上限 30 筆，一律以房主本機接收時間 (`receivedAt`) 判定 30 秒逾期清理，且每筆核准僅單次確定送出 `JOIN_APPROVED`。
* [x] **P2P 房主權威與特權指令安全過濾 (P0 權限防禦)**：房主端 Offscreen Document 監聽觀眾 DataChannel 時，嚴格丟棄任何觀眾發起之 `REDIRECT_ROOM` 與 `TOGGLE_PERMISSION` 特權指令；當房主關閉「允許觀眾操作」時，一律丟棄觀眾之播放動作（PLAY/PAUSE/SEEK），確保房主權威不被繞過。
* [x] **房主身分識別防劫持 (P1 resumeToken 機制)**：伺服器建房時簽發不可預測之安全憑證 `resumeToken`，僅房主本地持有；斷線重連寬限期 (Grace Period) 內，客戶端必須攜帶有效之 `resumeToken` 方可重申房主身分，若無 Token 或 Token 不符則一律降級為普通觀眾；原房主離線逾時轉移新房主時，透過私有事件 `HOST_PRIVILEGE_GRANTED` 獨立發送新 Token 給繼任房主，徹底杜絕公開 `userId` 冒名劫持。
* [x] **密碼學安全隨機亂數 (P1 加密安全)**：後端房號生成全面淘汰 `Math.random()` 改採 Node.js 原生 `crypto.randomInt`；擴充套件端房號與使用者識別碼改採 Web Crypto API `crypto.getRandomValues()`，根除可預測亂數與碰撞風險。
* [x] **伺服器雙維度頻率限制、全域房間上限與防洪保護 (P1/P2 Rate Limiting)**：
    1. **高頻播放同步限流**：`SYNC_STATE` 限制單一 Socket 每秒最多 15 次，超限靜默丟棄 (Silent Drop)，杜絕巨量播放進度廣播風暴。
    2. **低頻敏感操作限流**：`CREATE_ROOM` / `JOIN_ROOM` 限制單一 Socket 及單一來源 IP 10 秒內最多 6 次（防範斷線重連換 `socket.id` 繞過），超限即時拋出 `ERR_RATE_LIMITED`。
    3. **惡意攻擊強制斷線與全域房間上限**：若單一 Socket 或來源 IP 於 1 秒內累積請求突破 50 次（或同 IP 併發建立過多連線），伺服器判定為惡意 DoS 攻擊並主動強制斷開 (`socket.disconnect(true)`)；`RoomManager` 強制實施全域 `MAX_ROOMS`（預設 1,000）保護 256MB 容器記憶體，超過上限拒絕建房並回傳 `ERR_ROOM_FULL`。
* [x] **WebRTC P2P ICE 連線失敗重試與備援機制 (P1 ICE Retry)**：
    1. **多重 STUN 伺服器節點池**：配置 Google 與 Cloudflare 多組 STUN 伺服器，提升受限 NAT 網絡下 Candidate 收集成功率。
    2. **指數退避重試狀態機**：觀眾端握手超時或 ICE 連線失敗時觸發自動重試（最多 2 次，間隔 1.5s / 3s），重試期間保持介面連線狀態同步。
    3. **友好引導降級**：重試耗盡仍無法打洞穿透時，回報 `ERR_P2P_TIMEOUT` 並引導使用者切換至預設伺服器或自架主機模式。
* [x] **P2P 結構化診斷日誌與 GitHub Issue 一鍵回報 (P1 觀測與隱私安全)**：
    1. **環形記憶體日誌緩衝區**：Offscreen Document 維護長度固定為 60 筆之記憶體 FIFO 佇列，嚴格追蹤 PeerJS 初始化、STUN 探測、信令握手、DataChannel 開啟與重試階段之結構化事件。
    2. **開源隱私零洩漏脫敏 (Privacy First)**：匯出前強制將所有 IPv4（遮蔽後兩段如 `192.168.*.*`）、IPv6、Token 與識別碼（`roomId`、`peerId`、`userId`、`requestId` 遮蔽中間碼如 `WN***RQ`）進行遮蔽清毒，僅記錄 Candidate 類型（host/srflx/relay）與協定。
    3. **GitHub Issue 預填與剪貼簿備援**：連線異常時於 Popup 動態呈現「回報問題至 GitHub」與「複製診斷報告」按鈕（若為房主主動拒絕入房申請 `ERR_AUDIT_REJECTED`，屬正常權限決策，不提供錯誤回報按鈕），點擊後自動生成結構化 Markdown 報告、預填 Issue 標題/標籤並新開分頁，同時複製至剪貼簿，兼具極致安全性與無摩擦回報體驗。
* [x] **廣告干擾隔離**：在 YouTube 等平台廣告播放期間，嚴格暫停發送與接收同步事件，避免廣告時長干擾正片進度。
* [x] **斷線重連機制**：`socket.io` 實作指數型退避重連；重連成功後自動攜帶 Room ID 重新註冊。
* [x] **房主離線處理**：當 Host 斷線超過 30 秒未恢復，通知房間成員並升級加入時間最早之 Guest 為新房主。

### 9.2 短中期優化項目 (Short-to-Medium Term Optimizations)
1. **突發斷線恢復機制 (Auto-Reconnection & Grace Period)**：
   - 透過 `chrome.storage.local` 本地持久化工作階段（Session Persistence），防範瀏覽器重啟或 SW 休眠遺失房號。
   - 伺服器端實施「主動退房立即銷毀」與「非預期突發斷線 60 秒保留寬限期 (Grace Period)」，在寬限期內原房成員重新連線即自動取消消滅計時器，實現平滑無感「回魂」。
2. **Log 資訊注入攻擊防護 (Log Injection Defense)**：
   - 前後端全面配置日誌清毒輔助函式（`sanitizeLog`），對使用者傳入之 `userId`, `roomId`, `targetUrl`, `reason` 等欄位徹底過濾 CRLF 換行符（`\r\n`）與不可見控制字元，防止偽造日誌行（Log Forging / CRLF Injection）與終端機轉義攻擊，並設定最大截斷長度防止日誌爆破。
3. **客戶端中繼伺服器按需連線狀態確認 (On-Demand Connectivity Healthcheck)**：
   - 僅當使用者於控制面板切換至「預設中繼伺服器 (`DEFAULT`)」模式時，才發送非同步 `/health` 健康探測，即時回饋「線上就緒」或「連線異常」狀態；在預設 P2P 與自架主機模式下絕不發送非必要背景 HTTP 請求。
4. **客戶端連線模式動態顯示與精簡房內操作**：
   - 於面板右下角動態顯示當前連線模式（`WebRTC P2P` / `官方中繼` / `自架主機`）。
   - 於 P2P 模式說明卡片提供防火牆受阻時改用預設中繼伺服器之清晰指引；房內介面精簡為單一明確之「離開房間」按鈕，移除冗餘技術提示與重複按鈕。
5. **控制面板多語系文字自適應與懸停提示 (UI Text Truncation & Hover Tooltip)**：
   - 針對 380px 面板寬度精簡各語系分頁提示文案，避免固定寬度下字串截斷，並搭配 HTML `title` 懸停提示呈現完整說明。
6. **網站支援燈號狀態指示、內建支援清單與商店導流系統 (Site Support Traffic Light, Built-in Platform List & Store Feedback)**：
   - **單一真理來源燈號標記与可展開支援清單**：全面以 `platforms.ts` 中央註冊表判定支援狀態，當目前分頁為 18 大正式支援平台（或彩蛋解鎖之通用模式平台）之有效播放頁時顯示高亮綠燈與 `[支援]` 徽章；其餘頁面一律顯示紅燈與 `[不支援]` 徽章。點擊分頁狀態橫幅可展開套件內建之「主要支援網站清單」面板（動態列出 18 大正式支援平台並高亮當前所在平台）。
   - **版本號游標懸停提示 (Version Badge Hover Hint)**：當游標移至面板頂部版本號徽章時，即時於介面文字與懸停提示 (`versionHoverHint`) 顯示「連點 3 下可切換實驗性通用網站支援模式」之操作指引。
   - **官方商店導流**：點擊面板底部引擎支援標籤（`Syncine • YouTube / Netflix / Bilibili 與更多`），導向官方純淨 Chrome 線上應用程式商店頁面（不含任何個人帳號或語系尾綴參數）。
   - **左下角空間極簡化問題回報按鈕**：面板左下角配置低侵入性「`問題回報`」按鈕，並依第 5.6.4 節規格提供分類分流（`PLATFORM_COMPAT` / `SYNC_BEHAVIOR` / `P2P_CONNECTION`）與多情境快捷進入點，統一導向 GitHub Issue 並自動整合本機脫敏診斷報告。

7. **bfcache 頁面快取生命週期適配與沙盒 iframe 注入防護 (bfcache & Sandbox iframe Isolation)**：
   - **全域停用 `all_frames` 與 `match_about_blank`（具跨網域播放器單一特例）**：主 Content Script 一律設定 `all_frames: false` 僅注入頂層視窗，避免注入廣告或沙盒 iframe 觸發 `Unsafe attempt to load URL`；僅針對跨網域嵌入式播放器 `https://static.crunchyroll.com/*` 設定顯式特例 `all_frames: true`（由 `isAllowedPlayerFrame()` 嚴格限定來源）。
   - **Page Lifecycle API (bfcache)**：監聽 `pagehide` 與 `pageshow` 事件。在分頁進入快退快進快取（bfcache）時主動中斷長連接 Port，喚醒時自動重連並恢復房間最新狀態。
   - **主動捕捉 `chrome.runtime.lastError`**：於 `port.onDisconnect` 與後端訊息回呼中顯式存取 `lastError`，消除瀏覽器未捕捉異常警示。

8. **中繼工作階段一致性、跨瀏覽器同步與生命週期防護業務驗收基準 (Session Consistency, Cross-Browser Sync & Lifecycle Defense - v2.12.0, BS-01 ~ BS-09)**：
   - **BS-01（P0-1 中繼喚醒與斷線復連自動核銷）**：SW 喚醒還原中繼工作階段（`RECONNECTING`）或斷線後（`DISCONNECTED`）經由 Alarm／重連新建連線時，首連皆須維持 `RECONNECTING` 並發送 `JOIN_ROOM (isReconnecting: true)` 核驗存活，僅於收到 `JOIN_ROOM_SUCCESS` 後才轉為 `CONNECTED` 並持久化；`chrome.alarms.onAlarm` 巡檢前必先等待 `ensureSessionHydrated()`；`GET_ROOM_MEMBER_COUNT` 查無房間時伺服器亦須回傳 `ERR_ROOM_NOT_FOUND`。收到 `ERR_ROOM_NOT_FOUND` / `ERR_ROOM_CLOSED` 後，須完成「清空記憶體與 storage → `syncKeepAliveAlarm(false)` → 清除定時器 → 斷開 Socket → 廣播重置 UI 回首頁」。
   - **BS-02（P0-3 同房同用戶唯一連線去重）**：同一房間內同一 `userId` 同時僅允許 1 條有效 `socketId`（Host 與 Guest 皆適用），置換不計入 `MAX_ROOM_MEMBERS` 上限阻擋，且被移除之舊 `socketId`（由伺服器主動移除 `room.members` 與 `socketToRoom` 並執行 `leave(room.roomId)`）後續斷線不可觸發寬限倒數或人數扣減。當發生同 `userId` 連線置換（`evictedSocketIds.length > 0`）時，略過 `MEMBER_JOINED` 廣播，僅維持 `MEMBER_COUNT_UPDATED` 校準與 `REQUEST_CURRENT_STATE`（若為 Guest）狀態拉取。**安全邊界**：未持有效 `resumeToken` 冒用 `hostUserId` 者強制降級為 Guest，絕不可踢除線上真房主。
   - **BS-03（P0-2 強制同步當前分頁回饋與冷卻）**：僅當房主停留在有效支援之 HTTP/HTTPS 影片播放頁（非 `isNonVideoBrowsePage`）時按鈕可用；不符條件時按鈕呈 `disabled` 並顯示引導文案。觸發 `BG_REDIRECT_ROOM` 成功後顯示「`同步中... → ✓ 已同步至房間（附純網域/集數摘要）`」並執行 **2 秒防連點冷卻**；失敗則即時解鎖並顯示標準 ReturnCode。
   - **BS-04（P1-1 房內目標影片展示與觀眾一鍵導航）**：房內面板僅顯示脫敏目標影片摘要（平台名/網域＋短 ID，嚴禁含 query token），未鎖定影片時顯示待機引導（「等待房主開啟影片分頁」）。僅當 `!isHost`、房間已鎖定有效影片、且觀眾 `getVideoIdentifier(activeTabUrl) !== getVideoIdentifier(roomState.currentUrl)` 時，顯示「前往房主目前的影片」按鈕；點擊僅執行 `BG_NAVIGATE_TO_ROOM_VIDEO` 本機白名單導航（經 `isUrlAllowed` + `await verifyAndRedirect`），絕不廣播 `REDIRECT_ROOM`。`verifyAndRedirect` 必須透過 `chrome.tabs.query({ active: true, lastFocusedWindow: true })` 精準定位焦點視窗活躍分頁，切換既有目標分頁時同步聚焦對應視窗，並於 `tabs.update` 失敗（如特殊內部頁受限）時自動降級 `chrome.tabs.create`；P2P 收到 `REDIRECT_ROOM` 與房主 `HEARTBEAT` 合法 `videoUrl` 時須同步更新 `currentRoomState.currentUrl` 並通知 Popup。
   - **BS-05（P1-2 Bilibili 新版選集連播補強）**：涵蓋 `/bangumi/play/`、`/list/`、`?p=` 及新版 `.video-pod` / `.base-video-sections-v1` 等選集結構；嚴格維持單部獨立影片不誤觸發房間跳轉守衛。
   - **BS-06（P2-1 預設允許觀眾控制偏好與向下相容）**：建房分頁記憶 `syncine_default_allow_guest_control`（預設 `false`）；P2P 模式於 `close()` 重置 `allowGuestControl = false`，於 `OFFSCREEN_PEER_CREATE_ROOM` 與 Background 雙向同步 `OFFSCREEN_UPDATE_PERMISSION`（含 `true` 與 `false`），並於 `JOIN_APPROVED` → `BG_P2P_GUEST_APPROVED` 完整傳遞 `allowGuestControl` 至觀眾端；Relay 模式支援建房參數初始化且於舊版伺服器回傳 `false` 時自動補發 `TOGGLE_PERMISSION(true)`，同時於 `TOGGLE_PERMISSION` 事件同步通知 Popup 更新開關狀態。
   - **BS-07（跨瀏覽器 Edge / P2P 通道衛生與巴哈姆特動畫瘋防廣告誤判）**：Offscreen `onMessage` 監聽器僅針對非同步 `OFFSCREEN_PEER_CREATE_ROOM` / `OFFSCREEN_PEER_JOIN_ROOM` 與優雅退房 `OFFSCREEN_CLOSE_P2P` 回傳 `true`，其餘同步與非 Offscreen 訊息皆回傳 `false`，且 Content Script 所有 `chrome.runtime.sendMessage` 皆採 Promise 安全捕捉；巴哈姆特動畫瘋適配器 (`bahamutAdapter`) 啟用 `enablePlayCaptureLock` 過濾廣告 `<video>`，且 `isAdPlaying()` 須在 `#ani_video.vjs-ad-playing` 同時核驗主正片是否已正常播放或廣告容器可見，避免 Edge 追蹤防護攔截廣告腳本（HTTP 401/303）後殘留 `vjs-ad-playing` 造成單向同步失靈；Watchdog 若偵測當前 `targetVideo` 無媒體來源或落入廣告容器，自動切換至有效正片 `<video>`。
   - **BS-08（P2P 手動優雅退房與零誤報保護）**：房主點擊「離開房間 (`BG_LEAVE_ROOM`)」時，Offscreen 必先對所有活躍連線與待審核連線廣播 `{ type: 'ROOM_CLOSED', reason: 'HOST_LEFT' }` 並預留短暫封包沖刷緩衝後才銷毀連線與 Offscreen Document；`close()` 必先清空 `this.peer` 與 `this.guestConnection` 參照再呼叫 `destroy()`/`close()`，杜絕退房者自身誤觸 `ERR_P2P_CONNECTION_LOST`。觀眾收到 `ROOM_CLOSED` 後立即自動退房清空狀態並以溫和提示樣式顯示 `ERR_ROOM_CLOSED`（屬於 `NON_REPORTABLE_ERROR_CODES`，嚴禁顯示 GitHub 問題回報或診斷複製按鈕）；觀眾手動退房亦先發送 `{ type: 'GUEST_LEFT' }` 讓房主即時扣減在線人數，雙方皆不觸發異常回報。
   - **BS-09（瀏覽器關閉、背景常駐與休眠後幽靈工作階段四層防護）**：(1) 活躍房間改存 MV3 `chrome.storage.session` 並於 `chrome.runtime.onStartup` 清理舊版磁碟殘留，確保重開瀏覽器必回乾淨首頁；(2) 監聽 `chrome.windows.onRemoved`，最後一個瀏覽器視窗關閉時自動執行優雅退房（解決 Edge 背景常駐／Startup Boost）；(3) 維護 `lastActiveAt` 時間戳，斷線／休眠逾 **3 分鐘 (`180000ms`)** 或 P2P `hasOffscreenDocument() === false` 時靜默核銷幽靈房間；(4) 中繼喚醒還原若首連失敗或送出 `JOIN_ROOM` 後 **8 秒內**未獲 `JOIN_ROOM_SUCCESS` 即自動放棄並靜默回首頁，不觸發異常回報。
   - **BS-10（中繼模式目標影片雙向校準、初始化拉取收斂與回魂容差對齊）**：
     1. **伺服器 `currentUrl` 自動回寫**：當房主發送合法 `SYNC_STATE` 且 `actualRoom.currentUrl` 為空或屬非影片瀏覽頁（`isNonVideoBrowsePage`）時，若 `validatedData.videoUrl` 通過 `isServerUrlAllowed` 校驗，伺服器自動將其回寫至 `actualRoom.currentUrl`；中繼端 `socketClient.ts` 同步補齊與 P2P 一致之 `currentRoomState.currentUrl` 校準邏輯，確保觀眾入房與 Popup 目標摘要即時一致。
     2. **`REQUEST_INIT_SYNC` 去重與 `readyState` 防護**：觀眾端 `requestInitialSyncIfNeeded()` 若 `targetVideo.readyState < 1`，應等待 `loadedmetadata` 就緒後再送出初始化拉取，且 `loadedmetadata` 與重試計時器皆須受 `!hasReceivedInitialSync` 守衛約束；當 `roomState.currentUrl` 尚未鎖定具體影片時，背景分頁（`document.hidden`）不得主動發起拉取；房主端處理 `CS_REQUEST_CURRENT_STATE` 時若房間已鎖定具體影片，僅允許與目標影片相符之分頁回覆；伺服器端對單一 Socket 之 `REQUEST_INIT_SYNC` 實施 **400ms 節流**與 10 秒內突發告警（`SYNC_PULL_BURST`）。
     3. **斷線回魂平滑對齊**：`JOIN_ROOM` 攜帶 `isReconnecting: true` 時，伺服器於 `REQUEST_CURRENT_STATE` 附帶 `isReconnecting: true`；房主回覆改採 `action: 'HEARTBEAT'`（附 `paused` 狀態），使短暫閃斷回魂之觀眾套用被動容差而免於 0.5 秒強制 Seek 重新緩衝。
   - **BS-11（雙端主動斷線矩陣與 30 分鐘閒置優雅關房）**：
     1. **杜絕孤兒連線與重連競態**：中繼建房 (`CREATE_ROOM`)／入房 (`JOIN_ROOM`) 失敗或 6 秒逾時且無現存房間（`getRoomState() === null`）時，客戶端立即執行 `disconnectSocket(false)`；`keepAlive.ts` 巡檢時若偵測 `socket.active === true`（Socket.IO 正在自動重連），禁止強制呼叫 `initSocketConnection()` 斬斷進行中之握手；`disconnectSocket(true)` 發送 `LEAVE_ROOM` 後給予 **80ms 緩衝沖刷**再呼叫 `socket.disconnect()`。
     2. **客戶端 30 分鐘閒置優雅退房（中繼／P2P 共用）**：於 `RoomStateInfo` 持久化 `idleSince` 與 `lastPlaybackActivityAt`。僅「主動操作（`PLAY`/`PAUSE`/`SEEK`/`REDIRECT_ROOM`）」與「播放中心跳（`HEARTBEAT` 且 `paused === false`）」刷新播放活躍時間，**`paused === true`（含片尾停格）心跳不重置閒置計時**。`keepAlive.ts` 每 30 秒巡檢時，凡滿足「單人空房（`connectedPeerCount <= 1`）持續 30 分鐘」、「已無任何開啟中之支援影片分頁持續 30 分鐘」或「全房無播放活動持續 30 分鐘」，即自動執行 `performGracefulLeave()` 優雅退房。
     3. **伺服器端防禦性主動斷線與防迴圈契約**：(a) 連線後 **60 秒**未加入任何房間（或退房後 60 秒未再入房）送出 `ERR_IDLE_SOCKET` 並主動斷開；(b) 同 `userId` 去重置換產生之 `evictedSocketIds` 送出 `ERR_CONNECTION_REPLACED` 並主動斷開；(c) 房間持續單人或無有效播放活動滿 **60 分鐘**（作為舊版客戶端兜底安全網）廣播 `ERR_ROOM_IDLE_TIMEOUT` 銷毀房間並斷開殘留連線。客戶端收到終止型錯誤碼（`ERR_ROOM_NOT_FOUND`、`ERR_ROOM_CLOSED`、`ERR_ROOM_IDLE_TIMEOUT`、`ERR_CONNECTION_REPLACED`、`ERR_IDLE_SOCKET`、`ERR_RATE_LIMITED`）或 `disconnect` reason 為 `io server disconnect` 時，必須立即清空房間狀態與 Alarm，禁止再次自動重連；其中 `ERR_ROOM_IDLE_TIMEOUT`、`ERR_CONNECTION_REPLACED`、`ERR_IDLE_SOCKET` 歸類為非故障提示碼（`NON_REPORTABLE_ERROR_CODES`）。
   - **BS-12（伺服器零依賴結構化 `logfmt` 日誌與零權限區域／語系觀測）**：
     1. 伺服器導入零外部依賴日誌模組 `server/src/logger.ts`，支援 `LOG_FORMAT=logfmt|json`（預設 `logfmt`，兼顧 Grafana Loki `| logfmt` 解析與人類可讀性）與 `LOG_LEVEL=error|warn|info|debug`。
     2. 統一標準事件碼（`CONN_*`、`ROOM_*`、`SYNC_PULL_*`、`SEC_*`、`RATE_*`），單行自帶關鍵上下文（`room`、`user`、`sid`、`role`、`lang`、`edge`、`ver`、`reason`、`aliveSec`、`rttMs`），並對所有值強制執行 `sanitizeLog()` 清毒且內建敏感鍵黑名單（嚴禁輸出 IP、`resumeToken` 與原始 URL query；影片改記 `getVideoIdentifier()` 脫敏摘要）。
     3. 零額外瀏覽器權限觀測：補齊 `JOIN_ROOM` 選填 `language`（BCP 47 驗證，僅供日誌觀測不廣播）；伺服器於連線握手讀取基礎設施邊緣節點標頭 `fly-region`（3 碼 Edge POP 機場代碼，相容 `cf-ipcountry`）與客戶端純版本號 `auth.version`，實現匿名化區域分布與延遲觀測。
   - **BS-13（傳輸層與功能業務層完全解耦 — `IRoomTransport` + `RoomCoordinator` 與 P2P 韌性加固）**：
     1. Background 層透過 `IRoomTransport`（實作為 `RelayTransport` 與 `P2PTransport`）與 `RoomCoordinator` 徹底分離「連線傳輸」與「房間業務」，消除散落各模組之 `mode === 'P2P'` 分支與雙份入站處理漂移；切換模式或建立／加入新房前必須先清理既有／對向傳輸層資源。`RoomCoordinator` 另具 `pendingEarlyGuestApproval` 緩衝機制，防止房主極速核准使 `BG_P2P_GUEST_APPROVED` 早於 `joinRoom()` 狀態寫入抵達而永久遺失。
     2. 所有活躍 P2P 清房路徑（包含 `GET_ROOM_STATE` 逾時核銷、`CS_ROOM_STATE_CHANGED(null)`、`OFFSCREEN_P2P_STATUS(DISCONNECTED)` 與 `keepAlive.ts` 失效清理）一律透過統一傳輸層呼叫 `closeOffscreenDocument()` 釋放 Offscreen Document；而在尚未建入房間之 P2P 握手重試（`handleRetry` 採 `close(false)`）或入房失敗診斷期間，不誤殺 Offscreen Document 以確保自動重試與 `P2PLogger` 診斷報告完整性。
     3. P2P 觀眾端 `peer.on('error')` 受外層 `isSettled` 守衛約束，已建立連線後信令波動絕不誤殺活躍 DataChannel 或引發幽靈重試；P2P 房主端 `peer.on('disconnected')`、`peer.on('error')` 暫態信令錯誤與 30 秒巡檢統一採有限次數退避 `peer.reconnect()`（`1s / 2s / 4s`，上限 3 次）恢復信令並於仍有活躍 DataChannel 時不拆房；房主執行 `BG_REDIRECT_ROOM` 時同步更新 Offscreen `hostCurrentUrl` 並於全模式呼叫 `broadcastRoomState()` 同步 Popup。
     4. 房主 5 秒卡頓廣播（`waiting` 逾 5 秒 `PAUSE` 與 `playing` 恢復 `PLAY`）補齊 `playbackRate`、`videoUrl`、`seq` 與 `markLocalActiveAction()`；伺服器 `RoomState` 保存建房時之 `allowUniversal` 旗標，於 `SYNC_STATE` 自動回寫 `actualRoom.currentUrl` 時一致套用。
     5. `VideoPlatformAdapter.id` 全面對齊 `PLATFORM_REGISTRY`（`gamer`、`disney`、`prime`），達成全系統單一識別碼真理來源；跨頁換集意圖 (`playlistIntent.ts`) 同時嚴格綁定 `tabId`、`roomId`、同平台／同站點網域與 15 秒 TTL，並合併讀寫 `chrome.storage.session` 防止 SW 重啟覆蓋其他分頁意圖。

---

## 10. 長期主要功能規劃 (Long-Term Roadmap)

以下項目列為系統長期演進之主要功能路線圖：

### 10.1 預授權候選串流平台專屬適配器逐步開放 (Staged Platform Adapters)
* **目標方向**：現行版本已完成前後端共用契約（`shared/`）、宣告式中央平台註冊表及模組化播放器適配器（`VideoPlatformAdapter`）；後續將針對已完成 Manifest 權限預授權之 8 大候選串流平台逐步驗證並啟用對應適配器。
* **技術要點**：針對各平台相異的播放器 DOM 結構、SPA 換集路由機制與自適應串流防禦（防跳幀、防廣告干擾）擴充 `extension/src/content/adapters/` 模組。

### 10.2 本地影片 P2P 串流播放 (Local Video P2P Streaming)
* **需求定位**：允許房主選取本機硬碟中的私有影片檔案（`.mp4`, `.mkv`），免上傳第三方雲端，直接端對端串流給好友同步觀看。
* **技術方案**：利用 WebRTC DataChannel 進行二進位分塊傳輸（File Chunking）或 WebTorrent 技術，結合 MediaSource Extensions (MSE) API 於觀眾端瀏覽器動態解碼組裝播放，落實極致隱私與零伺服器頻寬負載。

### 10.3 多語系介面支援 (Internationalization / i18n - 已實裝)
* **需求定位**：擴展國際化社群，支援多國語言介面與全球影音同映社群。
* **技術方案**：
  * **支援語系**：繁體中文 (`zh-TW`)、English (`en-US`)、日本語 (`ja-JP`)、简体中文 (`zh-CN`) 四國語系。
  * **智慧自動偵測**：透過 `chrome.i18n.getUILanguage()` 與 `navigator.language` 優先判定瀏覽器語系自動載入；支援 `chrome.storage.sync` 跨裝置持久化偏好。
  * **前後端解耦 ReturnCode 機制**：後端、Background Service Worker 與 Offscreen 通道全面以標準化 ReturnCode 溝通，杜絕硬編碼中文回傳字串。全域標準代碼定義如下：
    - 通用狀態：`SUCCESS`、`ERR_UNKNOWN`
    - 房間生命週期：`ERR_ROOM_NOT_FOUND`、`ERR_ROOM_FULL`、`ERR_ROOM_CLOSED`、`ERR_INVALID_CODE`
    - 權限管理：`ERR_PERMISSION_DENIED`、`ERR_HOST_ONLY`、`ERR_AUDIT_REJECTED`
    - 網路與伺服器：`ERR_SERVER_UNREACHABLE`、`ERR_SERVER_TIMEOUT`、`ERR_RATE_LIMITED`、`ERR_CUSTOM_IP_REQUIRED`、`ERR_NETWORK_DISCONNECTED`、`ERR_SEND_MESSAGE_FAILED`
    - WebRTC P2P 連線：`ERR_P2P_SIGNAL_FAILED`、`ERR_P2P_TIMEOUT`、`ERR_P2P_CONNECTION_LOST`
    - 安全防護：`ERR_UNAUTHORIZED_URL`
  * **去硬編碼展示原則**：入房審核申請之預設稱謂由 UI 層函式 `defaultGuestName(id)` 依用戶目前語系動態渲染，通道僅傳遞使用者 ID 或代碼。
  * **Chrome 原生 MV3 本地化**：於 `public/_locales/` 建置各語系 `messages.json`，支援 Chrome 擴充商店與管理清單原生多語系展示。
  * **Chrome Web Store 關鍵字堆砌合規防線（Anti-Keyword Stuffing Policy）**：
    - 商店摘要（`public/_locales/*/messages.json` 之 `appDesc`）與商店長說明（Store Description）僅可自然舉例 **最多 3 個代表性平台**（如 `YouTube`、`Netflix`、`Bilibili`），且 `appDesc` 字數嚴格限制 `<= 132` 字元。
    - 嚴禁於 `appDesc` 或商店說明中以逗號或項目符號條列完整平台品牌清單，其餘支援平台一律引導使用者參閱官方 GitHub `README.md` 或擴充套件內建清單，並由 `test_i18n_suite.mjs` 自動化統計攔截（`appDesc` 內出現之平台品牌數量不得超過 3 個）。



---

## 11. 伺服器端資安防禦與漏洞緩解規範 (Server Security Hardening)

針對 Node.js 執行環境之底層記憶體缺陷（如 CVE-2026-111497 Brotli 邊界外寫入漏洞）與拒絕服務（DoS）攻擊，Syncine 中繼伺服器實裝以下主動式縱深防禦機制：

### 11.1 外部壓縮酬載嚴格阻斷 (Anti-Decompression Bomb & Out-of-bounds Defense)
* **規範**：Syncine 信令伺服器所有 REST 端點（如 `/health`）僅接收標準純文字 JSON，不支援亦不需要任何外部壓縮編碼。
* **中介軟體攔截**：伺服器入口檢查 `Content-Encoding` 標頭。凡夾帶 `br` (Brotli)、`gzip`、`deflate` 之請求，在進入任何解析器前**立即中斷並回傳 `HTTP 415 Unsupported Media Type`**（錯誤代碼 `ERR_COMPRESSED_PAYLOAD_FORBIDDEN`），從網路層切斷針對 Node.js 底層解碼器的惡意位元組攻擊。
* **記憶體配置上限**：`express.json` 限制最大請求酬載為 `64kb`，防止巨量畸形資料消耗系統記憶體。

### 11.2 WebSocket 壓縮關閉與緩衝區邊界
* **Socket.IO 安全參數**：
  * `httpCompression: false`：停用 HTTP 長輪詢壓縮。
  * `perMessageDeflate: false`：關閉 WebSocket 訊框壓縮協議，避免透過 WebSocket 連線觸發底層 zlib / Brotli 函式庫損壞。
  * `maxHttpBufferSize: 64 * 1024`：嚴格限制單一 WebSocket 封包上限為 64KB。

### 11.3 執行期安全基準稽核 (Runtime Security Auditing)
* **生產容器與套件基準**：`server/package.json` 之 `engines.node` 強制限定 `>=22.23.4 || >=24.22.1 || >=26.12.1`（線上容器為 `node:26-alpine`，預設監聽 `PORT=8080`）。
* **安全基準版本**：
  * Node.js 22.x: `>= 22.23.4`
  * Node.js 24.x: `>= 24.22.1`
  * Node.js 26.x: `>= 26.12.1`
* **主動診斷**：伺服器啟動時自動呼叫 `checkNodeSecurityVersion()` 檢驗目前執行環境。若版本低於安全修復基準，主動輸出高亮資安警告日誌，指引維運人員升級。

---

## 12. Chrome MV3 擴充套件合規與禁止遠端程式碼規範 (No Remotely Hosted Code Policy)

為落實 Google Chrome Web Store Manifest V3 開發者政策與權限申報規範（單一用途原則與隱私權限表），Syncine 擴充套件訂定最高資安合規紅線：

### 12.1 嚴格禁止遠端託管程式碼 (Remotely Hosted Code)
* **禁止動態代碼執行**：全端嚴禁呼叫 `eval()`、`new Function()` 或以字串型式調用 `setTimeout()` / `setInterval()`。
* **禁止外部腳本引用**：擴充套件所有頁面（Popup、Offscreen、Background）嚴禁使用外部 `<script src="https://...">` 標籤，嚴禁向外部 CDN 取得可執行程式碼。
* **禁止動態腳本注入**：嚴禁於 DOM 中動態呼叫 `document.createElement('script')` 載入遠端 URL，亦不使用 `chrome.scripting.executeScript` 執行遠端代碼。
* **100% 本地靜態封裝**：所有前端依賴函式庫（React、Socket.IO Client、PeerJS、Lucide）必須於編譯期靜態打包於本地 `dist/` 與發布套件包中。

### 12.2 自動化合規檢驗阻斷
* 專案內建之 `npm run security:check`（`scan_secrets.js`）已納入遠端代碼模式偵測。任何引進動態代碼或外部腳本之變更將被自動標記為致命阻斷項，嚴格杜絕違規代碼合入主線。

---

## 13. 自動化實網 E2E 測試驗收規格 (Live Platform E2E Verification Standard)

為防止串流平台 DOM 改版造成選擇器失效或同步回歸，專案於 `extension/e2e/` 建立「真實雙瀏覽器（Host ＋ Guest）載入 `extension/dist` 開啟實網串流頁」自動化驗收套件，第一階段完整覆蓋 5 大免費支援網站（`youtube`、`bilibili`、`vimeo`、`twitch`、`niconico`）。

### 13.1 同步能力分級驗收準則 (L1 ~ L7)
| 等級 | 項目 | 驗收基準 |
| :--- | :--- | :--- |
| **L1** | 注入與辨識 | 開啟網頁零 Uncaught Console Error；Popup 狀態列正確標示「支援」與正確分級（`VERIFIED` / `BETA`），並可順利建房 |
| **L2** | 入房與影片掛載 | Guest 經 Popup 輸入邀請碼（P2P 含房主核准）後自動跳轉至同影片頁；雙端皆成功偵測有效 `<video>`（`readyState >= 1`、`duration > 0`） |
| **L3** | Play / Pause 同步 | Host 播放／暫停後，Guest 於 4 秒內同步進入對應 `paused` 狀態 |
| **L4** | Seek 精準對齊 | Host 拖曳跳轉後，Guest 於 4 秒內收斂至誤差 `<= 2.5s`（直播串流標記 `N/A`） |
| **L5** | PlaybackRate 同步 | Host 切換倍速（`1.5x` → `1.0x`），Guest 同步跟隨（不支援調速者標記 `N/A`） |
| **L6** | Heartbeat 5 秒容差 | Guest 拉偏 `> 5s`（如 `+8s`）由房主心跳自動拉回 `<= 2.5s`；拉偏 `< 5s`（如 `+2s`）不強制跳針 |
| **L7** | 換集與單片防誤跳 | 清單／多分 P 頁點擊下一集（及往返切集）時房主無重整切換、觀眾自動跳轉同步；獨立單部影片點擊推薦片絕不誤跳 |

### 13.2 結果狀態碼與合規防線
* **標準狀態碼**：`PASS`、`FAIL`、`N/A`、`BLOCKED_GEO`（地區版權封鎖）、`BLOCKED_BOT_CHECK`（反機器人／驗證挑戰）、`BLOCKED_AUTH`（需登入）、`BLOCKED_DRM`（缺乏 DRM 解碼環境）。
* **合規紅線**：測試腳本嚴禁繞過 CAPTCHA、反機器人挑戰或權限／登入驗證，遇阻擋即精準回報 `BLOCKED_*` 狀態碼。
* **開源隱私脫敏**：報表與截圖統一輸出於 `extension/e2e-reports/`（納入 `.gitignore`），報表內容一律遮蔽完整房號與 URL Query 敏感參數。

---

## 14. Syncine 3.0.0 試驗規格：雙模式 P2P 本地放映室、右側常駐面板與多主題系統 (Experimental v3.0.0)

> [!NOTE]
> 本章節僅適用於 `feature/v3.0.0-experimental` 試驗分支之先行開發功能；2.x 主線仍獨立持續維護與發布。所有新增能力均 100% 遵守第 5.4 節零擴權原則與第 12 章禁止遠端程式碼政策，詳見架構決策記錄 [ADR-0001](docs/adr/ADR-0001-v3-p2p-local-streaming-sidepanel-theme.md)。

### 14.1 系統跟隨與多色系主題系統 (Theme & Color Palette Specification)
1. **外觀模式 (`AppearanceMode`)**：支援 `'system' | 'light' | 'dark'`，**預設為 `'system'`**，自動偵測並即時監聽作業系統 `prefers-color-scheme`。
2. **內建 5 組色系配色 (`ThemeAccentId`)**：
   - `emerald`（翡翠綠 — 經典預設）
   - `ocean`（海洋蔚藍）
   - `violet`（星夜紫羅蘭）
   - `rose`（珊瑚玫瑰）
   - `amber`（暖陽琥珀）
3. **跨頁面即時同步與持久化**：
   - 偏好物件 `{ appearance, accent }` 儲存於 `chrome.storage.local`（Key: `syncine_theme_preference`）。
   - DOM 根節點統一套用 `data-theme="light|dark"` 與 `data-accent="<accent>"`，Popup、Side Panel、Theater 三頁面監聽 `chrome.storage.onChanged` 即時同步換色。

### 14.2 Chrome Side Panel 右側常駐 UI 規範
1. **零警告權限宣告**：`manifest.json` 新增 `"sidePanel"` 權限與 `"side_panel": { "default_path": "src/sidepanel/index.html" }`，不觸發 Chrome Web Store 權限停用警告。
2. **Popup ⇄ Side Panel 雙模切換**：
   - 一般網頁同步維持 Popup 體驗，同時於面板 Header 提供一鍵「切換右側常駐面板」按鈕（於 User Gesture 內同步調用 `chrome.sidePanel.open({ windowId })` 並關閉 Popup）。
   - Side Panel 內部採雙分頁架構：**「網頁同步 (Web Sync)」**（完整複用 `Popup` 網頁同步元件與狀態）與 **「P2P 本地放映室 (Local Stream)」**（常駐選檔、模式切換、審核、碼率/傳輸監控與字幕調整）。
   - 提供 `BG_SET_UI_MODE` 切換點擊套件圖示行為（`openPanelOnActionClick: true | false`），確保開啟本地選檔視窗不因失焦銷毀面板。

### 14.3 雙模式 P2P 本地放映室 (`theater.html`) 與字幕引擎規範
本地串流房間由擴充套件內建獨立放映室分頁 `src/theater/index.html` 直接承載本地 `File`、`<video>` 與 `LocalStreamPeerManager`，不繞經既有 2.x `Offscreen Document`，完全隔離 `WEB_SYNC` 房間與外部 URL 白名單。

1. **房間類型與串流模式契約**：
   ```typescript
   export type RoomType = 'WEB_SYNC' | 'LOCAL_STREAM';
   export type LocalStreamMode = 'MEDIA_STREAM' | 'FILE_TRANSFER';
   export type FileTransferStrategy = 'BUFFERED_STREAM' | 'FULL_DOWNLOAD';
   export type MediaCaptureSource = 'VIDEO_ELEMENT' | 'DISPLAY_MEDIA';
   ```
   - 本地串流分享碼格式：`P2P-LS:<6碼房號>`（PeerJS 命名空間 `syncine-ls-<RoomID>`），與一般網頁同步 `P2P:<RoomID>` 明確隔離，並支援於 Popup / Side Panel 貼入後自動識別並導向本地放映室加入流程。
   - **僅房主控制原則 (Host-Only Playback Control)**：本地放映室現行版本不開放觀眾端控制播放與進度（`allowGuestControl` 鎖定為 `false`）。觀眾端 `<video>` 隱藏瀏覽器原生 `controls`（不顯示進度條與播放／暫停控制）並停用右鍵選單，僅保留本地音量／靜音、子母畫面 (PiP)、全螢幕與字幕設定；P2P 控制層同步拒絕任何來自觀眾端的 `LS_SYNC_STATE` 請求，所有播放、暫停與進度跳轉完全由房主單向權威驅動。
   - **安全紅線**：本地串流強制限定純 P2P 傳輸，**嚴禁降級連線至官方 Fly.io 中繼伺服器**；針對對稱型 NAT 僅提供進階使用者選填自架 TURN 伺服器憑證（僅存於 `chrome.storage.local`，嚴禁寫入診斷報告或任何 Log）。

2. **模式 1：視窗畫面串流分享 (`MEDIA_STREAM`)**：
   - 房主於 `theater.html` 載入本地影音檔＋外掛字幕後，預設以 `video.captureStream(30)`（或選配 `navigator.mediaDevices.getDisplayMedia` 擷取分頁／視窗畫面）透過 PeerJS `MediaConnection` 星狀推送給已核准之觀眾（建議人數上限 5 人）。
   - **抗殘影與抗白噪點串流管線**：擷取後強制設定視訊軌 `contentHint = 'motion'`、音訊軌 `contentHint = 'music'`（並於 `getDisplayMedia` 關閉語音回音消除／降噪／AGC），避免 Chromium WebRTC 將視窗串流誤判為靜態簡報 (`detail`) 模式導致參考幀錯位、殘影或白噪點；透過 `RTCRtpTransceiver.setCodecPreferences` 優先協商 H.264 視訊編碼（次選 VP9 → VP8）；透過 `RTCRtpSender.setParameters()` 設定 `degradationPreference = 'maintain-framerate'`、`maxFramerate = 30`、動態調整碼率上限（`2.5 / 5 / 8 Mbps`）與解析度縮放（`720p / 1080p`）；換片時以 `replaceTrack()` 無縫切換。
   - 載入本地影片後自動檢查音訊軌解碼能力，若偵測無音訊軌或疑似不支援之 AC3/DTS 編碼即呈現提示 (`ERR_AUDIO_CODEC_UNSUPPORTED`)。

3. **模式 2：P2P 資源直傳分享 (`FILE_TRANSFER` — 預設邊緩衝邊播，保留全量傳檔)**：
   - 房主於 `theater.html` 選取本地影音檔＋外掛字幕，預設採用 **`BUFFERED_STREAM`（P2P 滑動緩衝串流）**，並保留 **`FULL_DOWNLOAD`（完整預載傳檔）** 供使用者手動切換：
     - **預設子模式 2A (`BUFFERED_STREAM` — 滑動緩衝視窗串流)**：
       1. 針對標準 `.mp4` / `.m4v` / `.mov` 檔案，房主端採用本地靜態打包之純 JS `mp4box`（零 WASM、零 `eval`、零重編碼、100% 原畫質）按需增量切片成 fMP4 Initialization Segment 與 GOP Media Segments；針對 `.webm` 採用滑動位元組切片。
       2. 針對 `.mkv`（Matroska / EBML Magic Bytes `0x1A 0x45 0xDF 0xA3`）檔案，房主端採用 **100% 純 TypeScript 增量式 EBML 解析器（`mkvDemuxer.ts`）＋即時無損重封裝引擎（`mkvTransmuxer.ts`）**（零 WASM、零重編碼）：
          - 視訊軌支援 `V_MPEG4/ISO/AVC` (H.264)、`V_MPEGH/ISO/HEVC` (H.265)、`V_AV1`、`V_VP8`、`V_VP9`；音訊軌支援 `A_AAC`、`A_MPEG/L3` (MP3)、`A_OPUS`、`A_VORBIS`、`A_FLAC`。
          - H.264 / HEVC / AV1 路徑：即時組裝 ISO-BMFF fMP4 Initialization Segment（`ftyp` + `moov`/`mvex`）與 GOP Media Segments（`moof` + `mdat`），透過既有 `Cues` 索引支援關鍵幀隨機跳轉 (`seekTo`)。
          - VP8 / VP9 路徑：將 EBML `DocType` 無損改寫為 `webm` 並過濾非相容軌，以 `Cluster` 邊界輸出 WebM 串流。
          - **編碼相容性降級矩陣**：
            - 視訊編碼不受瀏覽器硬解支援（例如 H.264 10-bit `Hi10P` 或無硬解 HEVC）：回報 `ERR_MSE_VIDEO_CODEC_UNSUPPORTED`，UI 提供一鍵切換模式與 FFmpeg 快速重封裝／轉檔指令複製輔助。
            - 視訊支援但音訊為瀏覽器不支援之編碼（如 `A_AC3` / `A_EAC3` / `A_DTS`）：允許以純視訊軌走 MSE 邊緩衝邊播起播，並於 `LS_MSE_INIT` 標記 `audioUnsupported: true`，雙端主動顯示音訊編碼警告橫幅（`ERR_AUDIO_CODEC_UNSUPPORTED`）與 FFmpeg 無損轉音軌指令輔助。
            - 內嵌字幕軌（`S_TEXT/UTF8`、`S_TEXT/ASS`、`S_TEXT/SSA`）：重封裝 fMP4/WebM 時自動剔除以防 MSE 錯誤；若房主尚未手動載入外掛字幕，解析期間自動抽取並經 `sanitizeSubtitleText()` XSS 淨化為 `SubtitleCue[]`，同步至觀眾端向量字幕層。
       3. 實施 **信用額度式滑動緩衝流控（Credit-Based Sliding Window）**：觀眾端每 500ms 回報 `LS_BUFFER_CREDIT`（目前播放時間 `currentTime` 與 `bufferedEnd`）；房主預設僅維持 **25 秒前置緩衝**（超過 25 秒暫停推送、低於 **15 秒** 自動恢復推送），杜絕無條件灌入整部電影浪費頻寬。
       4. 觀眾端實施 **已播區段自動回收**：當已播區段超過 **30 秒** 時呼叫 `sourceBuffer.remove(0, currentTime - 30)` 維持固定低記憶體佔用。
       5. 支援 **關鍵幀隨機跳轉 (`LS_BUFFER_SEEK`)**：跳轉至尚未緩衝之進度時，房主直接定位至目標關鍵幀重新切片推送，無須下載跳過之區段。
       6. 若檔案容器損壞或完全不受瀏覽器 MSE 支援，即時回報 `ERR_MSE_CONTAINER_UNSUPPORTED` 並引導一鍵切換至 `FULL_DOWNLOAD` 或模式 1 畫面串流。
     - **保留子模式 2B (`FULL_DOWNLOAD` — 完整預載傳檔)**：
       - 透過 `RTCDataChannel` 64KB 二進位分塊與背壓流控（4MB 高水位暫停、1MB 低水位恢復）將完整原始檔案寫入瀏覽器 OPFS 磁碟沙盒（離房／關頁自動清理，必要時安全降級至記憶體 Blob）。
   - 兩種子模式於就緒播放後，皆與房主共用權威定序引擎（`shared/syncSequencer.ts`）進行 Play / Pause / Seek / Heartbeat 100% 原畫質同步。

4. **外掛字幕分離傳輸與向量渲染引擎**：
   - 純本地 TypeScript 解析 `.srt`、`.vtt`、`.ass`/`.ssa`（清除控制標籤與危險 HTML，杜絕 XSS，禁止 `dangerouslySetInnerHTML`）。
   - 透過 `DataChannel` 一次性同步結構化 `SubtitleCue[]`，播放期間由房主定期廣播 `SUBTITLE_TIMECODE`（`200ms`），觀眾端於向量字幕層渲染，支援開關、字級縮放、背景透明度與時間偏移微調（`±0.5s`）。

5. **本地串流專屬 DataChannel 契約與 ReturnCode**：
   ```typescript
   export interface SubtitleCue {
     start: number; // 秒
     end: number;   // 秒
     text: string;  // 已淨化之純文字（支援換行）
   }

   export interface LocalStreamFileMeta {
     transferId: number;
     fileName: string; // 僅作顯示用途，寫入日誌時須遮蔽
     fileSize: number;
     mimeType: string;
     chunkSize: number;
     totalChunks: number;
   }

   export type LocalStreamDataMessage =
     | { type: 'LS_JOIN_REQUEST'; guestName: string; timestamp?: number }
     | {
         type: 'LS_JOIN_APPROVED';
         roomId: string;
         streamMode: LocalStreamMode;
         allowGuestControl: boolean;
         memberCount: number;
         hasSubtitle: boolean;
         fileMeta?: LocalStreamFileMeta;
       }
     | { type: 'LS_JOIN_REJECTED'; reason: string }
     | { type: 'LS_MODE_CHANGED'; streamMode: LocalStreamMode }
     | { type: 'LS_SUBTITLE_SYNC'; title: string; cues: SubtitleCue[]; offsetSec: number }
     | { type: 'LS_SUBTITLE_CLEAR' }
     | { type: 'LS_SUBTITLE_TIMECODE'; currentTime: number; paused: boolean; playbackRate: number; timestamp: number }
     | { type: 'LS_FILE_OFFER'; meta: LocalStreamFileMeta }
     | { type: 'LS_FILE_ACCEPT'; transferId: number; resumeFromChunk?: number }
     | { type: 'LS_FILE_COMPLETE'; transferId: number; totalChunks: number }
     | { type: 'LS_FILE_ABORT'; transferId: number; reason?: string }
     | { type: 'LS_SYNC_STATE'; data: SyncData }
     | { type: 'LS_SYNC_SEQ_ACK'; seq: number; action?: 'PLAY' | 'PAUSE' | 'SEEK'; currentTime?: number; paused?: boolean }
     | { type: 'LS_TOGGLE_PERMISSION'; allowGuestControl: boolean }
     | { type: 'LS_MEMBER_COUNT_UPDATE'; count: number }
     | { type: 'LS_ROOM_CLOSED'; reason?: 'HOST_LEFT' }
     | { type: 'LS_GUEST_LEFT' };
   ```
   - **新增標準 ReturnCode**（完整同步至四語系 `zh-TW` / `en-US` / `ja-JP` / `zh-CN`）：
     - `ERR_LOCAL_STREAM_P2P_ONLY`
     - `ERR_MEDIA_CAPTURE_FAILED`
     - `ERR_AUDIO_CODEC_UNSUPPORTED`
     - `ERR_FILE_TRANSFER_FAILED`
     - `ERR_STORAGE_QUOTA_EXCEEDED`
     - `ERR_SUBTITLE_PARSE_FAILED`
     - `ERR_MSE_CONTAINER_UNSUPPORTED`
     - `ERR_MSE_VIDEO_CODEC_UNSUPPORTED`

