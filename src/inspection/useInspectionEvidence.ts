import { useCallback, useEffect, useRef, useState } from 'react';
import {
  canRecordEvidence,
  captureEvidenceStill,
  checkClock,
  createAuditLog,
  readCameraCapabilities,
  readGeolocation,
  setTorch,
  setZoom,
  shouldFlipToRear,
  startEvidenceRecording,
} from '../evidence/index.ts';
import type { AuditLog, CameraCapabilities, EvidenceRecorder, GeoReading } from '../evidence/index.ts';
import {
  STEP_STATUS,
  auditSubject,
  buildEvidencePackage,
  buildInspectionReport,
  computeReportDigests,
  photoRecord,
  recordingRecord,
  renderInspectionPdf,
} from './inspectionReport.ts';
import { parseStepMarker, stepAt } from './inspectionTemplates.ts';
import type { StepMarker } from './inspectionTemplates.ts';
import { localSummary } from './inspectionSummary.ts';
import { isGuideReply, isNarration, replySince, snapshotReplies } from './agentReplies.ts';
import type { ReplySnapshot } from './agentReplies.ts';
import type {
  AgentMessage,
  Consent,
  EvidencePhoto,
  EvidenceSession,
  FinishedInspection,
  InspectionLink,
  InspectionMeta,
  InspectionReport,
  RecordingRecord,
  StepRecord,
  TranscriptLine,
} from './types.ts';

// Live-model answers stream with pauses; wait this long after the last change.
const CHECK_REPLY_SETTLE_MS = 3000;
// How long after "Check with guide" its "Step N complete:" still counts.
const CHECK_WINDOW_MS = 20000;

export function newSessionId(): string {
  const bytes = new Uint8Array(8);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const SPEAKER: Readonly<Record<string, string>> = Object.freeze({ You: 'Customer', Agent: 'Guide', System: 'System' });
const VISION_PREFIX = /^\u{1F441}️?\s*/u;

export function messageText(message: Pick<AgentMessage, 'message'> | null | undefined): string {
  return String(message?.message || '').replace(VISION_PREFIX, '').trim();
}

export interface OpenCheck {
  index: number;
  requestedAt: number;
  /** What the guide had said before the check. */
  seen?: ReadonlySet<string>;
}

/** Whether a "Step N complete:" line answers the open check for that step. */
export function answersCheck(
  open: OpenCheck | null,
  message: Pick<AgentMessage, 'message' | 'timestamp'> | null | undefined,
  marker: Pick<StepMarker, 'index'> | null,
): boolean {
  const at = Number(message?.timestamp);
  return Boolean(open && marker && open.index === marker.index && at >= open.requestedAt
    && at <= open.requestedAt + CHECK_WINDOW_MS && !(open.seen && open.seen.has(messageText(message))));
}

/**
 * Everything the customer page records while the agent session runs: camera
 * readiness (rear flip, torch, zoom), the audit trail, stills, the evidence
 * recording, step status from the agent's markers, and the final package.
 */
interface CameraState extends CameraCapabilities {
  live: boolean;
}

interface RecordingState {
  active: boolean;
  startedAt: string | null;
  status: 'off' | 'waiting' | 'active' | 'interrupted' | 'unavailable' | 'stopped';
}

interface StoppedRecording {
  recordings: RecordingRecord[];
  blobs: Blob[];
}

export interface InspectionEvidenceOptions {
  session: EvidenceSession;
  link: InspectionLink;
  consent: Consent;
  sessionId: string;
}

export function useInspectionEvidence({ session, link, consent, sessionId }: InspectionEvidenceOptions) {
  const { template, caseReference } = link;
  // The engine returns a new wrapper on each render. Capture must read the
  // current methods without changing identity and retriggering reply effects.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const meta = useRef<InspectionMeta>({
    template,
    caseReference,
    sessionId,
    inspectorName: link.inspectorName,
    customerName: link.customerName,
    startedAt: new Date().toISOString(),
    consent,
    device: typeof navigator !== 'undefined' ? { userAgent: navigator.userAgent, language: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } : null,
  });
  const [log] = useState<AuditLog>(() => createAuditLog({ subject: auditSubject(meta.current) }));

  const [steps, setSteps] = useState<StepRecord[]>(() => template.steps.map((s) => ({ id: s.id, title: s.title, required: s.required === true, photoRequired: s.still !== false, status: STEP_STATUS.pending, finding: '', photos: [] })));
  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  const [photos, setPhotos] = useState<EvidencePhoto[]>([]);
  const photoBlobs = useRef<Record<string, Blob>>({});
  const photosRef = useRef(photos);
  photosRef.current = photos;
  const [camera, setCamera] = useState<CameraState>({ live: false, torch: false, torchOn: false, zoom: null, facingMode: null });
  const [recording, setRecording] = useState<RecordingState>({ active: false, startedAt: null, status: consent.recording ? 'waiting' : 'off' });
  const [captureState, setCaptureState] = useState<{ active: boolean; lastCapturedAt: string | null }>({ active: false, lastCapturedAt: null });
  const recorder = useRef<EvidenceRecorder | null>(null);
  const recordingClosed = useRef(false);
  const flippedOnce = useRef(false);
  const trackId = useRef('');
  const [notice, setNotice] = useState('');
  const sealing = useRef(false);
  const closing = useRef(false);
  const pendingCaptures = useRef(new Set<Promise<EvidencePhoto>>());
  const pendingMetadata = useRef<Promise<void>[]>([]);
  const nextPhoto = useRef(0);

  const updateStep = useCallback((index: number, patch: (step: StepRecord) => Partial<StepRecord>) => {
    if (sealing.current) return;
    const previous = stepsRef.current[index];
    if (!previous) return;
    const changes = patch(previous);
    if ((Object.keys(changes) as (keyof StepRecord)[]).every((key) => Object.is(previous[key], changes[key]))) return;
    const next = stepsRef.current.map((step, i) => (i === index ? { ...step, ...changes } : step));
    stepsRef.current = next;
    setSteps(next);
  }, []);

  // Start of session: what was agreed, the clock, one location reading.
  // Once per session, also under StrictMode's double effect run in development.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    log.append('session.started', {
      caseReference,
      template: { id: template.id, version: template.version },
      sessionId,
      consent,
      device: meta.current.device,
    });
    pendingMetadata.current.push(checkClock().then((clock) => {
      meta.current.clock = clock;
      log.append('clock.checked', clock);
    }));
    if (consent.location) {
      pendingMetadata.current.push(readGeolocation().then((geo) => {
        meta.current.location = geo;
        log.append('location.read', geo);
      }));
    } else {
      const declined: GeoReading = { status: 'declined', at: new Date().toISOString() };
      meta.current.location = declined;
      log.append('location.read', declined);
    }
    // Once per visit: later changes of session, link or consent do not start it again.
  }, []);

  // Camera readiness: rear camera first, then torch/zoom capabilities, then the recording.
  useEffect(() => {
    let busy = false;
    let disposed = false;
    const timer = setInterval(async () => {
      if (busy || closing.current || disposed) return;
      busy = true;
      try {
        const track = session.getLocalVideoTrack();
        if (!track || track.readyState !== 'live') {
          setCamera((current) => (current.live ? { ...current, live: false } : current));
          return;
        }
        if (track.id !== trackId.current) {
          trackId.current = track.id;
          if (!flippedOnce.current) {
            flippedOnce.current = true;
            const rearDefault = await shouldFlipToRear(track);
            if (disposed || closing.current) return;
            if (rearDefault) {
              log.append('camera.flipped', { reason: 'rear-camera-default' });
              trackId.current = '';
              await session.swapCamera({ silent: true });
              return;
            }
          }
          const caps = readCameraCapabilities(track);
          setCamera({ live: true, ...caps });
          log.append('camera.ready', { facingMode: caps.facingMode, torch: caps.torch, zoom: Boolean(caps.zoom) });
          recorder.current?.refreshAudio();
        }
        if (!recorder.current && !recordingClosed.current && consent.recording && canRecordEvidence()) {
          try {
            recorder.current = startEvidenceRecording({
              getVideoElement: () => session.selfVideoRef.current,
              getAudioTrack: () => session.getLocalAudioTrack(),
              label: `Case ${caseReference}`,
              onError: (reason) => {
                setRecording((current) => ({ ...current, active: false, status: 'interrupted' }));
                setNotice('Recording was interrupted. Any saved portion will be included in the report.');
                if (!sealing.current) log.append('recording.interrupted', { reason });
              },
            });
            setRecording({ active: true, startedAt: recorder.current.startedAt, status: 'active' });
            log.append('recording.started', { startedAt: recorder.current.startedAt, mimeType: recorder.current.mimeType });
          } catch (error) {
            recordingClosed.current = true;
            setRecording({ active: false, startedAt: null, status: 'unavailable' });
            setNotice('Recording is not available in this browser. Photos and findings are still recorded.');
            log.append('recording.unavailable', { reason: error instanceof Error ? error.message : String(error) });
          }
        }
        recorder.current?.refreshAudio();
      } catch (_) {
        if (!disposed) setNotice('Camera or microphone changed. Check the preview before taking a photo.');
      } finally { busy = false; }
    }, 500);
    return () => {
      disposed = true;
      clearInterval(timer);
      recorder.current?.stop().catch(() => {});
    };
    // Once per visit: later changes of session, link or consent do not start it again.
  }, []);

  const capture = useCallback((stepIndex: number, reason = 'manual'): Promise<EvidencePhoto> => {
    if (closing.current) return Promise.reject(new Error('The inspection is finishing.'));
    const task = (async (): Promise<EvidencePhoto> => {
      const liveSession = sessionRef.current;
      const track = liveSession.getLocalVideoTrack();
      const step = template.steps[stepIndex];
      const still = await captureEvidenceStill({ track, videoElement: liveSession.selfVideoRef.current });
      const geo: GeoReading = consent.location
        ? await readGeolocation({ timeoutMs: 4000, maximumAgeMs: 60000 })
        : { status: 'declined', at: still.capturedAt };
      const id = `p${++nextPhoto.current}`;
      const { blob, ...facts } = still;
      const photo: EvidencePhoto = { id, stepId: step?.id || 'extra', ...facts, geo, url: URL.createObjectURL(blob) };
      photoBlobs.current[id] = blob;
      photosRef.current = [...photosRef.current, photo];
      setPhotos(photosRef.current);
      if (stepIndex >= 0) {
        updateStep(stepIndex, (s) => ({ photos: [...s.photos, id], status: s.status === STEP_STATUS.pending ? STEP_STATUS.captured : s.status }));
      }
      await log.append('photo.captured', {
        id, stepId: photo.stepId, reason, sha256: photo.sha256, capturedAt: photo.capturedAt,
        width: photo.width, height: photo.height, bytes: photo.bytes, method: photo.method, camera: photo.camera, geo,
      });
      return photo;
    })();
    pendingCaptures.current.add(task);
    setCaptureState((current) => ({ ...current, active: true }));
    const settled = (photo: EvidencePhoto | null) => {
      pendingCaptures.current.delete(task);
      setCaptureState((current) => ({ active: pendingCaptures.current.size > 0, lastCapturedAt: photo?.capturedAt || current.lastCapturedAt }));
    };
    task.then(settled, () => settled(null));
    return task;
  }, [consent.location, log, template.steps, updateStep]);

  // Only a reply to "Check with guide" confirms a step. The live guide follows
  // the whole conversation and can say "Step N complete:" on a turn of its
  // own, from an old frame or none. "Step N skipped" still counts any time.
  const checkWindow = useRef<OpenCheck | null>(null);

  // The agent's "Step N complete:" markers. Findings stream in, so side effects
  // wait until the sentence has stopped growing.
  const settledMarkers = useRef(new Set<string>());
  const markerTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  useEffect(() => {
    if (sealing.current) return;
    session.messages.forEach((message) => {
      if (!isGuideReply(message, { allowNarration: true })) return;
      const marker = parseStepMarker(messageText(message), template.steps.length);
      if (!marker) return;
      if (marker.kind === 'retry' || stepsRef.current[marker.index]?.status === STEP_STATUS.skipped) return;
      const key = `${marker.kind}:${marker.index}`;
      if (settledMarkers.current.has(key)) return;
      if (marker.kind === 'complete' && !answersCheck(checkWindow.current, message, marker)) return;
      if (marker.kind === 'complete') {
        updateStep(marker.index, () => ({ status: STEP_STATUS.verified, finding: marker.finding }));
      } else {
        updateStep(marker.index, (s) => ({ status: s.photos.length ? s.status : STEP_STATUS.skipped }));
      }
      clearTimeout(markerTimers.current[key]);
      markerTimers.current[key] = setTimeout(async () => {
        if (sealing.current) return;
        settledMarkers.current.add(key);
        const step = stepsRef.current[marker.index];
        if (!step) return;
        if (marker.kind === 'complete') {
          log.append('step.verified', { stepId: step.id, finding: step.finding, by: 'ai-guide' });
          if (stepAt(template, marker.index).still && step.photos.length === 0) {
            try { await capture(marker.index, 'auto-on-verify'); } catch (_) { /* the customer can still capture by hand */ }
          }
        } else {
          log.append('step.skipped', { stepId: step.id, by: 'ai-guide' });
        }
      }, 1500);
    });
  }, [capture, log, session.messages, template, updateStep]);

  useEffect(() => () => Object.values(markerTimers.current).forEach(clearTimeout), []);

  // After "Check with guide", the guide's next reply is that step's note even
  // when it doesn't use the marker phrase. Only the marker confirms a step.
  const pendingCheck = useRef<{ index: number; snapshot: ReplySnapshot } | null>(null);
  const checkTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const expectCheckReply = useCallback((index: number, messages: AgentMessage[]) => {
    if (closing.current) return;
    const snapshot = snapshotReplies(messages, { allowNarration: true, stepNumber: index + 1 });
    pendingCheck.current = { index, snapshot };
    checkWindow.current = { index, requestedAt: Date.now(), seen: snapshot.seen };
    log.append('step.check.requested', { stepId: stepAt(template, index).id });
  }, [log, template]);
  const cancelCheck = useCallback(() => {
    pendingCheck.current = null;
    checkWindow.current = null;
    clearTimeout(checkTimer.current);
  }, []);
  useEffect(() => {
    if (sealing.current) return;
    const check = pendingCheck.current;
    if (!check) return;
    const text = replySince(session.messages, check.snapshot);
    if (!text) return;
    clearTimeout(checkTimer.current);
    checkTimer.current = setTimeout(() => {
      if (sealing.current) return;
      if (pendingCheck.current !== check) return;
      pendingCheck.current = null;
      const marker = parseStepMarker(text, template.steps.length);
      const step = stepsRef.current[check.index];
      if (!step) return;
      // A step deliberately marked unavailable can be checked again. Only a
      // fresh reply to this explicit check may reopen it, not an old message.
      if (marker?.kind === 'complete' && marker.index === check.index && step.status === STEP_STATUS.skipped) {
        settledMarkers.current.add(`complete:${check.index}`);
        updateStep(check.index, () => ({ status: STEP_STATUS.verified, finding: marker.finding }));
        log.append('step.verified', { stepId: step.id, finding: marker.finding, by: 'ai-guide-recheck' });
        if (stepAt(template, check.index).still && step.photos.length === 0) {
          capture(check.index, 'auto-on-recheck').catch(() => {});
        }
      }
      if ((!marker || marker.kind === 'retry') && step.status !== STEP_STATUS.verified && step.status !== STEP_STATUS.skipped) {
        updateStep(check.index, () => ({ finding: marker?.finding || text }));
      }
      log.append('step.check.replied', { stepId: step.id, reply: text, marker: marker ? marker.kind : null });
    }, CHECK_REPLY_SETTLE_MS);
  }, [capture, log, session.messages, template, updateStep]);
  useEffect(() => () => clearTimeout(checkTimer.current), []);

  const toggleTorch = useCallback(async () => {
    if (closing.current) return;
    const track = session.getLocalVideoTrack();
    const next = !camera.torchOn;
    if (await setTorch(track, next)) {
      if (closing.current) return;
      setCamera((current) => ({ ...current, torchOn: next }));
      log.append('camera.torch', { on: next });
    } else {
      setNotice('This camera does not let the page turn on its light.');
    }
  }, [camera.torchOn, log, session]);

  const changeZoom = useCallback(async (value: number | string) => {
    if (closing.current) return;
    const track = session.getLocalVideoTrack();
    if (await setZoom(track, value)) setCamera((current) => ({ ...current, zoom: current.zoom ? { ...current.zoom, value: Number(value) } : null }));
  }, [session]);

  const flip = useCallback(async () => {
    if (closing.current) return;
    const result = await session.swapCamera();
    // One camera (or a failed switch): the engine shows a calm line; nothing changed, so nothing is logged.
    if (result && result.ok === false) return;
    log.append('camera.flipped', { reason: 'customer' });
  }, [log, session]);

  const skip = useCallback((index: number) => {
    if (closing.current) return;
    cancelCheck();
    updateStep(index, () => ({ status: STEP_STATUS.skipped }));
    log.append('step.skipped', { stepId: stepAt(template, index).id, by: 'customer' });
  }, [cancelCheck, log, template, updateStep]);

  const logEvent = useCallback((type: string, detail?: object): Promise<unknown> => (closing.current ? Promise.resolve() : log.append(type, detail)), [log]);

  /** Stop the evidence recording (once) and keep its hash for the report. */
  const stopped = useRef<Promise<StoppedRecording> | null>(null);
  const stopRecording = useCallback((): Promise<StoppedRecording> => {
    if (stopped.current) return stopped.current;
    recordingClosed.current = true;
    stopped.current = (async () => {
      const recordings: RecordingRecord[] = [];
      const blobs: Blob[] = [];
      if (recorder.current) {
        const result = await recorder.current.stop();
        recorder.current = null;
        setRecording((current) => ({ ...current, active: false, status: current.status === 'interrupted' ? 'interrupted' : 'stopped' }));
        const { blob, ...facts } = result;
        recordings.push(recordingRecord(facts, 0));
        blobs.push(blob);
        log.append('recording.stopped', { sha256: facts.sha256, bytes: facts.bytes, startedAt: facts.startedAt, endedAt: facts.endedAt, mimeType: facts.mimeType, ...(facts.error ? { error: facts.error } : {}) });
      }
      return { recordings, blobs };
    })();
    return stopped.current;
  }, [log]);

  /** Seal the trail and build the report, PDF and package. */
  const sealedReport = useRef<InspectionReport | null>(null);
  const finish = useCallback(async ({ summary, transcript }: { summary?: string; transcript: TranscriptLine[] }): Promise<FinishedInspection> => {
    // Finish already-started captures before locking the report body. No new
    // capture can enter while these promises settle.
    closing.current = true;
    recordingClosed.current = true;
    Object.values(markerTimers.current).forEach(clearTimeout);
    clearTimeout(checkTimer.current);
    const captures = [...pendingCaptures.current];
    // updateStep must still accept these in-flight photo results.
    await Promise.allSettled(captures);
    sealing.current = true;
    await Promise.allSettled(pendingMetadata.current);
    const { recordings, blobs } = await stopRecording();
    let report = sealedReport.current;
    if (!report) {
      meta.current.completedAt = new Date().toISOString();
      const finalSteps = stepsRef.current.map((s) => ({ ...s }));
      const summaryText = String(summary || '').trim() || localSummary(template, finalSteps, photosRef.current.length);
      meta.current.summarySource = summary ? 'ai-guide' : 'kit';
      log.append('summary.recorded', { source: meta.current.summarySource });
      const body = {
        steps: finalSteps,
        photos: photosRef.current.map((photo, index) => photoRecord(photo, index)),
        recordings,
        transcript,
        summary: summaryText,
      };
      await log.append('report.sealed', { digests: await computeReportDigests(body), completedAt: meta.current.completedAt });
      const entries = await log.settle();
      report = buildInspectionReport({ meta: meta.current, body, audit: entries });
      sealedReport.current = report;
    }
    const pdfBlob = await renderInspectionPdf(report, { photoBlobs: photoBlobs.current });
    const packageBlob = await buildEvidencePackage({ report, photoBlobs: photoBlobs.current, recordingBlobs: blobs, pdfBlob });
    return { report, pdfBlob, packageBlob, recordingBlobs: blobs, photos: photosRef.current };
  }, [log, stopRecording, template]);

  return {
    steps,
    photos,
    camera,
    recording,
    captureState,
    notice,
    setNotice,
    capture,
    toggleTorch,
    changeZoom,
    flip,
    skip,
    logEvent,
    expectCheckReply,
    cancelCheck,
    isCheckPending: () => pendingCheck.current !== null,
    stopRecording,
    finish,
  };
}

export function transcriptFromMessages(messages: readonly AgentMessage[] | null | undefined): TranscriptLine[] {
  return (messages || [])
    .map((message) => ({
      at: new Date(message.timestamp || Date.now()).toISOString(),
      // The engine can label the live model's step answers as the customer's.
      speaker: isNarration(message) ? 'Vision'
        : message.sender === 'You' && isGuideReply(message) ? 'Guide'
          : (SPEAKER[message.sender] || String(message.sender || 'System')),
      text: messageText(message),
    }))
    // The spoken greeting can arrive twice (shown locally, then transcribed).
    .filter((line, index, lines) => line.text && !(lines[index - 1]?.speaker === line.speaker && lines[index - 1]?.text === line.text));
}
