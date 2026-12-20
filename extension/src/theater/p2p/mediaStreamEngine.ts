import { MediaCaptureSource } from '../../types/protocol';

/**
 * Syncine 3.0.0 模式 1：本地視窗／播放器畫面串流擷取與碼率控制引擎
 *
 * 支援兩種來源：
 * - VIDEO_ELEMENT：直接對放映室 <video> 呼叫 captureStream()（免權限彈窗、無黑邊、不露桌面隱私）
 * - DISPLAY_MEDIA：呼叫標準 navigator.mediaDevices.getDisplayMedia() 分享特定視窗或分頁畫面
 */

export interface MediaQualityOptions {
  maxBitrateMbps: 2.5 | 5 | 8;
  maxResolution: '720p' | '1080p';
}

export interface CaptureResult {
  stream: MediaStream;
  hasAudioTrack: boolean;
  source: MediaCaptureSource;
}

export function detectVideoAudioSupport(video: HTMLVideoElement): boolean {
  const anyVideo = video as any;
  // Chrome 支援 webkitAudioDecodedByteCount，若影片已播放超過 1 秒且解碼位元組為 0 高度疑似無聲或 AC3/DTS
  if (typeof anyVideo.audioTracks !== 'undefined' && anyVideo.audioTracks?.length === 0) {
    return false;
  }
  if (
    video.readyState >= 2 &&
    !video.muted &&
    video.currentTime > 1.2 &&
    typeof anyVideo.webkitAudioDecodedByteCount === 'number' &&
    anyVideo.webkitAudioDecodedByteCount === 0
  ) {
    return false;
  }
  return true;
}

export const DEFAULT_CAPTURE_FPS = 30;

/**
 * 為擷取到的音視訊軌套用動態影音提示：
 * - video.contentHint = 'motion'：強制 Chromium WebRTC 走動態影像編碼管線，
 *   避免 getDisplayMedia 預設啟用 screenshare/detail 模式導致的參考幀殘影與白噪點。
 * - audio.contentHint = 'music'：保留原始電影配樂與動態範圍，不套用語音壓縮。
 */
export function applyMediaTrackHints(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getVideoTracks()) {
    try {
      if ('contentHint' in track) {
        track.contentHint = 'motion';
      }
    } catch {
      // ignore unsupported contentHint
    }
  }
  for (const track of stream.getAudioTracks()) {
    try {
      if ('contentHint' in track) {
        track.contentHint = 'music';
      }
    } catch {
      // ignore unsupported contentHint
    }
  }
}

export async function captureMediaStream(
  source: MediaCaptureSource,
  videoEl: HTMLVideoElement | null
): Promise<CaptureResult> {
  if (source === 'DISPLAY_MEDIA') {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      throw new Error('ERR_MEDIA_CAPTURE_FAILED');
    }
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            frameRate: { ideal: DEFAULT_CAPTURE_FPS, max: 60 },
            cursor: 'never'
          } as MediaTrackConstraints,
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false
          } as MediaTrackConstraints
        });
      } catch {
        // 部分瀏覽器不接受進階 audio/cursor 約束時降級回標準約束
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            frameRate: { ideal: DEFAULT_CAPTURE_FPS, max: 60 }
          },
          audio: true
        });
      }
      applyMediaTrackHints(stream);
      return {
        stream,
        hasAudioTrack: stream.getAudioTracks().length > 0,
        source: 'DISPLAY_MEDIA'
      };
    } catch {
      throw new Error('ERR_MEDIA_CAPTURE_FAILED');
    }
  }

  if (!videoEl) {
    throw new Error('ERR_MEDIA_CAPTURE_FAILED');
  }

  const captureFn = (videoEl as any).captureStream || (videoEl as any).mozCaptureStream;
  if (typeof captureFn !== 'function') {
    throw new Error('ERR_MEDIA_CAPTURE_FAILED');
  }

  try {
    let stream: MediaStream;
    try {
      stream = captureFn.call(videoEl, DEFAULT_CAPTURE_FPS);
    } catch {
      stream = captureFn.call(videoEl);
    }
    if (!stream || stream.getTracks().length === 0) {
      throw new Error('ERR_MEDIA_CAPTURE_FAILED');
    }
    applyMediaTrackHints(stream);
    return {
      stream,
      hasAudioTrack: stream.getAudioTracks().length > 0,
      source: 'VIDEO_ELEMENT'
    };
  } catch {
    throw new Error('ERR_MEDIA_CAPTURE_FAILED');
  }
}

/**
 * 優先協商 H.264（次選 VP9 -> VP8）視訊編碼，避開部分 GPU/螢幕擷取路徑中
 * 易出現參考幀錯位殘影與白噪點的編碼組合。
 */
export function preferStableVideoCodec(pc: RTCPeerConnection | undefined | null): void {
  if (!pc || typeof pc.getTransceivers !== 'function') return;
  if (typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') return;

  try {
    const caps = RTCRtpSender.getCapabilities('video');
    if (!caps || !caps.codecs || caps.codecs.length === 0) return;

    const scoreCodec = (mimeType: string): number => {
      const m = (mimeType || '').toLowerCase();
      if (m === 'video/h264') return 0;
      if (m === 'video/vp9') return 1;
      if (m === 'video/vp8') return 2;
      if (m === 'video/rtx' || m === 'video/red' || m === 'video/ulpfec') return 4;
      return 3;
    };

    const sorted = [...caps.codecs].sort((a, b) => scoreCodec(a.mimeType) - scoreCodec(b.mimeType));
    for (const transceiver of pc.getTransceivers()) {
      const kind = transceiver.sender?.track?.kind || transceiver.receiver?.track?.kind;
      if (kind === 'video' && typeof transceiver.setCodecPreferences === 'function') {
        try {
          transceiver.setCodecPreferences(sorted);
        } catch {
          // 忽略瀏覽器不支援特定 codec 排序時的例外
        }
      }
    }
  } catch {
    // ignore capability query errors
  }
}

export async function applyQualityToPeerConnection(
  pc: RTCPeerConnection | undefined | null,
  options: MediaQualityOptions
): Promise<void> {
  if (!pc || typeof pc.getSenders !== 'function') return;

  const maxBitrateBps = Math.round(options.maxBitrateMbps * 1_000_000);
  const scaleDown = options.maxResolution === '720p' ? 1.5 : 1.0;

  for (const sender of pc.getSenders()) {
    if (sender.track?.kind !== 'video') continue;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      const enc = params.encodings[0];
      const alreadyApplied =
        enc.maxBitrate === maxBitrateBps &&
        enc.scaleResolutionDownBy === scaleDown &&
        enc.maxFramerate === DEFAULT_CAPTURE_FPS &&
        params.degradationPreference === 'maintain-framerate';
      if (alreadyApplied) continue;

      params.degradationPreference = 'maintain-framerate';
      enc.maxBitrate = maxBitrateBps;
      enc.scaleResolutionDownBy = scaleDown;
      enc.maxFramerate = DEFAULT_CAPTURE_FPS;
      await sender.setParameters(params);
    } catch {
      // 部分瀏覽器實作若不支援特定參數則優雅忽略
    }
  }
}

export async function replaceTracksOnPeerConnection(
  pc: RTCPeerConnection | undefined | null,
  nextStream: MediaStream
): Promise<void> {
  if (!pc || typeof pc.getSenders !== 'function') return;

  applyMediaTrackHints(nextStream);
  const nextVideo = nextStream.getVideoTracks()[0] || null;
  const nextAudio = nextStream.getAudioTracks()[0] || null;

  for (const sender of pc.getSenders()) {
    try {
      if (sender.track?.kind === 'video' && nextVideo) {
        await sender.replaceTrack(nextVideo);
      } else if (sender.track?.kind === 'audio' && nextAudio) {
        await sender.replaceTrack(nextAudio);
      }
    } catch {
      // ignore replaceTrack race
    }
  }
}

export function stopStreamIfDisplayMedia(stream: MediaStream | null, source: MediaCaptureSource): void {
  if (!stream) return;
  // 僅針對 getDisplayMedia 串流主動 stop tracks，避免中斷 <video> 本身輸出
  if (source === 'DISPLAY_MEDIA') {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
  }
}
