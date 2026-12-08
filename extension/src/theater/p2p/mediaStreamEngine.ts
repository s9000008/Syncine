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

export async function captureMediaStream(
  source: MediaCaptureSource,
  videoEl: HTMLVideoElement | null
): Promise<CaptureResult> {
  if (source === 'DISPLAY_MEDIA') {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      throw new Error('ERR_MEDIA_CAPTURE_FAILED');
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 30, max: 60 }
        },
        audio: true
      });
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
    const stream: MediaStream = captureFn.call(videoEl);
    if (!stream || stream.getTracks().length === 0) {
      throw new Error('ERR_MEDIA_CAPTURE_FAILED');
    }
    return {
      stream,
      hasAudioTrack: stream.getAudioTracks().length > 0,
      source: 'VIDEO_ELEMENT'
    };
  } catch {
    throw new Error('ERR_MEDIA_CAPTURE_FAILED');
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
      params.encodings[0].maxBitrate = maxBitrateBps;
      params.encodings[0].scaleResolutionDownBy = scaleDown;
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
