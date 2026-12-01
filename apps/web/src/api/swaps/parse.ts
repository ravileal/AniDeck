import type {
  QueueHistorySwapDTO,
  QueueState,
  QueueSwapFeedEntryDTO,
  QueueSwapFeedDTO,
} from '../types';
import {
  parseVerdict,
  verdictField,
  type QueueHistoryHealthParsed,
  type QueueHistoryParsedDTO,
  type QueueHistorySwapParsed,
  type QueueHistoryItemParsed,
  type QueueSwapDetailsParsed,
} from './verdict';

/**
 * Defensive parsing of the two swap payloads (T28.4): a shape the screen cannot read becomes an
 * error it renders with a retry, never a fabricated label or a silently shortened chain. The api
 * already validates what it writes; the browser still re-checks the fields it keys and renders on.
 */

/** The job looks 24 h back, the window the banner announces. */
export const QUEUE_SWAP_WINDOW_HOURS = 24;

const QUEUE_STATES: ReadonlySet<string> = new Set<QueueState>([
  'queued',
  'published',
  'downloading',
  'importing',
  'imported',
  'failed',
  'cancelled',
  'swapped',
]);

/* --- defensive parsing ------------------------------------------------------------------- */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const invalid = (what: string): never => {
  throw new Error(`Resposta inesperada do servidor em ${what}`);
};

const requiredString = (value: unknown, what: string): string => {
  if (typeof value !== 'string' || value === '') return invalid(what);
  return value;
};

const stringOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

const numberOrNull = (value: unknown): number | null => (isFiniteNumber(value) ? value : null);

const numberOr = (value: unknown, fallback: number): number =>
  isFiniteNumber(value) ? value : fallback;

const numberArray = (value: unknown, what: string): number[] => {
  if (!Array.isArray(value)) return invalid(what);
  return value.map((entry) => {
    if (!isFiniteNumber(entry)) return invalid(what);
    return entry;
  });
};

const queueState = (value: unknown, what: string): QueueState => {
  if (typeof value !== 'string' || !QUEUE_STATES.has(value)) return invalid(what);
  return value as QueueState;
};

const toHealth = (value: unknown): QueueHistoryHealthParsed | null => {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return invalid('history.health');
  const verdict = parseVerdict(value.verdict);
  if (verdict === null) return invalid('history.health.verdict');
  return {
    verdict: verdictField(verdict),
    verdictRaw: verdict.raw,
    checkedAt: requiredString(value.checkedAt, 'history.health.checkedAt'),
    peersConnected: numberOrNull(value.peersConnected),
    reason: stringOrNull(value.reason),
  };
};

/** The indexer name, `''` when the row's release is gone (the api sends `null`). */
const indexerName = (value: unknown): string => stringOrNull(value) ?? '';
const toHistoryItem = (value: unknown): QueueHistoryItemParsed => {
  if (!isRecord(value)) return invalid('history.items');
  return {
    id: requiredString(value.id, 'history.items.id'),
    state: queueState(value.state, 'history.items.state'),
    infoHash: stringOrNull(value.infoHash),
    title: requiredString(value.title, 'history.items.title'),
    indexer: indexerName(value.indexer),
    season: numberOr(value.season, 0),
    episodes: numberArray(value.episodes, 'history.items.episodes'),
    swapIndex: numberOr(value.swapIndex, 0),
    swapReason: stringOrNull(value.swapReason),
    createdAt: requiredString(value.createdAt, 'history.items.createdAt'),
    updatedAt: requiredString(value.updatedAt, 'history.items.updatedAt'),
    health: toHealth(value.health),
  };
};

const toSide = (value: unknown, what: string): QueueHistorySwapDTO['from'] => {
  if (!isRecord(value)) return invalid(what);
  return {
    downloadId: stringOrNull(value.downloadId),
    infoHash: stringOrNull(value.infoHash),
    title: requiredString(value.title, `${what}.title`),
    indexer: indexerName(value.indexer),
  };
};

/** The destination side is absent when the chain ended without a candidate. */
const toSideOrNull = (value: unknown, what: string): QueueHistorySwapDTO['from'] | null =>
  value === null || value === undefined ? null : toSide(value, what);

const toSwapDetails = (value: unknown): QueueSwapDetailsParsed | null => {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return invalid('history.swaps.details');
  const verdict = parseVerdict(value.verdict);
  if (verdict === null) return invalid('history.swaps.details.verdict');
  return {
    verdict: verdictField(verdict),
    verdictRaw: verdict.raw,
    peersConnected: numberOrNull(value.peersConnected),
    ageSeconds: numberOrNull(value.ageSeconds),
  };
};

const toHistorySwap = (value: unknown): QueueHistorySwapParsed => {
  if (!isRecord(value)) return invalid('history.swaps');
  return {
    id: requiredString(value.id, 'history.swaps.id'),
    at: requiredString(value.at, 'history.swaps.at'),
    reason: requiredString(value.reason, 'history.swaps.reason'),
    from: toSide(value.from, 'history.swaps.from'),
    to: toSideOrNull(value.to, 'history.swaps.to'),
    details: toSwapDetails(value.details),
  };
};

/**
 * Parses `GET /queue/:id/history`: throws on a payload the modal could not render faithfully, and an
 * unlabelled verdict is **not** one — the chain is readable, so the token travels verbatim.
 */
export const parseQueueHistory = (value: unknown): QueueHistoryParsedDTO => {
  if (!isRecord(value)) return invalid('queue history');
  if (!Array.isArray(value.items) || !Array.isArray(value.swaps)) {
    return invalid('queue history');
  }
  return {
    chainId: stringOrNull(value.chainId),
    items: value.items.map(toHistoryItem),
    swaps: value.swaps.map(toHistorySwap),
  };
};

const toSwapEntry = (value: unknown): QueueSwapFeedEntryDTO => {
  if (!isRecord(value)) return invalid('queue swaps');
  const from = value.from;
  const to = value.to;
  if (!isRecord(from)) return invalid('queue swaps');
  let toSideEntry: QueueSwapFeedEntryDTO['to'] = null;
  if (to !== null && to !== undefined) {
    if (!isRecord(to)) return invalid('queue swaps');
    toSideEntry = {
      infoHash: stringOrNull(to.infoHash),
      title: requiredString(to.title, 'queue swaps.to.title'),
      indexer: stringOrNull(to.indexer) ?? '',
    };
  }
  return {
    id: requiredString(value.id, 'queue swaps.id'),
    at: requiredString(value.at, 'queue swaps.at'),
    reason: requiredString(value.reason, 'queue swaps.reason'),
    seriesId: numberOr(value.seriesId, 0),
    seriesTitle: requiredString(value.seriesTitle, 'queue swaps.seriesTitle'),
    season: numberOr(value.season, 0),
    episodes: numberArray(value.episodes, 'queue swaps.episodes'),
    chainId: requiredString(value.chainId, 'queue swaps.chainId'),
    downloadId: requiredString(value.downloadId, 'queue swaps.downloadId'),
    from: {
      infoHash: stringOrNull(from.infoHash),
      title: requiredString(from.title, 'queue swaps.from.title'),
      indexer: stringOrNull(from.indexer) ?? '',
    },
    to: toSideEntry,
  };
};

/** Parses `GET /queue/swaps`; throws when the banner could not trust the list. */
export const parseQueueSwaps = (value: unknown): QueueSwapFeedDTO => {
  if (!isRecord(value)) return invalid('queue swaps');
  if (!isFiniteNumber(value.count) || !Array.isArray(value.swaps)) {
    return invalid('queue swaps');
  }
  return {
    sinceHours: numberOr(value.sinceHours, QUEUE_SWAP_WINDOW_HOURS),
    count: value.count,
    swaps: value.swaps.map(toSwapEntry),
  };
};
