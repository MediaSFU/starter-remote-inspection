/**
 * @jest-environment node
 */
import fs from 'node:fs';
import path from 'node:path';
import { File } from 'node:buffer';
import JSZip from 'jszip';
import { readEvidencePackage, verifyInspectionReport } from './inspectionReport.ts';

// Written by the first published version of this starter. Packages like it are in people's case files, so every later
// version must open and verify them.
const saved = fs.readFileSync(path.join(__dirname, '../../tests/fixtures/evidence-package-v1.zip'));
const asFile = (bytes: Uint8Array) => new File([new Uint8Array(bytes)], 'evidence.zip') as unknown as globalThis.File;

test('a package from the first version still opens and verifies completely', async () => {
  const opened = await readEvidencePackage(asFile(saved));
  const verification = await verifyInspectionReport(opened.report, opened);
  expect(verification.checks.filter((check) => check.ok !== true)).toEqual([]);
  expect(verification).toMatchObject({ ok: true, complete: true });
  expect(verification.checks.map((check) => check.id)).toEqual(['schema', 'chain', 'identity', 'manifest', 'seal', 'photos-logged', 'photo-bytes', 'rec-rec-1']);
  expect(opened.report.case.reference).toBe('DEMO-2026/0042');
  expect(Object.keys(opened.files).sort()).toEqual(['photos/01-product.jpg', expect.stringMatching(/^photos\/02-/), 'recording-1.webm', 'report.pdf']);
});

test('one changed byte in a photo of that package is noticed', async () => {
  const zip = await JSZip.loadAsync(saved);
  zip.file('photos/01-product.jpg', new Uint8Array([1, 2, 3, 4, 6]));
  const opened = await readEvidencePackage(asFile(await zip.generateAsync({ type: 'uint8array' })));
  const verification = await verifyInspectionReport(opened.report, opened);
  expect(verification.ok).toBe(false);
  expect(verification.checks.filter((check) => check.ok === false).map((check) => check.id)).toEqual(['manifest', 'photo-bytes']);
});
