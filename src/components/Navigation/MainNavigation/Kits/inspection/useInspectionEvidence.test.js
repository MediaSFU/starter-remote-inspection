/* global globalThis */
import React from 'react';
import { act, render } from '@testing-library/react';
import { webcrypto } from 'crypto';
import { TextEncoder } from 'util';
import { Blob as NodeBlob } from 'buffer';
import { canRecordEvidence, captureEvidenceStill, checkClock, shouldFlipToRear, startEvidenceRecording } from '../shared/evidence';
import { buildEvidencePackage, renderInspectionPdf } from './inspectionReport';
import { INSPECTION_TEMPLATES } from './inspectionTemplates';
import { useInspectionEvidence } from './useInspectionEvidence';

jest.mock('../shared/evidence', () => ({
  ...jest.requireActual('../shared/evidence'),
  captureEvidenceStill: jest.fn(),
  checkClock: jest.fn(async () => ({ status: 'unavailable' })),
  shouldFlipToRear: jest.fn(async () => false),
  startEvidenceRecording: jest.fn(),
  canRecordEvidence: jest.fn(),
}));
jest.mock('./inspectionReport', () => ({
  ...jest.requireActual('./inspectionReport'),
  renderInspectionPdf: jest.fn(async () => new Blob(['pdf'])),
  buildEvidencePackage: jest.fn(async () => new Blob(['zip'])),
}));

let current;
let session;
let consent;
function Harness() {
  current = useInspectionEvidence({ session, consent, sessionId: 'fixture1', link: {
    template: INSPECTION_TEMPLATES[0], caseReference: 'PHONE-TEST',
  } });
  return null;
}
beforeEach(() => {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  globalThis.TextEncoder = TextEncoder;
  globalThis.Blob = NodeBlob;
  URL.createObjectURL = jest.fn(() => 'blob:fixture');
  session = { messages: [], selfVideoRef: { current: null }, getLocalVideoTrack: () => null, getLocalAudioTrack: () => null };
  consent = { ai: true, recording: false, location: false };
  jest.clearAllMocks();
  checkClock.mockResolvedValue({ status: 'unavailable' });
  shouldFlipToRear.mockResolvedValue(false);
  canRecordEvidence.mockReturnValue(true);
  renderInspectionPdf.mockResolvedValue(new Blob(['pdf']));
  buildEvidencePackage.mockResolvedValue(new Blob(['zip']));
});

const still = (hash) => ({ blob: new NodeBlob(['photo']), sha256: hash, capturedAt: '2026-10-17T00:00:00Z', mimeType: 'image/jpeg', bytes: 5 });

test('finish includes pending simultaneous captures once and prevents captures after sealing begins', async () => {
  const resolve = [];
  captureEvidenceStill.mockImplementation(() => new Promise((done) => resolve.push(done)));
  const view = render(<Harness />);
  let captures;
  act(() => { captures = [current.capture(0), current.capture(0)]; });
  let completed;
  act(() => { completed = current.finish({ transcript: [] }); });
  await expect(current.capture(0)).rejects.toThrow('finishing');
  let result;
  await act(async () => {
    resolve[1](still('b'.repeat(64)));
    resolve[0](still('a'.repeat(64)));
    await Promise.all(captures);
    result = await completed;
  });
  expect(result.report.photos).toHaveLength(2);
  expect(new Set(result.report.photos.map((photo) => photo.id)).size).toBe(2);
  expect(result.report.steps[0].photos).toHaveLength(2);
  expect(result.report.audit.entries.at(-1).type).toBe('report.sealed');
  act(() => { current.skip(0); current.expectCheckReply(0, []); });
  await current.logEvent('late.ui.action', {});
  expect((await current.finish({ transcript: [] })).report).toBe(result.report);
  view.unmount();
});

test('an unavailable recorder is attempted once rather than every camera poll', async () => {
  jest.useFakeTimers();
  consent.recording = true;
  session.getLocalVideoTrack = () => ({ id: 'camera1', readyState: 'live', getSettings: () => ({}), getCapabilities: () => ({}) });
  startEvidenceRecording.mockImplementation(() => { throw new Error('NotSupportedError'); });
  const view = render(<Harness />);
  await act(async () => { jest.advanceTimersByTime(500); });
  await act(async () => { jest.advanceTimersByTime(2500); });
  expect(startEvidenceRecording).toHaveBeenCalledTimes(1);
  expect(current.notice).toMatch(/not available/);
  view.unmount();
  jest.useRealTimers();
});

test('report export can retry after PDF failure without appending a second seal', async () => {
  renderInspectionPdf.mockRejectedValueOnce(new Error('PDF failed'));
  const view = render(<Harness />);
  await act(async () => { await expect(current.finish({ transcript: [] })).rejects.toThrow('PDF failed'); });
  let result;
  await act(async () => { result = await current.finish({ transcript: [] }); });
  expect(result.report.audit.entries.filter((entry) => entry.type === 'report.sealed')).toHaveLength(1);
  expect(renderInspectionPdf).toHaveBeenCalledTimes(2);
  view.unmount();
});

test('an outstanding camera capability check cannot start a recorder after unmount', async () => {
  jest.useFakeTimers();
  consent.recording = true;
  session.getLocalVideoTrack = () => ({ id: 'camera1', readyState: 'live' });
  let resolve;
  shouldFlipToRear.mockImplementation(() => new Promise((done) => { resolve = done; }));
  const view = render(<Harness />);
  act(() => { jest.advanceTimersByTime(500); });
  view.unmount();
  await act(async () => { resolve(false); });
  expect(startEvidenceRecording).not.toHaveBeenCalled();
  jest.useRealTimers();
});

test('marking a photographed required step unavailable keeps its photo and does not mark it confirmed', async () => {
  captureEvidenceStill.mockResolvedValue(still('a'.repeat(64)));
  const view = render(<Harness />);
  await act(async () => { await current.capture(0); });
  act(() => { current.skip(0); });
  expect(current.steps[0].status).toBe('skipped');
  expect(current.steps[0].required).toBe(true);
  expect(current.steps[0].photos).toHaveLength(1);
  let result;
  await act(async () => { result = await current.finish({ transcript: [] }); });
  expect(result.report.photos).toHaveLength(1);
  expect(result.report.steps[0].status).toBe('skipped');
  view.unmount();
});

test('a retry marker remains unconfirmed rather than becoming a skip', async () => {
  session.messages = [{ sender: 'Agent', message: 'Step 1 retry: move closer.', timestamp: Date.now() }];
  const view = render(<Harness />);
  expect(current.steps[0].status).toBe('pending');
  expect(captureEvidenceStill).not.toHaveBeenCalled();
  view.unmount();
});

test('a fresh explicit recheck can confirm a previously unavailable item and save its evidence', async () => {
  jest.useFakeTimers();
  captureEvidenceStill.mockResolvedValue(still('b'.repeat(64)));
  const view = render(<Harness />);
  act(() => { current.skip(0); current.expectCheckReply(0, []); });
  session.messages = [{ sender: 'Agent', message: 'Step 1 complete: a blue mug.', timestamp: Date.now() }];
  view.rerender(<Harness />);
  await act(async () => { jest.advanceTimersByTime(3100); });
  expect(current.steps[0].status).toBe('verified');
  expect(current.steps[0].photos).toHaveLength(1);
  view.unmount();
  jest.useRealTimers();
});
