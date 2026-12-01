import type {
  QueueHistoryDTO,
  QueueHistoryHealthDTO,
  QueueHistorySwapDTO,
  QueueHistoryTorrentDTO,
  QueueSwapDetailsDTO,
  QueueSwapReason,
} from '../types';

/**
 * The probe verdict as the web reads it (T28.4).
 *
 * The api's `torrent-health` DTO emits six verdicts — `healthy`, `no_peers`, `idle`, `complete`,
 * `stopped`, `missing` — and only three of them condemn a torrent. A parser that recognised just
 * the reasons threw on the rest, and the history modal turned a healthy chain into a 502. So the
 * token is kept verbatim whatever it is: the reason is the word the screen can label, `null` for a
 * verdict that is not one, and nothing is ever invented.
 */

/** Wire vocabulary of a swap reason, in the order the api lists it. */
export const SWAP_REASONS: ReadonlySet<string> = new Set<QueueSwapReason>([
  'no_peers',
  'idle',
  'missing',
  'no_candidate',
  'manual',
]);

/** One verdict off the wire: the token as sent, plus the reason when the web has the word. */
export interface ParsedVerdict {
  raw: string;
  reason: QueueSwapReason | null;
}

/** `null` when the payload carries no usable token — a shape error, never an unknown verdict. */
export const parseVerdict = (value: unknown): ParsedVerdict | null =>
  typeof value === 'string' && value !== ''
    ? { raw: value, reason: SWAP_REASONS.has(value) ? (value as QueueSwapReason) : null }
    : null;

/**
 * The `verdict` field of a parsed payload. The DTOs type it as the swap vocabulary while the api's
 * own union is wider, so a status travels there verbatim instead of as `null` or as a guess;
 * `verdictRaw` carries the same string in a `string`-typed field, which is the one to read when a
 * caller needs the api's own word.
 */
export const verdictField = (verdict: ParsedVerdict): QueueSwapReason =>
  // The cast is the DTO's narrow type, not a claim about the token: nothing is dropped on the way.
  (verdict.reason ?? verdict.raw) as QueueSwapReason;

/** A probe snapshot as parsed: the DTO plus the api's token, reachable without a cast. */
export type QueueHistoryHealthParsed = QueueHistoryHealthDTO & { verdictRaw: string };

/** A swap's probe result as parsed: the DTO plus the api's token, reachable without a cast. */
export type QueueSwapDetailsParsed = QueueSwapDetailsDTO & { verdictRaw: string };

export type QueueHistoryTorrentParsed = Omit<QueueHistoryTorrentDTO, 'health'> & {
  health: QueueHistoryHealthParsed | null;
};

export type QueueHistorySwapParsed = Omit<QueueHistorySwapDTO, 'details'> & {
  details: QueueSwapDetailsParsed | null;
};

/** `GET /queue/:id/history` as parsed: the same DTO, with each verdict kept verbatim. */
export type QueueHistoryParsedDTO = Omit<QueueHistoryDTO, 'items' | 'swaps'> & {
  items: QueueHistoryTorrentParsed[];
  swaps: QueueHistorySwapParsed[];
};
