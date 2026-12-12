# Syncine (同映) - 跨平台網頁影片同步播放系統

![Syncine Banner](https://img.shields.io/badge/Manifest_V3-Chrome_Extension-3b82f6?style=for-the-badge&logo=googlechrome)
![Socket.IO](https://img.shields.io/badge/Socket.io-4.7-010101?style=for-the-badge&logo=socketdotio)
![TypeScript](https://img.shields.io/badge/TypeScript-5.4-3178c6?style=for-the-badge&logo=typescript)
![React](https://img.shields.io/badge/React-18.3-61dafb?style=for-the-badge&logo=react)
![TailwindCSS](https://img.shields.io/badge/Tailwind_CSS-3.4-06b6d4?style=for-the-badge&logo=tailwindcss)

> **Syncine (同映)** 是一款專為跨地理位置、跨平台網頁設計的即時低延遲影片同步播放系統（Watch Party）。結合 Chrome Extension Manifest V3 擴充套件、WebRTC P2P 端對端直連與 Node.js + Socket.IO 高效能中繼架構，讓您與好友無論身在何處都能同步觀看 YouTube、Netflix、Bilibili、Disney+、巴哈姆特動畫瘋、Prime Video 等多平台影片。

---

## 🌟 專案特色

* 🎬 **全球 9 大區域 65 正版串流平台支援與零擴權按需授權架構**：透過 `shared/platforms.ts` 單一真理來源管理全球主流正版 PC 串流平台，兼顧既有線上用戶 100% 靜默無痛更新：
  * **✅ 正式驗證支援 (7 大主力平台)**：免費平台（**YouTube**、**Bilibili**、**Niconico**、**Vimeo**、**Twitch**）與付費／訂閱平台（**Netflix**、**巴哈姆特動畫瘋**）。
  * **🧪 靜態預授權 Beta (16 站)**：**Disney+**、**Prime Video**、**Max (HBO)**、**Apple TV+**、**Crunchyroll**、**LINE TV**、**MyVideo**、**遠傳 friDay 影音**、**愛奇藝 iQIYI**、**CATCHPLAY+**、**LiTV**、**Bilibili 國際版**、**Dailymotion**、**WeTV**、**Peacock**、**Paramount+**（已移除停運／退場之 KKTV、HBO GO Asia 與獨立版 Hulu）。
  * **🌍 全球 9 區按需授權 Beta (42 站，`optional_host_permissions`)**：
    - **全球跨區**：Kick、Tubi、Pluto TV、Rakuten Viki、MUBI
    - **大中華**：優酷 Youku、騰訊視頻、芒果TV
    - **日本**：ABEMA、TVer、U-NEXT、dアニメストア
    - **韓國**：CHZZK (치지직)、SOOP、TVING、Wavve、Coupang Play
    - **東南亞**：Viu、Vidio、meWATCH、TrueID、iWantTFC
    - **印度／南亞**：JioHotstar、SonyLIV、ZEE5
    - **澳洲／紐西蘭**：Stan、BINGE、ABC iview、SBS On Demand、TVNZ+
    - **歐洲**：BBC iPlayer、ITVX、Channel 4、ARTE、Canal+、Joyn、RTVE Play、RaiPlay
    - **中南美洲**：Globoplay、ViX、Mercado Play、Claro video
  * **🛡️ 跨平台廣告保護 v2**：廣告播放期間自動隔離 Play/Pause/Seek/Heartbeat（防止跳過廣告誤傳 `0:00`），並於廣告結束進入正片瞬間自動重拉／補推同步進度。
  * 非官方或高風險站台（如 Anime1.me）已移出正式授權，僅置於進階測試彩蛋通用清單。
* ⚡ **5 秒時間容差與單程延遲補償**：被動心跳控制在 5 秒差值內不強制跳轉進度（避免抖動卡頓），大於 5 秒強制定位；主動操作 (`PLAY` / `PAUSE` / `SEEK`) 無視容差強制秒級同步。
* 🌐 **三大彈性連線架構**：
  1. **⚡ 純端對端直連 (WebRTC P2P Direct)**：免自架伺服器！採用統一 6 碼邀請碼 (`P2P:XXXXXX`) 搭配 Google / Cloudflare 公共 STUN 穿透 NAT，支援多人申請與房主即時審核清單（一鍵允許/拒絕），透過加密星狀拓撲 `RTCDataChannel` 低延遲直連同步。
  2. **🏢 預設中繼連線 (Official Relay)**：連線至官方雲端中繼伺服器 (`https://syncine.fly.dev`)，穿透嚴格企業防火牆，開箱即用免設定。
  3. **🌐 自行輸入 IP (Self-Hosted IP)**：支援房主自架主機 / NAS / 私有雲，透過複合分享碼 (`IP:RoomID|Base64(URL)`) 實現觀眾無感自動對接。
* 🌍 **全方位五國語系支援 (i18n)**：
  * 支援 **繁體中文 (台灣)**、**English (US)**、**日本語**、**简体中文**、**한국어 (韓文)** 五國語言即時切換。
  * **智慧預設**：自動識別瀏覽器語系 (`chrome.i18n.getUILanguage()` / `navigator.language`) 進行預設載入。
  * **前後端解耦轉譯**：核心錯誤與狀態全面標準化為 `ReturnCode`，由前端字典即時轉譯為當地語系。
  * **原生商店與擴充清單整合**：採用 Chrome MV3 `_locales` 機制，擴充套件管理介面與商店依瀏覽器語系自動本地化。
* 🔒 **多重資安防衛**：
  * **網域白名單與嚴格 HTTPS 防禦**：房主進行網頁跳轉或選集連播時，前後端雙重驗證 `https:` 協定與合法平台白名單，自動攔截惡意釣魚連結，並自動剝離個人推薦追蹤參數（如 `tctx`、`utm_*`、`fbclid`）。
  * **雙層權限 Drop 防線**：房主關閉「觀眾操作權限」時，非 Host 發送之同步請求會在後端伺服器與 P2P 房主通道直接丟棄，前端亦自動回滾越權拖曳。
* 🔋 **MV3 保活與 bfcache 生命週期管理**：採用 `chrome.runtime.connect` Port 長連接、`pagehide`/`pageshow` 快取釋放與活躍期間 `0.5` 分鐘（30 秒）`chrome.alarms` 巡檢，兼顧穩定長連線與瀏覽器省電效能。
* 🖥️ **MV3 Offscreen 載體與 Netflix MAIN Bridge**：採用 `chrome.offscreen` 承載 WebRTC 引擎，並透過 MV3 `world: "MAIN"` 安全橋接 Netflix Cadmium 播放器 API。

---

## 📁 專案架構

```text
Syncine/
├── .agents/                        # Antigravity 代理人客製化系統
│   └── skills/                     # 三大 Agent 專屬 Skills (架構、資安、業務) 與自動化掃描腳本
├── AGENTS.md                       # 專案頂層 Multi-Agent 協作指引
├── GEMINI.md                       # 專案核心規範與開發守則
├── PRIVACY_POLICY.md               # Chrome Web Store 雙語隱私權政策
├── Syncine_System_Specification.md # 系統完整開發規格書 (v2.14.0)
├── .env.example                    # 專案環境變數範例檔
├── README.md                       # 專案完整說明文件
│
├── server/                         # WebSocket 後端中繼伺服器 (Node.js + Express + Socket.IO)
│   ├── src/
│   │   ├── index.ts                # 伺服器入口、CORS 校驗、防壓縮攻擊與 Socket 事件路由
│   │   ├── platforms.ts            # 後端中央平台註冊表與嚴格 HTTPS 網域匹配
│   │   ├── rateLimiter.ts          # 滑動視窗頻率限制與防洪斷線保護
│   │   ├── roomManager.ts          # 記憶體房間狀態機、resumeToken 防劫持與寬限期管理
│   │   └── types.ts                # 伺服器通訊協定型別與標準網址清洗函式
│   ├── Dockerfile                  # 生產環境容器建置設定
│   └── package.json
│
└── extension/                      # 前端 Chrome 擴充套件 (React 18 + Vite + Tailwind CSS)
    ├── public/_locales/            # Chrome MV3 五語系商店與擴充清單本地化字典 (zh_TW / en / ja / zh_CN / ko)
    ├── src/
    │   ├── background/             # Service Worker (Socket 連線、Offscreen 調度、動態按需授權、白名單過濾、保活)
    │   ├── components/             # 共用 UI 元件 (LanguageSelector 多語系切換器)
    │   ├── content/                # Content Script (65 平台播放器適配器、廣告保護 v2、選集連播與 MAIN Bridge)
    │   ├── locales/                # 五語系前端字典 (zh-TW / en-US / ja-JP / zh-CN / ko-KR) 與 ReturnCode 轉譯器
    │   ├── offscreen/              # Offscreen Document (PeerJS WebRTC 星狀拓撲與審核佇列引擎)
    │   ├── popup/                  # React + Tailwind CSS 房主/觀眾控制面板
    │   ├── types/                  # 前端通訊協定型別與跨平台網址標準化工具
    │   ├── utils/                  # 分享碼解析器、P2P 脫敏診斷日誌與 Log 清毒工具
    │   ├── platforms.ts            # 前端中央平台註冊表與局部開放特性開關
    │   └── manifest.json           # Chrome Extension MV3 權限與注入規則宣告
    ├── build_content.mjs           # Content Script 與 Netflix Bridge 原生 IIFE 封裝腳本
    ├── package.json
    └── vite.config.ts
```

---

## 🤖 專案專屬 AI 代理人體系 (Multi-Agent System)

專案導入 Google Antigravity 協作體系，配置 3 大專責 Agent 協助專案生命週期開發與維護：

| Agent | 角色定位 | 核心職責 | 調用方式 / 工具 |
| :--- | :--- | :--- | :--- |
| 🏗️ **架構 Agent** | `@architecture-agent` | 針對現有架構與未來擴張進行分析評估。評估新串流平台適配器、WebRTC 拓撲極限、Redis 叢集擴展與產出 ADR 架構決策記錄。 | `.agents/skills/architecture-agent/` |
| 🛡️ **資安 Agent** | `@security-agent` | 專門審查代碼安全性，**嚴格杜絕開源專案意外推送隱私資訊、真實測試 IP、金鑰或私鑰**，落實 MV3 最小權限、網域白名單與 Log 清毒。 | `npm run security:check` 或 `.agents/skills/security-agent/` |
| 💼 **業務 Agent** | `@business-agent` | 針對業務邏輯進行系統性處理與回應。主責 5 秒容差與延遲補償同步演算法、房間狀態機、斷線寬限期無感回魂、以及多語系 `ReturnCode` 解耦規範。 | `.agents/skills/business-agent/` |

---

## 🛠️ 安裝與環境變數設定

### 1. 複製環境變數範例

在專案根目錄複製 `.env.example` 為 `.env`：

```bash
cp .env.example .env
```

`.env` 設定說明：

| 環境變數 | 預設值 | 說明 |
| :--- | :--- | :--- |
| `PORT` | `8080` | 後端伺服器通訊埠 (Port，對齊 Fly.io 線上環境) |
| `MAX_ROOMS` | `1000` | 伺服器全域最大併發房間數（防範容器 OOM） |
| `VITE_DEFAULT_SERVER_URL` | `https://syncine.fly.dev` | 前端 Extension 預設連線中繼伺服器位置（本地開發可改設 `http://localhost:8080`） |
| `CORS_ORIGIN` | `*` | 跨域請求 CORS 允許來源（支援逗號分隔多組網域；擴充套件 `chrome-extension://` 自動放行） |
| `LOG_LEVEL` | `info` | 日誌紀錄等級 |

---

## 🚀 本地開發與測試

### 後端伺服器 (Server)

```bash
# 進入伺服器目錄
cd server

# 安裝依賴套件
npm install

# 啟動開發熱重載 (Dev Mode)
npm run dev

# 執行單元、資安 P1 與 CVE 防護自動化測試
npm test

# 執行資安與開源隱私防洩檢測
npm run security:check

# 測試生產環境建置
npm run build
npm start
```

伺服器啟動後可存取 `http://localhost:8080/health` 確認健康狀態。

### 前端擴充套件 (Extension)

```bash
# 進入擴充套件目錄
cd extension

# 安裝依賴套件
npm install

# 啟動 Vite 熱重載開發模式
npm run dev

# 執行多語系與前端規格自動化測試
npm test

# 執行無頭瀏覽器多角色模擬端到端測試 (Mock E2E)
npm run test:e2e

# 執行 5 大免費網站真實瀏覽器同步自動化測試 (YouTube / Bilibili / Vimeo / Twitch / Niconico)
# 測試報表與失敗截圖將自動輸出至 extension/e2e-reports/latest-report.md
npm run test:e2e:live

# 執行 YouTube / Bilibili 真實瀏覽器 WebRTC P2P 直連測試 (含房主審核佇列)
npm run test:e2e:live:p2p

# 單測特定平台並開啟可視化視窗除錯
node e2e/run_live_platform_e2e.mjs --platforms=bilibili --headed

# 執行擴充套件資安防洩檢測
npm run security:check

# 打包擴充套件生產環境 bundle
npm run build
```

#### 在 Chrome 瀏覽器載入套件測試：
1. 開啟 Chrome 瀏覽器，進入 `chrome://extensions/`。
2. 開啟右上角 **「開發者模式」 (Developer mode)**。
3. 點擊 **「載入未打包擴充套件」 (Load unpacked)**。
4. 選擇 `extension/dist` 資料夾即可完成載入！

---

## 📦 生產環境部署指南

### 1. 後端伺服器部署 (Docker / Fly.io / Railway / Render)

可使用內附 Node.js 26 安全基準的 `server/Dockerfile` 部署至容器雲平台：

```dockerfile
FROM node:26-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
EXPOSE 8080
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/index.js"]
```

### 2. GitHub Actions 自動化 CI/CD 流程

可在專案中配置自動化建置與測試工作流程：

```yaml
name: Syncine CI/CD Pipeline

on:
  push:
    branches: [ main ]

jobs:
  build-and-test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Build & Test Server
        run: |
          cd server
          npm ci
          npm test

      - name: Build & Test Extension
        run: |
          cd extension
          npm ci
          npm run build
          npm test
          npm run security:check
```

---

## 🔮 功能里程碑與未來規劃 (Roadmap: v2.14.0 → v3.0.0)

### 已完成里程碑 (Completed Milestones)
* [x] **M0 (`v2.13.0`) — 傳輸解耦與實網 E2E 基礎**：完成 `IRoomTransport` + `RoomCoordinator` 解耦、P2P 韌性加固、Bilibili 換集補強、5 站真實瀏覽器 E2E 驗證套件與零擴權更新。
* [x] **M1 (`v2.14.0`) — 全球 65 站終極平台總表 × 韓文在地化 × 廣告保護 v2**：移除已停運／退場平台（KKTV、HBO GO Asia、獨立版 Hulu），啟用 6 預授權平台並以 `optional_host_permissions` 零擴權架構覆蓋全球 9 大區域 42 站（含優酷與日韓／東南亞／印度／紐澳／歐洲／中南美），新增 🇰🇷 韓文 (`ko-KR`) 五語系支援與廣告結束自動回拉狀態機。
* [x] **突發斷線恢復與防劫持機制**：本機持久化工作階段搭配伺服器 60 秒保留寬限期與 `resumeToken` 密碼學憑證校驗。
* [x] **P2P 脫敏診斷與一鍵問題回報**：自動遮蔽 IP 與識別碼，一鍵生成 GitHub Issue 診斷報告。

### v3.0.0 大版本演進路線圖 (`feature/v3.0.0-experimental` → `main v3.0.0 GA`)
* [ ] **M2 (`v3.0.0-alpha`) — 合併整合與規格對齊**：將 `v2.14.0` 併入 `feature/v3.0.0-experimental` 驗證分支，補齊 `ko-KR` 之 v3 主題／Side Panel／本地放映室翻譯與第 14 章 MSE 協議對齊。
* [ ] **M3 (`v3.0.0-beta`) — 雙模式 P2P 本地放映室實戰壓測**：驗證模式 1 畫面串流（動態碼率 / 解析度）、模式 2A 純 JS `mp4box` 零重編碼 MSE 滑動緩衝視窗（25s/15s 流控＋30s 回收＋關鍵幀隨機 Seek）、模式 2B OPFS 全量直傳與 `.srt`/`.vtt`/`.ass` 向量外掛字幕於多人實戰之穩定性與資安稽核。
* [ ] **M4 (`v3.0.0` GA) — 正式大版本發布**：整合 Chrome Side Panel 右側常駐面板、系統跟隨 5 色系多主題系統與雙模式 P2P 本地放映室，以零停用警告（`"sidePanel"` ＋ `"optional_host_permissions"`）正式發布至 Chrome Web Store。

---

## 📄 授權條款

本專案採用 [MIT License](LICENSE) 釋出。歡迎自由修改與二次開發！
