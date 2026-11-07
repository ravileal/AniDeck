import type { DownloadSwap, QueueItem, QueueItemWithContext, QueueState } from '../../db/types.js';
import { parseTorrentHealthSnapshot } from './torrent-health.dto.js';
import type { TorrentHealthVerdict } from './torrent-health.dto.js';

/**
 * Response shapes of the watchdog's two read endpoints (T28.3).
 *
 * `GET /api/v1/queue/:id/history` is the chain behind one download: every row the watchdog
 * replaced, oldest first, with the probe snapshot that condemned each of them and the swap rows in
 * between. `GET /api/v1/queue/swaps` is the notification feed across every series.
 *
 * Both are pure mappers over `queue_items` + `download_swaps`; the service does the two queries and
 * the controller adds nothing. `health` is `null` for a row that was never probed (rows created
 * before the watchdog, or a chain that never reached the min age).
 */

export interface QueueHistoryHealthDto {
  verdict: TorrentHealthVerdict;
  checkedAt: string;
  peersConnected: number;
  reason: string;
}

export interface QueueHistoryItemDto {
  id: string;
  state: QueueState;
  infoHash: string | null;
  /** Release title when the row still has its release, else the series title. */
  title: string;
  indexer: string | null;
  season: number;
  episodes: number[];
  swapIndex: number;
  /** Why this row replaced the previous torrent; `null` on the chain root. */
  swapReason: string | null;
  createdAt: string;
  updatedAt: string;
  health: QueueHistoryHealthDto | null;
}

export interface QueueHistoryTorrentDto {
  downloadId: string | null;
  infoHash: string | null;
  title: string;
  indexer: string | null;
}

export interface QueueHistorySwapDto {
  id: string;
  at: string;
  reason: string;
  from: QueueHistoryTorrentDto;
  /** `null` when no candidate could replace the dropped torrent (`no_candidate`). */
  to: QueueHistoryTorrentDto | null;
  details: { verdict: string; peersConnected: number; ageSeconds: number } | null;
}

export interface QueueHistoryDto {
  chainId: string;
  items: QueueHistoryItemDto[];
  swaps: QueueHistorySwapDto[];
}

export interface QueueSwapFeedEntryDto {
  id: string;
  at: string;
  reason: string;
  seriesId: number;
  seriesTitle: string;
  season: number;
  episodes: number[];
  chainId: string;
  downloadId: string;
  from: { infoHash: string | null; title: string; indexer: string | null };
  to: { infoHash: string | null; title: string; indexer: string | null } | null;
}

export interface QueueSwapFeedDto {
  sinceHours: number;
  count: number;
  swaps: QueueSwapFeedEntryDto[];
}

export const toQueueHistoryHealth = (item: QueueItem): QueueHistoryHealthDto | null => {
  const health = parseTorrentHealthSnapshot(item.healthDetails ?? null);
  if (health === null || item.healthCheckedAt === null || item.healthCheckedAt === undefined) {
    return null;
  }
  return {
    verdict: health.verdict,
    checkedAt: item.healthCheckedAt,
    peersConnected: health.peersConnected,
    reason: health.reason,
  };
};

export const toQueueHistoryItem = (item: QueueItemWithContext): QueueHistoryItemDto => ({
  id: item.id,
  state: item.state,
  infoHash: item.infoHash,
  title: item.release?.title ?? item.seriesTitle,
  indexer: item.release?.indexer ?? null,
  season: item.season,
  episodes: [...item.episodes],
  swapIndex: item.swapIndex ?? 0,
  swapReason: item.swapReason ?? null,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
  health: toQueueHistoryHealth(item),
});

const detailsOf = (
  swap: DownloadSwap,
): { verdict: string; peersConnected: number; ageSeconds: number } | null => {
  if (swap.details === null) return null;
  const verdict = swap.details.verdict;
  const peersConnected = swap.details.peersConnected;
  const ageSeconds = swap.details.ageSeconds;
  return {
    verdict: typeof verdict === 'string' ? verdict : swap.reason,
    peersConnected:
      typeof peersConnected === 'number' && Number.isFinite(peersConnected) ? peersConnected : 0,
    ageSeconds: typeof ageSeconds === 'number' && Number.isFinite(ageSeconds) ? ageSeconds : 0,
  };
};

export const toQueueHistorySwap = (swap: DownloadSwap): QueueHistorySwapDto => ({
  id: swap.id,
  at: swap.createdAt,
  reason: swap.reason,
  from: {
    downloadId: swap.downloadId,
    infoHash: swap.fromInfoHash,
    title: swap.fromTitle,
    indexer: swap.fromIndexer,
  },
  to:
    swap.nextDownloadId === null && swap.toTitle === null
      ? null
      : {
          downloadId: swap.nextDownloadId,
          infoHash: swap.toInfoHash,
          title: swap.toTitle ?? '',
          indexer: swap.toIndexer,
        },
  details: detailsOf(swap),
});

export const toQueueSwapFeedEntry = (swap: DownloadSwap): QueueSwapFeedEntryDto => ({
  id: swap.id,
  at: swap.createdAt,
  reason: swap.reason,
  seriesId: swap.seriesId,
  seriesTitle: swap.seriesTitle,
  season: swap.season,
  episodes: [...swap.episodes],
  chainId: swap.chainId,
  downloadId: swap.downloadId,
  from: {
    infoHash: swap.fromInfoHash,
    title: swap.fromTitle,
    indexer: swap.fromIndexer,
  },
  to:
    swap.nextDownloadId === null && swap.toTitle === null
      ? null
      : {
          infoHash: swap.toInfoHash,
          title: swap.toTitle ?? '',
          indexer: swap.toIndexer,
        },
});

export const toQueueSwapFeed = (
  sinceHours: number,
  swaps: readonly DownloadSwap[],
): QueueSwapFeedDto => ({
  sinceHours,
  count: swaps.length,
  swaps: swaps.map(toQueueSwapFeedEntry),
});
