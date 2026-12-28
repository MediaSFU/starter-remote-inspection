import type { AgentMessage } from './types.ts';

/**
 * Reading the guide's replies out of the agent engine's message list.
 *
 * What the engine does:
 * - While the camera is on, the vision pipeline describes frames by itself.
 *   Those lines carry the 👁 prefix ("narration") and are never replies.
 * - The live model's answer to a typed request (a check, the summary) can be
 *   labelled as the customer's ("You"). We accept such a line when it carries
 *   a step marker, or, for the summary, when it arrives after the request.
 * - Streamed text can be appended to the previous message, so a reply is
 *   either a newer message or the text the last candidate gained.
 * Our own requests are never replies.
 */

const VISION_PREFIX = /^\u{1F441}️?\s*/u;
const OWN_REQUEST = /^(Check step \d|Look at the camera now for step|The inspection is finished|Inspection navigation:)/;
const MARKER = /\bstep\s+\d{1,2}\s+(complete|completed|done|retry|skipped)\b/i;

type MaybeMessage = Pick<AgentMessage, 'sender' | 'message'> | null | undefined;

export interface ReplyOptions {
  /** Accept a line labelled as the customer's (the summary). */
  allowCustomer?: boolean;
  /** Accept a line of the vision model (a check). */
  allowNarration?: boolean;
  /** The step that was asked about. */
  stepNumber?: number;
}

export interface ReplySnapshot {
  count: number;
  index: number;
  text: string;
  options?: ReplyOptions;
  seen: Set<string>;
}

export function guideText(message: MaybeMessage): string {
  return String(message?.message || '').replace(VISION_PREFIX, '').trim();
}

export function isNarration(message: MaybeMessage): boolean {
  return message?.sender === 'Agent' && VISION_PREFIX.test(String(message?.message || ''));
}

export function isOwnRequest(text: string | null | undefined): boolean {
  return OWN_REQUEST.test(String(text || '').trim());
}

/**
 * A guide line, or a mislabelled customer line that is clearly the guide's.
 * `allowNarration` accepts a vision (👁) line: after a check request, the
 * vision model's answer arrives that way.
 */
export function isGuideReply(message: MaybeMessage, { allowCustomer = false, allowNarration = false }: ReplyOptions = {}): boolean {
  if (!message || (isNarration(message) && !allowNarration)) return false;
  const text = guideText(message);
  if (!text || isOwnRequest(text)) return false;
  if (message.sender === 'Agent') return true;
  if (message.sender === 'You') return allowCustomer || MARKER.test(text);
  return false;
}

function lastReplyIndex(messages: readonly MaybeMessage[], options?: ReplyOptions): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (isGuideReply(messages[i], options)) return i;
  }
  return -1;
}

/** Remember where the conversation stood when a request was sent. */
export function snapshotReplies(messages: readonly MaybeMessage[] | null | undefined, options?: ReplyOptions): ReplySnapshot {
  const list = messages || [];
  const index = lastReplyIndex(list, options);
  // Lines already said (the greeting, earlier answers) can be transcribed a
  // second time later; a repeat is never the reply to a new request.
  const seen = new Set(list.filter((m) => m?.sender === 'Agent').map(guideText).filter(Boolean));
  return { count: list.length, index, text: index >= 0 ? guideText(list[index]) : '', options, seen };
}

/** The guide's reply since the snapshot, or '' when nothing new has arrived. */
export function replySince(messages: readonly MaybeMessage[] | null | undefined, snapshot: ReplySnapshot | null | undefined): string {
  const list = messages || [];
  if (!snapshot) return '';
  const index = lastReplyIndex(list, snapshot.options);
  if (index < 0) return '';
  if (index >= snapshot.count || index !== snapshot.index) {
    // Several lines can follow a request (the answer, then a frame
    // description). The one naming the step wins; otherwise the first.
    const fresh = list.slice(snapshot.count)
      .filter((m) => isGuideReply(m, snapshot.options) && !snapshot.seen.has(guideText(m)))
      .map(guideText);
    const expected = snapshot.options?.stepNumber;
    const relevant = fresh.filter((text) => {
      const marker = /\bstep\s+(\d{1,2})\s+(complete|completed|done|retry|skipped)\b/i.exec(text);
      return !expected || !marker || Number(marker[1]) === expected;
    });
    return relevant.find((text) => MARKER.test(text)) || relevant[0] || '';
  }
  const text = guideText(list[index]);
  if (text === snapshot.text) return '';
  const changed = text.startsWith(snapshot.text) ? text.slice(snapshot.text.length).trim() : text;
  const marker = /\bstep\s+(\d{1,2})\s+(complete|completed|done|retry|skipped)\b/i.exec(changed);
  if (snapshot.options?.stepNumber && marker && Number(marker[1]) !== snapshot.options.stepNumber) return '';
  return changed;
}

/** The line to show over the camera: the latest guide reply, not narration. */
export function latestGuideLine(messages: readonly MaybeMessage[] | null | undefined): string {
  const list = messages || [];
  const index = lastReplyIndex(list);
  return index >= 0 ? guideText(list[index]) : '';
}
