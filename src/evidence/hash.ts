/**
 * SHA-256 and canonical JSON for evidence: every still, recording and audit entry is identified by its hash, so
 * the receiving side can check that nothing changed after capture.
 */

/** What can be hashed: text, bytes, or a Blob or File. */
export type Hashable = string | ArrayBuffer | ArrayBufferView | Blob;

function subtleCrypto(): SubtleCrypto {
  const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
  if (!subtle) throw new Error('This browser cannot compute SHA-256 (needs a secure https page).');
  return subtle;
}

async function toBytes(input: Hashable): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof input === 'string') return new TextEncoder().encode(input);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
  if (input && typeof input.arrayBuffer === 'function') return new Uint8Array(await input.arrayBuffer());
  throw new Error('sha256Hex needs a string, bytes or a Blob.');
}

export async function sha256Hex(input: Hashable): Promise<string> {
  const digest = await subtleCrypto().digest('SHA-256', await toBytes(input));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** JSON with sorted keys and no undefined values, so the same data always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
    return JSON.stringify(value === undefined ? null : value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const fields = value as Record<string, unknown>;
  const keys = Object.keys(fields).filter((key) => fields[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(fields[key])}`).join(',')}}`;
}

export function dataUrlToBytes(dataUrl: string): { mimeType: string; bytes: Uint8Array<ArrayBuffer> } {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(String(dataUrl || ''));
  if (!match || !match[2]) throw new Error('Expected a base64 data URL.');
  const binary = atob(match[3] ?? '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return { mimeType: match[1] || 'application/octet-stream', bytes };
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('Could not read the file.'));
    reader.readAsDataURL(blob);
  });
}
