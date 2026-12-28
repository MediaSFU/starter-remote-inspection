import { useEffect, useState } from 'react';

export interface NamedDevice {
  deviceId: string;
  label: string;
}

export interface DeviceList {
  cameras: NamedDevice[];
  mics: NamedDevice[];
}

/* Cameras and microphones with readable names (names appear once the page has camera/mic permission), refreshed when
   a device is plugged in or removed. Reads only while `active`, so a closed menu costs nothing. */
export default function useMediaDeviceList(active: boolean): DeviceList {
  const [devices, setDevices] = useState<DeviceList>({ cameras: [], mics: [] });
  useEffect(() => {
    if (!active) return undefined;
    let live = true;
    const md = typeof navigator === 'undefined' ? null : navigator.mediaDevices;
    const refresh = () => md?.enumerateDevices?.()
      .then((all) => {
        if (!live) return;
        const named = (kind: MediaDeviceKind, word: string) => all.filter((d) => d.kind === kind && d.deviceId)
          .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `${word} ${i + 1}` }));
        setDevices({ cameras: named('videoinput', 'Camera'), mics: named('audioinput', 'Microphone') });
      })
      .catch(() => {});
    refresh();
    md?.addEventListener?.('devicechange', refresh);
    return () => { live = false; md?.removeEventListener?.('devicechange', refresh); };
  }, [active]);
  return devices;
}

/* The deviceId a live track is using, or ''. */
export const trackDeviceId = (track: MediaStreamTrack | null | undefined): string => track?.getSettings?.().deviceId || '';

/* How many cameras the page can switch between, refreshed when a device is plugged in or removed and whenever
   refreshKey changes (pass the live camera track id: before camera permission browsers list no usable cameras).
   null until known. Use it to hide a flip button on single-camera devices. */
export function useCameraCount(refreshKey: string): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const md = typeof navigator === 'undefined' ? null : navigator.mediaDevices;
    if (!md?.enumerateDevices) { setCount(0); return undefined; }
    const refresh = () => md.enumerateDevices()
      .then((all) => { if (live) setCount(all.filter((d) => d.kind === 'videoinput' && d.deviceId).length); })
      .catch(() => { if (live) setCount(0); });
    refresh();
    md.addEventListener?.('devicechange', refresh);
    return () => { live = false; md.removeEventListener?.('devicechange', refresh); };
  }, [refreshKey]);
  return count;
}
