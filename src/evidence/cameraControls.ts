/**
 * Rear camera, torch and zoom on a live track. Phones expose torch and zoom as
 * track capabilities (mainly Chrome on Android); where they don't, the UI
 * shows a hint instead of a dead control.
 */

export interface ZoomRange {
  min: number;
  max: number;
  step: number;
  value: number;
}

export interface CameraCapabilities {
  torch: boolean;
  torchOn: boolean;
  zoom: ZoomRange | null;
  facingMode: string | null;
}

type CameraTrack = MediaStreamTrack | null | undefined;

export function readCameraCapabilities(track: CameraTrack): CameraCapabilities {
  if (!track || track.readyState !== 'live') return { torch: false, torchOn: false, zoom: null, facingMode: null };
  const caps = typeof track.getCapabilities === 'function' ? (track.getCapabilities() || {}) : {};
  const settings = typeof track.getSettings === 'function' ? (track.getSettings() || {}) : {};
  const range = caps.zoom;
  const zoom = range && Number.isFinite(range.min) && Number.isFinite(range.max) && range.max > range.min
    ? { min: range.min, max: range.max, step: range.step || 0.1, value: typeof settings.zoom === 'number' && Number.isFinite(settings.zoom) ? settings.zoom : range.min }
    : null;
  return {
    torch: caps.torch === true || (Array.isArray(caps.torch) && caps.torch.includes(true)),
    torchOn: settings.torch === true,
    zoom,
    facingMode: settings.facingMode || null,
  };
}

export async function setTorch(track: CameraTrack, on: boolean): Promise<boolean> {
  if (!track) return false;
  try {
    await track.applyConstraints({ advanced: [{ torch: Boolean(on) }] });
    return true;
  } catch (_) {
    return false;
  }
}

export async function setZoom(track: CameraTrack, value: number | string): Promise<boolean> {
  if (!track) return false;
  try {
    await track.applyConstraints({ advanced: [{ zoom: Number(value) }] });
    return true;
  } catch (_) {
    return false;
  }
}

export function isRearCamera(track: CameraTrack): boolean {
  if (!track) return false;
  const settings: MediaTrackSettings = track.getSettings?.() || {};
  if (settings.facingMode) return settings.facingMode === 'environment';
  return /back|rear|environment/i.test(String(track.label || ''));
}

export function isTouchDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (navigator.maxTouchPoints || 0) > 0 || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '');
}

/* A phone or tablet: a mobile browser, or a coarse primary pointer with touch. Touch-screen laptops report touch
   points too (and often list an IR or virtual camera as a second camera), but their primary pointer is fine. */
export function isPhoneDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')) return true;
  const coarse = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return coarse && (navigator.maxTouchPoints || 0) > 0;
}

/** True on a phone with a second camera worth flipping to. Never on a laptop. */
export async function shouldFlipToRear(track: CameraTrack): Promise<boolean> {
  if (!track || isRearCamera(track) || !isPhoneDevice()) return false;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === 'videoinput' && device.deviceId).length > 1;
  } catch (_) {
    return false;
  }
}
