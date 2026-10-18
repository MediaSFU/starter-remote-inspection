import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LiveInspection } from './InspectionCustomerPage';
import { getInspectionTemplate } from './inspectionTemplates';
import { useAgentSession } from '../../../../Generic/AgentShowcase/agentEngine/useAgentSession';
import { useInspectionEvidence } from './useInspectionEvidence';

jest.mock('../../../../Generic/AgentShowcase/agentEngine/useAgentSession', () => ({ useAgentSession: jest.fn() }));
jest.mock('../../../../Generic/AgentShowcase/agentEngine/agentConfig', () => ({ AGENT_API_BASE: 'https://example.invalid', AGENT_PIPELINE_CONFIG: {} }));
jest.mock('./useInspectionEvidence', () => ({ newSessionId: () => 'fixture1', transcriptFromMessages: () => [], useInspectionEvidence: jest.fn() }));
let session;
let evidence;
const template = getInspectionTemplate('warranty-check');
const page = () => <main className="ik ik-customer"><LiveInspection link={{ template, caseReference: 'PHONE-01' }} consent={{ ai: true }} onFinished={jest.fn()} /></main>;
const show = () => render(page());
beforeEach(() => {
  session = { start: jest.fn(), end: jest.fn(), sendText: jest.fn(), phase: 'active', isCapturing: true, micOn: true, agentSpeaking: false, messages: [], selfVideoRef: { current: null }, room: null };
  evidence = { steps: template.steps.map((step) => ({ ...step, status: 'pending', finding: '', photos: [] })), photos: [],
    camera: { live: true }, recording: { active: false, status: 'off' }, captureState: { active: false },
    setNotice: jest.fn(), capture: jest.fn(async () => ({})), skip: jest.fn(), logEvent: jest.fn(), expectCheckReply: jest.fn(),
    cancelCheck: jest.fn(), isCheckPending: jest.fn(() => true) };
  useAgentSession.mockReturnValue(session);
  useInspectionEvidence.mockReturnValue(evidence);
});

test('camera, recording and photo activity are distinct; taking a photo does not start an AI check', async () => {
  show();
  expect(screen.getByText('Camera live')).toBeTruthy();
  expect(screen.getByText('Recording off')).toBeTruthy();
  expect(screen.getByText('Manual check idle')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save photo only' }));
  await waitFor(() => expect(evidence.setNotice).toHaveBeenCalled());
  expect(evidence.capture).toHaveBeenCalledWith(0, 'manual');
  expect(session.sendText).not.toHaveBeenCalled();
});

test('a photographed but unconfirmed required label can be marked unavailable and navigation continues', () => {
  evidence.steps[1] = { ...evidence.steps[1], status: 'captured', photos: ['p1'] };
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
  expect(screen.getByRole('heading', { name: 'Serial or rating plate' })).toBeTruthy();
  expect(screen.getAllByText(/A barcode is optional/).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: 'Mark unavailable' }));
  expect(evidence.skip).toHaveBeenCalledWith(1);
  expect(screen.getByRole('heading', { name: 'The fault' })).toBeTruthy();
  expect(session.sendText).toHaveBeenLastCalledWith(expect.stringContaining('selected step 3'), { image: false });
});

test('reviewing a previously verified step does not jump away automatically', () => {
  evidence.steps[0].status = 'verified';
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('heading', { name: 'Product overview' })).toBeTruthy();
});

test('the primary action saves evidence before asking AI, and navigation cancels its pending check', async () => {
  jest.useFakeTimers();
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Save photo & ask AI' }));
  expect(session.sendText).not.toHaveBeenCalled();
  await waitFor(() => expect(evidence.expectCheckReply).toHaveBeenCalledWith(0, []));
  expect(evidence.capture).toHaveBeenCalledWith(0, 'manual-with-check');
  expect(evidence.expectCheckReply).toHaveBeenCalledWith(0, []);
  expect(session.sendText).toHaveBeenCalledTimes(1);
  expect(screen.getByText('AI checking this view…')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
  expect(evidence.cancelCheck).toHaveBeenCalled();
  expect(screen.getByText('Manual check idle')).toBeTruthy();
  await act(async () => { jest.advanceTimersByTime(800); });
  jest.clearAllTimers(); jest.useRealTimers();
});

test('a failed evidence capture does not send an AI request or claim confirmation', async () => {
  evidence.capture.mockRejectedValue(new Error('camera unavailable'));
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Save photo & ask AI' }));
  await waitFor(() => expect(evidence.setNotice).toHaveBeenCalledWith(expect.stringContaining('No AI check was started')));
  expect(session.sendText).not.toHaveBeenCalled();
  expect(evidence.expectCheckReply).not.toHaveBeenCalled();
});

test('capture resolving after navigation stays on the original step without a stale AI check', async () => {
  let save;
  evidence.capture.mockImplementation(() => new Promise((resolve) => { save = resolve; }));
  show();
  const saveButton = screen.getByRole('button', { name: 'Save photo & ask AI' });
  fireEvent.click(saveButton);
  fireEvent.click(saveButton);
  expect(evidence.capture).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
  await act(async () => { save({ id: 'p1' }); });
  expect(evidence.capture).toHaveBeenCalledWith(0, 'manual-with-check');
  expect(evidence.expectCheckReply).not.toHaveBeenCalled();
  expect(session.sendText).toHaveBeenCalledTimes(1);
  expect(session.sendText).toHaveBeenCalledWith(expect.any(String), { image: false });
});

test('evidence-only saving remains available while the guide connects', async () => {
  session.phase = 'connecting';
  show();
  expect(screen.getByRole('button', { name: 'Save photo & ask AI' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Save photo only' }));
  await waitFor(() => expect(evidence.setNotice).toHaveBeenCalledWith(expect.stringContaining('evidence only')));
  expect(session.sendText).not.toHaveBeenCalled();
});

test('automatic transition waits for required still and clearly announces the next step', () => {
  const view = show();
  evidence = { ...evidence, steps: evidence.steps.map((step, index) => index === 0 ? { ...step, status: 'verified' } : step) };
  useInspectionEvidence.mockReturnValue(evidence);
  view.rerender(page());
  expect(screen.getByText('Current step 1 of 5')).toBeTruthy();
  evidence = { ...evidence, steps: evidence.steps.map((step, index) => index === 0 ? { ...step, photos: ['p1'] } : step) };
  useInspectionEvidence.mockReturnValue(evidence);
  view.rerender(page());
  expect(screen.getByText('Current step 2 of 5')).toBeTruthy();
  expect(screen.getByText('Step 1 confirmed. Now step 2 of 5: Serial or rating plate.')).toBeTruthy();
});

test('manual navigation never presents an unconfirmed step as completed', () => {
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
  expect(screen.getByText('Step 1 left unconfirmed. Now step 2 of 5: Serial or rating plate.')).toBeTruthy();
});

test('the next step is not presented while the previous AI check is still settling', async () => {
  jest.useFakeTimers();
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'Save photo & ask AI' }));
  await waitFor(() => expect(evidence.expectCheckReply).toHaveBeenCalled());
  evidence = { ...evidence, steps: evidence.steps.map((step, index) => index === 0 ? { ...step, status: 'verified', photos: ['p1'] } : step) };
  useInspectionEvidence.mockReturnValue(evidence);
  view.rerender(page());
  expect(screen.getByText('Current step 1 of 5')).toBeTruthy();
  evidence.isCheckPending.mockReturnValue(false);
  await act(async () => { jest.advanceTimersByTime(800); });
  expect(screen.getByText('Current step 2 of 5')).toBeTruthy();
  jest.clearAllTimers(); jest.useRealTimers();
});

test('a streamed confirmation at the reply deadline never produces a false pending notice', async () => {
  jest.useFakeTimers();
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'Save photo & ask AI' }));
  await waitFor(() => expect(evidence.expectCheckReply).toHaveBeenCalled());
  evidence = { ...evidence, steps: evidence.steps.map((step, index) => index === 0 ? { ...step, status: 'verified', photos: ['p1'] } : step) };
  useInspectionEvidence.mockReturnValue(evidence);
  view.rerender(page());
  for (let tick = 0; tick < 60; tick += 1) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { jest.advanceTimersByTime(300); });
  }
  expect(screen.getByText('Current step 2 of 5')).toBeTruthy();
  expect(evidence.setNotice.mock.calls.some(([notice]) => /still pending|No guide response/.test(notice))).toBe(false);
  jest.clearAllTimers(); jest.useRealTimers();
});

test('capture, retry and navigation presentation is available for phone and desktop visual review', () => {
  evidence.steps[1] = { ...evidence.steps[1], status: 'captured', photos: ['p1'] };
  evidence.photos = [{ id: 'p1', stepId: 'serial', url: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="80" height="80"%3E%3Crect width="80" height="80" fill="%23131e31"/%3E%3Ctext x="12" y="44" fill="%23c3cfdd"%3ETest%3C/text%3E%3C/svg%3E' }];
  evidence.recording = { active: true, status: 'active', startedAt: new Date(Date.now() - 30000).toISOString() };
  session.messages = [{ sender: 'Agent', message: 'Step 2 retry: The model and serial text are unclear.', timestamp: Date.now() }];
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
  expect(screen.getByText(/Not confirmed:/)).toBeTruthy();
  if (process.env.IK_UX_OUT) {
    // These static render fixtures make no camera, room or provider requests.
    // eslint-disable-next-line global-require
    const fs = require('fs');
    const css = fs.readFileSync('src/components/Navigation/MainNavigation/Kits/inspection/Inspection.css', 'utf8');
    const inner = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}${css}</style>${view.container.innerHTML}`;
    for (const width of [375, 1440]) {
      const html = `<!doctype html><title>Inspection UI ${width}px fixture</title><style>body{margin:0;background:#060a13}iframe{display:block;border:0;width:${width}px;height:${width === 375 ? 812 : 900}px}</style><iframe title="Inspection ${width}px" srcdoc="${inner.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>`;
      fs.writeFileSync(`${process.env.IK_UX_OUT}/inspection-ux-${width}.html`, html);
    }
  }
});
