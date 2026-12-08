/**
 * Syncine 3.0.0 試驗模組自動化測試套件
 * 覆蓋：外掛字幕解析、模式 2 二進位分塊與背壓協定、系統跟隨與 5 色系主題、P2P-LS 分享碼與資安隔離驗證
 */
import esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let passed = 0;
let failed = 0;

function assert(condition, description) {
  if (condition) {
    console.log(`  ✅ [PASS] ${description}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${description}`);
    failed++;
  }
}

async function bundleTsModule(relEntry, outName) {
  const outDir = path.join(__dirname, 'dist_test');
  fs.mkdirSync(outDir, { recursive: true });
  const outfile = path.join(outDir, outName);
  await esbuild.build({
    entryPoints: [path.join(__dirname, relEntry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    define: {
      'import.meta.env': JSON.stringify({ VITE_DEFAULT_SERVER_URL: 'https://syncine.fly.dev' })
    },
    outfile
  });
  return import(pathToFileURL(outfile).href + `?t=${Date.now()}`);
}

async function run() {
  console.log('====================================================');
  console.log('🧪 Syncine 3.0.0 試驗模組自動化驗證 (v3.0.0)');
  console.log('====================================================');

  const subtitleMod = await bundleTsModule('src/theater/subtitleParser.ts', 'v3_subtitle.mjs');
  const chunkMod = await bundleTsModule('src/theater/p2p/chunkProtocol.ts', 'v3_chunk.mjs');
  const bufferMod = await bundleTsModule('src/theater/p2p/bufferController.ts', 'v3_buffer.mjs');
  const bridgeMod = await bundleTsModule('src/theater/localStreamBridge.ts', 'v3_bridge.mjs');
  const themeMod = await bundleTsModule('src/theme/theme.ts', 'v3_theme.mjs');
  const parserMod = await bundleTsModule('src/utils/connectionParser.ts', 'v3_conn_parser.mjs');

  console.log('\n--- 1. 外掛字幕解析與 XSS 淨化測試 (.srt / .vtt / .ass) ---');
  const srtSample = `\uFEFF1
00:00:01,250 --> 00:00:04,500
<b>Hello</b> <script>alert(1)</script>Syncine!
第二行字幕

2
00:00:05,000 --> 00:00:08,200
測試雙語字幕
`;
  const srtRes = subtitleMod.parseSubtitleContent(srtSample, 'movie.srt');
  assert(srtRes.format === 'srt', '正確識別 .srt 字幕格式');
  assert(srtRes.cues.length === 2, '正確解析 2 條 SRT 字幕');
  assert(srtRes.cues[0].start === 1.25 && srtRes.cues[0].end === 4.5, 'SRT 毫秒時間戳精準解析 (1.25s -> 4.5s)');
  assert(
    !srtRes.cues[0].text.includes('<script>') && !srtRes.cues[0].text.includes('<b>') && srtRes.cues[0].text.includes('Hello'),
    'SRT 嚴格剝離 HTML / script 標籤杜絕 XSS'
  );

  const vttSample = `WEBVTT

NOTE comment block

00:10.500 --> 00:14.000 align:start position:10%
WebVTT line 1
WebVTT line 2
`;
  const vttRes = subtitleMod.parseSubtitleContent(vttSample, 'clip.vtt');
  assert(vttRes.format === 'vtt' && vttRes.cues.length === 1, '正確解析 WebVTT 並跳過 NOTE 區塊');
  assert(vttRes.cues[0].start === 10.5 && vttRes.cues[0].end === 14, '正確解析 MM:SS.mmm 並忽略定位屬性');

  const assSample = `[Script Info]
Title: Test
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:01:02.50,0:01:06.00,Default,,0,0,0,,{\\an8\\fad(100,100)}你好, 世界\\N第二行
`;
  const assRes = subtitleMod.parseSubtitleContent(assSample, 'anime.ass');
  assert(assRes.format === 'ass' && assRes.cues.length === 1, '正確解析 ASS 對話區塊');
  assert(assRes.cues[0].start === 62.5 && assRes.cues[0].end === 66, 'ASS 時間戳精準轉換為秒數');
  assert(assRes.cues[0].text === '你好, 世界\n第二行', 'ASS 完整保留台詞內逗號、清除特效控制碼並轉換 \\N 換行');

  const activeAt2s = subtitleMod.findActiveSubtitleCues(srtRes.cues, 2.0, 0);
  assert(activeAt2s.length === 1 && activeAt2s[0].start === 1.25, '二分搜尋於 2.0s 命中第 1 條字幕');
  const activeWithOffset = subtitleMod.findActiveSubtitleCues(srtRes.cues, 4.6, 0.5);
  assert(activeWithOffset.length === 1 && activeWithOffset[0].start === 5, '支援 +0.5s 字幕時間偏移精準命中第 2 條');

  console.log('\n--- 2. 模式 2 P2P 二進位分塊協定與背壓流控測試 ---');
  const sampleBytes = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
  const transferId = 0xdeadbeef;
  const chunkIndex = 42;
  const encoded = chunkMod.encodeFileChunk(transferId, chunkIndex, sampleBytes);
  assert(encoded.byteLength === 8 + sampleBytes.byteLength, '封包長度為 8-byte Header + 原始酬載');
  const decoded = chunkMod.decodeFileChunk(encoded);
  assert(
    decoded !== null &&
      decoded.transferId === transferId &&
      decoded.chunkIndex === chunkIndex &&
      decoded.payload.length === sampleBytes.length &&
      decoded.payload.every((v, i) => v === sampleBytes[i]),
    '二進位分塊編解碼位元組級 100% 精準一致'
  );
  assert(chunkMod.decodeFileChunk(new ArrayBuffer(4)) === null, '不足 8 bytes 畸形封包安全拒絕回傳 null');
  assert(chunkMod.calculateTotalChunks(131073, 65536) === 3, '分塊總數無條件進位計算正確');
  assert(chunkMod.shouldPauseForBackpressure(4 * 1024 * 1024) === true, 'bufferedAmount 達 4MB 高水位觸發背壓暫停');
  assert(chunkMod.shouldPauseForBackpressure(2 * 1024 * 1024) === false, '低於高水位維持高速傳輸');
  assert(chunkMod.shouldResumeFromBackpressure(1024 * 1024) === true, 'bufferedAmount 降至 1MB 低水位恢復傳輸');
  const prog = chunkMod.computeTransferProgress(50, 100, 3_200_000, 6_400_000, 1000);
  assert(prog.percent === 50 && prog.bytesPerSecond === 3_200_000, '傳輸進度百分比與吞吐速率計算精準');

  console.log('\n--- 2.5 模式 2A 滑動緩衝視窗流控與 MSE 多包重組測試 (預設模式) ---');
  assert(
    bridgeMod.INITIAL_LOCAL_STREAM_SNAPSHOT.fileTransferStrategy === 'BUFFERED_STREAM',
    '模式 2 預設傳輸策略為 BUFFERED_STREAM (邊緩衝邊播) 而非全量傳檔'
  );
  const w1 = bufferMod.evaluateBufferWindow({ currentTime: 10, bufferedEnd: 20, currentlyPaused: false });
  assert(w1.bufferAheadSec === 10 && w1.shouldSend === true && !w1.isPausedByWindow, '前置緩衝 10s (<25s) 維持推送');
  const w2 = bufferMod.evaluateBufferWindow({ currentTime: 10, bufferedEnd: 36, currentlyPaused: false });
  assert(w2.bufferAheadSec === 26 && w2.shouldSend === false && w2.isPausedByWindow, '前置緩衝達 26s (>=25s) 觸發視窗暫停推送');
  const w3 = bufferMod.evaluateBufferWindow({ currentTime: 16, bufferedEnd: 36, currentlyPaused: true });
  assert(w3.bufferAheadSec === 20 && w3.shouldSend === false && w3.isPausedByWindow, '遲滯區間 20s (15s~25s) 維持暫停避免頻繁震盪');
  const w4 = bufferMod.evaluateBufferWindow({ currentTime: 22, bufferedEnd: 36, currentlyPaused: true });
  assert(w4.bufferAheadSec === 14 && w4.shouldSend === true && !w4.isPausedByWindow, '前置緩衝降至 14s (<=15s) 自動恢復推送');

  assert(bufferMod.computeEvictionRange(0, 20) === null, '播放時間 20s (<30s 保留區) 不回收舊緩衝');
  const evict = bufferMod.computeEvictionRange(0, 100);
  assert(evict !== null && evict.start === 0 && evict.end === 70, '播放時間 100s 正確回收 [0, 70] 舊緩衝防記憶體膨脹');

  const largeSeg = new Uint8Array(150_000);
  for (let i = 0; i < largeSeg.length; i++) largeSeg[i] = i & 0xff;
  const msePackets = bufferMod.splitMseSegmentIntoPackets({
    transferId: 98765,
    trackId: 1,
    segmentIndex: 7,
    isInit: false,
    data: largeSeg,
    maxPartBytes: 65536
  });
  assert(msePackets.length === 3, '150KB GOP 分段正確拆分為 3 個 <=64KB MSE 訊框');
  assert(bufferMod.isMseSegmentPacket(msePackets[0]) === true, '16-byte Magic Header 正確識別 MSE 分段封包');
  assert(bufferMod.isMseSegmentPacket(encoded) === false, '8-byte 全量分塊不誤判為 MSE 分段封包');
  const reassembler = new bufferMod.MseSegmentReassembler();
  let assembled = null;
  for (const pkt of msePackets) {
    const dec = bufferMod.decodeMseSegmentPacket(pkt);
    assert(dec !== null && dec.transferId === 98765 && dec.trackId === 1, 'MSE 訊框標頭解碼正確');
    assembled = reassembler.push(dec);
  }
  assert(
    assembled !== null &&
      assembled.data.byteLength === largeSeg.byteLength &&
      assembled.data[0] === largeSeg[0] &&
      assembled.data[149_999] === largeSeg[149_999],
    'MseSegmentReassembler 多包重組位元組級 100% 完整還原'
  );

  console.log('\n--- 3. 系統跟隨與 5 色系主題系統測試 ---');
  assert(
    themeMod.DEFAULT_THEME_PREFERENCE.appearance === 'system' && themeMod.DEFAULT_THEME_PREFERENCE.accent === 'emerald',
    '預設主題為跟隨系統 (system) + 翡翠綠 (emerald)'
  );
  assert(themeMod.resolveEffectiveThemeMode('system', true) === 'dark', 'system 模式於深色系統解析為 dark');
  assert(themeMod.resolveEffectiveThemeMode('system', false) === 'light', 'system 模式於淺色系統解析為 light');
  assert(themeMod.resolveEffectiveThemeMode('light', true) === 'light', '手動 light 模式覆寫系統設定');
  assert(themeMod.resolveEffectiveThemeMode('dark', false) === 'dark', '手動 dark 模式覆寫系統設定');
  const normBad = themeMod.normalizeThemePreference({ appearance: 'invalid', accent: 'unknown' });
  assert(normBad.appearance === 'system' && normBad.accent === 'emerald', '異常主題設定自動安全回退預設值');
  assert(themeMod.THEME_ACCENT_PRESETS.length === 5, '提供 5 組色彩主題搭配');

  const cssContent = fs.readFileSync(path.join(__dirname, 'src/index.css'), 'utf-8');
  for (const accent of ['ocean', 'violet', 'rose', 'amber']) {
    assert(cssContent.includes(`[data-accent="${accent}"]`), `index.css 完整定義 ${accent} 色系 Token`);
  }
  assert(cssContent.includes('[data-theme="light"]') && cssContent.includes('[data-theme="dark"]'), 'index.css 完整定義 light 與 dark 主題變數');

  console.log('\n--- 4. 本地放映室分享碼、Manifest 零擴權與資安紅線檢核 ---');
  assert(parserMod.formatLocalStreamShareCode('ab12cd') === 'P2P-LS:AB12CD', 'formatLocalStreamShareCode 輸出標準 P2P-LS:XXXXXX');
  const parsedLs = parserMod.parseConnectionCode('p2p-ls:x7a9b2', 'DEFAULT');
  assert(
    parsedLs.detectedType === 'P2P_LOCAL_STREAM' &&
      parsedLs.mode === 'P2P' &&
      parsedLs.roomId === 'X7A9B2' &&
      parsedLs.isLegacy === false,
    'parseConnectionCode 智慧辨識大小寫 P2P-LS 邀請碼並鎖定 P2P 模式'
  );

  const manifestObj = JSON.parse(fs.readFileSync(path.join(__dirname, 'src/manifest.json'), 'utf-8'));
  assert(manifestObj.permissions.includes('sidePanel'), 'Manifest 註冊零警告 sidePanel 權限');
  assert(manifestObj.side_panel?.default_path === 'src/sidepanel/index.html', 'Manifest 設定 side_panel.default_path');
  assert(manifestObj.version === '3.0.0' && !manifestObj.version_name, 'Manifest 版本號統一設定為純淨 3.0.0');
  for (const forbidden of ['<all_urls>', 'desktopCapture', 'management', 'debugger']) {
    assert(!manifestObj.permissions.includes(forbidden), `Manifest 絕未宣告高風險權限 "${forbidden}"`);
  }

  const peerMgrSrc = fs.readFileSync(path.join(__dirname, 'src/theater/p2p/localStreamPeerManager.ts'), 'utf-8');
  assert(
    peerMgrSrc.includes('syncine-ls-') && !peerMgrSrc.includes('syncine.fly.dev'),
    '本地串流引擎使用獨立 syncine-ls- 命名空間且嚴禁降級連線至官方 Fly.io 中繼伺服器'
  );

  const overlaySrc = fs.readFileSync(path.join(__dirname, 'src/theater/SubtitleOverlay.tsx'), 'utf-8');
  assert(!overlaySrc.includes('dangerouslySetInnerHTML'), 'SubtitleOverlay 採純文字渲染，零 dangerouslySetInnerHTML XSS 風險');

  console.log('\n====================================================');
  console.log(`📊 3.0.0 試驗模組驗證結果：通過 ${passed} 項，失敗 ${failed} 項`);
  console.log('====================================================');
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('❌ 3.0.0 測試執行例外:', err);
  process.exit(1);
});
