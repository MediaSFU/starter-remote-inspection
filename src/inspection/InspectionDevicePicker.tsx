import { useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import type { AgentSession } from '../agent/useAgentSession.tsx';
import useMediaDeviceList, { trackDeviceId } from './useMediaDeviceList.ts';
import type { NamedDevice } from './useMediaDeviceList.ts';

export interface InspectionDevicePickerProps {
  session: Partial<Pick<AgentSession, 'getLocalVideoTrack' | 'getLocalAudioTrack' | 'chooseCamera' | 'chooseMicrophone'>>;
  logEvent?: (type: string, detail: object) => void;
}

/* Choose a specific camera or microphone during an inspection (desktops with several cameras, a USB scope, a headset).
   The room keeps running; the evidence recording follows the new camera. Front/back on phones stays on the flip button. */
export default function InspectionDevicePicker({ session, logEvent }: InspectionDevicePickerProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const devices = useMediaDeviceList(open);

  const cameraId = trackDeviceId(session.getLocalVideoTrack?.());
  const micId = trackDeviceId(session.getLocalAudioTrack?.());
  const pick = async (kind: 'camera' | 'mic', deviceId: string) => {
    setBusy(kind);
    try {
      const result = kind === 'camera' ? await session.chooseCamera?.(deviceId) : await session.chooseMicrophone?.(deviceId);
      // A camera that could not start (or the one already in use) changed nothing: the engine says why; nothing is logged.
      if (result && (result.ok === false || result.reason === 'same-camera')) return;
      logEvent?.(kind === 'camera' ? 'camera.selected' : 'microphone.selected', { reason: 'customer' });
    } finally { setBusy(''); }
  };
  const choice = (list: NamedDevice[], current: string) => (list.some((d) => d.deviceId === current) ? current : '');

  return (
    <>
      <button type="button" className={`ik-icon-btn${open ? ' is-active' : ''}`} onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls="ik-devices" aria-label="Camera and microphone settings">
        <SlidersHorizontal size={18} aria-hidden="true" />
      </button>
      {open && (
        <div id="ik-devices" className="ik-devices" role="group" aria-label="Camera and microphone">
          <div className="ik-devices__head"><strong>Camera and microphone</strong>
            <button type="button" className="ik-devices__close" onClick={() => setOpen(false)} aria-label="Close"><X size={16} aria-hidden="true" /></button>
          </div>
          <label>
            <span>Camera</span>
            <select value={choice(devices.cameras, cameraId)} disabled={!!busy || devices.cameras.length === 0} onChange={(e) => pick('camera', e.target.value)}>
              {!choice(devices.cameras, cameraId) && <option value="">Current camera</option>}
              {devices.cameras.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
            </select>
          </label>
          <label>
            <span>Microphone</span>
            <select value={choice(devices.mics, micId)} disabled={!!busy || devices.mics.length === 0} onChange={(e) => pick('mic', e.target.value)}>
              {!choice(devices.mics, micId) && <option value="">Current microphone</option>}
              {devices.mics.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
            </select>
          </label>
          <p>{busy ? 'Switching…' : 'The inspection keeps running while you switch.'}</p>
        </div>
      )}
    </>
  );
}
