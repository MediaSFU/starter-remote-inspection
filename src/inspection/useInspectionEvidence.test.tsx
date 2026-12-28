import { act, render } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { Blob as NodeBlob } from 'node:buffer';
import { fake } from '../testing.ts';
import { canRecordEvidence, captureEvidenceStill, checkClock, shouldFlipToRear, startEvidenceRecording } from '../evidence/index.ts';
import { buildEvidencePackage, renderInspectionPdf } from './inspectionReport.ts';
import { INSPECTION_TEMPLATES } from './inspectionTemplates.ts';
import { useInspectionEvidence } from './useInspectionEvidence.ts';
import type { EvidenceStill } from '../evidence/index.ts';
import type { AgentMessage, Consent, EvidencePhoto, EvidenceSession, FinishedInspection, InspectionLink } from './types.ts';

jest.mock('../evidence/index.ts', () => ({
  ...jest.requireActual('../evidence/index.ts'),
  captureEvidenceStill: jest.fn(),
  checkClock: jest.fn(async () => ({ status: 'unavailable' })),
  shouldFlipToRear: jest.fn(async () => false),
  startEvidenceRecording: jest.fn(),
  canRecordEvidence: jest.fn(),
}));
jest.mock('./inspectionReport.ts', () => ({
  ...jest.requireActual('./inspectionReport.ts'),
  renderInspectionPdf: jest.fn(async () => new Blob(['pdf'])),
  buildEvidencePackage: jest.fn(async () => new Blob(['zip'])),
}));

type Evidence = ReturnType<typeof useInspectionEvidence>;

let current: Evidence;
let session: EvidenceSession;
let consent: Consent;
const link: InspectionLink = { template: INSPECTION_TEMPLATES[0]!, caseReference: 'PHONE-TEST', inspectorName: '', customerName: '' };
function Harness() {
  current = useInspectionEvidence({ session, consent, sessionId: 'fixture1', link });
  return null;
}

const finish = async (): Promise<FinishedInspection> => {
  let result: FinishedInspection | undefined;
  await act(async () => { result = await current.finish({ transcript: [] }); });
  return result!;
};
const liveCamera = () => fake<MediaStreamTrack>({ id: 'camera1', readyState: 'live', getSettings: () => ({}), getCapabilities: () => ({}) });
beforeEach(() => {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  Object.assign(globalThis, { TextEncoder, Blob: NodeBlob });
  URL.createObjectURL = jest.fn(() => 'blob:fixture');
  session = { messages: [], selfVideoRef: { current: null }, getLocalVideoTrack: () => null, getLocalAudioTrack: () => null, swapCamera: async () => ({ ok: true }) };
  consent = { ai: true, recording: false, location: false, at: '2026-10-17T00:00:00Z' };
  jest.clearAllMocks();
  jest.mocked(checkClock).mockResolvedValue({ status: 'unavailable' });
  jest.mocked(shouldFlipToRear).mockResolvedValue(false);
  jest.mocked(canRecordEvidence).mockReturnValue(true);
  jest.mocked(renderInspectionPdf).mockResolvedValue(new Blob(['pdf']));
  jest.mocked<(input: Parameters<typeof buildEvidencePackage>[0]) => Promise<Blob | Uint8Array>>(buildEvidencePackage).mockResolvedValue(new Blob(['zip']));
});

const still = (hash: string) => fake<EvidenceStill>({ blob: new NodeBlob(['photo']), sha256: hash, capturedAt: '2026-10-17T00:00:00Z', mimeType: 'image/jpeg', bytes: 5 });

test('finish includes pending simultaneous captures once and prevents captures after sealing begins', async () => {
  const resolve: ((photo: EvidenceStill) => void)[] = [];
  jest.mocked(captureEvidenceStill).mockImplementation(() => new Promise((done) => resolve.push(done)));
  const view = render(<Harness />);
  let captures: Promise<EvidencePhoto>[] = [];
  act(() => { captures = [current.capture(0), current.capture(0)]; });
  let completed: Promise<FinishedInspection> | undefined;
  act(() => { completed = current.finish({ transcript: [] }); });
  await expect(current.capture(0)).rejects.toThrow('finishing');
  let ended: FinishedInspection | undefined;
  await act(async () => {
    resolve[1]?.(still('b'.repeat(64)));
    resolve[0]?.(still('a'.repeat(64)));
    await Promise.all(captures);
    ended = await completed;
  });
  const result = ended!;
  expect(result.report.photos).toHaveLength(2);
  expect(new Set(result.report.photos.map((photo) => photo.id)).size).toBe(2);
  expect(result.report.steps[0]?.photos).toHaveLength(2);
  expect(result.report.audit.entries.at(-1)?.type).toBe('report.sealed');
  act(() => { current.skip(0); current.expectCheckReply(0, []); });
  await current.logEvent('late.ui.action', {});
  expect((await current.finish({ transcript: [] })).report).toBe(result.report);
  view.unmount();
});

test('an unavailable recorder is attempted once rather than every camera poll', async () => {
  jest.useFakeTimers();
  consent.recording = true;
  session.getLocalVideoTrack = liveCamera;
  jest.mocked(startEvidenceRecording).mockImplementation(() => { throw new Error('NotSupportedError'); });
  const view = render(<Harness />);
  await act(async () => { jest.advanceTimersByTime(500); });
  await act(async () => { jest.advanceTimersByTime(2500); });
  expect(startEvidenceRecording).toHaveBeenCalledTimes(1);
  expect(current.notice).toMatch(/not available/);
  view.unmount();
  jest.useRealTimers();
});

test('report export can retry after PDF failure without appending a second seal', async () => {
  jest.mocked(renderInspectionPdf).mockRejectedValueOnce(new Error('PDF failed'));
  const view = render(<Harness />);
  await act(async () => { await expect(current.finish({ transcript: [] })).rejects.toThrow('PDF failed'); });
  const result = await finish();
  expect(result.report.audit.entries.filter((entry) => entry.type === 'report.sealed')).toHaveLength(1);
  expect(renderInspectionPdf).toHaveBeenCalledTimes(2);
  view.unmount();
});

test('an outstanding camera capability check cannot start a recorder after unmount', async () => {
  jest.useFakeTimers();
  consent.recording = true;
  session.getLocalVideoTrack = liveCamera;
  let resolve: (flip: boolean) => void = () => {};
  jest.mocked(shouldFlipToRear).mockImplementation(() => new Promise((done) => { resolve = done; }));
  const view = render(<Harness />);
  act(() => { jest.advanceTimersByTime(500); });
  view.unmount();
  await act(async () => { resolve(false); });
  expect(startEvidenceRecording).not.toHaveBeenCalled();
  jest.useRealTimers();
});

test('marking a photographed required step unavailable keeps its photo and does not mark it confirmed', async () => {
  jest.mocked(captureEvidenceStill).mockResolvedValue(still('a'.repeat(64)));
  const view = render(<Harness />);
  await act(async () => { await current.capture(0); });
  act(() => { current.skip(0); });
  expect(current.steps[0]?.status).toBe('skipped');
  expect(current.steps[0]?.required).toBe(true);
  expect(current.steps[0]?.photos).toHaveLength(1);
  const result = await finish();
  expect(result.report.photos).toHaveLength(1);
  expect(result.report.steps[0]?.status).toBe('skipped');
  view.unmount();
});

test('a retry marker remains unconfirmed rather than becoming a skip', async () => {
  session.messages = [{ sender: 'Agent', message: 'Step 1 retry: move closer.', timestamp: Date.now() }];
  const view = render(<Harness />);
  expect(current.steps[0]?.status).toBe('pending');
  expect(captureEvidenceStill).not.toHaveBeenCalled();
  view.unmount();
});

test('a fresh session wrapper each render cannot loop or defer a confirmed still forever', async () => {
  jest.useFakeTimers();
  jest.mocked(captureEvidenceStill).mockResolvedValue(still('d'.repeat(64)));
  let renders = 0;
  function FreshSession() {
    renders += 1;
    if (renders > 25) throw new Error('Reply caused a render loop');
    current = useInspectionEvidence({ session: { ...session }, consent, sessionId: 'fixture1', link });
    return null;
  }
  const view = render(<FreshSession />);
  act(() => { current.expectCheckReply(0, []); });
  session.messages = [{ sender: 'Agent', message: 'Step 1 complete: a blue mug.', timestamp: Date.now() }];
  view.rerender(<FreshSession />);
  const capture = current.capture;
  for (let tick = 0; tick < 5; tick += 1) {
    // Ordinary parent/clock renders must not restart the still-settling timer.
    const beforeSteps = current.steps;
    view.rerender(<FreshSession />);
    expect(current.capture).toBe(capture);
    expect(current.steps).toBe(beforeSteps);
    await act(async () => { jest.advanceTimersByTime(400); });
  }
  expect(current.steps[0]).toMatchObject({ status: 'verified', finding: 'a blue mug.' });
  expect(current.steps[0]?.photos).toHaveLength(1);
  expect(captureEvidenceStill).toHaveBeenCalledTimes(1);
  expect(renders).toBeLessThan(25);
  view.unmount();
  jest.useRealTimers();
});

test('the stable capture callback still reads the current camera after a session update', async () => {
  jest.mocked(captureEvidenceStill).mockResolvedValue(still('e'.repeat(64)));
  const view = render(<Harness />);
  const capture = current.capture;
  const track = fake<MediaStreamTrack>({ id: 'new-camera' });
  const videoElement = fake<HTMLVideoElement>({ id: 'new-preview' });
  session = { ...session, getLocalVideoTrack: () => track, selfVideoRef: { current: videoElement } };
  view.rerender(<Harness />);
  expect(current.capture).toBe(capture);
  await act(async () => { await capture(0); });
  expect(captureEvidenceStill).toHaveBeenCalledWith({ track, videoElement });
  view.unmount();
});

test('a fresh explicit recheck can confirm a previously unavailable item and save its evidence', async () => {
  jest.useFakeTimers();
  jest.mocked(captureEvidenceStill).mockResolvedValue(still('b'.repeat(64)));
  const view = render(<Harness />);
  act(() => { current.skip(0); current.expectCheckReply(0, []); });
  session.messages = [{ sender: 'Agent', message: 'Step 1 complete: a blue mug.', timestamp: Date.now() }];
  view.rerender(<Harness />);
  await act(async () => { jest.advanceTimersByTime(3100); });
  expect(current.steps[0]?.status).toBe('verified');
  expect(current.steps[0]?.photos).toHaveLength(1);
  view.unmount();
  jest.useRealTimers();
});

describe('only a reply to a check confirms a step', () => {
  const agent = (message: string, timestamp = Date.now()): AgentMessage => ({ sender: 'Agent', message, timestamp });
  beforeEach(() => { jest.useFakeTimers(); jest.mocked(captureEvidenceStill).mockResolvedValue(still('c'.repeat(64))); });
  afterEach(() => { jest.useRealTimers(); });

  test('a "Step N complete" the guide says on its own turn confirms nothing', async () => {
    session.messages = [agent('Step 1 complete: a blue mug on the desk.')];
    const view = render(<Harness />);
    await act(async () => { jest.advanceTimersByTime(3100); });
    expect(current.steps[0]?.status).toBe('pending');
    expect(captureEvidenceStill).not.toHaveBeenCalled();
    view.unmount();
  });

  test('the reply to a check for that step confirms it', async () => {
    const view = render(<Harness />);
    act(() => { current.expectCheckReply(0, []); });
    session.messages = [agent('Step 1 complete: a blue mug.')];
    view.rerender(<Harness />);
    await act(async () => { jest.advanceTimersByTime(3100); });
    expect(current.steps[0]).toMatchObject({ status: 'verified', finding: 'a blue mug.' });
    view.unmount();
  });

  test('a check for one step never confirms another', async () => {
    const view = render(<Harness />);
    act(() => { current.expectCheckReply(0, []); });
    session.messages = [agent('Step 2 complete: a label.')];
    view.rerender(<Harness />);
    await act(async () => { jest.advanceTimersByTime(3100); });
    expect(current.steps[1]?.status).toBe('pending');
    view.unmount();
  });

  test('a line said before the check, or after it was cancelled or expired, confirms nothing', async () => {
    const old = agent('Step 1 complete: an old frame.');
    session.messages = [old];
    const view = render(<Harness />);
    act(() => { current.expectCheckReply(0, [old]); });
    session.messages = [{ ...old, timestamp: Date.now() }];
    view.rerender(<Harness />);
    await act(async () => { jest.advanceTimersByTime(3100); });
    expect(current.steps[0]?.status).toBe('pending');

    act(() => { current.expectCheckReply(0, session.messages); current.cancelCheck(); });
    session.messages = [...session.messages, agent('Step 1 complete: after cancel.')];
    view.rerender(<Harness />);
    await act(async () => { jest.advanceTimersByTime(3100); });
    expect(current.steps[0]?.status).toBe('pending');

    act(() => { current.expectCheckReply(0, session.messages); });
    session.messages = [...session.messages, agent('Step 1 complete: too late.', Date.now() + 25000)];
    view.rerender(<Harness />);
    await act(async () => { jest.advanceTimersByTime(3100); });
    expect(current.steps[0]?.status).toBe('pending');
    view.unmount();
  });

  test('"Step N skipped" still counts without a check', async () => {
    session.messages = [agent('OK, step 2 skipped.')];
    const view = render(<Harness />);
    await act(async () => { jest.advanceTimersByTime(1600); });
    expect(current.steps[1]?.status).toBe('skipped');
    view.unmount();
  });
});

test('a flip that cannot happen (one camera) is not logged as a flip', async () => {
  session.swapCamera = jest.fn(async () => ({ ok: false, reason: 'single-camera' as const }));
  const view = render(<Harness />);
  await act(async () => { await current.flip(); });
  const result = await finish();
  expect(session.swapCamera).toHaveBeenCalledTimes(1);
  expect(result.report.audit.entries.some((entry) => entry.type === 'camera.flipped')).toBe(false);
  view.unmount();
});

test('a flip that happened is logged', async () => {
  session.swapCamera = jest.fn(async () => ({ ok: true, method: 'device' as const }));
  const view = render(<Harness />);
  await act(async () => { await current.flip(); });
  const result = await finish();
  expect(result.report.audit.entries.filter((entry) => entry.type === 'camera.flipped')).toHaveLength(1);
  view.unmount();
});

test('the automatic rear-camera flip asks the engine to stay silent', async () => {
  jest.useFakeTimers();
  session.swapCamera = jest.fn(async () => ({ ok: true, method: 'facing' as const }));
  session.getLocalVideoTrack = liveCamera;
  jest.mocked(shouldFlipToRear).mockResolvedValue(true);
  const view = render(<Harness />);
  await act(async () => { jest.advanceTimersByTime(500); });
  expect(session.swapCamera).toHaveBeenCalledWith({ silent: true });
  view.unmount();
  jest.useRealTimers();
});
