import { STEP_STATUS } from './stepStatus.ts';
import type { InspectionTemplate, StepRecord } from './types.ts';

/** Plain summary from the step results, used when the guide gives none. */
export function localSummary(template: Pick<InspectionTemplate, 'title'>, steps: readonly StepRecord[], photoCount: number): string {
  const verified = steps.filter((s) => s.status === STEP_STATUS.verified);
  const skipped = steps.filter((s) => s.status === STEP_STATUS.skipped).map((s) => s.title);
  const open = steps.filter((s) => s.status === STEP_STATUS.pending || s.status === STEP_STATUS.captured).map((s) => s.title);
  const parts = [`${template.title}: ${verified.length} of ${steps.length} steps confirmed by the guide, ${photoCount} photo${photoCount === 1 ? '' : 's'} taken.`];
  verified.filter((s) => s.finding).forEach((s) => parts.push(`${s.title}: ${s.finding}`));
  if (skipped.length) parts.push(`Skipped: ${skipped.join(', ')}.`);
  if (open.length) parts.push(`Not confirmed: ${open.join(', ')}.`);
  return parts.join(' ');
}
