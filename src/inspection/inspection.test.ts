/**
 * @jest-environment node
 */
import { webcrypto } from 'node:crypto';
import JSZip from 'jszip';
import { fake } from '../testing.ts';
import { createAuditLog, sha256Hex } from '../evidence/index.ts';
import { isOwnRequest, replySince, snapshotReplies } from './agentReplies.ts';
import { localSummary } from './inspectionSummary.ts';
import type { InspectionReport, InspectionTemplate, PhotoFacts, ReportBody, StepRecord } from './types.ts';
import {
  CHECK_REQUEST_MAX,
  INSPECTION_TEMPLATES,
  buildCheckRequest,
  buildInspectionPrompt,
  getInspectionTemplate,
  parseStepMarker,
} from './inspectionTemplates.ts';
import { buildInspectionLink, parseInspectionSearch, sanitizeCaseReference } from './inspectionLink.ts';
import {
  auditSubject,
  buildEvidencePackage,
  buildInspectionReport,
  computeReportDigests,
  photoRecord,
  readEvidencePackage,
  recordingRecord,
  renderInspectionPdf,
  verifyInspectionReport,
} from './inspectionReport.ts';

beforeAll(() => {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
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
    const prompt = buildInspectionPrompt(getInspectionTemplate('warranty-check')!, { caseReference: 'TCK-88', customerName: 'Ama' });
    expect(prompt).toContain('case TCK-88');
    expect(prompt).toContain('2. Serial or rating plate');
    expect(prompt).toContain('"Step N complete:"');
    expect(prompt).toMatch(/Never estimate repair costs/);
    // The guide assesses the camera only when the page asks it to check a step.
    expect(prompt).toContain('wait for a check request');
    expect(prompt).toContain('Never confirm a step on your own turn');
    expect(prompt).not.toMatch(/then look/);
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

interface Sample {
  report: InspectionReport;
  files: Record<string, Uint8Array>;
  photoFile: string;
  recordingFile: string;
}

const checkOf = (result: Awaited<ReturnType<typeof verifyInspectionReport>>, id: string) => result.checks.find((c) => c.id === id);
const copyOf = (report: InspectionReport): InspectionReport => JSON.parse(JSON.stringify(report)) as InspectionReport;

async function sampleReport(): Promise<Sample> {
  const template = getInspectionTemplate('warranty-check')!;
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
  const photo: PhotoFacts = {
    id: 'p1', stepId: 'serial', capturedAt: '2026-10-13T10:02:00.000Z', geo: { status: 'denied', at: 'x' },
    width: 4000, height: 3000, mimeType: 'image/jpeg', bytes: 4, sha256: await sha256Hex(photoBytes), method: 'takePhoto',
  };
  const recording = { startedAt: meta.startedAt, endedAt: meta.completedAt, mimeType: 'video/webm', bytes: 3, sha256: await sha256Hex(recordingBytes) };
  log.append('session.started', { template: template.id });
  log.append('photo.captured', { id: photo.id, stepId: photo.stepId, sha256: photo.sha256 });
  log.append('recording.stopped', { sha256: recording.sha256, bytes: 3 });
  const body: ReportBody = {
    steps: template.steps.map((s): StepRecord => ({ id: s.id, title: s.title, status: s.id === 'serial' ? 'verified' : 'pending', finding: s.id === 'serial' ? 'Model WM-200, serial 77A1' : '', photos: s.id === 'serial' ? ['p1'] : [] })),
    photos: [photoRecord(photo, 0)],
    recordings: [recordingRecord(recording, 0)],
    transcript: [{ at: meta.startedAt, speaker: 'Guide', text: 'Hello' }],
    summary: 'Serial plate read; fault not shown.',
  };
  log.append('report.sealed', { digests: await computeReportDigests(body) });
  const audit = await log.settle();
  const report = buildInspectionReport({ meta, body, audit });
  const photoFile = report.photos[0]!.file;
  const recordingFile = report.recordings[0]!.file;
  return { report, files: { [photoFile]: photoBytes, [recordingFile]: recordingBytes }, photoFile, recordingFile };
}

describe('report verification', () => {
  test('a sealed report with its files verifies', async () => {
    const { report, files, photoFile } = await sampleReport();
    expect(photoFile).toBe('photos/01-serial.jpg');
    const result = await verifyInspectionReport(report, { files });
    expect(result.checks.filter((c) => c.ok === false)).toEqual([]);
    expect(result.ok).toBe(true);
  });

  test('report.json alone verifies the trail and leaves file checks open', async () => {
    const { report } = await sampleReport();
    const result = await verifyInspectionReport(copyOf(report));
    expect(result.ok).toBe(true);
    expect(checkOf(result, 'photo-bytes')?.ok).toBeNull();
  });

  test('an edited finding, swapped photo or edited trail is caught', async () => {
    const { report, files, photoFile } = await sampleReport();

    const edited = copyOf(report);
    edited.steps[1]!.finding = 'Model WM-200, serial 00000';
    const editedResult = await verifyInspectionReport(edited, { files });
    expect(editedResult.ok).toBe(false);
    expect(checkOf(editedResult, 'seal')).toMatchObject({ ok: false, detail: 'Changed after sealing: steps' });

    const swapped = await verifyInspectionReport(report, { files: { ...files, [photoFile]: new Uint8Array([7]) } });
    expect(checkOf(swapped, 'photo-bytes')?.ok).toBe(false);

    const trail = copyOf(report);
    trail.audit.entries[1]!.detail = { id: 'p1', stepId: 'serial', sha256: 'f'.repeat(64) };
    expect(checkOf(await verifyInspectionReport(trail, { files }), 'chain')?.ok).toBe(false);
  });
});

describe('summaries', () => {
  const template = getInspectionTemplate('warranty-check')!;
  const steps: StepRecord[] = [
    { id: 'product', title: 'Product overview', status: 'verified', finding: 'Front-loading washer, brand Kelo.', photos: [] },
    { id: 'serial', title: 'Serial or rating plate', status: 'verified', finding: 'Model WM-200, serial 77A1', photos: [] },
    { id: 'fault', title: 'The fault', status: 'skipped', finding: '', photos: [] },
    { id: 'condition', title: 'General condition', status: 'pending', finding: '', photos: [] },
    { id: 'proof', title: 'Proof of purchase', status: 'captured', finding: '', photos: [] },
  ];

  test('local summary lists confirmations, readings, skips and gaps', () => {
    expect(localSummary(template, steps, 3)).toBe('Warranty and returns check: 2 of 5 steps confirmed by the guide, 3 photos taken. Product overview: Front-loading washer, brand Kelo. Serial or rating plate: Model WM-200, serial 77A1 Skipped: The fault. Not confirmed: General condition, Proof of purchase.');
  });

  test('check requests stay under the media server limit and name the reply format', () => {
    INSPECTION_TEMPLATES.forEach((tpl) => tpl.steps.forEach((s, i) => {
      const request = buildCheckRequest(tpl, i);
      expect(request.length).toBeLessThanOrEqual(CHECK_REQUEST_MAX);
      expect(request.startsWith(`Check step ${i + 1}, ${s.title}: `)).toBe(true);
      expect(request.endsWith(`Reply "Step ${i + 1} complete:" or "Step ${i + 1} retry:".`)).toBe(true);
    }));
    const long = fake<InspectionTemplate>({ steps: [{ title: 'VIN plate', check: 'x'.repeat(400) }] });
    expect(buildCheckRequest(long, 0).length).toBeLessThanOrEqual(CHECK_REQUEST_MAX);
  });

  test('a retry is not read as completion', () => {
    expect(parseStepMarker('Step 2 retry: move closer to the label.', 5)).toMatchObject({ kind: 'retry', index: 1 });
  });
});

describe('agent replies', () => {
  const msg = (sender: string, message: string) => ({ sender, message, timestamp: 1 });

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
  const request = buildCheckRequest(getInspectionTemplate('motor-claim')!, 5);
  expect(isOwnRequest(request)).toBe(true);
});

describe('evidence package round trip (report, PDF, zip)', () => {

  const asFile = (bytes: Uint8Array, name = 'inspection.zip') => fake<File>({ name, arrayBuffer: async () => new Uint8Array(bytes).buffer });

  async function packageBytes({ report, files, photoFile, recordingFile }: Sample, mutate?: (report: InspectionReport) => InspectionReport) {
    const photoBlobs = { p1: files[photoFile]! };
    const recordingBlobs = [files[recordingFile]!];
    // JSZip in Node reads bytes, not Node's Blob.
    const pdfBlob = new Uint8Array(await (await renderInspectionPdf(report, { photoBlobs })).arrayBuffer());
    return buildEvidencePackage({ report: mutate ? mutate(report) : report, photoBlobs, recordingBlobs, pdfBlob, type: 'uint8array' });
  }

  test('a package opens, holds every file and verifies', async () => {
    const opened = await readEvidencePackage(asFile(await packageBytes(await sampleReport())));
    expect(Object.keys(opened.files).sort()).toEqual(['photos/01-serial.jpg', 'recording-1.webm', 'report.pdf']);
    expect(opened.files['report.pdf']?.size).toBeGreaterThan(1000);
    const result = await verifyInspectionReport(opened.report, opened);
    expect(result.checks.filter((c) => c.ok !== true)).toEqual([]);
    expect(result.complete).toBe(true);
  });

  test('an altered PDF fails the package manifest check', async () => {
    const zip = await JSZip.loadAsync(await packageBytes(await sampleReport()));
    zip.file('report.pdf', 'changed PDF');
    const opened = await readEvidencePackage(asFile(await zip.generateAsync({ type: 'uint8array' }), 'changed.zip'));
    const result = await verifyInspectionReport(opened.report, opened);
    expect(result.ok).toBe(false);
    expect(checkOf(result, 'manifest')?.ok).toBe(false);
  });

  test('removing an attachment fails a returned ZIP rather than becoming a report-only check', async () => {
    const sample = await sampleReport();
    const zip = await JSZip.loadAsync(await packageBytes(sample));
    zip.remove(sample.photoFile);
    const opened = await readEvidencePackage(asFile(await zip.generateAsync({ type: 'uint8array' }), 'incomplete.zip'));
    expect((await verifyInspectionReport(opened.report, opened)).ok).toBe(false);
  });

  test('a package whose findings were edited after sealing fails', async () => {
    const tampered = (r: InspectionReport): InspectionReport => ({ ...r, steps: r.steps.map((s) => (s.id === 'serial' ? { ...s, finding: 'Model WM-200, serial 00000' } : s)) });
    const opened = await readEvidencePackage(asFile(await packageBytes(await sampleReport(), tampered)));
    const result = await verifyInspectionReport(opened.report, { files: opened.files });
    expect(result.ok).toBe(false);
    expect(checkOf(result, 'seal')?.ok).toBe(false);
  });
});

describe('replies to a check', () => {
  const msg = (sender: string, message: string) => ({ sender, message, timestamp: 1 });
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
  const msg = (sender: string, message: string) => ({ sender, message, timestamp: 1 });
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
    const { report, files, photoFile } = await sampleReport();
    delete files[photoFile];
    const result = await verifyInspectionReport(report, { files, requireFiles: true });
    expect(result.ok).toBe(false);
    expect(checkOf(result, 'photo-bytes')?.ok).toBe(false);
  });

  test('a package missing its recording cannot pass as intact', async () => {
    const { report, files, recordingFile } = await sampleReport();
    delete files[recordingFile];
    expect((await verifyInspectionReport(report, { files, requireFiles: true })).ok).toBe(false);
  });

  test('changing the case reference cannot reuse another case audit trail', async () => {
    const { report, files } = await sampleReport();
    report.case.reference = 'OTHER-CASE';
    expect((await verifyInspectionReport(report, { files })).ok).toBe(false);
  });
});
