/** @jest-environment node */
import { webcrypto } from 'node:crypto';
import { fake } from '../testing.ts';
import { checkInspectionBrowser } from './inspectionPreflight.ts';

const supported = { secureContext: true, mediaDevices: { getUserMedia: jest.fn() } };
beforeEach(() => Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true }));
test('an HTTP network origin fails before media permission or room creation', async () => {
  await expect(checkInspectionBrowser({ ...supported, secureContext: false })).rejects.toThrow('secure browser page');
  expect(supported.mediaDevices.getUserMedia).not.toHaveBeenCalled();
});
test('a secure context with unavailable Web Crypto gives a usable error', async () => {
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
  await expect(checkInspectionBrowser(supported)).rejects.toThrow('cannot verify inspection evidence');
});
test('a supported secure browser verifies hashing without requesting camera access', async () => {
  await expect(checkInspectionBrowser(supported)).resolves.toBeUndefined();
  expect(supported.mediaDevices.getUserMedia).not.toHaveBeenCalled();
});
test('a browser without media capture cannot start the inspection', async () => {
  await expect(checkInspectionBrowser({ ...supported, mediaDevices: fake<MediaDevices>({}) })).rejects.toThrow('Camera and microphone');
});
