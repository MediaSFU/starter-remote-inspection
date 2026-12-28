import { getInspectionTemplate } from './inspectionTemplates.ts';
import type { InspectionLink } from './types.ts';

/**
 * The customer link. It carries only what the customer page needs to show
 * and nothing secret: template, case reference and two display names. Unknown
 * or sensitive-looking keys make the link invalid rather than being ignored.
 */

export const INSPECTION_PATH = '/inspect';
export const INSPECTION_CONSOLE_PATH = '/inspect/console';

const ALLOWED_KEYS: readonly string[] = Object.freeze(['template', 'case', 'by', 'for']);
const SENSITIVE_KEY_RE = /(?:token|secret|grant|credential|password|api[-_]?key|room|auth)/i;
const CASE_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/;

export function sanitizeName(value: string | null | undefined, max = 32): string {
  return String(value ?? '')
    .replace(/[^\p{L}\p{N} .'-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

export function sanitizeCaseReference(value: string | null | undefined): string {
  const cleaned = String(value ?? '').trim().replace(/\s+/g, '-').replace(/[^A-Za-z0-9._/-]/g, '').slice(0, 40);
  return CASE_RE.test(cleaned) ? cleaned : '';
}

export class InvalidInspectionLink extends Error {
  readonly code = 'INVALID_INSPECTION_LINK';
}

function invalid(message = 'This inspection link is incomplete. Ask for a new one.'): InvalidInspectionLink {
  return new InvalidInspectionLink(message);
}

export interface InspectionLinkFields {
  /** The site the customer opens; this page's own when left out. */
  origin?: string;
  /** The id of a checklist. */
  template: string;
  caseReference: string;
  inspectorName?: string;
  customerName?: string;
}

export function buildInspectionLink({ origin, template, caseReference, inspectorName = '', customerName = '' }: InspectionLinkFields): string {
  const base = String(origin || (typeof window !== 'undefined' ? window.location.origin : ''));
  let parsed: URL;
  try { parsed = new URL(base); } catch (_) { throw invalid('A page origin is needed to build the link.'); }
  if (!getInspectionTemplate(template)) throw invalid('Pick an inspection type.');
  const reference = sanitizeCaseReference(caseReference);
  if (!reference) throw invalid('Enter a case reference (letters, numbers, dot, dash or slash).');
  const params = new URLSearchParams();
  params.set('template', template);
  params.set('case', reference);
  const by = sanitizeName(inspectorName);
  const forName = sanitizeName(customerName);
  if (by) params.set('by', by);
  if (forName) params.set('for', forName);
  return `${parsed.origin}${INSPECTION_PATH}?${params.toString()}`;
}

export function parseInspectionSearch(search: string | null | undefined): InspectionLink {
  const value = String(search || '');
  if (!value.startsWith('?') || value.includes('#')) throw invalid();
  const params = new URLSearchParams(value);
  const seen = new Set<string>();
  for (const key of params.keys()) {
    if (!ALLOWED_KEYS.includes(key) || SENSITIVE_KEY_RE.test(key) || seen.has(key)) throw invalid();
    seen.add(key);
  }
  const template = getInspectionTemplate(params.get('template'));
  const caseReference = sanitizeCaseReference(params.get('case'));
  if (!template || !caseReference || caseReference !== params.get('case')) throw invalid();
  return Object.freeze({
    template,
    caseReference,
    inspectorName: sanitizeName(params.get('by')),
    customerName: sanitizeName(params.get('for')),
  });
}
