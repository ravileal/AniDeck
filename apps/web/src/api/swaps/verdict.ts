import type {
  QueueHistoryDTO,
  QueueHistoryHealthDTO,
  QueueHistorySwapDTO,
  QueueHistoryItemDTO,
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
  'stopped',
  'no_candidate',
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
 * The token of a parsed payload, verbatim: the reason word when the web has it, else the api's own
 * string. `verdictRaw` carries the same value beside it, so a caller never has to cast.
 */
export const verdictField = (verdict: ParsedVerdict): string => verdict.reason ?? verdict.raw;

/**
 * A probe snapshot as parsed: the wire DTO, with the two facts the parser has to default (`null`
 * for an absent count or sentence) and the verdict kept as the token that arrived — a verdict the
 * web does not know must render, never 502 the modal.
 */
export type QueueHistoryHealthParsed = Omit<
  QueueHistoryHealthDTO,
  'verdict' | 'peersConnected' | 'reason'
> & {
  verdict: string;
  verdictRaw: string;
  peersConnected: number | null;
  reason: string | null;
};

/** A swap's probe result as parsed: the wire DTO, defaulted and verbatim the same way. */
export type QueueSwapDetailsParsed = Omit<
  QueueSwapDetailsDTO,
  'verdict' | 'peersConnected' | 'ageSeconds'
> & {
  verdict: string;
  verdictRaw: string;
  peersConnected: number | null;
  ageSeconds: number | null;
};

export type QueueHistoryItemParsed = Omit<QueueHistoryItemDTO, 'health' | 'indexer'> & {
  health: QueueHistoryHealthParsed | null;
  /** The api sends `null` when the row's release is gone; the parser normalises it to `''`. */
  indexer: string;
};

export type QueueHistorySwapParsed = Omit<QueueHistorySwapDTO, 'details'> & {
  details: QueueSwapDetailsParsed | null;
};

/** `GET /queue/:id/history` as parsed: the same DTO, with each verdict kept verbatim. */
export type QueueHistoryParsedDTO = Omit<QueueHistoryDTO, 'items' | 'swaps' | 'chainId'> & {
  /** `null` when the payload carries no chain id; the field is internal and never rendered. */
  chainId: string | null;
  items: QueueHistoryItemParsed[];
  swaps: QueueHistorySwapParsed[];
};
