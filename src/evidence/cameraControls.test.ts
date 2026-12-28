import { fake } from '../testing.ts';
import { isPhoneDevice, shouldFlipToRear } from './cameraControls.ts';

const frontTrack = fake<MediaStreamTrack>({ getSettings: () => ({ facingMode: 'user' }), label: 'Integrated Camera' });
const setDevice = ({ ua, touchPoints, coarse, cameras }: { ua: string; touchPoints: number; coarse: boolean; cameras: string[] }) => {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: ua });
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: touchPoints });
  window.matchMedia = jest.fn(() => fake<MediaQueryList>({ matches: coarse }));
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: jest.fn(async () => cameras.map((deviceId) => ({ kind: 'videoinput', deviceId }))) },
  });
};
const desktopUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0';
afterEach(() => { for (const name of ['mediaDevices', 'userAgent', 'maxTouchPoints']) Reflect.deleteProperty(navigator, name); });

test('a touch-screen laptop with an IR camera is not a phone and never auto-flips', async () => {
  setDevice({ ua: desktopUa, touchPoints: 10, coarse: false, cameras: ['integrated', 'ir'] });
  expect(isPhoneDevice()).toBe(false);
  await expect(shouldFlipToRear(frontTrack)).resolves.toBe(false);
});

test('a laptop with one camera never auto-flips', async () => {
  setDevice({ ua: desktopUa, touchPoints: 0, coarse: false, cameras: ['integrated'] });
  await expect(shouldFlipToRear(frontTrack)).resolves.toBe(false);
});

test('a phone with two cameras starts on the back camera', async () => {
  setDevice({ ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile', touchPoints: 5, coarse: true, cameras: ['front', 'back'] });
  await expect(shouldFlipToRear(frontTrack)).resolves.toBe(true);
});

test('a phone with one camera, or cameras listed before permission, does not flip', async () => {
  setDevice({ ua: 'iPhone', touchPoints: 5, coarse: true, cameras: ['front'] });
  await expect(shouldFlipToRear(frontTrack)).resolves.toBe(false);
  setDevice({ ua: 'iPhone', touchPoints: 5, coarse: true, cameras: ['', ''] });
  await expect(shouldFlipToRear(frontTrack)).resolves.toBe(false);
});
