/**
 * @jest-environment node
 */
/* global globalThis */
import { webcrypto } from 'crypto';
import { TextEncoder } from 'util';
import { createAuditLog, sha256Hex } from '../shared/evidence';
import {
  INSPECTION_TEMPLATES,
  buildInspectionPrompt,
  getInspectionTemplate,
  parseStepMarker,
} from './inspectionTemplates';
import { buildInspectionLink, parseInspectionSearch, sanitizeCaseReference } from './inspectionLink';
import {
  auditSubject,
  buildInspectionReport,
  computeReportDigests,
  photoRecord,
  recordingRecord,
  verifyInspectionReport,
} from './inspectionReport';

beforeAll(() => {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  if (!globalThis.TextEncoder) globalThis.TextEncoder = TextEncoder;
});

describe('templates', () => {
  test('every template has unique step ids and a check for each step', () => {
    INSPECTION_TEMPLATES.forEach((template) => {
      const ids = template.steps.map((s) => s.id);
      expect(new Set(ids).size).toBe(ids.length);
      template.steps.forEach((s) => {
        expect(s.prompt.length).toBeGreaterThan(10);
        expect(s.check.length).toBeGreaterThan(10);
      });
    });
  });

  test('the prompt numbers the steps and fixes the completion phrase', () => {
    const prompt = buildInspectionPrompt(getInspectionTemplate('warranty-check'), { caseReference: 'TCK-88', customerName: 'Ama' });
    expect(prompt).toContain('case TCK-88');
    expect(prompt).toContain('2. Serial or rating plate');
    expect(prompt).toContain('"Step N complete:"');
    expect(prompt).toMatch(/Never estimate repair costs/);
  });

  test('step markers are read from what the agent says', () => {
    expect(parseStepMarker('Great. Step 2 complete: plate reads GR 1234-24.', 7)).toEqual({ kind: 'complete', index: 1, finding: 'plate reads GR 1234-24.' });
    expect(parseStepMarker('step 3 done - a 10 cm dent on the rear door', 7)).toMatchObject({ kind: 'complete', index: 2 });
    expect(parseStepMarker('OK, step 5 skipped.', 7)).toEqual({ kind: 'skipped', index: 4, finding: '' });
    expect(parseStepMarker('Step 9 complete: x', 7)).toBeNull();
    expect(parseStepMarker('Let us start with step 1.', 7)).toBeNull();
  });
});

describe('customer link', () => {
  test('round-trips template, case and names', () => {
    const link = buildInspectionLink({ origin: 'https://mediasfu.com', template: 'motor-claim', caseReference: 'CLM 2026/0042', inspectorName: 'Ana <b>', customerName: 'Kofi' });
    expect(link).toBe('https://mediasfu.com/inspect?template=motor-claim&case=CLM-2026%2F0042&by=Ana+b&for=Kofi');
    const parsed = parseInspectionSearch(new URL(link).search);
    expect(parsed.template.id).toBe('motor-claim');
    expect(parsed).toMatchObject({ caseReference: 'CLM-2026/0042', inspectorName: 'Ana b', customerName: 'Kofi' });
  });

  test('rejects unknown, sensitive or duplicate keys and bad cases', () => {
    const bad = [
      '?template=motor-claim&case=A1&token=x',
      '?template=motor-claim&case=A1&roomName=x',
      '?template=motor-claim&case=A1&case=A2',
      '?template=nope&case=A1',
      '?template=motor-claim',
      '?template=motor-claim&case=%3Cscript%3E',
      '',
    ];
    bad.forEach((search) => expect(() => parseInspectionSearch(search)).toThrow());
    expect(sanitizeCaseReference('  ab cd ')).toBe('ab-cd');
    expect(sanitizeCaseReference('---')).toBe('');
  });
});

async function sampleReport() {
  const template = getInspectionTemplate('warranty-check');
  const meta = {
    template,
    caseReference: 'TCK-88',
    sessionId: 'sess1',
    inspectorName: 'Ana',
    customerName: 'Kofi',
    startedAt: '2026-10-13T10:00:00.000Z',
    completedAt: '2026-10-13T10:06:00.000Z',
  };
  const log = createAuditLog({ subject: auditSubject(meta) });
  const photoBytes = new Uint8Array([1, 2, 3, 4]);
  const recordingBytes = new Uint8Array([9, 9, 9]);
  const photo = {
    id: 'p1', stepId: 'serial', capturedAt: '2026-10-13T10:02:00.000Z', geo: { status: 'denied', at: 'x' },
    width: 4000, height: 3000, mimeType: 'image/jpeg', bytes: 4, sha256: await sha256Hex(photoBytes), method: 'takePhoto',
  };
  const recording = { startedAt: meta.startedAt, endedAt: meta.completedAt, mimeType: 'video/webm', bytes: 3, sha256: await sha256Hex(recordingBytes) };
  log.append('session.started', { template: template.id });
  log.append('photo.captured', { id: photo.id, stepId: photo.stepId, sha256: photo.sha256 });
  log.append('recording.stopped', { sha256: recording.sha256, bytes: 3 });
  const body = {
    steps: template.steps.map((s) => ({ id: s.id, title: s.title, status: s.id === 'serial' ? 'verified' : 'pending', finding: s.id === 'serial' ? 'Model WM-200, serial 77A1' : '', photos: s.id === 'serial' ? ['p1'] : [] })),
    photos: [photoRecord(photo, 0)],
    recordings: [recordingRecord(recording, 0)],
    transcript: [{ at: meta.startedAt, speaker: 'Guide', text: 'Hello' }],
    summary: 'Serial plate read; fault not shown.',
  };
  log.append('report.sealed', { digests: await computeReportDigests(body) });
  const audit = await log.settle();
  const report = buildInspectionReport({ meta, body, audit });
  const files = { [report.photos[0].file]: photoBytes, [report.recordings[0].file]: recordingBytes };
  return { report, files };
}

describe('report verification', () => {
  test('a sealed report with its files verifies', async () => {
    const { report, files } = await sampleReport();
    expect(report.photos[0].file).toBe('photos/01-serial.jpg');
    const result = await verifyInspectionReport(report, { files });
    expect(result.checks.filter((c) => c.ok === false)).toEqual([]);
    expect(result.ok).toBe(true);
  });

  test('report.json alone verifies the trail and leaves file checks open', async () => {
    const { report } = await sampleReport();
    const result = await verifyInspectionReport(JSON.parse(JSON.stringify(report)));
    expect(result.ok).toBe(true);
    expect(result.checks.find((c) => c.id === 'photo-bytes').ok).toBeNull();
  });

  test('an edited finding, swapped photo or edited trail is caught', async () => {
    const { report, files } = await sampleReport();

    const edited = JSON.parse(JSON.stringify(report));
    edited.steps[1].finding = 'Model WM-200, serial 00000';
    const editedResult = await verifyInspectionReport(edited, { files });
    expect(editedResult.ok).toBe(false);
    expect(editedResult.checks.find((c) => c.id === 'seal')).toMatchObject({ ok: false, detail: 'Changed after sealing: steps' });

    const swapped = await verifyInspectionReport(report, { files: { ...files, [report.photos[0].file]: new Uint8Array([7]) } });
    expect(swapped.checks.find((c) => c.id === 'photo-bytes').ok).toBe(false);

    const trail = JSON.parse(JSON.stringify(report));
    trail.audit.entries[1].detail.sha256 = 'f'.repeat(64);
    expect((await verifyInspectionReport(trail, { files })).checks.find((c) => c.id === 'chain').ok).toBe(false);
  });
});

describe('summaries', () => {
  // eslint-disable-next-line global-require
  const { localSummary } = require('./inspectionSummary');
  const template = getInspectionTemplate('warranty-check');
  const steps = [
    { id: 'product', title: 'Product overview', status: 'verified', finding: 'Front-loading washer, brand Kelo.' },
    { id: 'serial', title: 'Serial or rating plate', status: 'verified', finding: 'Model WM-200, serial 77A1' },
    { id: 'fault', title: 'The fault', status: 'skipped', finding: '' },
    { id: 'condition', title: 'General condition', status: 'pending', finding: '' },
    { id: 'proof', title: 'Proof of purchase', status: 'captured', finding: '' },
  ];

  test('local summary lists confirmations, readings, skips and gaps', () => {
    expect(localSummary(template, steps, 3)).toBe('Warranty and returns check: 2 of 5 steps confirmed by the guide, 3 photos taken. Product overview: Front-loading washer, brand Kelo. Serial or rating plate: Model WM-200, serial 77A1 Skipped: The fault. Not confirmed: General condition, Proof of purchase.');
  });

  test('check requests stay under the media server limit and name the reply format', () => {
    // eslint-disable-next-line global-require
    const { buildCheckRequest, CHECK_REQUEST_MAX } = require('./inspectionTemplates');
    INSPECTION_TEMPLATES.forEach((tpl) => tpl.steps.forEach((s, i) => {
      const request = buildCheckRequest(tpl, i);
      expect(request.length).toBeLessThanOrEqual(CHECK_REQUEST_MAX);
      expect(request.startsWith(`Check step ${i + 1}, ${s.title}: `)).toBe(true);
      expect(request.endsWith(`Reply "Step ${i + 1} complete:" or "Step ${i + 1} retry:".`)).toBe(true);
    }));
    const long = { steps: [{ title: 'VIN plate', check: 'x'.repeat(400) }] };
    expect(buildCheckRequest(long, 0).length).toBeLessThanOrEqual(CHECK_REQUEST_MAX);
  });

  test('a retry is not read as completion', () => {
    expect(parseStepMarker('Step 2 retry: move closer to the label.', 5)).toMatchObject({ kind: 'retry', index: 1 });
  });
});

describe('agent replies', () => {
  // eslint-disable-next-line global-require
  const { snapshotReplies, replySince } = require('./agentReplies');
  const msg = (sender, message) => ({ sender, message, timestamp: 1 });

  test('a newer guide message is the reply', () => {
    const before = [msg('Agent', 'Hi'), msg('You', 'check step 2')];
    const snap = snapshotReplies(before);
    expect(replySince(before, snap)).toBe('');
    expect(replySince([...before, msg('Agent', 'Step 2 retry: move closer.')], snap)).toBe('Step 2 retry: move closer.');
  });

  test('a mislabelled live-model answer counts only with a marker, never our own request', () => {
    const snap = snapshotReplies([msg('Agent', 'Hi')]);
    expect(replySince([msg('Agent', 'Hi'), msg('You', 'Look at the camera now for step 1 ... answer "Step 1 complete:"')], snap)).toBe('');
    expect(replySince([msg('Agent', 'Hi'), msg('You', 'here it is')], snap)).toBe('');
    expect(replySince([msg('Agent', 'Hi'), msg('You', 'Step 1 retry: adjust the lighting.')], snap)).toBe('Step 1 retry: adjust the lighting.');
    const summarySnap = snapshotReplies([msg('Agent', 'Hi')], { allowCustomer: true });
    expect(replySince([msg('Agent', 'Hi'), msg('You', 'The washer serial was read; the fault was not shown.')], summarySnap)).toBe('The washer serial was read; the fault was not shown.');
  });

  test('text appended to the last guide message is the reply', () => {
    const snap = snapshotReplies([msg('Agent', 'Show the plate.')]);
    expect(replySince([msg('Agent', 'Show the plate. Step 1 complete: plate reads AB-12.')], snap)).toBe('Step 1 complete: plate reads AB-12.');
    expect(replySince([msg('Agent', 'Show the plate.'), msg('Agent', '👁️ A green screen with a timer.')], snap)).toBe('');
  });
});

test('our own check request is never read as a reply or a marker', () => {
  // eslint-disable-next-line global-require
  const { isOwnRequest } = require('./agentReplies');
  // eslint-disable-next-line global-require
  const { buildCheckRequest } = require('./inspectionTemplates');
  const request = buildCheckRequest(getInspectionTemplate('motor-claim'), 5);
  expect(isOwnRequest(request)).toBe(true);
});

describe('evidence package round trip (report, PDF, zip)', () => {
  // eslint-disable-next-line global-require
  const { buildEvidencePackage, readEvidencePackage, renderInspectionPdf } = require('./inspectionReport');

  beforeAll(() => {
    // eslint-disable-next-line global-require
    if (typeof globalThis.Blob === 'undefined') globalThis.Blob = require('buffer').Blob;
  });

  async function packageFor(report, files, mutate) {
    const photoBlobs = { [report.photos[0].id]: files[report.photos[0].file] };
    const recordingBlobs = [files[report.recordings[0].file]];
    // JSZip in Node reads bytes, not Node's Blob.
    const pdfBlob = new Uint8Array(await (await renderInspectionPdf(report, { photoBlobs })).arrayBuffer());
    const bytes = await buildEvidencePackage({ report: mutate ? mutate(report) : report, photoBlobs, recordingBlobs, pdfBlob, type: 'uint8array' });
    if (process.env.IK_PACKAGE_OUT && !mutate) {
      // eslint-disable-next-line global-require
      require('fs').writeFileSync(process.env.IK_PACKAGE_OUT, Buffer.from(bytes));
    }
    return { name: 'inspection.zip', arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
  }

  test('a package opens, holds every file and verifies', async () => {
    const { report, files } = await sampleReport();
    const opened = await readEvidencePackage(await packageFor(report, files));
    expect(Object.keys(opened.files).sort()).toEqual(['photos/01-serial.jpg', 'recording-1.webm', 'report.pdf']);
    expect(opened.files['report.pdf'].size).toBeGreaterThan(1000);
    const result = await verifyInspectionReport(opened.report, opened);
    expect(result.checks.filter((c) => c.ok !== true)).toEqual([]);
    expect(result.complete).toBe(true);
  });

  test('an altered PDF fails the package manifest check', async () => {
    const { default: JSZip } = await import('jszip');
    const { report, files } = await sampleReport();
    const zip = await JSZip.loadAsync(await (await packageFor(report, files)).arrayBuffer());
    zip.file('report.pdf', 'changed PDF');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const opened = await readEvidencePackage({ name: 'changed.zip', arrayBuffer: async () => bytes.buffer });
    const result = await verifyInspectionReport(opened.report, opened);
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.id === 'manifest').ok).toBe(false);
  });

  test('removing an attachment fails a returned ZIP rather than becoming a report-only check', async () => {
    const { default: JSZip } = await import('jszip');
    const { report, files } = await sampleReport();
    const zip = await JSZip.loadAsync(await (await packageFor(report, files)).arrayBuffer());
    zip.remove(report.photos[0].file);
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const opened = await readEvidencePackage({ name: 'incomplete.zip', arrayBuffer: async () => bytes.buffer });
    expect((await verifyInspectionReport(opened.report, opened)).ok).toBe(false);
  });

  test('a package whose findings were edited after sealing fails', async () => {
    const { report, files } = await sampleReport();
    const tampered = (r) => ({ ...r, steps: r.steps.map((s) => (s.id === 'serial' ? { ...s, finding: 'Model WM-200, serial 00000' } : s)) });
    const opened = await readEvidencePackage(await packageFor(report, files, tampered));
    const result = await verifyInspectionReport(opened.report, { files: opened.files });
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.id === 'seal').ok).toBe(false);
  });
});

describe('check replies on today\'s staging', () => {
  // eslint-disable-next-line global-require
  const { snapshotReplies, replySince } = require('./agentReplies');
  const msg = (sender, message) => ({ sender, message, timestamp: 1 });
  const greeting = "Hi Kofi, I'm your inspection guide. First: Show the whole product from the front.";

  test('the greeting transcribed again is not the reply', () => {
    const before = [msg('Agent', greeting)];
    const snap = snapshotReplies(before, { allowNarration: true });
    expect(replySince([...before, msg('You', 'Check step 1, Product overview: …'), msg('Agent', greeting)], snap)).toBe('');
    expect(replySince([...before, msg('Agent', greeting), msg('Agent', 'Step 1 retry: move closer.')], snap)).toBe('Step 1 retry: move closer.');
  });

  test('a vision answer after a check is the reply', () => {
    const snap = snapshotReplies([msg('Agent', greeting)], { allowNarration: true });
    expect(replySince([msg('Agent', greeting), msg('Agent', '\u{1F441}️ A washer with a model label.')], snap)).toBe('A washer with a model label.');
  });
});

test('the answer naming the step beats a frame description that follows it', () => {
  // eslint-disable-next-line global-require
  const { snapshotReplies, replySince } = require('./agentReplies');
  const msg = (sender, message) => ({ sender, message, timestamp: 1 });
  const before = [msg('Agent', 'Hi')];
  const snap = snapshotReplies(before, { allowNarration: true });
  const after = [...before, msg('Agent', 'Step 2 retry: The model and serial number are unclear.'), msg('Agent', '\u{1F441}️ A green screen with a timer.')];
  expect(replySince(after, snap)).toBe('Step 2 retry: The model and serial number are unclear.');
});

describe('returned evidence completeness', () => {
  test('a report-only import is explicitly partial, not fully verified evidence', async () => {
    const { report } = await sampleReport();
    const result = await verifyInspectionReport(report);
    expect(result.ok).toBe(true);
    expect(result.complete).toBe(false);
  });

  test('a package missing a photo fails even when its recording is intact', async () => {
    const { report, files } = await sampleReport();
    delete files[report.photos[0].file];
    const result = await verifyInspectionReport(report, { files, requireFiles: true });
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.id === 'photo-bytes').ok).toBe(false);
  });

  test('a package missing its recording cannot pass as intact', async () => {
    const { report, files } = await sampleReport();
    delete files[report.recordings[0].file];
    expect((await verifyInspectionReport(report, { files, requireFiles: true })).ok).toBe(false);
  });

  test('changing the case reference cannot reuse another case audit trail', async () => {
    const { report, files } = await sampleReport();
    report.case.reference = 'OTHER-CASE';
    expect((await verifyInspectionReport(report, { files })).ok).toBe(false);
  });
});
