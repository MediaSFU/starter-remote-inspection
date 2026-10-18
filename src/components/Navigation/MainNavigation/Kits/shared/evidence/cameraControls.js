/**
 * Rear camera, torch and zoom on a live track. Phones expose torch and zoom as
 * track capabilities (mainly Chrome on Android); where they don't, the UI
 * shows a hint instead of a dead control.
 */

export function readCameraCapabilities(track) {
  if (!track || track.readyState !== 'live') return { torch: false, zoom: null, facingMode: null };
  const caps = typeof track.getCapabilities === 'function' ? (track.getCapabilities() || {}) : {};
  const settings = typeof track.getSettings === 'function' ? (track.getSettings() || {}) : {};
  const zoom = caps.zoom && Number.isFinite(caps.zoom.min) && Number.isFinite(caps.zoom.max) && caps.zoom.max > caps.zoom.min
    ? { min: caps.zoom.min, max: caps.zoom.max, step: caps.zoom.step || 0.1, value: Number.isFinite(settings.zoom) ? settings.zoom : caps.zoom.min }
    : null;
  return {
    torch: caps.torch === true || (Array.isArray(caps.torch) && caps.torch.includes(true)),
    torchOn: settings.torch === true,
    zoom,
    facingMode: settings.facingMode || null,
  };
}

export async function setTorch(track, on) {
  if (!track) return false;
  try {
    await track.applyConstraints({ advanced: [{ torch: Boolean(on) }] });
    return true;
  } catch (_) {
    return false;
  }
}

export async function setZoom(track, value) {
  if (!track) return false;
  try {
    await track.applyConstraints({ advanced: [{ zoom: Number(value) }] });
    return true;
  } catch (_) {
    return false;
  }
}

export function isRearCamera(track) {
  if (!track) return false;
  const settings = track.getSettings?.() || {};
  if (settings.facingMode) return settings.facingMode === 'environment';
  return /back|rear|environment/i.test(String(track.label || ''));
}

export function isTouchDevice() {
  if (typeof navigator === 'undefined') return false;
  return (navigator.maxTouchPoints || 0) > 0 || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '');
}

/** True when this device has a second camera worth flipping to. */
export async function shouldFlipToRear(track) {
  if (!track || isRearCamera(track) || !isTouchDevice()) return false;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === 'videoinput').length > 1;
  } catch (_) {
    return false;
  }
}
