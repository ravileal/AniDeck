import type { QueueSwapFeedEntryDTO, QueueSwapReason } from '../types';
import type { QueueHistoryItemParsed, QueueHistorySwapParsed } from './verdict';

/**
 * How a torrent swap reads on the queue screen (T28.4): the reason chip, the probe facts and the
 * chain ordering. All pure — the modal and the banner share them, and the tests assert the words.
 */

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
  items: readonly QueueHistoryItemParsed[],
): QueueHistoryItemParsed[] =>
  [...items].sort((left, right) => {
    if (left.swapIndex !== right.swapIndex) return left.swapIndex - right.swapIndex;
    return Date.parse(left.createdAt) - Date.parse(right.createdAt);
  });

/**
 * The swap that dropped this torrent. The api links both sides by `downloadId`; the infohash is a
 * fallback for a payload that carries the torrent without the download id.
 */
export const historySwapFor = (
  item: QueueHistoryItemParsed,
  swaps: readonly QueueHistorySwapParsed[],
): QueueHistorySwapParsed | null => {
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
  item: QueueHistoryItemParsed,
  swap: QueueHistorySwapParsed | null,
): number | null => item.health?.peersConnected ?? swap?.details?.peersConnected ?? null;

/** How long the dropped torrent had been idle, in seconds, when the payload carries it. */
export const historyIdleSeconds = (swap: QueueHistorySwapParsed | null): number | null =>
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
export const dominantSwapReason = (swaps: readonly QueueSwapFeedEntryDTO[]): string | null => {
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
export const newestSwap = (
  swaps: readonly QueueSwapFeedEntryDTO[],
): QueueSwapFeedEntryDTO | null => {
  let newest: QueueSwapFeedEntryDTO | null = null;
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

/** The wire vocabulary, for callers that need to iterate the known reasons. */
export const QUEUE_SWAP_REASONS: readonly QueueSwapReason[] = [
  'no_peers',
  'idle',
  'missing',
  'stopped',
  'no_candidate',
];
