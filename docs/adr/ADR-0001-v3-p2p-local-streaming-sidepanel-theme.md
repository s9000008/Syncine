# 架構決策記錄 (Architecture Decision Record - ADR)

## ADR 編號與標題
**ADR-0001: Syncine 3.0.0 試驗架構 — 雙模式 P2P 本地放映室、Chrome Side Panel 與語意化多主題系統**

- **狀態**：已接受 (Accepted — Experimental v3.0.0 Branch)
- **日期**：2026-12-09
- **評估者**：架構 Agent (`@architecture-agent`)、業務 Agent (`@business-agent`)、資安 Agent (`@security-agent`)
- **相關模組**：`shared/protocol.ts`、`extension/src/manifest.json`、`extension/src/theme/`、`extension/src/sidepanel/`、`extension/src/theater/`、`extension/src/popup/`、`extension/src/background/`

---

## 1. 背景與問題陳述 (Context & Problem)

1. **本地影音免上傳共享需求（規格書第 10.2 節）**：
   - 現有 Syncine v2.x 專注於 18 大正版網頁串流平台之播放狀態同步（`WEB_SYNC`），但使用者亦有播放本機硬碟影音資源＋外掛字幕並即時與好友同映的需求。
   - 依使用情境差異，需要支援兩種互補的本地 P2P 串流模式：
     - **模式 1（畫面串流分享 / `MEDIA_STREAM`）**：即點即看、無需等待整檔傳輸、天生同步。
     - **模式 2（P2P 資源直傳 / `FILE_TRANSFER`）**：原畫質無損直傳（支援 fMP4/WebM MSE 邊傳邊播與一般影音檔 OPFS/Blob 接收後權威定序同步播放）。
2. **Popup 失焦銷毀與常駐控制痛點**：
   - Chrome Extension Popup 在開啟本機 `<input type="file">` 選擇視窗或切換分頁時會自動失焦銷毀，無法支撐本地檔案選取、傳輸進度監控與長時間串流管理。
3. **外觀可客製化需求**：
   - 既有介面硬編碼深色 `slate-900` 與單一翠綠色調，無法跟隨作業系統亮／暗模式或讓使用者依偏好切換配色方案。
4. **MV3 合規與既有系統隔離紅線**：
   - 必須 100% 遵守 Chrome Web Store **禁止遠端程式碼（No Remotely Hosted Code）** 與 **零權限警告升級（不新增高風險權限）**，且本地影音流量**嚴禁降級至官方 256MB Fly.io 中繼伺服器**。

---

## 2. 評估方案比較 (Options Considered)

### 2.1 本地 P2P 串流引擎承載層比較

| 評估維度 | 方案 A：獨立放映室分頁 `theater.html` 直接持有 PeerJS（推薦） | 方案 B：繞經既有 `Offscreen Document` 轉傳 |
| :--- | :--- | :--- |
| **MediaStream 傳遞** | 原生支援，零拷貝直出直收 | `chrome.runtime.sendMessage` 無法傳遞 `MediaStream` |
| **64KB 高頻分塊效能** | 直接走 `RTCDataChannel` Binary ArrayBuffer，零跨進程序列化開銷 | 需 Base64/結構化複製跨 SW 轉傳，效能嚴重劣化 |
| **對 2.x 既有穩定性影響** | **零影響**（既有 18 平台 `Offscreen` 與 `RoomCoordinator` 完全隔離） | 高風險，易污染現有網頁同步狀態機 |
| **記憶體與暫存清理** | 分頁關閉／離房自動釋放 ObjectURL 與 OPFS 暫存檔 | 需額外跨進程垃圾回收 |

### 2.2 模式 2（P2P 資源直傳）實作技術比較

| 評估維度 | 方案 A：純 JS `mp4box`＋純 TS Matroska EBML 即時無損重封裝＋MSE 滑動緩衝視窗（預設）＋全量預載（保留選配）（推薦） | 方案 B：打包 `ffmpeg.wasm` 即時轉封裝 |
| :--- | :--- | :--- |
| **套件包體積** | `mp4box` (~100 KB) ＋ 純 TS `mkvDemuxer`/`mkvTransmuxer` (~20 KB)（零 WASM、零 `eval`） | 膨脹 `30–60 MB` WASM 與 Worker 資產 |
| **MV3 CSP 合規性** | 100% 原生合規，無須放寬 `wasm-unsafe-eval` | 需修改 CSP 且易受審核阻礙 |
| **起播速度與記憶體** | **秒級邊緩衝邊播**：支援 `.mp4`/`.webm`/`.mkv`（H.264/HEVC/AV1/VP9 + AAC/Opus/MP3）按需重封裝並維持約 25s 前置緩衝視窗、自動清理 30s 前已播區段與關鍵幀隨機 Seek；若遇不支援之視訊編碼（如 10-bit Hi10P）精準回報 `ERR_MSE_VIDEO_CODEC_UNSUPPORTED` 並引導切換或轉檔 | 記憶體峰值高，大檔易 OOM |

---

## 3. 最終決策與理由 (Decision & Rationale)

1. **獨立放映室分頁承載雙模式 P2P 引擎（方案 A）**：
   - 新增 `extension/src/theater/index.html`（`theater.html`），直接承載本地影片 `<video>`、向量字幕疊加層、模式 1（`MediaStreamEngine`）與模式 2（`FileTransferEngine`），透過同 Origin `BroadcastChannel('syncine-local-stream')` 與 Side Panel 毫秒級通訊。
   - 使用獨立分享碼前綴 `P2P-LS:<RoomID>`（對應 PeerJS 命名空間 `syncine-ls-<RoomID>`），避免與 2.x `WEB_SYNC` 的 `P2P:<RoomID>` 碰撞，且觀眾貼入邀請碼即可智慧辨識並自動開啟放映室分頁。
2. **引入 Chrome Side Panel API (`chrome.sidePanel`)**：
   - `manifest.json` 僅新增 `"sidePanel"`（Chrome Web Store 零警告權限）與 `"side_panel": { "default_path": "src/sidepanel/index.html" }`。
   - 抽離共用面板元件，Popup 與 Side Panel 共享網頁同步狀態，Side Panel 額外提供常駐式「P2P 本地串流」控制分頁與 Popup ⇄ Side Panel 一鍵切換。
3. **導入語意化 CSS Variables 主題與 5 色系配色系統**：
   - 支援 `appearance: 'system' | 'light' | 'dark'`（預設 `system` 跟隨 `prefers-color-scheme`）與 `accent: 'emerald' | 'ocean' | 'violet' | 'rose' | 'amber'`（預設 `emerald`）。
   - 偏好持久化於 `chrome.storage.local`（`syncine_theme_preference`），Popup、Side Panel、Theater 三端即時連動。
4. **外掛字幕分離傳輸與向量渲染**：
   - 純 TS 解析 `.srt`、`.vtt`、`.ass`/`.ssa`（清除控制標籤、防 XSS），透過 `DataChannel` 一次性傳送結構化 Cue 與 200ms 時間軸同步，避免燒錄畫質受損並允許觀眾自訂字級、透明度、開關與偏移。

---

## 4. 系統影響與防禦策略 (Consequences & Mitigations)

- **正面效益**：
  - 徹底解鎖本地私密影片＋外掛字幕免上傳共賞，兼顧「即時觀看（模式 1）」與「無損原畫質直傳（模式 2）」。
  - Side Panel 解決選檔失焦問題並提供長期常駐觀影伴侶體驗。
  - 主題系統大幅提升亮／暗環境可讀性與個人化質感。
- **潛在風險與緩解策略**：
  1. **房主星狀拓撲頻寬上限 (`O(N)`)**：UI 明示建議觀眾人數上限（5 人）並於模式 1 提供 `720p/1080p` 與 `2.5 / 5 / 8 Mbps` 動態碼率上限調整（`RTCRtpSender.setParameters`）。
  2. **本地影片無聲編碼（AC3 / EAC3 / DTS）**：載入影片後自動偵測音訊軌／解碼狀態，異常時提示轉換 AAC / Opus 音軌。
  3. **對稱型 NAT 無法純 STUN 穿透**：嚴禁降級至官方 Fly.io 中繼；改提供進階折疊區支援使用者自填自架 TURN 伺服器憑證（僅存本機、絕不寫入日誌與診斷報表）。
  4. **OPFS 暫存殘留**：觀眾離房、`beforeunload` 或重新接收新檔時強制刪除對應 OPFS 暫存檔並釋放 `URL.createObjectURL`。

---

## 5. 相容性驗證清單 (Compatibility Checklist)

- [x] 不破壞現有 MV3 Service Worker 與 `Offscreen Document` 訊息轉發。
- [x] 保持 WebSocket / PeerJS 既有 2.x 通訊協定與 18 大平台適配器 100% 向下相容。
- [x] `manifest.json` 僅新增零警告權限 `"sidePanel"`，絕不新增 `<all_urls>` 或高風險權限。
- [x] 100% 本地靜態編譯打包，符合 No Remotely Hosted Code 政策。

---

## 6. 規格驅動開發同步檢核 (SDD Spec-Sync Checklist)

- [x] 系統規格書 [Syncine_System_Specification.md](../../Syncine_System_Specification.md) 新增第 14 章（3.0.0 試驗規格與通訊協定 TypeScript Schema）。
- [x] 新增 ReturnCode 與四語系字典對齊（`zh-TW`、`en-US`、`ja-JP`、`zh-CN`）。
- [x] 零規格漂移：所有 3.0.0 實驗模組嚴格對齊第 14 章契約並具對應自動化單元測試。
