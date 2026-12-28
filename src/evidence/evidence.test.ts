/**
 * @jest-environment node
 */
import { webcrypto } from 'node:crypto';
import { fake } from '../testing.ts';
import { canonicalJson, sha256Hex, dataUrlToBytes } from './hash.ts';
import { createAuditLog, verifyAuditLog } from './auditLog.ts';
import { readGeolocation, describeGeo, checkClock } from './geo.ts';
import { pickRecordingMimeType } from './recorder.ts';
import { readCameraCapabilities } from './cameraControls.ts';

beforeAll(() => {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
});

test('sha256Hex matches the known digest', async () => {
  expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  expect(await sha256Hex(new Uint8Array([97, 98, 99]))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('canonicalJson sorts keys and drops undefined', () => {
  expect(canonicalJson({ b: 1, a: { d: undefined, c: [2, null] } })).toBe('{"a":{"c":[2,null]},"b":1}');
});

test('dataUrlToBytes decodes base64', () => {
  const { mimeType, bytes } = dataUrlToBytes('data:image/png;base64,YWJj');
  expect(mimeType).toBe('image/png');
  expect(Array.from(bytes)).toEqual([97, 98, 99]);
});

describe('audit log', () => {
  const clock = () => {
    let t = Date.parse('2026-10-13T10:00:00Z');
    return () => new Date((t += 1000));
  };

  test('chains entries and verifies', async () => {
    const log = createAuditLog({ subject: 'inspection:CLM-1:s1', now: clock() });
    log.append('session.started', { template: 'motor-claim' });
    log.append('photo.captured', { sha256: 'aa', stepId: 'plate' });
    const last = await log.append('report.sealed', { digests: { steps: 'x' } });
    const entries = await log.settle();
    expect(entries.map((e) => e.seq)).toEqual([0, 1, 2]);
    expect(last.hash).toBe(entries[2]?.hash);
    expect(entries[1]?.prev).toBe(entries[0]?.hash);
    const result = await verifyAuditLog(entries, { subject: 'inspection:CLM-1:s1' });
    expect(result).toMatchObject({ ok: true, checked: 3, head: entries[2]?.hash });
  });

  test('detects an edited, removed or foreign entry', async () => {
    const log = createAuditLog({ subject: 'case-a', now: clock() });
    log.append('a', { n: 1 });
    log.append('b', { n: 2 });
    log.append('c', { n: 3 });
    const entries = await log.settle();

    const edited = entries.map((e, i) => (i === 1 ? { ...e, detail: { n: 99 } } : e));
    expect(await verifyAuditLog(edited, { subject: 'case-a' })).toMatchObject({ ok: false, brokenAt: 1 });

    const removed = [entries[0], { ...entries[2], seq: 1 }];
    expect((await verifyAuditLog(removed, { subject: 'case-a' })).ok).toBe(false);

    expect(await verifyAuditLog(entries, { subject: 'case-b' })).toMatchObject({ ok: false, brokenAt: 0 });
  });
});

describe('geolocation', () => {
  test('records position with accuracy', async () => {
    const geolocation = {
      getCurrentPosition: (ok: PositionCallback) => ok(fake<GeolocationPosition>({ timestamp: Date.parse('2026-10-13T10:00:00Z'), coords: { latitude: 5.6037168, longitude: -0.1869644, accuracy: 12.4, altitude: null, heading: null, speed: null } })),
    };
    const geo = await readGeolocation({ geolocation });
    expect(geo).toEqual({ status: 'ok', at: '2026-10-13T10:00:00.000Z', lat: 5.603717, lng: -0.186964, accuracyM: 12 });
    expect(describeGeo(geo)).toBe('5.60372, -0.18696 (±12 m)');
  });

  test('records a refusal explicitly', async () => {
    const geolocation = { getCurrentPosition: (_ok: PositionCallback, fail?: PositionErrorCallback | null) => fail?.(fake<GeolocationPositionError>({ code: 1 })) };
    const geo = await readGeolocation({ geolocation });
    expect(geo.status).toBe('denied');
    expect(describeGeo(geo)).toBe('Location declined by the customer');
  });

  test('a customer who left location off is recorded as having declined it', () => {
    expect(describeGeo({ status: 'declined', at: '2026-10-13T10:00:00Z' })).toBe('Location declined by the customer');
  });

  test('clock check uses the Date header', async () => {
    const fetchImpl = async () => fake<Response>({ headers: { get: () => new Date(Date.now() - 60000).toUTCString() } });
    const clock = await checkClock({ fetchImpl });
    if (clock.status !== 'ok') throw new Error(`the clock was ${clock.status}`);
    expect(clock.deviceOffsetMs).toBeGreaterThan(58000);
  });
});

test('recording type falls back in order', () => {
  expect(pickRecordingMimeType((type) => type === 'video/mp4')).toBe('video/mp4');
  expect(pickRecordingMimeType(() => false)).toBe('');
});

test('camera capabilities report torch and zoom only when offered', () => {
  const track = fake<MediaStreamTrack>({
    readyState: 'live',
    getCapabilities: () => ({ torch: true, zoom: { min: 1, max: 8, step: 0.1 } }),
    getSettings: () => ({ facingMode: 'environment', zoom: 2 }),
  });
  expect(readCameraCapabilities(track)).toEqual({ torch: true, torchOn: false, zoom: { min: 1, max: 8, step: 0.1, value: 2 }, facingMode: 'environment' });
  expect(readCameraCapabilities(fake<MediaStreamTrack>({ readyState: 'live', getCapabilities: () => ({}), getSettings: () => ({}) }))).toMatchObject({ torch: false, zoom: null });
});
