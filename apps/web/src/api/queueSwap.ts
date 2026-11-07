import type {
  QueueHistoryDTO,
  QueueHistorySwapDTO,
  QueueHistoryTorrentDTO,
  QueueState,
  QueueSwapEntryDTO,
  QueueSwapReason,
  QueueSwapReportDTO,
} from './types';

/**
 * Torrent swap data for `/queue` (task T28.4).
 *
 * Two payloads back the feature: the history of one chain (`/queue/:id/history`) and the recent
 * swaps across the queue (`/queue/swaps`). Both are parsed defensively, in the same spirit as
 * `queueStream.ts` does for progress: a shape the screen cannot read becomes an error it renders
 * with a retry, never a fabricated label or a silently shortened chain. The api already validates
 * what it writes; the browser still re-checks the fields it keys and renders on.
 */

/** The job looks 24 h back, the window the banner announces. */
export const QUEUE_SWAP_WINDOW_HOURS = 24;

/** Wire vocabulary of a swap reason, in the order the api lists it. */
const SWAP_REASONS: ReadonlySet<string> = new Set<QueueSwapReason>([
  'no_peers',
  'idle',
  'missing',
  'no_candidate',
  'manual',
]);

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

/**
 * PT-BR label of a swap reason, in the row chip's quiet register. An unknown token is shown
 * verbatim: the api owns the vocabulary, and inventing a friendlier word for a reason the web
 * does not know would be a lie.
 */
export const queueSwapReasonLabel = (reason: string): string => {
  switch (reason) {
    case 'no_peers':
      return 'sem peers';
    case 'idle':
      return 'parado';
    case 'missing':
      return 'torrent sumiu';
    case 'no_candidate':
      return 'sem candidato';
    case 'manual':
      return 'troca manual';
    default:
      return reason;
  }
};

const pad2 = (value: number): string => String(value).padStart(2, '0');

/**
 * `dd/mm HH:MM` in the viewer's local timezone, the same clock the queue timeline uses. A swap is
 * often older than today, so the day is part of the label; an unparsable timestamp falls back to
 * the raw string instead of printing `NaN`.
 */
export const queueSwapWhen = (at: string): string => {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};

/** Hover line of the row's reason chip: what happened and when, in one sentence. */
export const queueSwapTitle = (reason: string, at: string): string =>
  `troca de torrent: ${queueSwapReasonLabel(reason)} em ${queueSwapWhen(at)}`;

/**
 * Oldest first, the order the chain happened. `swapIndex` is the api's own ordinal and wins;
 * `createdAt` only breaks a tie so two rows written in the same second keep a stable order.
 */
export const orderHistoryItems = (
  items: readonly QueueHistoryTorrentDTO[],
): QueueHistoryTorrentDTO[] =>
  [...items].sort((left, right) => {
    if (left.swapIndex !== right.swapIndex) return left.swapIndex - right.swapIndex;
    return Date.parse(left.createdAt) - Date.parse(right.createdAt);
  });

/**
 * The swap that dropped this torrent. The api links both sides by `downloadId`; the infohash is a
 * fallback for a payload that carries the torrent without the download id.
 */
export const historySwapFor = (
  item: QueueHistoryTorrentDTO,
  swaps: readonly QueueHistorySwapDTO[],
): QueueHistorySwapDTO | null => {
  const byDownload = swaps.find((swap) => swap.from.downloadId === item.id);
  if (byDownload !== undefined) return byDownload;
  if (item.infoHash === null) return null;
  const hash = item.infoHash.toLowerCase();
  return (
    swaps.find(
      (swap) => swap.from.infoHash !== null && swap.from.infoHash.toLowerCase() === hash,
    ) ?? null
  );
};

/** Peers the probe saw: the item's health first, the swap details as the fallback. */
export const historyPeers = (
  item: QueueHistoryTorrentDTO,
  swap: QueueHistorySwapDTO | null,
): number | null => item.health?.peersConnected ?? swap?.details?.peersConnected ?? null;

/** How long the dropped torrent had been idle, in seconds, when the payload carries it. */
export const historyIdleSeconds = (swap: QueueHistorySwapDTO | null): number | null =>
  swap?.details?.ageSeconds ?? null;

/** `9 min parado` / `42 s parado`; the swap details own the measurement. */
export const formatIdleSeconds = (seconds: number | null): string | null => {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 60) return `${Math.round(seconds)} s parado`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min parado`;
};

/**
 * `0 peers · 9 min parado`, the facts under the dropped torrent's reason. Tracker seeds live in
 * the probe's free-text `health.reason`, which the modal prints verbatim beside these numbers.
 */
export const queueSwapProbeFacts = (peers: number | null, idleSeconds: number | null): string => {
  const parts: string[] = [];
  if (peers !== null) parts.push(`${peers} peer${peers === 1 ? '' : 's'}`);
  const idle = formatIdleSeconds(idleSeconds);
  if (idle !== null) parts.push(idle);
  return parts.join(' · ');
};

/**
 * The reason most swaps share, for the banner's single line. Ties keep the newest reason, because
 * `swaps` arrives newest first and the first maximum is the most recent one.
 */
export const dominantSwapReason = (swaps: readonly QueueSwapEntryDTO[]): string | null => {
  const counts = new Map<string, number>();
  let dominant: string | null = null;
  let best = 0;
  for (const swap of swaps) {
    const count = (counts.get(swap.reason) ?? 0) + 1;
    counts.set(swap.reason, count);
    if (count > best) {
      best = count;
      dominant = swap.reason;
    }
  }
  return dominant;
};

/** Newest swap first, so the banner's button opens the chain that just moved. */
export const newestSwap = (swaps: readonly QueueSwapEntryDTO[]): QueueSwapEntryDTO | null => {
  let newest: QueueSwapEntryDTO | null = null;
  for (const swap of swaps) {
    if (newest === null) {
      newest = swap;
      continue;
    }
    const current = Date.parse(swap.at);
    const previous = Date.parse(newest.at);
    if (Number.isNaN(previous) || (!Number.isNaN(current) && current > previous)) newest = swap;
  }
  return newest;
};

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

const swapReason = (value: unknown, what: string): QueueSwapReason => {
  if (typeof value !== 'string' || !SWAP_REASONS.has(value)) return invalid(what);
  return value as QueueSwapReason;
};

const toHealth = (value: unknown): QueueHistoryDTO['items'][number]['health'] => {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return invalid('history.health');
  return {
    verdict: swapReason(value.verdict, 'history.health.verdict'),
    checkedAt: requiredString(value.checkedAt, 'history.health.checkedAt'),
    peersConnected: numberOrNull(value.peersConnected),
    reason: stringOrNull(value.reason),
  };
};

const toHistoryItem = (value: unknown): QueueHistoryTorrentDTO => {
  if (!isRecord(value)) return invalid('history.items');
  return {
    id: requiredString(value.id, 'history.items.id'),
    state: queueState(value.state, 'history.items.state'),
    infoHash: stringOrNull(value.infoHash),
    title: requiredString(value.title, 'history.items.title'),
    indexer: requiredString(value.indexer, 'history.items.indexer'),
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
    indexer: stringOrNull(value.indexer) ?? '',
  };
};

/** The destination side is absent when the chain ended without a candidate. */
const toSideOrNull = (value: unknown, what: string): QueueHistorySwapDTO['from'] | null =>
  value === null || value === undefined ? null : toSide(value, what);

const toSwapDetails = (value: unknown): QueueHistorySwapDTO['details'] => {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return invalid('history.swaps.details');
  return {
    verdict: swapReason(value.verdict, 'history.swaps.details.verdict'),
    peersConnected: numberOrNull(value.peersConnected),
    ageSeconds: numberOrNull(value.ageSeconds),
  };
};

const toHistorySwap = (value: unknown): QueueHistorySwapDTO => {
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
 * Parses `GET /queue/:id/history`. Throws on a payload the modal could not render faithfully; the
 * caller turns that into an `ApiError` and the modal shows the retry.
 */
export const parseQueueHistory = (value: unknown): QueueHistoryDTO => {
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

const toSwapEntry = (value: unknown): QueueSwapEntryDTO => {
  if (!isRecord(value)) return invalid('queue swaps');
  const from = value.from;
  const to = value.to;
  if (!isRecord(from)) return invalid('queue swaps');
  let toSideEntry: QueueSwapEntryDTO['to'] = null;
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
export const parseQueueSwaps = (value: unknown): QueueSwapReportDTO => {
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

/** The wire vocabulary, for callers that need to iterate the known reasons. */
export const QUEUE_SWAP_REASONS: readonly QueueSwapReason[] = [
  'no_peers',
  'idle',
  'missing',
  'no_candidate',
  'manual',
];
