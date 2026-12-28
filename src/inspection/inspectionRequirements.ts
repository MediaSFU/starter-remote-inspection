import type { StepRecord } from './types.ts';

export interface RequirementCheck {
  /** The report says which steps are required. */
  specified: boolean;
  required: StepRecord[];
  missing: StepRecord[];
  complete: boolean;
}

/** Required evidence is assessed from the sealed step fields, including photos.
 * This is report completeness, not an insurance/warranty eligibility decision.
 * Older reports without an explicit policy retain an unknown policy state.
 */
export function inspectionRequirements(steps: readonly StepRecord[] = []): RequirementCheck {
  const specified = steps.some((step) => typeof step.required === 'boolean');
  const required = steps.filter((step) => step.required === true);
  const missing = required.filter((step) => step.status !== 'verified' || (step.photoRequired && !step.photos?.length));
  return { specified, required, missing, complete: specified && missing.length === 0 };
}
