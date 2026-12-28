import type { StepStatus } from './types.ts';

export const STEP_STATUS = Object.freeze({
  pending: 'pending',
  captured: 'captured',
  verified: 'verified',
  skipped: 'skipped',
}) satisfies { readonly [status in StepStatus]: status };

export const STEP_STATUS_LABEL: Readonly<Record<StepStatus, string>> = Object.freeze({
  pending: 'Not done',
  captured: 'Photo taken',
  verified: 'Confirmed by AI guide',
  skipped: 'Skipped',
});
