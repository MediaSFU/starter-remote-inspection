import { inspectionRequirements } from './inspectionRequirements.ts';
import { getInspectionTemplate, parseStepMarker, buildStepSelectionRequest, CHECK_REQUEST_MAX } from './inspectionTemplates.ts';
import { replySince, snapshotReplies } from './agentReplies.ts';
import type { StepRecord } from './types.ts';

const record = (parts: Partial<StepRecord>): StepRecord => ({ id: 'serial', title: 'Serial', status: 'pending', finding: '', photos: [], ...parts });

test('general visual testing does not require an identification label', () => {
  const general = getInspectionTemplate('general-visual')!;
  expect(general.steps.filter((step) => step.required).map((step) => step.id)).toEqual(['overview']);
  expect(getInspectionTemplate('warranty-check')?.steps.find((step) => step.id === 'serial')?.required).toBe(true);
});
test('required skipped, photographed-only and confirmed-without-evidence steps stay incomplete', () => {
  for (const state of [{ status: 'skipped', photos: ['p1'] }, { status: 'captured', photos: ['p1'] }, { status: 'verified', photos: [] }] as const) {
    expect(inspectionRequirements([record({ required: true, photoRequired: true, status: state.status, photos: [...state.photos] })]).complete).toBe(false);
  }
});
test('optional skips do not block required evidence, and old reports do not gain invented requirements', () => {
  expect(inspectionRequirements([record({ required: true, photoRequired: true, status: 'verified', photos: ['p1'] }), record({ required: false, status: 'skipped' })]).complete).toBe(true);
  expect(inspectionRequirements([record({ status: 'verified', photos: ['p1'] })])).toMatchObject({ specified: false, complete: false });
});
test('retry feedback is recognized without being treated as a completed or skipped step', () => {
  expect(parseStepMarker('Step 2 retry: the serial text is unclear.', 5)).toEqual({ kind: 'retry', index: 1, finding: 'the serial text is unclear.' });
});
test('navigation context fits the media limit and a late prior-step reply cannot settle the new check', () => {
  const template = getInspectionTemplate('warranty-check')!;
  expect(buildStepSelectionRequest(template, 2, 1).length).toBeLessThanOrEqual(CHECK_REQUEST_MAX);
  const snapshot = snapshotReplies([], { allowNarration: true, stepNumber: 3 });
  expect(replySince([{ sender: 'Agent', message: 'Step 2 retry: show the label' }], snapshot)).toBe('');
  expect(replySince([{ sender: 'Agent', message: 'Step 3 complete: cracked panel' }], snapshot)).toContain('Step 3 complete');
});
