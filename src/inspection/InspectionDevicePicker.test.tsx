import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fake } from '../testing.ts';
import InspectionDevicePicker from './InspectionDevicePicker.tsx';

const devices = [
  { kind: 'videoinput', deviceId: 'cam-front', label: 'Front camera' },
  { kind: 'videoinput', deviceId: 'cam-usb', label: 'USB inspection scope' },
  { kind: 'audioinput', deviceId: 'mic-1', label: 'Built-in microphone' },
  { kind: 'audioinput', deviceId: 'mic-2', label: 'Headset' },
];

beforeEach(() => {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: jest.fn().mockResolvedValue(devices), addEventListener: jest.fn(), removeEventListener: jest.fn() },
  });
});

const track = (deviceId: string) => fake<MediaStreamTrack>({ getSettings: () => ({ deviceId }) });

test('lists cameras and microphones and switches the one picked, logging the change', async () => {
  const session = {
    getLocalVideoTrack: () => track('cam-front'),
    getLocalAudioTrack: () => track('mic-1'),
    chooseCamera: jest.fn(async () => ({ ok: true })),
    chooseMicrophone: jest.fn(async () => {}),
  };
  const logEvent = jest.fn();
  render(<InspectionDevicePicker session={session} logEvent={logEvent} />);
  expect(screen.queryByRole('group', { name: 'Camera and microphone' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Camera and microphone settings' }));
  const camera = await screen.findByRole('combobox', { name: 'Camera' });
  await waitFor(() => expect(camera).toHaveValue('cam-front'));
  expect(screen.getByRole('option', { name: 'USB inspection scope' })).toBeInTheDocument();

  fireEvent.change(camera, { target: { value: 'cam-usb' } });
  await waitFor(() => expect(session.chooseCamera).toHaveBeenCalledWith('cam-usb'));
  await waitFor(() => expect(logEvent).toHaveBeenCalledWith('camera.selected', { reason: 'customer' }));

  const mic = screen.getByRole('combobox', { name: 'Microphone' });
  await waitFor(() => expect(mic).toBeEnabled());
  fireEvent.change(mic, { target: { value: 'mic-2' } });
  await waitFor(() => expect(session.chooseMicrophone).toHaveBeenCalledWith('mic-2'));
});
