import type { CameraHint, InspectionStep, InspectionTemplate } from './types.ts';

/**
 * Inspection checklists. Each step says what the customer is asked to show
 * (`prompt`), what the vision agent checks before calling it done (`check`),
 * and whether a still photo is required. `hint` names the camera help that
 * usually solves the step (torch for plates in shadow, zoom or closer for
 * serial numbers).
 */

const step = (
  id: string,
  title: string,
  prompt: string,
  check: string,
  { still = true, hint = null, required = false }: Partial<Pick<InspectionStep, 'still' | 'hint' | 'required'>> = {},
): InspectionStep => Object.freeze({ id, title, prompt, check, still, hint, required });

export const INSPECTION_TEMPLATES: readonly InspectionTemplate[] = Object.freeze([
  Object.freeze({
    id: 'general-visual', version: 1, title: 'General visual check', audience: 'Product walkthroughs and controlled tests',
    steps: Object.freeze([
      step('overview', 'Object overview', 'Show the whole object in good light.', 'The whole object is visible; describe its type, shape and colour.', { required: true }),
      step('detail', 'A useful detail', 'Show a useful detail or label if there is one.', 'Describe the detail or read visible text. No barcode, serial label or receipt is required.'),
      step('condition', 'Visible condition', 'Show another side of the object if useful.', 'Describe visible condition without guessing about hidden damage or function.'),
    ]),
  }),
  Object.freeze({
    id: 'motor-claim',
    version: 2,
    title: 'Vehicle damage claim',
    audience: 'Motor insurers, fleets, rental and leasing',
    steps: Object.freeze([
      step('overview', 'Whole vehicle', 'Step back so the whole vehicle is in view, starting from the front.', 'The entire vehicle is visible; say which side is shown and the colour and body type.', { required: true }),
      step('plate', 'Number plate', 'Show the number plate straight on.', 'Read the registration plate exactly; say "unclear" for any character you cannot read.', { hint: 'torch' }),
      step('damage-wide', 'Damage in context', 'Show the damaged area from about two metres away.', 'The damaged panel and its position on the vehicle are visible; name the panel.', { required: true }),
      step('damage-close', 'Damage close up', 'Move closer to the damage and hold the phone steady.', 'Describe the damage type (dent, scratch, crack, broken part) and its rough size.', { hint: 'closer' }),
      step('odometer', 'Dashboard', 'Show the dashboard with the ignition on.', 'Read the odometer value and name any warning lights that are on.', { hint: 'zoom' }),
      step('vin', 'VIN plate', 'Show the VIN plate, at the bottom corner of the windscreen or on the door pillar.', 'Read the 17-character VIN exactly; say "unclear" for any character you cannot read.', { hint: 'torch' }),
      step('document', 'Registration document', 'Hold the registration document up to the camera.', 'A vehicle registration document is shown and its registration number matches the plate.', { hint: 'closer' }),
    ]),
  }),
  Object.freeze({
    id: 'property-damage',
    version: 2,
    title: 'Property damage claim',
    audience: 'Home and contents insurers, loss adjusters, property managers',
    steps: Object.freeze([
      step('address', 'Property front', 'Show the front of the property with the house number or name.', 'The front of a building and a house number or name are visible; read the number or name.'),
      step('room', 'Affected room', 'Stand in the doorway and slowly show the whole affected room.', 'The room is visible end to end; name the room type and where the damage is.'),
      step('damage-wide', 'Damage in context', 'Show the damaged area from a few steps back.', 'The damaged area and what surrounds it are visible; name the surface (ceiling, wall, floor).', { required: true }),
      step('damage-close', 'Damage close up', 'Move closer and put a coin, ruler or tape measure next to the damage.', 'Describe the damage (water stain, crack, burn, mould) and estimate its size against the reference object.', { hint: 'closer' }),
      step('cause', 'Likely cause', 'Show where you think the damage came from, such as a pipe, roof or window.', 'Describe the likely source if visible (leak, broken seal, missing tile); say "not visible" otherwise.', { hint: 'torch' }),
      step('items', 'Damaged items', 'Show each damaged item and its brand or model label if it has one.', 'List the damaged items and read any brand, model or serial label.', { hint: 'zoom' }),
    ]),
  }),
  Object.freeze({
    id: 'warranty-check',
    version: 2,
    title: 'Warranty and returns check',
    audience: 'Support teams for appliances, electronics and equipment',
    steps: Object.freeze([
      step('product', 'Product overview', 'Show the whole product from the front.', 'The product is visible; name the product type and brand if shown.', { required: true }),
      step('serial', 'Serial or rating plate', 'Show the label with the model and serial number. A barcode is optional.', 'Confirm only if model and serial text are legible; no barcode needed. Otherwise report unreadable or absent without guessing.', { hint: 'torch', required: true }),
      step('fault', 'The fault', 'Show the fault: the error code, warning light, damage or the part that does not work.', 'Describe the fault you can see and read any error code on a display.', { hint: 'zoom' }),
      step('condition', 'General condition', 'Turn the product slowly so every side is visible.', 'Note visible wear, physical damage or signs of misuse, or say none are visible.'),
      step('proof', 'Proof of purchase', 'Hold the receipt or order confirmation up to the camera.', 'A receipt or order confirmation is shown; read the purchase date and retailer.', { hint: 'closer' }),
    ]),
  }),
  Object.freeze({
    id: 'field-service',
    version: 2,
    title: 'Field service pre-visit check',
    audience: 'HVAC, solar, appliance and utility service teams',
    steps: Object.freeze([
      step('equipment', 'Equipment overview', 'Show the whole unit and the space around it.', 'The unit is visible; name the equipment type and brand if shown.', { required: true }),
      step('plate', 'Rating plate', 'Show the rating plate or model label on the unit.', 'Read the model number, serial number and any electrical or capacity rating.', { hint: 'torch' }),
      step('display', 'Fault indicator', 'Show the display, error code or indicator lights.', 'Read any error code and describe which lights are on or flashing.', { hint: 'zoom' }),
      step('connections', 'Connections', 'Show the pipes, cables or connections going into the unit.', 'Describe visible connections and anything disconnected, leaking or damaged.', { hint: 'closer' }),
      step('access', 'Access route', 'Walk the route a technician would take to reach the unit.', 'Note obstacles, ladders needed, tight spaces or locked areas.', { still: false }),
      step('hazards', 'Safety check', 'Show anything that looks unsafe near the unit, or the area around it if nothing does.', 'Note visible hazards (water near electrics, scorch marks, gas smell reported) or say none are visible.'),
    ]),
  }),
]);

export function getInspectionTemplate(id: string | null | undefined): InspectionTemplate | null {
  return INSPECTION_TEMPLATES.find((template) => template.id === id) || null;
}

const HINT_COPY: Readonly<Record<CameraHint, string>> = Object.freeze({
  torch: 'Too dark or shiny? Turn on the light.',
  zoom: 'Small print? Zoom in or move closer.',
  closer: 'Move closer and hold the phone steady.',
});

export function hintCopy(hint: CameraHint | null): string {
  return hint ? HINT_COPY[hint] : '';
}

/**
 * The agent's instructions. The UI listens for "Step N complete:" in what the
 * agent says, so the phrase is fixed; everything else is the agent's call.
 */
export function buildInspectionPrompt(template: InspectionTemplate, { caseReference = '', customerName = '' }: { caseReference?: string; customerName?: string } = {}): string {
  const lines = template.steps.map((s, index) => `${index + 1}. ${s.title} [${s.required ? 'required' : 'optional'}]: ask them to "${s.prompt}" Done when: ${s.check}`);
  return [
    `You are a friendly remote inspection guide for case ${caseReference || 'without a reference'} (${template.title}).`,
    customerName ? `The customer's name is ${customerName}.` : '',
    'You can see their phone camera. Guide them through these steps in order, one step at a time:',
    ...lines,
    'For each step, tell them what to show in one short sentence, then wait for a check request ("Check step N"). Never confirm a step on your own turn; if they ask whether it is done, ask them to tap "Save photo & ask AI".',
    'When a check request arrives and the camera clearly shows what the step needs, say exactly "Step N complete:" (N is the step number) followed by one sentence of what you saw. Read numbers, plates and serials character by character and say "unclear" for any you cannot read.',
    'If it is not clear yet, say "Step N retry:" and the one thing to change: move closer, step back, hold steady, or turn on the light. Then wait.',
    'If they ask to skip a step, say "Step N skipped" and move on.',
    'When the customer explicitly selects another step, follow that selected step. Never insist on returning to an unconfirmed earlier step. If a label or item is absent, explain once that it is unconfirmed and offer to skip; do not repeat retries indefinitely.',
    'Optional steps can be skipped. Required steps that are absent, unreadable or skipped stay unconfirmed and make the report incomplete; never claim they passed. The customer can always end the session and export an incomplete report for human review.',
    'Never estimate repair costs, decide whether a claim is covered, or give legal advice. If asked, say the inspector will follow up.',
    'Keep every turn to one or two sentences. After the last step, say "All steps complete" and thank them.',
  ].filter(Boolean).join('\n');
}

// The media server ignores typed vision requests over 255 characters, so a
// check stays short; the reply format already lives in the system prompt.
export const CHECK_REQUEST_MAX = 250;

/** The step at a number the page itself chose. */
export function stepAt(template: InspectionTemplate, index: number): InspectionStep {
  const found = template.steps[index];
  if (!found) throw new RangeError(`This checklist has no step ${index + 1}.`);
  return found;
}

export function buildCheckRequest(template: InspectionTemplate, index: number): string {
  const s = stepAt(template, index);
  const n = index + 1;
  const tail = ` Reply "Step ${n} complete:" or "Step ${n} retry:".`;
  const head = `Check step ${n}, ${s.title}: `;
  const room = CHECK_REQUEST_MAX - head.length - tail.length;
  const check = s.check.length > room ? `${s.check.slice(0, room - 1).trimEnd()}…` : s.check;
  return `${head}${check}${tail}`;
}

const COMPLETE_RE = /\bstep\s+(\d{1,2})\s+(complete|completed|done)\b\s*[:.,-]?\s*(.*)/i;
const RETRY_RE = /\bstep\s+(\d{1,2})\s+retry\b\s*[:.,-]?\s*(.*)/i;
const SKIPPED_RE = /\bstep\s+(\d{1,2})\s+skipped\b/i;

export interface StepMarker {
  kind: 'complete' | 'skipped' | 'retry';
  index: number;
  finding: string;
}

/** Reads the agent's "Step N complete: …" and "Step N skipped" markers. */
export function parseStepMarker(text: string | null | undefined, stepCount: number): StepMarker | null {
  const value = String(text || '');
  const complete = COMPLETE_RE.exec(value);
  if (complete) {
    const index = Number(complete[1]) - 1;
    if (index >= 0 && index < stepCount) {
      return { kind: 'complete', index, finding: (complete[3] ?? '').trim().replace(/^["']|["']$/g, '') };
    }
  }
  const skipped = SKIPPED_RE.exec(value);
  if (skipped) {
    const index = Number(skipped[1]) - 1;
    if (index >= 0 && index < stepCount) return { kind: 'skipped', index, finding: '' };
  }
  const retry = RETRY_RE.exec(value);
  if (retry) {
    const index = Number(retry[1]) - 1;
    if (index >= 0 && index < stepCount) return { kind: 'retry', index, finding: (retry[2] ?? '').trim() };
  }
  return null;
}

export function buildStepSelectionRequest(template: InspectionTemplate, index: number, previousIndex?: number): string {
  const previous = previousIndex !== undefined && Number.isInteger(previousIndex) ? ` Leave step ${previousIndex + 1} unconfirmed unless it was already confirmed.` : '';
  return `Inspection navigation: selected step ${index + 1}, ${stepAt(template, index).title}.${previous} Follow this step. Wait for a check request before assessing the view.`.slice(0, CHECK_REQUEST_MAX);
}
