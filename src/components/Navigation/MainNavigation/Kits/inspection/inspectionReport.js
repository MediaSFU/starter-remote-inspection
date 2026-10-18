import { canonicalJson, sha256Hex, verifyAuditLog, describeGeo } from '../shared/evidence';
import { inspectionRequirements } from './inspectionRequirements';

/**
 * The inspection report: JSON for claim and ticket systems, a PDF for people,
 * and an evidence package (.zip) holding both plus the original photos and the
 * recording, each listed with its SHA-256 in MANIFEST.sha256.
 *
 * Integrity: every capture is an entry in the hash-chained audit log, and the
 * last entry ("report.sealed") holds digests of the steps, photos, recording,
 * transcript and summary. verifyInspectionReport recomputes all of it.
 */

export const REPORT_SCHEMA = 'mediasfu.inspection.report/v1';

export const STEP_STATUS = Object.freeze({
  pending: 'pending',
  captured: 'captured',
  verified: 'verified',
  skipped: 'skipped',
});

export const STEP_STATUS_LABEL = Object.freeze({
  pending: 'Not done',
  captured: 'Photo taken',
  verified: 'Confirmed by AI guide',
  skipped: 'Skipped',
});

export function auditSubject({ caseReference, sessionId }) {
  return `inspection:${caseReference}:${sessionId}`;
}

export function photoFileName(photo, index) {
  const ext = /png/i.test(photo.mimeType) ? 'png' : 'jpg';
  return `photos/${String(index + 1).padStart(2, '0')}-${photo.stepId || 'extra'}.${ext}`;
}

export function recordingFileName(recording, index) {
  const ext = /mp4/i.test(recording.mimeType) ? 'mp4' : 'webm';
  return `recording-${index + 1}.${ext}`;
}

/** Photo metadata without the image bytes, as it appears in report.json. */
export function photoRecord(photo, index) {
  return {
    id: photo.id,
    stepId: photo.stepId,
    file: photoFileName(photo, index),
    capturedAt: photo.capturedAt,
    geo: photo.geo || null,
    width: photo.width,
    height: photo.height,
    mimeType: photo.mimeType,
    bytes: photo.bytes,
    sha256: photo.sha256,
    method: photo.method,
    camera: photo.camera || null,
  };
}

export function recordingRecord(recording, index) {
  return {
    id: recording.id || `rec-${index + 1}`,
    file: recordingFileName(recording, index),
    startedAt: recording.startedAt,
    endedAt: recording.endedAt,
    mimeType: recording.mimeType,
    bytes: recording.bytes,
    sha256: recording.sha256,
    ...(recording.error ? { error: recording.error } : {}),
  };
}

/** Digests the seal records; recomputed by the verifier from the report body. */
export async function computeReportDigests({ steps, photos, recordings, transcript, summary }) {
  return {
    steps: await sha256Hex(canonicalJson(steps || [])),
    photos: await sha256Hex(canonicalJson((photos || []).map((p) => ({ id: p.id, sha256: p.sha256, stepId: p.stepId, capturedAt: p.capturedAt })))),
    recordings: await sha256Hex(canonicalJson((recordings || []).map((r) => ({ sha256: r.sha256, startedAt: r.startedAt, endedAt: r.endedAt })))),
    transcript: await sha256Hex(canonicalJson(transcript || [])),
    summary: await sha256Hex(String(summary || '')),
  };
}

/**
 * Assemble report.json. `body` holds steps, photos (records), recordings
 * (records), transcript and summary; `audit` is the settled entry list whose
 * last entry must be the report.sealed entry for these digests.
 */
export function buildInspectionReport({ meta, body, audit }) {
  const entries = audit || [];
  return {
    schema: REPORT_SCHEMA,
    case: {
      reference: meta.caseReference,
      sessionId: meta.sessionId,
      template: { id: meta.template.id, version: meta.template.version, title: meta.template.title },
      inspector: meta.inspectorName || null,
      customer: meta.customerName || null,
    },
    startedAt: meta.startedAt,
    completedAt: meta.completedAt,
    device: meta.device || null,
    clock: meta.clock || null,
    consent: meta.consent || null,
    location: meta.location || null,
    summary: body.summary || '',
    summarySource: meta.summarySource || null,
    steps: body.steps,
    photos: body.photos,
    recordings: body.recordings,
    transcript: body.transcript,
    audit: { subject: auditSubject(meta), head: entries.length ? entries[entries.length - 1].hash : null, entries },
  };
}

function check(id, label, ok, detail = '') {
  return { id, label, ok, detail };
}

/**
 * Verify a report. `files` maps package file names to Blobs/bytes when the
 * whole package was opened; with report.json alone the photo and recording
 * byte checks are reported as not provided.
 */
export async function verifyInspectionReport(report, { files = {}, requireFiles = false, manifest = null } = {}) {
  const checks = [];
  if (!report || report.schema !== REPORT_SCHEMA) {
    return { ok: false, complete: false, checks: [check('schema', 'Report format', false, 'This is not a MediaSFU inspection report.')] };
  }
  checks.push(check('schema', 'Report format', true, REPORT_SCHEMA));

  const entries = report.audit?.entries || [];
  const chain = await verifyAuditLog(entries, { subject: report.audit?.subject });
  checks.push(check('chain', 'Audit trail unbroken', chain.ok, chain.ok ? `${chain.checked} entries, head ${String(chain.head).slice(0, 16)}…` : chain.reason));
  const identityMatches = report.audit?.subject === auditSubject({ caseReference: report.case?.reference, sessionId: report.case?.sessionId })
    && report.audit?.head === chain.head;
  checks.push(check('identity', 'Case and audit identity match', identityMatches, identityMatches ? 'Case, session and audit head match' : 'Case, session or audit head differs from the trail'));
  if (requireFiles) checks.push(check('manifest', 'Package manifest matches', manifest?.ok === true, manifest?.detail || 'Package manifest was not verified'));

  const seal = entries[entries.length - 1];
  if (!seal || seal.type !== 'report.sealed') {
    checks.push(check('seal', 'Report sealed', false, 'The audit trail does not end with a seal.'));
  } else {
    const digests = await computeReportDigests(report);
    const mismatched = Object.keys(digests).filter((key) => seal.detail?.digests?.[key] !== digests[key]);
    checks.push(check('seal', 'Findings unchanged since sealing', mismatched.length === 0, mismatched.length ? `Changed after sealing: ${mismatched.join(', ')}` : 'Steps, photos, recording, transcript and summary match the seal'));
  }

  const captured = new Set(entries.filter((e) => e.type === 'photo.captured').map((e) => e.detail?.sha256));
  const unlogged = (report.photos || []).filter((p) => !captured.has(p.sha256));
  checks.push(check('photos-logged', 'Every photo in the audit trail', unlogged.length === 0, unlogged.length ? `${unlogged.length} photo(s) missing from the trail` : `${(report.photos || []).length} photo(s) logged at capture`));

  const photoResults = [];
  for (const photo of report.photos || []) {
    const file = files[photo.file];
    if (!file) { photoResults.push(null); continue; }
    // eslint-disable-next-line no-await-in-loop
    photoResults.push((await sha256Hex(file)) === photo.sha256);
  }
  const provided = photoResults.filter((r) => r !== null);
  if (provided.length || requireFiles) {
    const bad = provided.filter((r) => !r).length;
    const missing = photoResults.length - provided.length;
    checks.push(check('photo-bytes', 'Photo files match their hashes', bad === 0 && (missing === 0 || !requireFiles) ? (missing ? null : true) : false,
      `${provided.length - bad} of ${photoResults.length} photo files match; ${missing} missing, ${bad} changed`));
  } else if ((report.photos || []).length) {
    checks.push(check('photo-bytes', 'Photo files match their hashes', null, 'Open the evidence package (.zip) to check the photo files'));
  }

  const recordings = report.recordings || [];
  for (const recording of recordings) {
    const file = files[recording.file];
    const stopped = entries.find((e) => e.type === 'recording.stopped' && e.detail?.sha256 === recording.sha256);
    const logged = Boolean(stopped) && stopped.detail?.error === recording.error;
    if (!file) {
      checks.push(check(`rec-${recording.id}`, 'Recording matches its hash', !logged || requireFiles ? false : null, logged ? 'Recording file not provided' : 'Recording hash not in the audit trail'));
    } else {
      // eslint-disable-next-line no-await-in-loop
      const same = (await sha256Hex(file)) === recording.sha256;
      checks.push(check(`rec-${recording.id}`, 'Recording matches its hash', same && logged, same ? (logged ? 'File matches the hash logged when recording stopped' : 'File matches, but the hash is not in the audit trail') : 'The recording file differs from what was recorded'));
    }
  }

  const ok = checks.every((c) => c.ok !== false);
  return { ok, complete: ok && requireFiles && checks.every((c) => c.ok === true), checks };
}

/* ── Package (.zip) ─────────────────────────────────────────────── */

export async function buildEvidencePackage({ report, photoBlobs, recordingBlobs, pdfBlob, type = 'blob' }) {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const manifest = [];
  const add = async (name, data) => {
    zip.file(name, data);
    manifest.push(`${await sha256Hex(data)}  ${name}`);
  };
  const json = JSON.stringify(report, null, 2);
  await add('report.json', json);
  for (let i = 0; i < report.photos.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    if (photoBlobs[report.photos[i].id]) await add(report.photos[i].file, photoBlobs[report.photos[i].id]);
  }
  for (let i = 0; i < report.recordings.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    if (recordingBlobs[i]) await add(report.recordings[i].file, recordingBlobs[i]);
  }
  if (pdfBlob) await add('report.pdf', pdfBlob);
  zip.file('MANIFEST.sha256', `${manifest.join('\n')}\n`);
  zip.file('README.txt', [
    `MediaSFU remote inspection evidence package`,
    `Case: ${report.case.reference}  Session: ${report.case.sessionId}`,
    `Audit head: ${report.audit.head}`,
    '',
    'MANIFEST.sha256 lists the SHA-256 of every file (check with: sha256sum -c MANIFEST.sha256).',
    'report.json holds the findings, photo and recording hashes, and the hash-chained audit trail.',
    'Open the package in the MediaSFU inspector console to verify it.',
  ].join('\n'));
  return zip.generateAsync({ type, compression: 'STORE' });
}

export async function readEvidencePackage(file) {
  const name = String(file?.name || '').toLowerCase();
  if (name.endsWith('.json') || file?.type === 'application/json') {
    return { report: JSON.parse(await file.text()), files: {}, requireFiles: false };
  }
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : file);
  const reportFile = zip.file('report.json');
  if (!reportFile) throw new Error('This package has no report.json.');
  const report = JSON.parse(await reportFile.async('string'));
  const files = {};
  const wanted = [...(report.photos || []).map((p) => p.file), ...(report.recordings || []).map((r) => r.file), 'report.pdf'];
  for (const entryName of wanted) {
    const entry = zip.file(entryName);
    // eslint-disable-next-line no-await-in-loop
    if (entry) files[entryName] = new Blob([await entry.async('uint8array')], { type: guessType(entryName) });
  }
  const manifestEntry = zip.file('MANIFEST.sha256');
  let manifest = { ok: false, detail: 'Package manifest is missing' };
  if (manifestEntry) {
    const lines = (await manifestEntry.async('string')).trim().split(/\r?\n/);
    const listed = new Set();
    let valid = true;
    for (const line of lines) {
      const match = /^([a-f0-9]{64}) {2}(.+)$/.exec(line);
      if (!match || listed.has(match[2])) { valid = false; break; }
      const [, expected, path] = match;
      listed.add(path);
      const entry = zip.file(path);
      // eslint-disable-next-line no-await-in-loop
      if (!entry || await sha256Hex(await entry.async('uint8array')) !== expected) { valid = false; break; }
    }
    const required = ['report.json', ...(report.photos || []).map((p) => p.file), ...(report.recordings || []).map((r) => r.file)];
    if (zip.file('report.pdf')) required.push('report.pdf');
    valid = valid && required.every((path) => listed.has(path));
    manifest = { ok: valid, detail: valid ? `${listed.size} files match the manifest` : 'Package files are missing, changed or absent from the manifest' };
  }
  return { report, files, requireFiles: true, manifest };
}

function guessType(name) {
  if (/\.png$/i.test(name)) return 'image/png';
  if (/\.jpe?g$/i.test(name)) return 'image/jpeg';
  if (/\.mp4$/i.test(name)) return 'video/mp4';
  if (/\.webm$/i.test(name)) return 'video/webm';
  if (/\.pdf$/i.test(name)) return 'application/pdf';
  return 'application/octet-stream';
}

/* ── PDF ────────────────────────────────────────────────────────── */

async function downscaleForPdf(blob, maxSide = 1400) {
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.82), width: canvas.width, height: canvas.height };
  } catch (_) {
    return null;
  }
}

function formatTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : `${date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })}`;
}

export async function renderInspectionPdf(report, { photoBlobs = {} } = {}) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const page = { width: 210, height: 297, margin: 16 };
  const contentWidth = page.width - page.margin * 2;
  let y = page.margin;

  const ink = [11, 18, 32];
  const soft = [71, 85, 105];
  const teal = [13, 148, 136];

  const ensure = (needed) => {
    if (y + needed > page.height - 18) {
      doc.addPage();
      y = page.margin;
    }
  };
  const text = (value, { size = 10, color = ink, bold = false, gap = 1.6, width = contentWidth, x = page.margin } = {}) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    doc.setTextColor(...color);
    const lines = doc.splitTextToSize(String(value ?? ''), width);
    const lineHeight = size * 0.42;
    lines.forEach((line) => {
      ensure(lineHeight);
      doc.text(line, x, y + lineHeight * 0.8);
      y += lineHeight;
    });
    y += gap;
  };
  const rule = () => {
    ensure(4);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.2);
    doc.line(page.margin, y, page.width - page.margin, y);
    y += 4;
  };

  doc.setFillColor(...teal);
  doc.rect(page.margin, y, 18, 1.2, 'F');
  y += 5;
  text('Remote inspection report', { size: 20, bold: true, gap: 1 });
  text(`${report.case.template.title}  ·  Case ${report.case.reference}`, { size: 11, color: soft, gap: 5 });
  const requirements = inspectionRequirements(report.steps);
  if (requirements.specified) text(requirements.complete ? 'All required evidence confirmed.' : `Incomplete inspection: required evidence still unconfirmed for ${requirements.missing.map((step) => step.title).join(', ')}.`, { size: 10, bold: true, gap: 4 });

  const location = report.location || report.photos?.find((p) => p.geo?.status === 'ok')?.geo || null;
  const facts = [
    ['Started', formatTime(report.startedAt)],
    ['Completed', formatTime(report.completedAt)],
    ['Inspector', report.case.inspector || '—'],
    ['Customer', report.case.customer || '—'],
    ['Location', describeGeo(location)],
    ['Device clock', report.clock?.status === 'ok' ? `${Math.round(report.clock.deviceOffsetMs / 1000)} s from server time` : 'Not checked'],
    ['Consent', report.consent ? `Recording ${report.consent.recording ? 'yes' : 'no'}, location ${report.consent.location ? 'yes' : 'no'}, AI guide ${report.consent.ai ? 'yes' : 'no'}` : '—'],
  ];
  facts.forEach(([label, value]) => {
    ensure(5);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...soft);
    doc.text(label.toUpperCase(), page.margin, y + 3.4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(...ink);
    doc.text(doc.splitTextToSize(String(value), contentWidth - 36)[0], page.margin + 36, y + 3.4);
    y += 5.4;
  });
  y += 2;

  if (report.summary) {
    rule();
    text('Summary', { size: 13, bold: true });
    text(report.summary, { size: 10, gap: 3 });
  }

  rule();
  text('Findings', { size: 13, bold: true, gap: 2 });
  const photosByStep = new Map();
  (report.photos || []).forEach((photo) => {
    const list = photosByStep.get(photo.stepId) || [];
    list.push(photo);
    photosByStep.set(photo.stepId, list);
  });

  for (let index = 0; index < report.steps.length; index += 1) {
    const step = report.steps[index];
    ensure(16);
    text(`${index + 1}. ${step.title}`, { size: 11, bold: true, gap: 0.6 });
    text(`${typeof step.required === 'boolean' ? `${step.required ? 'Required' : 'Optional'} · ` : ''}${STEP_STATUS_LABEL[step.status] || step.status}`, { size: 9, color: step.status === 'verified' ? teal : soft, gap: 1 });
    if (step.finding) text(step.finding, { size: 10, gap: 1.6 });
    const photos = photosByStep.get(step.id) || [];
    for (const photo of photos) {
      const blob = photoBlobs[photo.id];
      // eslint-disable-next-line no-await-in-loop
      const image = blob ? await downscaleForPdf(blob) : null;
      if (image) {
        const width = Math.min(contentWidth * 0.62, 110);
        const height = (image.height / image.width) * width;
        ensure(height + 12);
        doc.addImage(image.dataUrl, 'JPEG', page.margin, y, width, height);
        y += height + 1.5;
      }
      text(`Taken ${formatTime(photo.capturedAt)}  ·  ${describeGeo(photo.geo)}  ·  ${photo.width}×${photo.height}`, { size: 8, color: soft, gap: 0.4 });
      text(`SHA-256 ${photo.sha256}`, { size: 7, color: soft, gap: 2.4 });
    }
    y += 1.5;
  }

  if ((report.recordings || []).length) {
    rule();
    text('Recording', { size: 13, bold: true });
    report.recordings.forEach((recording) => {
      if (recording.error) text('Recording interrupted: this file contains only the saved portion.', { size: 9, color: soft });
      text(`${recording.file}: ${formatTime(recording.startedAt)} to ${formatTime(recording.endedAt)}, ${(recording.bytes / 1048576).toFixed(1)} MB`, { size: 9, gap: 0.4 });
      text(`SHA-256 ${recording.sha256}`, { size: 7, color: soft, gap: 2 });
    });
  }

  if ((report.transcript || []).length) {
    rule();
    text('Transcript', { size: 13, bold: true });
    report.transcript.forEach((line) => {
      text(`${line.speaker}: ${line.text}`, { size: 8.5, color: line.speaker === 'Guide' ? ink : soft, gap: 0.8 });
    });
  }

  rule();
  text('Integrity', { size: 13, bold: true });
  text(`Every photo, step and recording was written to a hash-chained audit trail as it happened (${report.audit.entries.length} entries). The trail ends with a seal over the findings. Open the evidence package in the MediaSFU inspector console to verify it.`, { size: 9, color: soft });
  text(`Audit head ${report.audit.head}`, { size: 8, color: ink });

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i += 1) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...soft);
    doc.text(`Case ${report.case.reference}  ·  audit ${String(report.audit.head).slice(0, 16)}…  ·  page ${i} of ${pages}`, page.margin, page.height - 9);
  }
  return doc.output('blob');
}
