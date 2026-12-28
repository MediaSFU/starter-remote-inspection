import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import {
  Camera, CheckCircle2, ChevronLeft, ChevronRight, Circle, Download, FileText, Flashlight, Loader2, Mic, MicOff, RefreshCcw,
  ScanSearch, Share2, ShieldCheck, SkipForward,
} from 'lucide-react';
import { useAgentSession } from '../agent/useAgentSession.tsx';
import { AGENT_API_BASE, AGENT_PIPELINE_CONFIG } from '../agent/agentConfig.ts';
import { buildCheckRequest, buildInspectionPrompt, buildStepSelectionRequest, hintCopy, parseStepMarker, stepAt } from './inspectionTemplates.ts';
import { parseInspectionSearch } from './inspectionLink.ts';
import { checkInspectionBrowser } from './inspectionPreflight.ts';
import { STEP_STATUS, STEP_STATUS_LABEL } from './inspectionReport.ts';
import { newSessionId, transcriptFromMessages, useInspectionEvidence } from './useInspectionEvidence.ts';
import { guideText, isGuideReply, latestGuideLine } from './agentReplies.ts';
import { inspectionRequirements } from './inspectionRequirements.ts';
import { downloadBlob } from './downloadBlob.ts';
import InspectionPhoneHint from './InspectionPhoneHint.tsx';
import InspectionDevicePicker from './InspectionDevicePicker.tsx';
import { useCameraCount } from './useMediaDeviceList.ts';
import type { Consent, FinishedInspection, InspectionLink, InspectionReport, StepRecord, StepStatus } from './types.ts';
import './Inspection.css';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const CHECK_REPLY_MS = 15000;
const ENGINE_NOT_READY = /still connecting|Start the mic or camera first/i;

function fileBase(report: InspectionReport): string {
  return `inspection-${String(report.case.reference).replace(/[^A-Za-z0-9-]+/g, '-')}-${report.case.sessionId.slice(0, 6)}`;
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function StepIcon({ status }: { status: StepStatus }) {
  if (status === STEP_STATUS.verified) return <CheckCircle2 size={16} className="ik-step-icon is-verified" aria-hidden="true" />;
  if (status === STEP_STATUS.captured) return <Camera size={16} className="ik-step-icon is-captured" aria-hidden="true" />;
  if (status === STEP_STATUS.skipped) return <SkipForward size={16} className="ik-step-icon is-skipped" aria-hidden="true" />;
  return <Circle size={16} className="ik-step-icon" aria-hidden="true" />;
}

/* ── Consent ─────────────────────────────────────────────────────── */

function ConsentCard({ link, onStart }: { link: InspectionLink; onStart: (consent: Consent) => void }) {
  const [recording, setRecording] = useState(false);
  const [location, setLocation] = useState(false);
  const [ai, setAi] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [preflightError, setPreflightError] = useState('');
  const start = async () => {
    if (preparing) return;
    setPreparing(true);
    setPreflightError('');
    try {
      await checkInspectionBrowser();
      onStart({ ai, recording, location, at: new Date().toISOString() });
    } catch (error) {
      setPreflightError(error instanceof Error ? error.message : String(error));
      setPreparing(false);
    }
  };
  const { template } = link;
  return (
    <section className="ik-card ik-consent" aria-labelledby="ik-consent-title">
      <p className="ik-eyebrow">Case {link.caseReference}</p>
      <h1 id="ik-consent-title">{template.title}</h1>
      <p className="ik-lead">
        {link.inspectorName ? `${link.inspectorName} asked you` : 'You have been asked'} to show a few things on your phone camera.
        A guide will talk you through {template.steps.length} short steps. It takes about five minutes.
      </p>
      <ol className="ik-preview-steps">
        {template.steps.map((step) => <li key={step.id}>{step.title} <small>{step.required ? 'Required' : 'Optional'}</small></li>)}
      </ol>
      <InspectionPhoneHint link={link} allowContinue />
      <fieldset className="ik-consent-list">
        <legend>Before you start</legend>
        <label><input type="checkbox" checked={ai} onChange={(e) => setAi(e.target.checked)} /> <span>An AI guide can see my camera and hear me during this inspection.</span></label>
        <label><input type="checkbox" checked={recording} onChange={(e) => setRecording(e.target.checked)} /> <span>Record the video on this phone as evidence. I choose who to send it to.</span></label>
        <label><input type="checkbox" checked={location} onChange={(e) => setLocation(e.target.checked)} /> <span>Add my location to the photos.</span></label>
      </fieldset>
      {preflightError && <p className="ik-error" role="alert">{preflightError}</p>}
      <button type="button" className="ik-primary" disabled={!ai || preparing} onClick={start}>
        <Camera size={18} aria-hidden="true" /> {preparing ? 'Checking browser…' : 'Start inspection'}
      </button>
      <p className="ik-fine">{ai ? 'Recording and location are optional and stay on this phone until you send them.' : 'The guide needs to see your camera, so tick the first box to start.'}</p>
      <p className="ik-fine">Use the back camera and good light. You can skip any step.</p>
    </section>
  );
}

const RECORDING_TEXT = {
  off: 'Recording off',
  waiting: 'Recording waiting for camera',
  active: 'Recording off',
  unavailable: 'Recording unavailable',
  interrupted: 'Recording interrupted',
  stopped: 'Recording stopped',
} as const;

/* ── Live session ────────────────────────────────────────────────── */

export interface LiveInspectionProps {
  link: InspectionLink;
  consent: Consent;
  onFinished: (result: FinishedInspection) => void;
}

export function LiveInspection({ link, consent, onFinished }: LiveInspectionProps) {
  const { template } = link;
  const [sessionId] = useState(newSessionId);
  const finishing = useRef(false);
  const [phase, setPhase] = useState<'live' | 'finishing' | 'report-error'>('live');
  const [selected, setSelected] = useState(0);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [checking, setChecking] = useState(false);
  /** Why there is no room, in the words of the server. */
  const [roomError, setRoomError] = useState('');
  const checkingRef = useRef(false);
  const prompt = useMemo(() => buildInspectionPrompt(template, link), [template, link]);
  const finishRef = useRef<(() => Promise<void>) | null>(null);

  const session = useAgentSession({
    baseUrl: AGENT_API_BASE,
    // Placeholders: the room is created by the server proxy.
    credentials: { apiUserName: 'agentsProxy', apiKey: '0'.repeat(64) },
    widgetConfig: { ...AGENT_PIPELINE_CONFIG, agentName: 'Inspection guide', systemPrompt: prompt },
    mode: 'multimodal',
    agentName: 'Inspection guide',
    connectGreeting: `Hi${link.customerName ? ` ${link.customerName}` : ''}, I'm your inspection guide. First: ${stepAt(template, 0).prompt}`,
    capabilities: { camera: true, text: true },
    visionBurstMs: 0,
    // The guide looks when asked (explicit checks) or when a spoken turn needs
    // the image; it doesn't describe frames on its own.
    visionTrigger: 'manual',
    darkMode: true,
    onRoomError: (message) => setRoomError(message),
    onDisconnect: () => { if (!finishing.current) void finishRef.current?.(); },
  });
  const evidence = useInspectionEvidence({ session, link, consent, sessionId });
  // Flip only where there is another camera to flip to (laptops usually have one).
  const cameraCount = useCameraCount(`${evidence.camera.live}:${session.getLocalVideoTrack?.()?.id || ''}`);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    session.start('both');
  }, []); // once per visit

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Keep the confirmed view on screen until its automatic still is saved.
  // Reviewing an already-confirmed step must not jump away again.
  const canAdvance = useCallback((item: StepRecord, index: number) => item.status === STEP_STATUS.skipped
    || (item.status === STEP_STATUS.verified && (!stepAt(template, index).still || item.photos.length > 0)), [template]);
  const previousReady = useRef(evidence.steps.map(canAdvance));
  useEffect(() => {
    // Finish the current check before presenting the next step as ready to use.
    if (checking) return;
    const current = evidence.steps[selected];
    const previous = previousReady.current[selected];
    const ready = evidence.steps.map(canAdvance);
    previousReady.current = ready;
    if (current && ready[selected] && !previous) {
      const next = evidence.steps.findIndex((s, index) => index > selected && s.status !== STEP_STATUS.verified && s.status !== STEP_STATUS.skipped);
      if (next >= 0) setSelected(next);
    }
  }, [canAdvance, checking, evidence.steps, selected]);

  const previousSelection = useRef(selected);
  const [stepTransition, setStepTransition] = useState('');
  useEffect(() => {
    const before = previousSelection.current;
    if (before === selected) return;
    previousSelection.current = selected;
    const item = evidence.steps[before];
    if (!item) return;
    const outcome = item.status === STEP_STATUS.verified ? 'confirmed'
      : item.status === STEP_STATUS.skipped ? (stepAt(template, before).required ? 'marked unavailable' : 'skipped')
        : 'left unconfirmed';
    setStepTransition(`Step ${before + 1} ${outcome}. Now step ${selected + 1} of ${template.steps.length}: ${stepAt(template, selected).title}.`);
  }, [evidence.steps, selected, template]);

  const step = stepAt(template, selected);
  const done = evidence.steps.filter((s) => s.status === STEP_STATUS.verified || s.status === STEP_STATUS.skipped).length;
  // Every connected minute is billed, so once the checklist is done the
  // finish button becomes the primary action and the customer is told once.
  const allDone = done === template.steps.length;
  const toldDone = useRef(false);
  const { setNotice } = evidence;
  useEffect(() => {
    if (!allDone || toldDone.current) return;
    toldDone.current = true;
    setNotice('Checklist reviewed. Finish to stop the camera and guide and prepare your report.');
  }, [allDone, setNotice]);
  // Frame-by-frame narration stays out of the caption; the guide's last real line shows.
  const caption = latestGuideLine(session.messages) || (session.phase === 'connecting' && !roomError ? 'Connecting your guide…' : step.prompt);

  // One check at a time, only once the guide is listening (earlier requests
  // are dropped by the engine), and the button stays busy until it answers.
  const latestMessages = useRef(session.messages);
  latestMessages.current = session.messages;
  const latestEvidenceSteps = useRef(evidence.steps);
  latestEvidenceSteps.current = evidence.steps;
  const guideReady = session.phase === 'active' && session.isCapturing;
  const checkGeneration = useRef(0);
  const cancelCheck = useCallback(() => {
    checkGeneration.current += 1;
    evidence.cancelCheck();
    checkingRef.current = false;
    setChecking(false);
  }, [evidence]);
  const ask = useCallback(async (index = selected): Promise<boolean> => {
    if (checkingRef.current || !guideReady || finishing.current) return false;
    checkingRef.current = true;
    const generation = ++checkGeneration.current;
    setChecking(true);
    try {
      evidence.expectCheckReply(index, latestMessages.current);
      // The engine refuses text while its media pipeline is still confirming
      // ("Media is still connecting"); resend shortly instead of losing the check.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (generation !== checkGeneration.current || finishing.current) return false;
        const before = latestMessages.current.length;
        session.sendText(buildCheckRequest(template, index));
        await sleep(700);
        const refused = latestMessages.current.slice(before).some((m) => m.sender === 'System' && ENGINE_NOT_READY.test(m.message || ''));
        if (!refused) break;
        await sleep(2000);
      }
      const deadline = Date.now() + CHECK_REPLY_MS;
      while (generation === checkGeneration.current && evidence.isCheckPending() && Date.now() < deadline && !finishing.current) {
        await sleep(300);
      }
      if (generation !== checkGeneration.current || finishing.current) return false;
      if (evidence.isCheckPending()) {
        evidence.cancelCheck();
        // A streamed completion marker can confirm the step even when the
        // generic reply-settling timer has not completed before this deadline.
        if (latestEvidenceSteps.current[index]?.status === STEP_STATUS.verified) return true;
        evidence.setNotice('No guide response confirmed yet. Your photos are saved; retry the check or continue to another step.');
        return false;
      }
      return true;
    } finally {
      if (generation === checkGeneration.current) {
        checkingRef.current = false;
        setChecking(false);
      }
    }
  }, [evidence, guideReady, selected, session, template]);

  const photoActionRef = useRef(false);
  const [photoAction, setPhotoAction] = useState<'check' | 'only' | null>(null);
  const captureNow = useCallback(async (withCheck = false) => {
    if (finishing.current || photoActionRef.current || checkingRef.current || evidence.captureState.active) return;
    photoActionRef.current = true;
    setPhotoAction(withCheck ? 'check' : 'only');
    const index = selected;
    let generation = checkGeneration.current;
    let saved = false;
    try {
      await evidence.capture(index, withCheck ? 'manual-with-check' : 'manual');
      saved = true;
      // Navigation/Finish can happen while a device capture is resolving.
      // Keep the evidence on its original step without checking a new view.
      if (finishing.current || generation !== checkGeneration.current) return;
      if (withCheck) {
        evidence.setNotice('Photo saved. Keep the camera steady while the guide checks the live view.');
        const request = ask(index);
        generation = checkGeneration.current;
        const requested = await request;
        if (!requested && !finishing.current && generation === checkGeneration.current) {
          evidence.setNotice('Photo saved; AI confirmation is still pending. When the guide is ready, try Save photo & ask AI again.');
        }
      } else {
        evidence.setNotice('Photo saved as evidence only. This does not confirm the step.');
      }
    } catch {
      if (!finishing.current && generation === checkGeneration.current) {
        evidence.setNotice(saved ? 'Photo saved, but the AI check could not start. Try again when the guide is ready.' : 'The photo could not be saved. No AI check was started; try again.');
      }
    } finally {
      photoActionRef.current = false;
      setPhotoAction(null);
    }
  }, [ask, evidence, selected]);

  const selectStep = useCallback((index: number) => {
    if (finishing.current || index < 0 || index >= template.steps.length || index === selected) return;
    cancelCheck();
    evidence.logEvent('step.selected', { stepId: stepAt(template, index).id, fromStepId: stepAt(template, selected).id });
    setSelected(index);
    setStepsOpen(false);
    if (guideReady) session.sendText(buildStepSelectionRequest(template, index, selected), { image: false });
  }, [cancelCheck, evidence, guideReady, selected, session, template]);

  const skipStep = useCallback(() => {
    if (finishing.current) return;
    cancelCheck();
    evidence.skip(selected);
    evidence.setNotice(stepAt(template, selected).required ? 'Required item marked unavailable. Photos are kept; the report will show this requirement as incomplete.' : 'Optional step skipped. Saved photos are kept.');
    if (selected + 1 < template.steps.length) selectStep(selected + 1);
  }, [cancelCheck, evidence, selectStep, selected, template]);

  // Finishing leaves the room straight away: the summary is written from the
  // step results on the phone, so no extra model call or connected time.
  const finish = useCallback(async () => {
    if (finishing.current) return;
    finishing.current = true;
    cancelCheck();
    setPhase('finishing');
    // The recording ends with the inspection, before the camera goes off.
    try {
      await evidence.stopRecording();
      const transcript = transcriptFromMessages(latestMessages.current);
      session.end();
      const result = await evidence.finish({ transcript });
      onFinished(result);
    } catch (_) {
      session.end();
      evidence.setNotice('The report could not be prepared. Your evidence is still in this page. Tap Retry report; do not reload.');
      setPhase('report-error');
      finishing.current = false;
    }
  }, [cancelCheck, evidence, onFinished, session]);
  finishRef.current = finish;

  const elapsed = evidence.recording.startedAt ? now - Date.parse(evidence.recording.startedAt) : 0;
  const selectedEvidence = evidence.steps[selected]!; // the page keeps `selected` inside the checklist
  const retry = [...session.messages].reverse().filter((message) => isGuideReply(message, { allowNarration: true }))
    .map((message) => parseStepMarker(guideText(message), template.steps.length))
    .find((marker) => marker?.index === selected);
  const recordingText = evidence.recording.active ? `Recording video · ${formatClock(elapsed)}`
    : RECORDING_TEXT[evidence.recording.status];
  const active = phase === 'live';

  return (
    <section className="ik-live" data-phase={phase}>
      <div className="ik-room-host" aria-hidden="true">{session.room}</div>
      <header className="ik-live-top">
        <span className="ik-chip">Case {link.caseReference}</span>
        <span className={`ik-guide-state is-${session.phase}`}>{active ? session.phase === 'active' ? (session.agentSpeaking ? 'Guide speaking' : session.micOn ? 'Guide listening' : 'Microphone muted') : session.phase === 'connecting' ? 'Connecting' : 'Ended' : 'Session ended'}</span>
      </header>
      <div className="ik-activity" aria-label="Inspection activity">
        <span>{active && evidence.camera.live ? 'Camera live' : 'Camera off'}</span>
        <span>{active && session.micOn ? 'Mic on' : 'Mic off'}</span>
        <span className={evidence.recording.active ? 'ik-rec' : ''}>{evidence.recording.active && <i aria-hidden="true" />}{recordingText}</span>
        <span role="status">{evidence.captureState.active ? 'Saving photo…' : `${evidence.photos.length} photo${evidence.photos.length === 1 ? '' : 's'} saved`}</span>
        <span role="status">{checking ? 'AI checking this view…' : 'Manual check idle'}</span>
        <details className="ik-capture-help"><summary>What stays on?</summary>
          <p>Camera and mic stay connected until Finish. Video records continuously only if you selected recording. Save photo &amp; ask AI saves evidence, then asks the guide to check the live view. Save photo only keeps evidence without requesting a check. The guide may also save a photo when confirming a step without one. Spoken requests can ask for a live check; the guide is not continuously assessing every frame.</p>
        </details>
      </div>

      <div className="ik-stage">
        <video ref={session.selfVideoRef} className="ik-video" autoPlay muted playsInline />
        {!evidence.camera.live && (roomError
          ? <div className="ik-stage-wait" role="alert">The inspection could not start. {roomError}</div>
          : <div className="ik-stage-wait"><Loader2 className="ik-spin" size={22} aria-hidden="true" /> Starting your camera…</div>)}
        <div className="ik-step-card">
          {stepTransition && <p className="ik-step-transition" role="status" aria-live="polite" key={selected}><ChevronRight size={16} aria-hidden="true" />{stepTransition}</p>}
          <p className="ik-step-count"><strong>Current step {selected + 1} of {template.steps.length}</strong><span>{step.required ? 'Required' : 'Optional'}</span></p>
          <h2>{step.title}</h2>
          <p>{step.prompt}</p>
          <p className="ik-evidence-state" role="status">{selectedEvidence.photos.length ? `${selectedEvidence.photos.length} photo${selectedEvidence.photos.length === 1 ? '' : 's'} saved · ` : 'No photo saved · '}{selectedEvidence.status === STEP_STATUS.verified ? 'AI confirmed' : selectedEvidence.status === STEP_STATUS.skipped ? 'Marked unavailable / skipped' : 'Awaiting AI confirmation'}</p>
          {step.hint && <p className="ik-hint">{hintCopy(step.hint)}</p>}
          {retry?.kind === 'retry' && selectedEvidence.status !== STEP_STATUS.verified && selectedEvidence.status !== STEP_STATUS.skipped && <p className="ik-retry" role="status">Not confirmed: {retry.finding} You can take another photo, {step.required ? 'mark unavailable' : 'skip'}, or use Next step.</p>}
        </div>
        <p className="ik-caption" aria-live="polite">{caption}</p>
        <div className="ik-camera-tools">
          {cameraCount !== null && cameraCount > 1 && <button type="button" className="ik-icon-btn" onClick={evidence.flip} aria-label="Switch camera"><RefreshCcw size={18} aria-hidden="true" /></button>}
          <InspectionDevicePicker session={session} logEvent={evidence.logEvent} />
          {evidence.camera.torch && (
            <button type="button" className={`ik-icon-btn${evidence.camera.torchOn ? ' is-on' : ''}`} onClick={evidence.toggleTorch} aria-pressed={evidence.camera.torchOn} aria-label="Light">
              <Flashlight size={18} aria-hidden="true" />
            </button>
          )}
          {evidence.camera.zoom && (
            <label className="ik-zoom">
              <span className="ik-visually-hidden">Zoom</span>
              <input type="range" min={evidence.camera.zoom.min} max={evidence.camera.zoom.max} step={evidence.camera.zoom.step} value={evidence.camera.zoom.value} onChange={(e) => evidence.changeZoom(e.target.value)} />
            </label>
          )}
        </div>
      </div>

      {evidence.notice && <p className="ik-toast" role="status" onAnimationEnd={() => evidence.setNotice('')}>{evidence.notice}</p>}
      {session.toast && !evidence.notice && <p className="ik-toast" role="status">{session.toast}</p>}

      <div className="ik-actions">
        <div className="ik-capture-actions">
          <button type="button" className="ik-primary" onClick={() => captureNow(true)} disabled={!active || !guideReady || !evidence.camera.live || checking || Boolean(photoAction) || evidence.captureState.active} aria-busy={photoAction === 'check'}>
            {photoAction === 'check' || checking ? <Loader2 className="ik-spin" size={18} aria-hidden="true" /> : <ScanSearch size={18} aria-hidden="true" />} {checking ? 'AI checking…' : photoAction === 'check' ? 'Saving photo…' : 'Save photo & ask AI'}
          </button>
          <button type="button" className="ik-secondary" onClick={() => captureNow(false)} disabled={!active || !evidence.camera.live || checking || Boolean(photoAction) || evidence.captureState.active}>
            <Camera size={16} aria-hidden="true" /> {photoAction === 'only' ? 'Saving photo…' : 'Save photo only'}
          </button>
          <p className="ik-action-help">{!guideReady ? 'Guide connecting. You can still save evidence.' : 'Keep the camera steady. Only the guide’s confirmation completes a step.'}</p>
        </div>
        <button type="button" className="ik-secondary" onClick={() => setStepsOpen((open) => !open)} aria-expanded={stepsOpen} aria-controls="ik-steps">
          {done}/{template.steps.length} reviewed
        </button>
      </div>
      <nav className="ik-step-nav" aria-label="Step navigation">
        <button type="button" className="ik-secondary" disabled={!active || selected === 0} onClick={() => selectStep(selected - 1)}><ChevronLeft size={16} aria-hidden="true" />Back</button>
        {selectedEvidence.status !== STEP_STATUS.verified && selectedEvidence.status !== STEP_STATUS.skipped
          ? <button type="button" className="ik-skip" disabled={!active} onClick={skipStep}>{step.required ? 'Mark unavailable' : 'Skip optional step'}</button>
          : <span>{STEP_STATUS_LABEL[selectedEvidence.status]}</span>}
        <button type="button" className="ik-secondary" disabled={!active || selected === template.steps.length - 1} onClick={() => selectStep(selected + 1)}>Next step<ChevronRight size={16} aria-hidden="true" /></button>
      </nav>

      <aside id="ik-steps" className={`ik-steps${stepsOpen ? ' is-open' : ''}`} aria-label="Inspection steps">
        <ol>
          {evidence.steps.map((s, index) => (
            <li key={s.id} className={index === selected ? 'is-current' : ''}>
              <button type="button" className="ik-step-row" onClick={() => { selectStep(index); setStepsOpen(false); }}>
                <StepIcon status={s.status} />
                <span className="ik-step-text">
                  <strong>{s.title}</strong>
                  <small>{s.required ? 'Required · ' : 'Optional · '}{s.finding || STEP_STATUS_LABEL[s.status]}</small>
                </span>
                {s.photos.length > 0 && <span className="ik-step-photos">{s.photos.length} photo{s.photos.length > 1 ? 's' : ''}</span>}
              </button>
            </li>
          ))}
        </ol>
        {evidence.photos.length > 0 && (
          <div className="ik-thumbs">
            {evidence.photos.map((photo) => <img key={photo.id} src={photo.url} alt={`Evidence for ${photo.stepId}`} />)}
          </div>
        )}
      </aside>

      <footer className="ik-live-foot">
        <button type="button" className="ik-icon-btn" onClick={() => session.toggleMic()} aria-pressed={session.micOn} aria-label={session.micOn ? 'Mute microphone' : 'Unmute microphone'}>
          {session.micOn ? <Mic size={18} aria-hidden="true" /> : <MicOff size={18} aria-hidden="true" />}
        </button>
        <button type="button" className={`ik-finish${allDone ? ' is-ready' : ''}`} onClick={() => finish()} disabled={phase === 'finishing'}>
          {phase === 'finishing' ? <><Loader2 className="ik-spin" size={16} aria-hidden="true" /> Preparing your report…</> : phase === 'report-error' ? 'Retry report' : 'Finish inspection'}
        </button>
      </footer>
    </section>
  );
}

/* ── Done ────────────────────────────────────────────────────────── */

function DoneCard({ link, result }: { link: InspectionLink; result: FinishedInspection }) {
  const { report, pdfBlob, packageBlob, photos } = result;
  const base = fileBase(report);
  const zipFile = useMemo(() => new File([packageBlob], `${base}.zip`, { type: 'application/zip' }), [packageBlob, base]);
  const pdfFile = useMemo(() => new File([pdfBlob], `${base}.pdf`, { type: 'application/pdf' }), [pdfBlob, base]);
  const [shareNote, setShareNote] = useState('');

  const share = async () => {
    const candidates = [[zipFile, pdfFile], [pdfFile]];
    for (const files of candidates) {
      if (navigator.canShare?.({ files })) {
        try {
          await navigator.share({ files, title: `Inspection ${report.case.reference}`, text: `Inspection report for case ${report.case.reference}` });
          setShareNote(files.length > 1 ? 'Shared the evidence package and PDF.' : 'Shared the PDF. Download the evidence package to send the photos and recording too.');
        } catch (_) { /* the customer closed the share sheet */ }
        return;
      }
    }
    setShareNote('Sharing is not available here. Download the files and send them to your inspector.');
  };

  const verified = report.steps.filter((s) => s.status === STEP_STATUS.verified).length;
  const requirements = inspectionRequirements(report.steps);
  return (
    <section className="ik-card ik-done" aria-labelledby="ik-done-title">
      <p className="ik-eyebrow">Case {report.case.reference}</p>
      <h1 id="ik-done-title"><ShieldCheck size={22} aria-hidden="true" /> {requirements.specified && !requirements.complete ? 'Incomplete report prepared' : 'Inspection report prepared'}</h1>
      {requirements.specified && <p className={requirements.complete ? 'ik-fine' : 'ik-note'} role="status">{requirements.complete ? 'All required evidence is confirmed.' : `${requirements.missing.length} required item(s) remain unconfirmed: ${requirements.missing.map((step) => step.title).join(', ')}. The inspector can review the evidence collected.`}</p>}
      <p className="ik-lead">
        {verified} of {report.steps.length} steps confirmed, {report.photos.length} photo{report.photos.length === 1 ? '' : 's'}
        {report.recordings.length ? ' and a recording' : ''}. Send the package to {link.inspectorName || 'your inspector'} to finish your case.
      </p>
      {report.summary && <p className="ik-summary">{report.summary}</p>}
      {report.recordings.some((recording) => recording.error) && <p className="ik-note" role="status">Recording was interrupted. The package contains the saved portion; check its duration before using it.</p>}
      <div className="ik-done-actions">
        <button type="button" className="ik-primary" onClick={share}><Share2 size={18} aria-hidden="true" /> Send to inspector</button>
        <button type="button" className="ik-secondary" onClick={() => downloadBlob(packageBlob, `${base}.zip`)}><Download size={18} aria-hidden="true" /> Evidence package</button>
        <button type="button" className="ik-secondary" onClick={() => downloadBlob(pdfBlob, `${base}.pdf`)}><FileText size={18} aria-hidden="true" /> PDF</button>
        <button type="button" className="ik-secondary" onClick={() => downloadBlob(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }), `${base}.json`)}>JSON</button>
      </div>
      {shareNote && <p className="ik-note" role="status">{shareNote}</p>}
      <ol className="ik-done-steps">
        {report.steps.map((s) => (
          <li key={s.id}>
            <StepIcon status={s.status} />
            <span><strong>{s.title}</strong><small>{s.finding || STEP_STATUS_LABEL[s.status]}</small></span>
          </li>
        ))}
      </ol>
      {photos.length > 0 && <div className="ik-thumbs">{photos.map((photo) => <img key={photo.id} src={photo.url} alt={`Evidence for ${photo.stepId}`} />)}</div>}
      <p className="ik-fine">Audit code {String(report.audit.head).slice(0, 12)}. Your inspector can check that nothing changed after you finished.</p>
    </section>
  );
}

/* ── Page ────────────────────────────────────────────────────────── */

export default function InspectionCustomerPage({ location }: { location?: { search: string } }) {
  const link = useMemo(() => {
    try { return parseInspectionSearch(location?.search || (typeof window !== 'undefined' ? window.location.search : '')); } catch (_) { return null; }
  }, [location]);
  const [consent, setConsent] = useState<Consent | null>(null);
  const [result, setResult] = useState<FinishedInspection | null>(null);

  return (
    <main className="ik ik-customer">
      <Helmet>
        <title>Remote inspection | MediaSFU</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      {!link && (
        <section className="ik-card">
          <p className="ik-eyebrow">Remote inspection</p>
          <h1>This link is incomplete</h1>
          <p className="ik-lead">Ask the person who sent it for a new inspection link.</p>
        </section>
      )}
      {link && !consent && !result && <ConsentCard link={link} onStart={setConsent} />}
      {link && consent && !result && <LiveInspection link={link} consent={consent} onFinished={setResult} />}
      {link && result && <DoneCard link={link} result={result} />}
    </main>
  );
}
