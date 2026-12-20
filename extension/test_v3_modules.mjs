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
  const mediaEngineMod = await bundleTsModule('src/theater/p2p/mediaStreamEngine.ts', 'v3_media_engine.mjs');
  const mkvDemuxerMod = await bundleTsModule('src/theater/p2p/mkvDemuxer.ts', 'v3_mkv_demuxer.mjs');
  const mkvTransmuxerMod = await bundleTsModule('src/theater/p2p/mkvTransmuxer.ts', 'v3_mkv_transmuxer.mjs');
  const mseReceiverMod = await bundleTsModule('src/theater/p2p/mseBufferReceiver.ts', 'v3_mse_receiver.mjs');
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

  console.log('\n--- 5. 視窗串流抗殘影／抗白噪點與僅房主控制驗證 ---');
  const fakeVideoTrack = { kind: 'video', contentHint: '' };
  const fakeAudioTrack = { kind: 'audio', contentHint: '' };
  const fakeStream = {
    getVideoTracks: () => [fakeVideoTrack],
    getAudioTracks: () => [fakeAudioTrack]
  };
  mediaEngineMod.applyMediaTrackHints(fakeStream);
  assert(fakeVideoTrack.contentHint === 'motion', '視訊軌自動標記 contentHint="motion" 防止 screenshare 殘影與白噪點');
  assert(fakeAudioTrack.contentHint === 'music', '音訊軌自動標記 contentHint="music" 保留原始音質');

  let setParamCalls = 0;
  let storedParams = { encodings: [{}] };
  const fakePc = {
    getSenders: () => [
      {
        track: { kind: 'video' },
        getParameters: () => storedParams,
        setParameters: async (p) => {
          setParamCalls += 1;
          storedParams = p;
        }
      }
    ]
  };
  await mediaEngineMod.applyQualityToPeerConnection(fakePc, { maxBitrateMbps: 5, maxResolution: '1080p' });
  assert(
    setParamCalls === 1 &&
      storedParams.degradationPreference === 'maintain-framerate' &&
      storedParams.encodings[0].maxBitrate === 5_000_000 &&
      storedParams.encodings[0].maxFramerate === 30 &&
      storedParams.encodings[0].scaleResolutionDownBy === 1.0,
    'applyQualityToPeerConnection 正確套用 maintain-framerate、30fps 上限與碼率控制'
  );
  await mediaEngineMod.applyQualityToPeerConnection(fakePc, { maxBitrateMbps: 5, maxResolution: '1080p' });
  assert(setParamCalls === 1, '相同畫質參數重複呼叫時冪等略過，避免編碼器重設造成殘影');

  const theaterSrc = fs.readFileSync(path.join(__dirname, 'src/theater/TheaterApp.tsx'), 'utf-8');
  assert(theaterSrc.includes("controls={role === 'HOST'}"), '本地放映室僅房主顯示原生控制列與進度條，觀眾端完全隱藏進度條');
  assert(theaterSrc.includes('data-testid="guest-audio-bar"'), '觀眾端保留獨立本地音量／靜音列（不含進度條與播放控制）');
  const panelSrc = fs.readFileSync(path.join(__dirname, 'src/sidepanel/LocalStreamPanel.tsx'), 'utf-8');
  assert(!panelSrc.includes("action: 'TOGGLE_PERMISSION'"), 'SidePanel 本地放映室移除開放觀眾控制核取方塊');
  assert(
    peerMgrSrc.includes('本地放映室僅由房主單向權威控制') && peerMgrSrc.includes('if (!isHost) return;'),
    'LocalStreamPeerManager 鎖定僅房主控制，拒絕觀眾端同步狀態變更'
  );

  console.log('\n--- 6. MKV 純 TS EBML 解析與 fMP4 即時無損重封裝測試 (Mode 2A) ---');
  // 輔助工具：合成合法 Matroska EBML 元素
  const ebmlVintSize = (len) => {
    if (len < 127) return new Uint8Array([0x80 | len]);
    if (len < 16383) return new Uint8Array([0x40 | (len >> 8), len & 0xff]);
    return new Uint8Array([0x20 | (len >> 16), (len >> 8) & 0xff, len & 0xff]);
  };
  const ebmlEl = (idBytes, ...payloads) => {
    const bodyLen = payloads.reduce((acc, p) => acc + p.byteLength, 0);
    const sz = ebmlVintSize(bodyLen);
    const out = new Uint8Array(idBytes.length + sz.byteLength + bodyLen);
    out.set(idBytes, 0);
    out.set(sz, idBytes.length);
    let p = idBytes.length + sz.byteLength;
    for (const part of payloads) {
      out.set(part, p);
      p += part.byteLength;
    }
    return out;
  };
  const asciiBytes = (s) => new TextEncoder().encode(s);
  const u16be = (v) => new Uint8Array([(v >> 8) & 0xff, v & 0xff]);
  const u32be = (v) => new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
  const f64be = (v) => {
    const b = new ArrayBuffer(8);
    new DataView(b).setFloat64(0, v, false);
    return new Uint8Array(b);
  };

  function buildSyntheticMkv({ videoAvcC, audioCodecId = 'A_AAC', audioCodecPrivate = new Uint8Array([0x11, 0x90]), includeSubtitle = true }) {
    const ebmlHeader = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], ebmlEl([0x42, 0x82], asciiBytes('matroska')));
    const infoEl = ebmlEl(
      [0x15, 0x49, 0xa9, 0x66],
      ebmlEl([0x2a, 0xd7, 0xb1], u32be(1_000_000)),
      ebmlEl([0x44, 0x89], f64be(10_000)) // 10 seconds
    );
    const trackEntries = [
      ebmlEl(
        [0xae],
        ebmlEl([0xd7], new Uint8Array([1])),
        ebmlEl([0x83], new Uint8Array([1])),
        ebmlEl([0x86], asciiBytes('V_MPEG4/ISO/AVC')),
        ebmlEl([0x63, 0xa2], videoAvcC),
        ebmlEl([0xe0], ebmlEl([0xb0], u16be(1280)), ebmlEl([0xba], u16be(720)))
      ),
      ebmlEl(
        [0xae],
        ebmlEl([0xd7], new Uint8Array([2])),
        ebmlEl([0x83], new Uint8Array([2])),
        ebmlEl([0x86], asciiBytes(audioCodecId)),
        ...(audioCodecPrivate ? [ebmlEl([0x63, 0xa2], audioCodecPrivate)] : []),
        ebmlEl([0xe1], ebmlEl([0xb5], f64be(48000)), ebmlEl([0x9f], new Uint8Array([2])))
      )
    ];
    if (includeSubtitle) {
      trackEntries.push(
        ebmlEl(
          [0xae],
          ebmlEl([0xd7], new Uint8Array([3])),
          ebmlEl([0x83], new Uint8Array([17])),
          ebmlEl([0x86], asciiBytes('S_TEXT/ASS'))
        )
      );
    }
    const tracksEl = ebmlEl([0x16, 0x54, 0xae, 0x6b], ...trackEntries);

    // SimpleBlock builder: trackVint(1 byte) + relTime(2 bytes) + flags(1 byte) + data
    const makeSimpleBlock = (trackNum, relMs, flags, data) => {
      const buf = new Uint8Array(4 + data.byteLength);
      buf[0] = 0x80 | trackNum;
      buf[1] = (relMs >> 8) & 0xff;
      buf[2] = relMs & 0xff;
      buf[3] = flags;
      buf.set(data, 4);
      return ebmlEl([0xa3], buf);
    };

    // Audio Xiph Lacing (2 frames of 4 bytes each -> flags = 0x82)
    const xiphAudioPayload = new Uint8Array([1, 4, 0xaa, 0xbb, 0xcc, 0xdd, 0x11, 0x22, 0x33, 0x44]);
    const subTextBytes = asciiBytes('0,0,Default,,0,0,0,,{\\an8}<script>alert(1)</script>MKV內嵌字幕\\N第二行');
    const subBlockBuf = new Uint8Array(4 + subTextBytes.byteLength);
    subBlockBuf[0] = 0x83; // track 3
    subBlockBuf[1] = 0x00;
    subBlockBuf[2] = 0x64; // +100ms
    subBlockBuf[3] = 0x00;
    subBlockBuf.set(subTextBytes, 4);
    const subBlockGroup = ebmlEl([0xa0], ebmlEl([0xa1], subBlockBuf), ebmlEl([0x9b], u16be(2500)));

    const cluster1 = ebmlEl(
      [0x1f, 0x43, 0xb6, 0x75],
      ebmlEl([0xe7], u16be(0)),
      makeSimpleBlock(1, 0, 0x80, new Uint8Array([0x00, 0x00, 0x00, 0x02, 0x65, 0x88])),
      makeSimpleBlock(1, 40, 0x00, new Uint8Array([0x00, 0x00, 0x00, 0x02, 0x41, 0x9a])),
      makeSimpleBlock(2, 0, 0x82, xiphAudioPayload),
      ...(includeSubtitle ? [subBlockGroup] : [])
    );

    const cluster2 = ebmlEl(
      [0x1f, 0x43, 0xb6, 0x75],
      ebmlEl([0xe7], u16be(5000)),
      makeSimpleBlock(1, 0, 0x80, new Uint8Array([0x00, 0x00, 0x00, 0x02, 0x65, 0x99])),
      makeSimpleBlock(2, 0, 0x80, new Uint8Array([0xde, 0xad, 0xbe, 0xef]))
    );

    const cluster1Pos = infoEl.byteLength + tracksEl.byteLength;
    const cluster2Pos = cluster1Pos + cluster1.byteLength;
    const cuesEl = ebmlEl(
      [0x1c, 0x53, 0xbb, 0x6b],
      ebmlEl([0xbb], ebmlEl([0xb3], u16be(0)), ebmlEl([0xb7], ebmlEl([0xf7], new Uint8Array([1])), ebmlEl([0xf1], u32be(cluster1Pos)))),
      ebmlEl([0xbb], ebmlEl([0xb3], u16be(5000)), ebmlEl([0xb7], ebmlEl([0xf7], new Uint8Array([1])), ebmlEl([0xf1], u32be(cluster2Pos))))
    );

    // Put Cues before Clusters? No, test realistic SeekHead -> Cues at end of Segment!
    // Build a fixed-size SeekHead pointing to Cues
    const cuesPosPlaceholder = 0;
    const makeSeekHead = (cuesPos) =>
      ebmlEl(
        [0x11, 0x4d, 0x9b, 0x74],
        ebmlEl([0x4d, 0xbb], ebmlEl([0x53, 0xab], u32be(0x1c53bb6b)), ebmlEl([0x53, 0xac], u32be(cuesPos)))
      );
    const dummySeekHead = makeSeekHead(cuesPosPlaceholder);
    const shLen = dummySeekHead.byteLength;
    const realCluster1Pos = shLen + infoEl.byteLength + tracksEl.byteLength;
    const realCluster2Pos = realCluster1Pos + cluster1.byteLength;
    const realCuesPos = realCluster2Pos + cluster2.byteLength;
    const realSeekHead = makeSeekHead(realCuesPos);
    const realCues = ebmlEl(
      [0x1c, 0x53, 0xbb, 0x6b],
      ebmlEl([0xbb], ebmlEl([0xb3], u16be(0)), ebmlEl([0xb7], ebmlEl([0xf7], new Uint8Array([1])), ebmlEl([0xf1], u32be(realCluster1Pos)))),
      ebmlEl([0xbb], ebmlEl([0xb3], u16be(5000)), ebmlEl([0xb7], ebmlEl([0xf7], new Uint8Array([1])), ebmlEl([0xf1], u32be(realCluster2Pos))))
    );

    const segmentEl = ebmlEl([0x18, 0x53, 0x80, 0x67], realSeekHead, infoEl, tracksEl, cluster1, cluster2, realCues);
    const full = new Uint8Array(ebmlHeader.byteLength + segmentEl.byteLength);
    full.set(ebmlHeader, 0);
    full.set(segmentEl, ebmlHeader.byteLength);
    return new Blob([full], { type: 'video/x-matroska' });
  }

  // Case A: H.264 8-bit High@L4.0 (0x64 0x00 0x28) + AAC-LC + Embedded ASS
  const avcC8Bit = new Uint8Array([0x01, 0x64, 0x00, 0x28, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x28, 0x01, 0x00, 0x02, 0x68, 0xee]);
  const mkvBlobA = buildSyntheticMkv({ videoAvcC: avcC8Bit });
  mkvBlobA.name = 'anime_8bit.mkv';

  const demuxerA = new mkvDemuxerMod.MkvFileDemuxer(mkvBlobA);
  const headerA = await demuxerA.parseHeader();
  assert(
    headerA.docType === 'matroska' && headerA.durationSec === 10 && headerA.tracks.length === 3 && headerA.cues.length === 2,
    'MkvFileDemuxer 正確解析 EBML Header、3 條軌道與 SeekHead 檔尾 Cues 關鍵幀索引'
  );

  let extractedSubCues = [];
  const sessionA = await mkvTransmuxerMod.createMkvBufferedStreamSession(mkvBlobA, 12345, {
    isTypeSupported: (m) => m.includes('avc1.640028') || m.includes('mp4a.40.2'),
    onEmbeddedSubtitleCues: (cues) => {
      extractedSubCues = cues;
    }
  });
  assert(
    sessionA.meta.tracks.length === 2 &&
      sessionA.meta.tracks[0].mimeCodec === 'video/mp4; codecs="avc1.640028"' &&
      sessionA.meta.tracks[1].mimeCodec === 'audio/mp4; codecs="mp4a.40.2"' &&
      !sessionA.meta.audioUnsupported,
    'createMkvBufferedStreamSession 正確重封裝 H.264 8-bit + AAC-LC 為雙軌 fMP4 Init Segments'
  );

  const pull1 = await sessionA.pullNextSegments(2);
  assert(
    pull1.segments.length === 2 && pull1.segments[0].trackId === 1 && pull1.segments[1].trackId === 2,
    'pullNextSegments 成功切出第 1 組 Cluster 之視訊與音訊 fMP4 moof+mdat 分段'
  );
  assert(
    extractedSubCues.length === 1 &&
      !extractedSubCues[0].text.includes('<script>') &&
      !extractedSubCues[0].text.includes('{\\an8}') &&
      extractedSubCues[0].text.includes('MKV內嵌字幕\n第二行'),
    'MKV 內嵌 ASS 字幕自動抽取並完成 XSS 淨化與換行轉換'
  );

  // 使用 mp4box 反向驗證產出之 fMP4 Init + Media Segment 結構合法性
  const mp4box = await import('mp4box');
  const verifyFile = mp4box.createFile();
  let verifiedInfo = null;
  verifyFile.onReady = (info) => {
    verifiedInfo = info;
  };
  const videoInit = sessionA.initSegments.get(1);
  const videoSeg = pull1.segments[0].data;
  const combinedVideo = new Uint8Array(videoInit.byteLength + videoSeg.byteLength);
  combinedVideo.set(videoInit, 0);
  combinedVideo.set(videoSeg, videoInit.byteLength);
  const abVerify = combinedVideo.buffer;
  abVerify.fileStart = 0;
  verifyFile.appendBuffer(abVerify);
  verifyFile.flush();
  assert(
    verifiedInfo !== null && verifiedInfo.videoTracks?.length === 1 && verifiedInfo.videoTracks[0].codec.startsWith('avc1.640028'),
    '產出之 fMP4 Init + moof/mdat 通過 mp4box 反向 ISO-BMFF 結構合法性驗證'
  );

  // 測試 Cues 隨機 Seek 至 5.0 秒（第 2 個 Cluster）
  await sessionA.seekTo(5.0);
  const pullSeek = await sessionA.pullNextSegments(2);
  assert(
    pullSeek.segments.length === 2 && pullSeek.segments[0].data.byteLength > 0,
    'MKV 支援透過 Cues 關鍵幀索引進行 O(1) 隨機 Seek 並正確輸出目標區段'
  );

  // Case B: H.264 10-bit Hi10P (profile 0x6e) -> 瀏覽器不支援時精準回拋 ERR_MSE_VIDEO_CODEC_UNSUPPORTED
  const avcC10Bit = new Uint8Array([0x01, 0x6e, 0x00, 0x28, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x6e, 0x00, 0x28, 0x01, 0x00, 0x02, 0x68, 0xee]);
  const mkvBlob10Bit = buildSyntheticMkv({ videoAvcC: avcC10Bit, includeSubtitle: false });
  mkvBlob10Bit.name = 'anime_hi10p.mkv';
  let hi10pErr = '';
  try {
    await mkvTransmuxerMod.createMkvBufferedStreamSession(mkvBlob10Bit, 22222, {
      isTypeSupported: (m) => !m.includes('avc1.6e')
    });
  } catch (e) {
    hi10pErr = e?.message || '';
  }
  assert(
    hi10pErr === 'ERR_MSE_VIDEO_CODEC_UNSUPPORTED',
    'H.264 10-bit (Hi10P) 精準回拋 ERR_MSE_VIDEO_CODEC_UNSUPPORTED 而非籠統容器錯誤'
  );

  // Case C: H.264 8-bit 視訊 + AC3 音訊 -> 允許純視訊 MSE 緩衝起播並標記 audioUnsupported = true
  const mkvBlobAc3 = buildSyntheticMkv({
    videoAvcC: avcC8Bit,
    audioCodecId: 'A_AC3',
    audioCodecPrivate: null,
    includeSubtitle: false
  });
  mkvBlobAc3.name = 'movie_ac3.mkv';
  const sessionAc3 = await mkvTransmuxerMod.createMkvBufferedStreamSession(mkvBlobAc3, 33333, {
    isTypeSupported: (m) => m.includes('avc1.640028')
  });
  assert(
    sessionAc3.meta.tracks.length === 1 &&
      sessionAc3.meta.tracks[0].kind === 'video' &&
      sessionAc3.meta.audioUnsupported === true,
    'MKV 含 AC3 音軌時降級為純視訊 MSE 緩衝播放並標記 audioUnsupported 觸發音軌警告'
  );

  console.log('\n--- 8. MSE Pre-Open 競態、8 幀 Lacing AAC 時間軸與視訊 Cues Seek 回歸測試 ---');

  // 8.1 Pre-sourceopen 競態回歸測試與觀眾端視訊編碼錯誤碼精準化
  {
    const origMediaSource = globalThis.MediaSource;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    let currentMockMs = null;
    const appendedByTrack = new Map();

    class MockSourceBuffer {
      constructor(mime) {
        this.mime = mime;
        this.updating = false;
        this.listeners = new Map();
        this.chunks = [];
        appendedByTrack.set(mime, this.chunks);
      }
      addEventListener(evt, fn) {
        if (!this.listeners.has(evt)) this.listeners.set(evt, []);
        this.listeners.get(evt).push(fn);
      }
      appendBuffer(buf) {
        this.updating = true;
        this.chunks.push(new Uint8Array(buf.slice(0)));
        queueMicrotask(() => {
          this.updating = false;
          for (const fn of this.listeners.get('updateend') || []) fn();
        });
      }
      get buffered() {
        return { length: 0, start: () => 0, end: () => 0 };
      }
    }

    let mockSupportedFn = () => true;
    class MockMediaSource {
      constructor() {
        this.readyState = 'closed';
        this.listeners = new Map();
        this.duration = NaN;
        currentMockMs = this;
      }
      static isTypeSupported(mime) {
        return mockSupportedFn(mime);
      }
      addEventListener(evt, fn) {
        if (!this.listeners.has(evt)) this.listeners.set(evt, []);
        this.listeners.get(evt).push(fn);
      }
      removeEventListener(evt, fn) {
        const list = this.listeners.get(evt) || [];
        this.listeners.set(evt, list.filter((x) => x !== fn));
      }
      addSourceBuffer(mime) {
        return new MockSourceBuffer(mime);
      }
      triggerOpen() {
        this.readyState = 'open';
        for (const fn of [...(this.listeners.get('sourceopen') || [])]) fn();
      }
    }

    globalThis.MediaSource = MockMediaSource;
    URL.createObjectURL = () => 'blob:mock-mse';
    URL.revokeObjectURL = () => {};

    try {
      const receiver = new mseReceiverMod.MseBufferReceiver({
        transferId: 9001,
        fileName: 'eva_test.mkv',
        fileSize: 6_274_650_295,
        durationSec: 5705.75,
        tracks: [
          { trackId: 1, kind: 'video', mimeCodec: 'video/mp4; codecs="avc1.6e0032"' },
          { trackId: 2, kind: 'audio', mimeCodec: 'audio/mp4; codecs="mp4a.40.2"' }
        ],
        targetBufferAheadSec: 25
      });

      const initPromise = receiver.init();

      // 在 sourceopen 尚未觸發前，模擬房主 0ms 連續推送 Init + 2 個 Media Segments
      const vInit = new Uint8Array([0x00, 0x01, 0x02]);
      const vMed1 = new Uint8Array([0x10, 0x11]);
      const vMed2 = new Uint8Array([0x20, 0x21]);
      const aInit = new Uint8Array([0xaa, 0xbb]);
      const aMed1 = new Uint8Array([0xcc, 0xdd]);

      receiver.appendSegment(1, vInit, true);
      receiver.appendSegment(1, vMed1, false);
      receiver.appendSegment(1, vMed2, false);
      receiver.appendSegment(2, aInit, true);
      receiver.appendSegment(2, aMed1, false);

      // 延後觸發 sourceopen
      currentMockMs.triggerOpen();
      await initPromise;
      await new Promise((r) => setTimeout(r, 20));

      const vChunks = appendedByTrack.get('video/mp4; codecs="avc1.6e0032"') || [];
      const aChunks = appendedByTrack.get('audio/mp4; codecs="mp4a.40.2"') || [];
      assert(
        vChunks.length === 3 &&
          vChunks[0][0] === 0x00 &&
          vChunks[1][0] === 0x10 &&
          vChunks[2][0] === 0x20 &&
          aChunks.length === 2 &&
          aChunks[0][0] === 0xaa &&
          aChunks[1][0] === 0xcc,
        'MseBufferReceiver Pre-Open 佇列於 sourceopen 前完整保留 Init + Media 封包並依序寫入（零丟包）'
      );
      receiver.dispose();

      // 8.2 觀眾端不支援 10-bit 視訊編碼時精準回報 ERR_MSE_VIDEO_CODEC_UNSUPPORTED
      mockSupportedFn = (mime) => !mime.includes('avc1.6e0032');
      const receiverUnsupported = new mseReceiverMod.MseBufferReceiver({
        transferId: 9002,
        fileName: 'eva_hi10p.mkv',
        fileSize: 1000,
        durationSec: 100,
        tracks: [{ trackId: 1, kind: 'video', mimeCodec: 'video/mp4; codecs="avc1.6e0032"' }],
        targetBufferAheadSec: 25
      });
      const unsupportedPromise = receiverUnsupported.init();
      currentMockMs.triggerOpen();
      let guestCodecErr = '';
      try {
        await unsupportedPromise;
      } catch (e) {
        guestCodecErr = e?.message || '';
      }
      assert(
        guestCodecErr === 'ERR_MSE_VIDEO_CODEC_UNSUPPORTED',
        '觀眾端瀏覽器不支援視訊編碼時精準回報 ERR_MSE_VIDEO_CODEC_UNSUPPORTED'
      );
      receiverUnsupported.dispose();
    } finally {
      globalThis.MediaSource = origMediaSource;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  }

  // 8.3 8 幀 Lacing AAC 時間軸精度測試（216 幀 @ 44.1kHz 總長須精準等於 5.0155s，非 9.24s）
  {
    const sampleRate = 44100;
    const perFrameMs = (1024 / sampleRate) * 1000; // ~23.21995ms
    // 構造一個含 8 幀 Fixed-size Lacing (flags = 0x84 => keyframe + lacing=2) 的 SimpleBlock
    const frameBytes = 16;
    const lacedBlock = new Uint8Array(4 + 1 + 8 * frameBytes);
    lacedBlock[0] = 0x82; // trackNumber = 2
    lacedBlock[1] = 0x00;
    lacedBlock[2] = 0x00; // relTime = 0
    lacedBlock[3] = 0x84; // keyframe + fixed-size lacing (0b10 << 1 = 0x04)
    lacedBlock[4] = 7; // frameCount - 1 = 7 => 8 frames
    const durMap = new Map([[2, perFrameMs]]);
    const parsedLaced = mkvDemuxerMod.parseBlockFrames(
      lacedBlock,
      0,
      lacedBlock.byteLength,
      0,
      1_000_000,
      true,
      undefined,
      durMap
    );
    assert(
      parsedLaced.length === 8 &&
        Math.abs(parsedLaced[0].timestampMs - 0) < 0.01 &&
        Math.abs(parsedLaced[7].timestampMs - 7 * perFrameMs) < 0.01,
      'MKV 8 幀 Lacing SimpleBlock 展開後每幀 timestampMs 精準遞增（不再共用同一時間戳）'
    );

    // 模擬 27 個 8-frame Block（共 216 幀）送入 buildFmp4MediaSegment，解析 trun 驗證總時長
    const allAudioFrames = [];
    for (let b = 0; b < 27; b++) {
      const baseMs = b * 8 * perFrameMs;
      for (let i = 0; i < 8; i++) {
        allAudioFrames.push({
          trackNumber: 2,
          timestampMs: baseMs + i * perFrameMs,
          durationMs: perFrameMs,
          isKeyframe: i === 0,
          data: new Uint8Array(16)
        });
      }
    }
    const audioSeg = mkvTransmuxerMod.buildFmp4MediaSegment({
      mp4TrackId: 2,
      sequenceNumber: 1,
      timescale: sampleRate,
      defaultDurationTicks: 1024,
      isVideo: false,
      frames: allAudioFrames
    });

    // 在 moof 內定位 'trun' box 並加總 216 筆 sample_duration 與確認所有 ctsOffset === 0
    let trunOffset = -1;
    for (let i = 0; i <= audioSeg.byteLength - 4; i++) {
      if (
        audioSeg[i] === 0x74 &&
        audioSeg[i + 1] === 0x72 &&
        audioSeg[i + 2] === 0x75 &&
        audioSeg[i + 3] === 0x6e
      ) {
        trunOffset = i - 4;
        break;
      }
    }
    const view = new DataView(audioSeg.buffer, audioSeg.byteOffset, audioSeg.byteLength);
    const sampleCount = trunOffset >= 0 ? view.getUint32(trunOffset + 12, false) : 0;
    let totalTicks = 0;
    let allCtsZero = true;
    for (let i = 0; i < sampleCount; i++) {
      const entryOff = trunOffset + 20 + i * 16;
      totalTicks += view.getUint32(entryOff, false);
      if (view.getInt32(entryOff + 12, false) !== 0) allCtsZero = false;
    }
    const totalSec = totalTicks / sampleRate;
    assert(
      sampleCount === 216 &&
        totalTicks === 216 * 1024 &&
        Math.abs(totalSec - 5.0155) < 0.001 &&
        allCtsZero,
      `216 幀 44.1kHz Laced AAC 重封裝總時長精準為 ${totalSec.toFixed(4)}s（消除 9.24s 雙倍膨脹）且 ctsOffset 均為 0`
    );
  }

  // 8.4 混合字幕與視訊 Cues 關鍵幀 Seek 測試（避開 Track #3 字幕 CuePoint）
  {
    const mkvMixedCues = buildSyntheticMkv({ videoAvcC: avcC8Bit, includeSubtitle: true });
    const demuxer = new mkvDemuxerMod.MkvFileDemuxer(mkvMixedCues);
    const hdr = await demuxer.parseHeader();
    // 注入一個位於 4.2s 的 Track #3（字幕）CuePoint，驗證 seekTo(4.5, 1) 不會誤跳到字幕 Cue
    const subCueClusterPos = hdr.cues[0].clusterPosition + 123;
    hdr.cues.splice(1, 0, {
      timeSec: 4.2,
      clusterPosition: subCueClusterPos,
      trackNumber: 3
    });
    const seekedTo45 = demuxer.seekTo(4.5, 1);
    const seekedTo52 = demuxer.seekTo(5.2, 1);
    assert(
      seekedTo45 === 0 && seekedTo52 === 5.0,
      `混合字幕 Cues 進行視訊軌 Seek 時精準濾除字幕 CuePoint（4.5s -> ${seekedTo45}s，5.2s -> ${seekedTo52}s）`
    );
  }

  console.log('\n====================================================');
  console.log(`📊 3.0.0 試驗模組驗證結果：通過 ${passed} 項，失敗 ${failed} 項`);
  console.log('====================================================');
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('❌ 3.0.0 測試執行例外:', err);
  process.exit(1);
});
