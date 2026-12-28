import { sha256Hex } from './hash.ts';
import type { CaptureMethod, EvidenceStill } from './types.ts';

/**
 * Still photo from a live camera track. ImageCapture.takePhoto() asks the
 * camera for a full-resolution photo (Chrome on Android), which is sharper
 * than the video the room publishes. Otherwise grab the current frame.
 */

interface Size {
  width: number;
  height: number;
}

async function blobSize(blob: Blob): Promise<Size> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close?.();
      return size;
    } catch (_) { /* fall through */ }
  }
  return { width: 0, height: 0 };
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The frame could not be encoded.'))), mimeType, quality);
  });
}

async function drawToBlob(source: CanvasImageSource, width: number, height: number, mimeType: string, quality: number): Promise<Blob> {
  if (!width || !height) throw new Error('The camera has no picture yet.');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The frame could not be drawn.');
  context.drawImage(source, 0, 0, width, height);
  return canvasToBlob(canvas, mimeType, quality);
}

export interface CaptureOptions {
  track?: MediaStreamTrack | null;
  videoElement?: HTMLVideoElement | null;
  mimeType?: string;
  quality?: number;
  /** Ask the camera for a full photo first. */
  preferPhoto?: boolean;
}

export async function captureStill({ track, videoElement, mimeType = 'image/jpeg', quality = 0.92, preferPhoto = true }: CaptureOptions = {}): Promise<{ blob: Blob; method: CaptureMethod } & Size> {
  const live = track && track.readyState === 'live' ? track : null;
  const ImageCaptureCtor = typeof window !== 'undefined' ? window.ImageCapture : undefined;
  if (live && ImageCaptureCtor && preferPhoto) {
    try {
      const capture = new ImageCaptureCtor(live);
      const blob = await capture.takePhoto();
      if (blob && blob.size > 0) return { blob, method: 'takePhoto', ...(await blobSize(blob)) };
    } catch (_) { /* some cameras refuse takePhoto while streaming; grab a frame instead */ }
  }
  if (live && ImageCaptureCtor) {
    try {
      const bitmap = await new ImageCaptureCtor(live).grabFrame();
      const blob = await drawToBlob(bitmap, bitmap.width, bitmap.height, mimeType, quality);
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close?.();
      return { blob, method: 'grabFrame', ...size };
    } catch (_) { /* fall back to the video element */ }
  }
  if (videoElement) {
    const width = videoElement.videoWidth;
    const height = videoElement.videoHeight;
    const blob = await drawToBlob(videoElement, width, height, mimeType, quality);
    return { blob, method: 'videoFrame', width, height };
  }
  throw new Error('No live camera to capture from.');
}

/** Capture plus the facts evidence needs: when, hash, size and how it was taken. */
export async function captureEvidenceStill(options: CaptureOptions = {}): Promise<EvidenceStill> {
  const capturedAt = new Date().toISOString();
  const still = await captureStill(options);
  const sha256 = await sha256Hex(still.blob);
  const settings: MediaTrackSettings = options.track?.getSettings?.() || {};
  return {
    capturedAt,
    sha256,
    blob: still.blob,
    mimeType: still.blob.type || options.mimeType || 'image/jpeg',
    bytes: still.blob.size,
    width: still.width,
    height: still.height,
    method: still.method,
    camera: {
      facingMode: settings.facingMode || null,
      zoom: typeof settings.zoom === 'number' && Number.isFinite(settings.zoom) ? settings.zoom : null,
      torch: typeof settings.torch === 'boolean' ? settings.torch : null,
    },
  };
}
