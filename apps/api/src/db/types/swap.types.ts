/** One replacement the watchdog performed for an episode chain (T28.3). */
export interface DownloadSwap {
  id: string;
  /** The queue row that was dropped. */
  downloadId: string;
  /** The row that replaced it; `null` when no candidate could be grabbed. */
  nextDownloadId: string | null;
  seriesId: number;
  /** `series.title_romaji`, joined for the notification feed (never persisted on the row). */
  seriesTitle: string;
  season: number;
  episodes: number[];
  fromInfoHash: string | null;
  fromTitle: string;
  fromIndexer: string | null;
  toInfoHash: string | null;
  toTitle: string | null;
  toIndexer: string | null;
  /** `no_peers` | `idle` | `missing` | `no_candidate`. */
  reason: string;
  /** Probe facts for the swap (`verdict`, `peersConnected`, `ageSeconds`, `trackers`). */
  details: Record<string, unknown> | null;
  createdAt: string;
  /** Root of the chain the dropped row belonged to; `downloadId` when the row was pruned. */
  chainId: string;
}

export interface NewDownloadSwap {
  downloadId: string;
  nextDownloadId: string | null;
  seriesId: number;
  season: number;
  episodes: number[];
  fromInfoHash: string | null;
  fromTitle: string;
  fromIndexer: string | null;
  toInfoHash: string | null;
  toTitle: string | null;
  toIndexer: string | null;
  reason: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

/** One row's share of its chain's swaps, for `QueueItemDTO.swap` (T28.3). */
export interface QueueSwapSummary {
  /** Swaps whose dropped row belongs to this chain at or after this row's `swapIndex`. */
  count: number;
  /** Reason of the newest of those swaps. */
  reason: string;
  /** ISO-8601 instant of the newest of those swaps. */
  at: string;
}
