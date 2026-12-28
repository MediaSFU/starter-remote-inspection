import { canonicalJson, sha256Hex } from './hash.ts';
import type { AuditEntry, JsonValue } from './types.ts';

/**
 * Append-only audit log where each entry carries the hash of the one before.
 * Changing, removing or reordering any entry breaks every hash after it, which
 * verifyAuditLog reports. A chain rebuilt from scratch still verifies, so the
 * head hash should also be kept somewhere the customer cannot edit (printed on
 * the PDF, sent to the inspector, or stored server-side).
 */

export const AUDIT_SCHEMA = 'mediasfu.evidence.audit/v1';

export function auditGenesis(subject: string | null | undefined): Promise<string> {
  return sha256Hex(`${AUDIT_SCHEMA}:${String(subject || '')}`);
}

type EntryBody = Omit<AuditEntry, 'hash'>;

function entryBody({ seq, type, at, detail, prev }: Partial<EntryBody>): string {
  return canonicalJson({ seq, type, at, detail: detail ?? null, prev });
}

export interface AuditLog {
  readonly subject: string;
  /** Adds an entry; resolves once it is written. */
  append(type: string, detail?: object | null): Promise<AuditEntry>;
  /** Resolves once every pending append has landed. */
  settle(): Promise<AuditEntry[]>;
  /** The hash of the last entry. */
  head(): Promise<string>;
  entries(): AuditEntry[];
}

export function createAuditLog({ subject = '', now = () => new Date() }: { subject?: string; now?: () => Date } = {}): AuditLog {
  const entries: AuditEntry[] = [];
  let tail = auditGenesis(subject);

  const append = (type: string, detail: object | null = null): Promise<AuditEntry> => {
    const label = String(type || '').trim();
    if (!label || label.length > 80) return Promise.reject(new Error('Audit events need a short type.'));
    // Entries are timestamped when they are recorded, not when the queue reaches them.
    const at = now().toISOString();
    const snapshot = (detail === null ? null : JSON.parse(canonicalJson(detail))) as JsonValue;
    const written = tail.then(async (prev) => {
      const body: EntryBody = { seq: entries.length, type: label, at, detail: snapshot, prev };
      const entry: AuditEntry = Object.freeze({ ...body, hash: await sha256Hex(entryBody(body)) });
      entries.push(entry);
      return entry;
    });
    tail = written.then((entry) => entry.hash);
    return written;
  };

  return Object.freeze({
    subject: String(subject || ''),
    append,
    settle: () => tail.then(() => entries.slice()),
    head: () => tail,
    entries: () => entries.slice(),
  });
}

export type AuditCheck =
  | { ok: true; head: string; checked: number }
  | { ok: false; reason: string; checked: number; brokenAt?: number };

/** `entries` comes from a file someone sent, so nothing about it is taken for granted. */
export async function verifyAuditLog(entries: unknown, { subject }: { subject?: string } = {}): Promise<AuditCheck> {
  if (!Array.isArray(entries)) return { ok: false, reason: 'The audit log is missing.', checked: 0 };
  let prev = await auditGenesis(subject);
  for (let i = 0; i < entries.length; i += 1) {
    const entry: Partial<AuditEntry> = entries[i] || {};
    if (entry.seq !== i) return { ok: false, brokenAt: i, reason: `Entry ${i} is out of order.`, checked: i };
    if (entry.prev !== prev) return { ok: false, brokenAt: i, reason: `Entry ${i} does not follow entry ${i - 1}.`, checked: i };
    const expected = await sha256Hex(entryBody(entry));
    if (entry.hash === undefined || expected !== entry.hash) return { ok: false, brokenAt: i, reason: `Entry ${i} was changed after it was written.`, checked: i };
    prev = entry.hash;
  }
  return { ok: true, head: prev, checked: entries.length };
}
