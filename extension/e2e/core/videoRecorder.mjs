import fs from 'fs';
import path from 'path';

function withTimeout(promise, ms, fallback = null) {
  let timer = null;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    })
  ]);
}

/**
 * 純 JavaScript 零依賴 WebM (VP8) 容器封裝器 (Matroska EBML)
 * 內建精確 Duration 與 Keyframe Cluster 分段，確保 Chrome / Edge / Windows Media Player / VLC 可直接播放與拖曳進度條。
 */
function muxVp8ChunksToWebm(chunks, { width, height, durationMs }) {
  const writeVintSize = (len) => {
    const out = new Uint8Array(8);
    out[0] = 0x01;
    let v = BigInt(len);
    for (let i = 7; i >= 1; i--) {
      out[i] = Number(v & 0xffn);
      v >>= 8n;
    }
    return out;
  };

  const writeSmallSize = (len) => {
    if (len < 0x7f) return new Uint8Array([0x80 | len]);
    if (len < 0x3fff) return new Uint8Array([0x40 | ((len >> 8) & 0x3f), len & 0xff]);
    if (len < 0x1fffff) return new Uint8Array([0x20 | ((len >> 16) & 0x1f), (len >> 8) & 0xff, len & 0xff]);
    if (len < 0x0fffffff) {
      return new Uint8Array([0x10 | ((len >> 24) & 0x0f), (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
    }
    return writeVintSize(len);
  };

  const concat = (arrays) => {
    const total = arrays.reduce((acc, a) => acc + a.length, 0);
    const res = new Uint8Array(total);
    let offset = 0;
    for (const a of arrays) {
      res.set(a, offset);
      offset += a.length;
    }
    return res;
  };

  const el = (idBytes, payload) => {
    const body = payload instanceof Uint8Array ? payload : concat(payload);
    return concat([new Uint8Array(idBytes), writeSmallSize(body.length), body]);
  };

  const uintBytes = (num) => {
    if (num === 0) return new Uint8Array([0]);
    const arr = [];
    let n = BigInt(Math.max(0, Math.round(num)));
    while (n > 0n) {
      arr.unshift(Number(n & 0xffn));
      n >>= 8n;
    }
    return new Uint8Array(arr);
  };

  const float64Bytes = (val) => {
    const buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, val, false);
    return new Uint8Array(buf);
  };

  const strBytes = (s) => new TextEncoder().encode(s);

  const ebmlHeader = el([0x1a, 0x45, 0xdf, 0xa3], [
    el([0x42, 0x86], uintBytes(1)),
    el([0x42, 0xf7], uintBytes(1)),
    el([0x42, 0xf2], uintBytes(4)),
    el([0x42, 0xf3], uintBytes(8)),
    el([0x42, 0x82], strBytes('webm')),
    el([0x42, 0x87], uintBytes(2)),
    el([0x42, 0xf7], uintBytes(2))
  ]);

  // Fix DocTypeReadVersion tag ID (0x4285)
  const validEbmlHeader = el([0x1a, 0x45, 0xdf, 0xa3], [
    el([0x42, 0x86], uintBytes(1)),
    el([0x42, 0xf7], uintBytes(1)),
    el([0x42, 0xf2], uintBytes(4)),
    el([0x42, 0xf3], uintBytes(8)),
    el([0x42, 0x82], strBytes('webm')),
    el([0x42, 0x87], uintBytes(2)),
    el([0x42, 0x85], uintBytes(2))
  ]);
  void ebmlHeader;

  const infoEl = el([0x15, 0x49, 0xa9, 0x66], [
    el([0x2a, 0xd7, 0xb1], uintBytes(1_000_000)),
    el([0x4d, 0x80], strBytes('SyncineLiveE2ERecorder')),
    el([0x57, 0x41], strBytes('SyncineLiveE2ERecorder')),
    el([0x44, 0x89], float64Bytes(Math.max(200, durationMs)))
  ]);

  const tracksEl = el([0x16, 0x54, 0xae, 0x6b], [
    el([0xae], [
      el([0xd7], uintBytes(1)),
      el([0x73, 0xc5], uintBytes(1)),
      el([0x83], uintBytes(1)),
      el([0x9c], uintBytes(0)),
      el([0x86], strBytes('V_VP8')),
      el([0xe0], [
        el([0xb0], uintBytes(width)),
        el([0xba], uintBytes(height))
      ])
    ])
  ]);

  const clusterEls = [];
  let currentClusterStartMs = 0;
  let currentClusterBlocks = [];

  const flushCluster = () => {
    if (currentClusterBlocks.length === 0) return;
    clusterEls.push(
      el([0x1f, 0x43, 0xb6, 0x75], [
        el([0xe7], uintBytes(currentClusterStartMs)),
        ...currentClusterBlocks
      ])
    );
    currentClusterBlocks = [];
  };

  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    const tsMs = Math.max(0, Math.round(c.timestampUs / 1000));
    const rel = tsMs - currentClusterStartMs;
    if (i === 0 || (c.isKey && currentClusterBlocks.length > 0) || rel >= 30000 || rel < 0) {
      flushCluster();
      currentClusterStartMs = tsMs;
    }
    const relTime = Math.max(0, Math.min(32767, tsMs - currentClusterStartMs));
    const blockHeader = new Uint8Array(4);
    blockHeader[0] = 0x81;
    blockHeader[1] = (relTime >> 8) & 0xff;
    blockHeader[2] = relTime & 0xff;
    blockHeader[3] = c.isKey ? 0x80 : 0x00;

    const simpleBlockPayload = concat([blockHeader, c.data]);
    currentClusterBlocks.push(el([0xa3], simpleBlockPayload));
  }
  flushCluster();

  const segmentPayload = concat([infoEl, tracksEl, ...clusterEls]);
  const segmentEl = concat([new Uint8Array([0x18, 0x53, 0x80, 0x67]), writeVintSize(segmentPayload.length), segmentPayload]);
  return Buffer.from(concat([validEbmlHeader, segmentEl]));
}

/**
 * Syncine 雙瀏覽器並排（Host 左 + Guest 右 + Popup 子母畫面 + 測試階段 HUD）實況錄影器
 */
export class DualBrowserRecorder {
  constructor({ hostSession, guestSession, platformName, platformId, mode, supportTier, outputPath }) {
    this.hostSession = hostSession;
    this.guestSession = guestSession;
    this.platformName = platformName;
    this.platformId = platformId;
    this.mode = mode;
    this.supportTier = supportTier;
    this.outputPath = outputPath;
    this.width = 1280;
    this.height = 460;
    this.compositorPage = null;
    this.stageLabel = '啟動測試環境...';
    this.badgeColor = '#0ea5e9';
    this.running = false;
    this.loopPromise = null;
    this.startedAt = 0;
    this.frameIndex = 0;
  }

  setStage(label, statusKind = 'RUNNING') {
    this.stageLabel = label;
    if (statusKind === 'PASS') this.badgeColor = '#10b981';
    else if (statusKind === 'FAIL') this.badgeColor = '#ef4444';
    else if (statusKind === 'BLOCKED') this.badgeColor = '#f59e0b';
    else this.badgeColor = '#0ea5e9';
  }

  async start() {
    if (!this.hostSession?.browser) return;
    this.compositorPage = await this.hostSession.browser.newPage();
    const secureUrl = `chrome-extension://${this.hostSession.extId}/src/offscreen/index.html`;
    await this.compositorPage.goto(secureUrl, { waitUntil: 'domcontentloaded', timeout: 8000 });

    await this.compositorPage.evaluate(
      ({ width, height }) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        document.body.appendChild(canvas);
        const ctx = canvas.getContext('2d', { alpha: false });

        window.__recChunks = [];
        window.__recLastHostImg = null;
        window.__recLastGuestImg = null;

        const uint8ToBase64 = (u8) => {
          let binary = '';
          const step = 0x8000;
          for (let i = 0; i < u8.length; i += step) {
            binary += String.fromCharCode.apply(null, u8.subarray(i, i + step));
          }
          return btoa(binary);
        };

        const encoder = new VideoEncoder({
          output: (chunk) => {
            const buf = new Uint8Array(chunk.byteLength);
            chunk.copyTo(buf);
            window.__recChunks.push({
              timestampUs: chunk.timestamp,
              isKey: chunk.type === 'key',
              b64: uint8ToBase64(buf)
            });
          },
          error: (err) => {
            console.error('[Recorder Encoder Error]', err);
          }
        });

        encoder.configure({
          codec: 'vp8',
          width,
          height,
          bitrate: 1_600_000,
          framerate: 3
        });

        const loadImg = (b64) =>
          new Promise((resolve) => {
            if (!b64) return resolve(null);
            const img = new Image();
            const t = setTimeout(() => resolve(null), 800);
            img.onload = () => {
              clearTimeout(t);
              resolve(img);
            };
            img.onerror = () => {
              clearTimeout(t);
              resolve(null);
            };
            img.src = 'data:image/jpeg;base64,' + b64;
          });

        window.__renderAndEncodeFrame = async (payload) => {
          const {
            hostB64,
            guestB64,
            hostPopupB64,
            guestPopupB64,
            titleText,
            stageText,
            badgeColor,
            elapsedSec,
            hostMeta,
            guestMeta,
            isSingleSession,
            timestampUs,
            forceKey
          } = payload;

          const [hImg, gImg, hpImg, gpImg] = await Promise.all([
            loadImg(hostB64),
            loadImg(guestB64),
            loadImg(hostPopupB64),
            loadImg(guestPopupB64)
          ]);
          if (hImg) window.__recLastHostImg = hImg;
          if (gImg) window.__recLastGuestImg = gImg;

          ctx.fillStyle = '#090d16';
          ctx.fillRect(0, 0, width, height);

          ctx.fillStyle = '#0f172a';
          ctx.fillRect(0, 0, width, 54);
          ctx.fillStyle = '#1e293b';
          ctx.fillRect(0, 54, width, 2);

          ctx.fillStyle = '#34d399';
          ctx.font = 'bold 16px system-ui, -apple-system, sans-serif';
          ctx.fillText(titleText, 16, 33);

          const timeStr = `⏱ ${elapsedSec}s`;
          ctx.fillStyle = '#94a3b8';
          ctx.font = 'bold 14px monospace';
          ctx.fillText(timeStr, width - 95, 33);

          ctx.font = 'bold 14px system-ui, -apple-system, sans-serif';
          const textW = Math.min(540, ctx.measureText(stageText).width + 28);
          const pillX = Math.max(360, (width - textW) / 2);
          ctx.fillStyle = badgeColor;
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(pillX, 13, textW, 28, 14);
          else ctx.rect(pillX, 13, textW, 28);
          ctx.fill();

          ctx.fillStyle = '#ffffff';
          ctx.fillText(stageText, pillX + 14, 32, textW - 24);

          const drawPane = (x, label, roleColor, mainImg, popupImg, metaText) => {
            ctx.fillStyle = '#1e293b';
            ctx.fillRect(x, 62, 624, 26);
            ctx.fillStyle = roleColor;
            ctx.font = 'bold 12px system-ui, sans-serif';
            ctx.fillText(label, x + 10, 79);
            if (metaText) {
              ctx.fillStyle = '#cbd5e1';
              ctx.font = '11px monospace';
              ctx.fillText(metaText, x + 230, 79, 385);
            }

            const viewY = 88;
            const viewW = 624;
            const viewH = 364;
            ctx.fillStyle = '#020617';
            ctx.fillRect(x, viewY, viewW, viewH);

            if (mainImg) {
              ctx.drawImage(mainImg, x, viewY, viewW, viewH);
            } else {
              ctx.fillStyle = '#475569';
              ctx.font = '13px system-ui, sans-serif';
              ctx.fillText('等待頁面畫面載入...', x + 245, viewY + 185);
            }

            if (popupImg) {
              const pw = 185;
              const ph = 250;
              const px = x + viewW - pw - 10;
              const py = viewY + viewH - ph - 10;
              ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
              ctx.fillRect(px - 4, py - 20, pw + 8, ph + 24);
              ctx.strokeStyle = roleColor;
              ctx.lineWidth = 2;
              ctx.strokeRect(px - 4, py - 20, pw + 8, ph + 24);
              ctx.fillStyle = roleColor;
              ctx.font = 'bold 10px system-ui, sans-serif';
              ctx.fillText('Syncine Popup', px + 4, py - 6);
              ctx.drawImage(popupImg, px, py, pw, ph);
            }

            ctx.strokeStyle = '#334155';
            ctx.lineWidth = 1;
            ctx.strokeRect(x, 62, 624, 390);
          };

          drawPane(12, '👑 房主端 (Host Browser)', '#34d399', window.__recLastHostImg, hpImg, hostMeta);
          drawPane(
            644,
            isSingleSession ? '📋 擴充套件授權與支援狀態檢視 (Popup Zoom)' : '👀 觀眾端 (Guest Browser)',
            '#38bdf8',
            window.__recLastGuestImg,
            isSingleSession ? null : gpImg,
            guestMeta
          );

          const vf = new VideoFrame(canvas, { timestamp: timestampUs });
          encoder.encode(vf, { keyFrame: Boolean(forceKey) });
          vf.close();
        };

        window.__finishRecording = async () => {
          await encoder.flush();
          encoder.close();
          return window.__recChunks;
        };
      },
      { width: this.width, height: this.height }
    );

    this.startedAt = Date.now();
    this.running = true;
    this.loopPromise = this._captureLoop();
  }

  async _safeGrabJpeg(page) {
    if (!page || page.isClosed()) return null;
    return withTimeout(
      page
        .screenshot({
          type: 'jpeg',
          quality: 60,
          encoding: 'base64',
          captureBeyondViewport: false
        })
        .catch(() => null),
      1500,
      null
    );
  }

  async _safeReadVideoMeta(page) {
    if (!page || page.isClosed()) return '';
    return withTimeout(
      page
        .evaluate(() => {
          const u = location.hostname || '';
          const v = Array.from(document.querySelectorAll('video')).sort(
            (a, b) => b.offsetWidth * b.offsetHeight - a.offsetWidth * a.offsetHeight
          )[0];
          if (!v) return u ? `${u} (no <video>)` : '';
          const state = v.paused ? '⏸ PAUSED' : '▶ PLAYING';
          const cur = Number(v.currentTime || 0).toFixed(1);
          const rate = Number(v.playbackRate || 1).toFixed(2);
          return `${state} | t=${cur}s | ${rate}x`;
        })
        .catch(() => ''),
      1000,
      ''
    );
  }

  async _findPopupPage(session) {
    if (!session?.browser) return null;
    try {
      const pages = await withTimeout(session.browser.pages(), 800, []);
      return (
        pages.find(
          (p) => !p.isClosed() && (p.url() || '').includes(`chrome-extension://${session.extId}/src/popup/index.html`)
        ) || null
      );
    } catch {
      return null;
    }
  }

  async _captureOneFrame() {
    if (!this.compositorPage || this.compositorPage.isClosed()) return;
    const hostVideoPage = await withTimeout(
      Promise.resolve(this.hostSession?.resolveActiveVideoPage?.()).catch(() => this.hostSession?.videoPage),
      800,
      this.hostSession?.videoPage
    );
    const guestVideoPage = this.guestSession
      ? await withTimeout(
          Promise.resolve(this.guestSession?.resolveActiveVideoPage?.()).catch(() => this.guestSession?.videoPage),
          800,
          this.guestSession?.videoPage
        )
      : null;

    const [hostPopup, guestPopup] = await Promise.all([
      this._findPopupPage(this.hostSession),
      this._findPopupPage(this.guestSession)
    ]);

    const [hostB64, guestB64, hostPopupB64, guestPopupB64, hostMeta, guestMeta] = await Promise.all([
      this._safeGrabJpeg(hostVideoPage),
      this._safeGrabJpeg(guestVideoPage),
      this._safeGrabJpeg(hostPopup),
      this._safeGrabJpeg(guestPopup),
      this._safeReadVideoMeta(hostVideoPage),
      this._safeReadVideoMeta(guestVideoPage)
    ]);

    const elapsedMs = Date.now() - this.startedAt;
    const timestampUs = Math.max(this.frameIndex * 100_000, elapsedMs * 1000);
    const forceKey = this.frameIndex % 10 === 0;
    this.frameIndex += 1;

    await withTimeout(
      this.compositorPage
        .evaluate((payload) => window.__renderAndEncodeFrame(payload), {
          hostB64,
          guestB64: guestB64 || (!this.guestSession ? hostPopupB64 : null),
          hostPopupB64,
          guestPopupB64,
          titleText: `Syncine v2.14.0 — ${this.platformName} (${this.supportTier} / ${this.mode.toUpperCase()})`,
          stageText: this.stageLabel,
          badgeColor: this.badgeColor,
          elapsedSec: (elapsedMs / 1000).toFixed(1),
          hostMeta,
          guestMeta: guestMeta || (!this.guestSession ? 'Popup Support & Optional Auth Check' : ''),
          isSingleSession: !this.guestSession,
          timestampUs,
          forceKey
        })
        .catch(() => {}),
      2000,
      null
    );
  }

  async _captureLoop() {
    while (this.running) {
      const t0 = Date.now();
      await this._captureOneFrame();
      const spent = Date.now() - t0;
      const waitMs = Math.max(120, 450 - spent);
      if (this.running) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }

  async stop(finalLabel, finalStatusKind = 'PASS') {
    if (!this.compositorPage) return null;
    if (finalLabel) {
      this.setStage(finalLabel, finalStatusKind);
    }
    this.running = false;
    if (this.loopPromise) {
      await withTimeout(this.loopPromise.catch(() => {}), 3000, null);
    }

    for (let i = 0; i < 3; i++) {
      await this._captureOneFrame();
      await new Promise((r) => setTimeout(r, 320));
    }

    let savedPath = null;
    try {
      const rawChunks = await withTimeout(
        this.compositorPage.evaluate(() => window.__finishRecording()),
        6000,
        null
      );
      if (Array.isArray(rawChunks) && rawChunks.length > 0) {
        const normalizedChunks = rawChunks.map((c) => ({
          timestampUs: c.timestampUs,
          isKey: c.isKey,
          data: new Uint8Array(Buffer.from(c.b64, 'base64'))
        }));
        const totalDurationMs = Math.max(500, Date.now() - this.startedAt);
        const webmBuffer = muxVp8ChunksToWebm(normalizedChunks, {
          width: this.width,
          height: this.height,
          durationMs: totalDurationMs
        });
        fs.mkdirSync(path.dirname(this.outputPath), { recursive: true });
        fs.writeFileSync(this.outputPath, webmBuffer);
        savedPath = this.outputPath;
      }
    } catch (err) {
      console.warn('[Recorder] 封裝儲存錄影失敗:', err?.message || err);
    } finally {
      await withTimeout(this.compositorPage.close().catch(() => {}), 2000, null);
      this.compositorPage = null;
    }
    return savedPath;
  }
}
