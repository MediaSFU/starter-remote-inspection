import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import InspectionCustomerPage, { LiveInspection } from './InspectionCustomerPage.tsx';
import { getInspectionTemplate } from './inspectionTemplates.ts';
import { useAgentSession } from '../agent/useAgentSession.tsx';
import { useInspectionEvidence } from './useInspectionEvidence.ts';
import { HelmetProvider } from 'react-helmet-async';
import { fake } from '../testing.ts';
import type { AgentSession } from '../agent/useAgentSession.tsx';
import type { Consent, EvidencePhoto, InspectionLink, StepRecord } from './types.ts';

jest.mock('../agent/useAgentSession.tsx', () => ({ useAgentSession: jest.fn() }));
jest.mock('../agent/agentConfig.ts', () => ({ AGENT_API_BASE: 'https://example.invalid', AGENT_PIPELINE_CONFIG: {} }));
jest.mock('./useInspectionEvidence.ts', () => ({ newSessionId: () => 'fixture1', transcriptFromMessages: () => [], useInspectionEvidence: jest.fn() }));
type Evidence = ReturnType<typeof useInspectionEvidence>;

let session: AgentSession;
let evidence: Evidence;
const template = getInspectionTemplate('warranty-check')!;
const link: InspectionLink = { template, caseReference: 'PHONE-01', inspectorName: '', customerName: '' };
const consent: Consent = { ai: true, recording: false, location: false, at: '2026-10-17T00:00:00Z' };
/** The page after the first step has changed. */
const firstStep = (changes: Partial<StepRecord>) => {
  evidence = { ...evidence, steps: evidence.steps.map((step, index) => (index === 0 ? { ...step, ...changes } : step)) };
  jest.mocked(useInspectionEvidence).mockReturnValue(evidence);
};
const page = () => <main className="ik ik-customer"><LiveInspection link={link} consent={consent} onFinished={jest.fn()} /></main>;
const show = () => render(page());
beforeEach(() => {
  session = fake<AgentSession>({ start: jest.fn(), end: jest.fn(), sendText: jest.fn(), phase: 'active', isCapturing: true, micOn: true, agentSpeaking: false, messages: [], selfVideoRef: { current: null }, room: null, getLocalVideoTrack: () => null, getLocalAudioTrack: () => null });
  evidence = fake<Evidence>({ steps: template.steps.map((step) => ({ ...step, status: 'pending', finding: '', photos: [] })), photos: [],
    camera: { live: true }, recording: { active: false, status: 'off' }, captureState: { active: false },
    setNotice: jest.fn(), capture: jest.fn(async () => ({})), skip: jest.fn(), logEvent: jest.fn(), expectCheckReply: jest.fn(),
    cancelCheck: jest.fn(), isCheckPending: jest.fn(() => true) });
  jest.mocked(useAgentSession).mockReturnValue(session);
  jest.mocked(useInspectionEvidence).mockReturnValue(evidence);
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

test('phone suggestion and desktop continuation do not start media or grant consent', () => {
  render(<HelmetProvider><InspectionCustomerPage location={{ search: '?template=general-visual&case=WEBDEMO' }} /></HelmetProvider>);
  expect(screen.getByRole('button', { name: 'Start inspection' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Open on phone' }));
  fireEvent.click(screen.getByRole('button', { name: 'Continue on this computer' }));
  expect(screen.getByRole('button', { name: 'Start inspection' })).toBeDisabled();
  screen.getAllByRole('checkbox').forEach(checkbox => expect(checkbox).not.toBeChecked());
  expect(useAgentSession).not.toHaveBeenCalled();
  expect(session.start).not.toHaveBeenCalled();
});

test('the phone hint shows a QR code on a computer and only a tip on a phone, without media access', () => {
  const ui = () => <HelmetProvider><InspectionCustomerPage location={{ search: '?template=general-visual&case=WEBDEMO' }} /></HelmetProvider>;
  const desktop = render(ui());
  fireEvent.click(screen.getByRole('button', { name: 'Open on phone' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Reachable HTTPS site origin' }), { target: { value: 'https://inspect.example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Use this site' }));
  expect(screen.getByRole('img', { name: 'Scan to open this inspection on your phone' })).toBeInTheDocument();
  desktop.unmount();
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'iPhone' });
  const mobile = render(ui());
  expect(screen.queryByRole('button', { name: 'Open on phone' })).not.toBeInTheDocument();
  expect(screen.getByText(/rear camera, if available/)).toBeInTheDocument();
  mobile.unmount();
  if (descriptor) Object.defineProperty(navigator, 'userAgent', descriptor);
  else Reflect.deleteProperty(navigator, 'userAgent');
  expect(useAgentSession).not.toHaveBeenCalled();
});

test('a photographed but unconfirmed required label can be marked unavailable and navigation continues', () => {
  evidence.steps[1] = { ...evidence.steps[1]!, status: 'captured', photos: ['p1'] };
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
  evidence.steps[0]!.status = 'verified';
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
  jest.mocked(evidence.capture).mockRejectedValue(new Error('camera unavailable'));
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Save photo & ask AI' }));
  await waitFor(() => expect(evidence.setNotice).toHaveBeenCalledWith(expect.stringContaining('No AI check was started')));
  expect(session.sendText).not.toHaveBeenCalled();
  expect(evidence.expectCheckReply).not.toHaveBeenCalled();
});

test('capture resolving after navigation stays on the original step without a stale AI check', async () => {
  let save: (photo: EvidencePhoto) => void = () => {};
  jest.mocked(evidence.capture).mockImplementation(() => new Promise((resolve) => { save = resolve; }));
  show();
  const saveButton = screen.getByRole('button', { name: 'Save photo & ask AI' });
  fireEvent.click(saveButton);
  fireEvent.click(saveButton);
  expect(evidence.capture).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
  await act(async () => { save(fake<EvidencePhoto>({ id: 'p1' })); });
  expect(evidence.capture).toHaveBeenCalledWith(0, 'manual-with-check');
  expect(evidence.expectCheckReply).not.toHaveBeenCalled();
  expect(session.sendText).toHaveBeenCalledTimes(1);
  expect(session.sendText).toHaveBeenCalledWith(expect.any(String), { image: false });
});

test('a refused room is explained in the words of the server instead of an endless wait', () => {
  session.phase = 'connecting';
  evidence.camera.live = false;
  show();
  expect(screen.getByText(/Starting your camera/)).toBeInTheDocument();
  const options = jest.mocked(useAgentSession).mock.calls.at(-1)?.[0];
  act(() => { options?.onRoomError?.('Live AI is not configured.', 503); });
  expect(screen.getByRole('alert')).toHaveTextContent('The inspection could not start. Live AI is not configured.');
  expect(screen.queryByText(/Starting your camera|Connecting your guide/)).not.toBeInTheDocument();
});

test('evidence-only saving remains available while the guide connects', async () => {
  session.phase = 'connecting';
  show();
  expect(screen.getByRole('button', { name: 'Save photo & ask AI' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Save photo only' }));
  await waitFor(() => expect(evidence.setNotice).toHaveBeenCalledWith(expect.stringContaining('evidence only')));
  expect(session.sendText).not.toHaveBeenCalled();
});

test('automatic transition waits for required still and clearly announces the next step', () => {
  const view = show();
  firstStep({ status: 'verified' });
  view.rerender(page());
  expect(screen.getByText('Current step 1 of 5')).toBeTruthy();
  firstStep({ photos: ['p1'] });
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
  firstStep({ status: 'verified', photos: ['p1'] });
  view.rerender(page());
  expect(screen.getByText('Current step 1 of 5')).toBeTruthy();
  jest.mocked(evidence.isCheckPending).mockReturnValue(false);
  await act(async () => { jest.advanceTimersByTime(800); });
  expect(screen.getByText('Current step 2 of 5')).toBeTruthy();
  jest.clearAllTimers(); jest.useRealTimers();
});

test('a streamed confirmation at the reply deadline never produces a false pending notice', async () => {
  jest.useFakeTimers();
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'Save photo & ask AI' }));
  await waitFor(() => expect(evidence.expectCheckReply).toHaveBeenCalled());
  firstStep({ status: 'verified', photos: ['p1'] });
  view.rerender(page());
  for (let tick = 0; tick < 60; tick += 1) {
    await act(async () => { jest.advanceTimersByTime(300); });
  }
  expect(screen.getByText('Current step 2 of 5')).toBeTruthy();
  expect(jest.mocked(evidence.setNotice).mock.calls.some(([notice]) => /still pending|No guide response/.test(String(notice)))).toBe(false);
  jest.clearAllTimers(); jest.useRealTimers();
});

test('a retry says what to change and keeps the step unconfirmed', () => {
  evidence.steps[1] = { ...evidence.steps[1]!, status: 'captured', photos: ['p1'] };
  evidence.photos = [fake<EvidencePhoto>({ id: 'p1', stepId: 'serial', url: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="80" height="80"%3E%3Crect width="80" height="80" fill="%23131e31"/%3E%3Ctext x="12" y="44" fill="%23c3cfdd"%3ETest%3C/text%3E%3C/svg%3E' })];
  evidence.recording = { active: true, status: 'active', startedAt: new Date(Date.now() - 30000).toISOString() };
  session.messages = [{ sender: 'Agent', message: 'Step 2 retry: The model and serial text are unclear.', timestamp: Date.now() }];
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
  expect(screen.getByText(/Not confirmed:/)).toBeTruthy();
});

describe('flip button follows the number of cameras', () => {
  const enumerate = jest.fn<Promise<{ kind: string; deviceId: string; label?: string }[]>, []>();
  const listen = jest.fn<void, [string, () => void]>();
  const withCameras = (n: number) => {
    enumerate.mockReset();
    listen.mockReset();
    const devices = Array.from({ length: n }, (_, i) => ({ kind: 'videoinput', deviceId: `cam${i + 1}`, label: '' }));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { enumerateDevices: enumerate.mockResolvedValue(devices), addEventListener: listen, removeEventListener: jest.fn() },
    });
  };
  afterEach(() => { Reflect.deleteProperty(navigator, 'mediaDevices'); });

  test('a laptop with one camera has no flip button', async () => {
    withCameras(1);
    show();
    await waitFor(() => expect(enumerate).toHaveBeenCalled());
    await act(async () => { await enumerate.mock.results[0]?.value; });
    expect(screen.queryByRole('button', { name: 'Switch camera' })).not.toBeInTheDocument();
  });

  test('a device with two cameras shows it', async () => {
    withCameras(2);
    evidence.flip = jest.fn();
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Switch camera' }));
    expect(evidence.flip).toHaveBeenCalled();
  });

  test('a camera plugged in later brings it back', async () => {
    withCameras(1);
    show();
    await act(async () => { await enumerate.mock.results[0]?.value; });
    expect(screen.queryByRole('button', { name: 'Switch camera' })).not.toBeInTheDocument();
    const onChange = listen.mock.calls.find(([type]) => type === 'devicechange')?.[1];
    enumerate.mockResolvedValue([{ kind: 'videoinput', deviceId: 'a' }, { kind: 'videoinput', deviceId: 'b' }]);
    await act(async () => { onChange?.(); });
    expect(await screen.findByRole('button', { name: 'Switch camera' })).toBeInTheDocument();
  });
});
