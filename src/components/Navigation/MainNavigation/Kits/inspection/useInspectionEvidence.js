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
} from '../shared/evidence';
import {
  STEP_STATUS,
  auditSubject,
  buildEvidencePackage,
  buildInspectionReport,
  computeReportDigests,
  photoRecord,
  recordingRecord,
  renderInspectionPdf,
} from './inspectionReport';
import { parseStepMarker } from './inspectionTemplates';
import { localSummary } from './inspectionSummary';
import { isGuideReply, isNarration, replySince, snapshotReplies } from './agentReplies';

// Live-model answers stream with pauses; wait this long after the last change.
const CHECK_REPLY_SETTLE_MS = 3000;

export function newSessionId() {
  const bytes = new Uint8Array(8);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const SPEAKER = Object.freeze({ You: 'Customer', Agent: 'Guide', System: 'System' });
const VISION_PREFIX = /^\u{1F441}️?\s*/u;

export function messageText(message) {
  return String(message?.message || '').replace(VISION_PREFIX, '').trim();
}

/**
 * Everything the customer page records while the agent session runs: camera
 * readiness (rear flip, torch, zoom), the audit trail, stills, the evidence
 * recording, step status from the agent's markers, and the final package.
 */
export function useInspectionEvidence({ session, link, consent, sessionId }) {
  const { template, caseReference } = link;
  const meta = useRef({
    template,
    caseReference,
    sessionId,
    inspectorName: link.inspectorName,
    customerName: link.customerName,
    startedAt: new Date().toISOString(),
    consent,
    device: typeof navigator !== 'undefined' ? { userAgent: navigator.userAgent, language: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } : null,
  });
  const audit = useRef(null);
  if (!audit.current) audit.current = createAuditLog({ subject: auditSubject(meta.current) });

  const [steps, setSteps] = useState(() => template.steps.map((s) => ({ id: s.id, title: s.title, required: s.required === true, photoRequired: s.still !== false, status: STEP_STATUS.pending, finding: '', photos: [] })));
  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  const [photos, setPhotos] = useState([]);
  const photoBlobs = useRef({});
  const photosRef = useRef(photos);
  photosRef.current = photos;
  const [camera, setCamera] = useState({ live: false, torch: false, torchOn: false, zoom: null, facingMode: null });
  const [recording, setRecording] = useState({ active: false, startedAt: null, status: consent.recording ? 'waiting' : 'off' });
  const [captureState, setCaptureState] = useState({ active: false, lastCapturedAt: null });
  const recorder = useRef(null);
  const recordingClosed = useRef(false);
  const location = useRef(null);
  const flippedOnce = useRef(false);
  const trackId = useRef('');
  const [notice, setNotice] = useState('');
  const sealing = useRef(false);
  const closing = useRef(false);
  const pendingCaptures = useRef(new Set());
  const pendingMetadata = useRef([]);
  const nextPhoto = useRef(0);

  const updateStep = useCallback((index, patch) => {
    if (sealing.current) return;
    const next = stepsRef.current.map((step, i) => (i === index ? { ...step, ...patch(step) } : step));
    stepsRef.current = next;
    setSteps(next);
  }, []);

  // Start of session: what was agreed, the clock, one location reading.
  // Once per session, also under StrictMode's double effect run in development.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const log = audit.current;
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
        location.current = geo;
        meta.current.location = geo;
        log.append('location.read', geo);
      }));
    } else {
      location.current = { status: 'declined', at: new Date().toISOString() };
      meta.current.location = location.current;
      log.append('location.read', location.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
              audit.current.append('camera.flipped', { reason: 'rear-camera-default' });
              trackId.current = '';
              await session.swapCamera();
              return;
            }
          }
          const caps = readCameraCapabilities(track);
          setCamera({ live: true, ...caps });
          audit.current.append('camera.ready', { facingMode: caps.facingMode, torch: caps.torch, zoom: Boolean(caps.zoom) });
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
                if (!sealing.current) audit.current.append('recording.interrupted', { reason });
              },
            });
            setRecording({ active: true, startedAt: recorder.current.startedAt, status: 'active' });
            audit.current.append('recording.started', { startedAt: recorder.current.startedAt, mimeType: recorder.current.mimeType });
          } catch (error) {
            recordingClosed.current = true;
            setRecording({ active: false, startedAt: null, status: 'unavailable' });
            setNotice('Recording is not available in this browser. Photos and findings are still recorded.');
            audit.current.append('recording.unavailable', { reason: String(error?.message || error) });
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const capture = useCallback((stepIndex, reason = 'manual') => {
    if (closing.current) return Promise.reject(new Error('The inspection is finishing.'));
    const task = (async () => {
      const track = session.getLocalVideoTrack();
      const step = template.steps[stepIndex];
      const still = await captureEvidenceStill({ track, videoElement: session.selfVideoRef.current });
      const geo = consent.location
        ? await readGeolocation({ timeoutMs: 4000, maximumAgeMs: 60000 })
        : { status: 'declined', at: still.capturedAt };
      const id = `p${++nextPhoto.current}`;
      const { blob, ...facts } = still;
      const photo = { id, stepId: step?.id || 'extra', ...facts, geo, url: URL.createObjectURL(blob) };
      photoBlobs.current[id] = blob;
      photosRef.current = [...photosRef.current, photo];
      setPhotos(photosRef.current);
      if (stepIndex >= 0) {
        updateStep(stepIndex, (s) => ({ photos: [...s.photos, id], status: s.status === STEP_STATUS.pending ? STEP_STATUS.captured : s.status }));
      }
      await audit.current.append('photo.captured', {
        id, stepId: photo.stepId, reason, sha256: photo.sha256, capturedAt: photo.capturedAt,
        width: photo.width, height: photo.height, bytes: photo.bytes, method: photo.method, camera: photo.camera, geo,
      });
      return photo;
    })();
    pendingCaptures.current.add(task);
    setCaptureState((current) => ({ ...current, active: true }));
    const settled = (photo) => {
      pendingCaptures.current.delete(task);
      setCaptureState((current) => ({ active: pendingCaptures.current.size > 0, lastCapturedAt: photo?.capturedAt || current.lastCapturedAt }));
    };
    task.then(settled, () => settled(null));
    return task;
  }, [consent.location, session, template.steps, updateStep]);

  // The agent's "Step N complete:" markers. Findings stream in, so side effects
  // wait until the sentence has stopped growing.
  const settledMarkers = useRef(new Set());
  const markerTimers = useRef({});
  useEffect(() => {
    if (sealing.current) return;
    session.messages.forEach((message) => {
      if (!isGuideReply(message, { allowNarration: true })) return;
      const marker = parseStepMarker(messageText(message), template.steps.length);
      if (!marker) return;
      if (marker.kind === 'retry' || stepsRef.current[marker.index]?.status === STEP_STATUS.skipped) return;
      const key = `${marker.kind}:${marker.index}`;
      if (settledMarkers.current.has(key)) return;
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
        const definition = template.steps[marker.index];
        if (marker.kind === 'complete') {
          audit.current.append('step.verified', { stepId: step.id, finding: step.finding, by: 'ai-guide' });
          if (definition.still && step.photos.length === 0) {
            try { await capture(marker.index, 'auto-on-verify'); } catch (_) { /* the customer can still capture by hand */ }
          }
        } else {
          audit.current.append('step.skipped', { stepId: step.id, by: 'ai-guide' });
        }
      }, 1500);
    });
  }, [capture, session.messages, template.steps, updateStep]);

  useEffect(() => () => Object.values(markerTimers.current).forEach(clearTimeout), []);

  // After "Check with guide", the guide's next reply is that step's note even
  // when it doesn't use the marker phrase. Only the marker confirms a step.
  const pendingCheck = useRef(null);
  const checkTimer = useRef(null);
  const expectCheckReply = useCallback((index, messages) => {
    if (closing.current) return;
    pendingCheck.current = { index, snapshot: snapshotReplies(messages, { allowNarration: true, stepNumber: index + 1 }) };
    audit.current.append('step.check.requested', { stepId: template.steps[index].id });
  }, [template.steps]);
  const cancelCheck = useCallback(() => {
    pendingCheck.current = null;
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
      // A step deliberately marked unavailable can be checked again. Only a
      // fresh reply to this explicit check may reopen it, not an old message.
      if (marker?.kind === 'complete' && marker.index === check.index && step.status === STEP_STATUS.skipped) {
        settledMarkers.current.add(`complete:${check.index}`);
        updateStep(check.index, () => ({ status: STEP_STATUS.verified, finding: marker.finding }));
        audit.current.append('step.verified', { stepId: step.id, finding: marker.finding, by: 'ai-guide-recheck' });
        if (template.steps[check.index].still && step.photos.length === 0) {
          capture(check.index, 'auto-on-recheck').catch(() => {});
        }
      }
      if ((!marker || marker.kind === 'retry') && step.status !== STEP_STATUS.verified && step.status !== STEP_STATUS.skipped) {
        updateStep(check.index, () => ({ finding: marker?.finding || text }));
      }
      audit.current.append('step.check.replied', { stepId: step.id, reply: text, marker: marker ? marker.kind : null });
    }, CHECK_REPLY_SETTLE_MS);
  }, [capture, session.messages, template.steps, updateStep]);
  useEffect(() => () => clearTimeout(checkTimer.current), []);

  const toggleTorch = useCallback(async () => {
    if (closing.current) return;
    const track = session.getLocalVideoTrack();
    const next = !camera.torchOn;
    if (await setTorch(track, next)) {
      if (closing.current) return;
      setCamera((current) => ({ ...current, torchOn: next }));
      audit.current.append('camera.torch', { on: next });
    } else {
      setNotice('This camera does not let the page turn on its light.');
    }
  }, [camera.torchOn, session]);

  const changeZoom = useCallback(async (value) => {
    if (closing.current) return;
    const track = session.getLocalVideoTrack();
    if (await setZoom(track, value)) setCamera((current) => ({ ...current, zoom: current.zoom ? { ...current.zoom, value: Number(value) } : null }));
  }, [session]);

  const flip = useCallback(async () => {
    if (closing.current) return;
    audit.current.append('camera.flipped', { reason: 'customer' });
    await session.swapCamera();
  }, [session]);

  const skip = useCallback((index) => {
    if (closing.current) return;
    cancelCheck();
    updateStep(index, () => ({ status: STEP_STATUS.skipped }));
    audit.current.append('step.skipped', { stepId: template.steps[index].id, by: 'customer' });
  }, [cancelCheck, template.steps, updateStep]);

  const logEvent = useCallback((type, detail) => (closing.current ? Promise.resolve() : audit.current.append(type, detail)), []);

  /** Stop the evidence recording (once) and keep its hash for the report. */
  const stopped = useRef(null);
  const stopRecording = useCallback(async () => {
    if (stopped.current) return stopped.current;
    recordingClosed.current = true;
    stopped.current = (async () => {
      const recordings = [];
      const blobs = [];
      if (recorder.current) {
        const result = await recorder.current.stop();
        recorder.current = null;
        setRecording((current) => ({ ...current, active: false, status: current.status === 'interrupted' ? 'interrupted' : 'stopped' }));
        const { blob, ...facts } = result;
        recordings.push(recordingRecord(facts, 0));
        blobs.push(blob);
        audit.current.append('recording.stopped', { sha256: facts.sha256, bytes: facts.bytes, startedAt: facts.startedAt, endedAt: facts.endedAt, mimeType: facts.mimeType, ...(facts.error ? { error: facts.error } : {}) });
      }
      return { recordings, blobs };
    })();
    return stopped.current;
  }, []);

  /** Seal the trail and build the report, PDF and package. */
  const sealedReport = useRef(null);
  const finish = useCallback(async ({ summary, transcript }) => {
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
      audit.current.append('summary.recorded', { source: meta.current.summarySource });
      const body = {
        steps: finalSteps,
        photos: photosRef.current.map((photo, index) => photoRecord(photo, index)),
        recordings,
        transcript,
        summary: summaryText,
      };
      await audit.current.append('report.sealed', { digests: await computeReportDigests(body), completedAt: meta.current.completedAt });
      const entries = await audit.current.settle();
      report = buildInspectionReport({ meta: meta.current, body, audit: entries });
      sealedReport.current = report;
    }
    const pdfBlob = await renderInspectionPdf(report, { photoBlobs: photoBlobs.current });
    const packageBlob = await buildEvidencePackage({ report, photoBlobs: photoBlobs.current, recordingBlobs: blobs, pdfBlob });
    return { report, pdfBlob, packageBlob, recordingBlobs: blobs, photos: photosRef.current };
  }, [stopRecording, template]);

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

export function transcriptFromMessages(messages) {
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
    .filter((line, index, lines) => line.text && !(index > 0 && lines[index - 1].speaker === line.speaker && lines[index - 1].text === line.text));
}
