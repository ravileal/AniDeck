import {
  parseNullableQueueState,
  parseNumberArray,
  parseQueueState,
  parseVerdict,
} from '../codec.js';
import type { PrepareState, QueueItem, QueueItemWithContext, QueueTransition } from '../types.js';
import { isPrepareState } from '../types.js';
import { parseNullableObject } from './json-columns.js';
import { mapRelease } from './release.row.js';
import { withDefault } from './row-values.js';

/** Row shapes of `queue_items` and `queue_item_transitions` (T1.1, T9.12). */

export interface QueueItemRow {
  id: string;
  series_id: number;
  release_id: number | null;
  season: number;
  episodes: string;
  magnet: string | null;
  torrent_url: string | null;
  info_hash: string | null;
  state: string;
  attempts: number;
  last_error: string | null;
  /** JSON array of episode numbers whose library file was deleted after this row imported (T25.1). */
  removed_episodes: string;
  /** Set when the torrent payload under the download dir was deleted from the queue (T25.1). */
  download_removed_at: string | null;
  /** Set when the user paused the torrent (T43); `NULL` means not paused. */
  paused_at: string | null;
  /** Local queue rank (T-jumpq): higher first, 0 = never jumped. */
  queue_priority: number;
  /** When the user last jumped this row (T-jumpq); `NULL` means never jumped. */
  jumped_at: string | null;
  /** Player preparation leg (T71); `NULL` for a row no submission prepared. */
  prepare_state: string | null;
  /** Why that preparation failed (`player_unavailable`, …); `NULL` otherwise. */
  prepare_error: string | null;
  /** Root of the watchdog's swap chain (T28.3); `NULL` means this row is the root. */
  chain_id: string | null;
  swap_index: number;
  swap_reason: string | null;
  health_verdict: string | null;
  health_checked_at: string | null;
  /** JSON `TorrentHealth` snapshot of the last probe; `NULL` until a probe answers. */
  health_details: string | null;
  strikes: number;
  created_at: string;
  updated_at: string;
}

/**
 * `queue_items` joined with `series` and `releases` (T9.12). The release columns are aliased
 * because `releases.id` would collide with the queue row's own `id` and `series_id`.
 */
export interface QueueItemContextRow extends QueueItemRow {
  series_title: string;
  release_pk: number | null;
  release_series_id: number | null;
  release_indexer: string | null;
  release_title: string | null;
  release_guid: string | null;
  release_info_hash: string | null;
  release_size: number | null;
  release_seeders: number | null;
  release_category: string | null;
  release_parsed: string | null;
  release_score: number | null;
  release_verdict: string | null;
  release_rejected_reason: string | null;
  release_reasons: string | null;
  release_published_at: string | null;
  release_fetched_at: string | null;
}

export interface QueueTransitionRow {
  id: number;
  queue_item_id: string;
  from_state: string | null;
  to_state: string;
  event_id: number | null;
  at: string;
}

export const mapQueueItem = (row: QueueItemRow): QueueItem => ({
  id: row.id,
  seriesId: row.series_id,
  releaseId: row.release_id,
  season: row.season,
  episodes: parseNumberArray(row.episodes),
  magnet: row.magnet,
  torrentUrl: row.torrent_url,
  infoHash: row.info_hash,
  state: parseQueueState(row.state),
  attempts: row.attempts,
  lastError: row.last_error,
  removedEpisodes: parseNumberArray(row.removed_episodes),
  downloadRemovedAt: row.download_removed_at,
  pausedAt: withDefault(row.paused_at, null),
  queuePriority: withDefault(row.queue_priority, 0),
  jumpedAt: withDefault(row.jumped_at, null),
  prepareState: parsePrepareState(row.prepare_state),
  prepareError: withDefault(row.prepare_error, null),
  chainId: withDefault(row.chain_id, null),
  swapIndex: withDefault(row.swap_index, 0),
  swapReason: withDefault(row.swap_reason, null),
  healthVerdict: withDefault(row.health_verdict, null),
  healthCheckedAt: withDefault(row.health_checked_at, null),
  healthDetails: parseNullableObject(row.health_details),
  strikes: withDefault(row.strikes, 0),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * `prepare_state` as a value (T71). An unknown string is a row written by a newer api: it is read as
 * "no preparation" instead of throwing, because a queue list must never fail over one column.
 */
const parsePrepareState = (raw: unknown): PrepareState | null => (isPrepareState(raw) ? raw : null);

export const mapQueueItemWithContext = (row: QueueItemContextRow): QueueItemWithContext => ({
  ...mapQueueItem(row),
  seriesTitle: row.series_title,
  release:
    row.release_pk === null
      ? null
      : mapRelease({
          id: row.release_pk,
          series_id: withDefault(row.release_series_id, row.series_id),
          indexer: withDefault(row.release_indexer, ''),
          title: withDefault(row.release_title, ''),
          guid: withDefault(row.release_guid, ''),
          info_hash: row.release_info_hash,
          size: withDefault(row.release_size, 0),
          // Unknown stays unknown: the join never invents a live count (T23.1).
          seeders: row.release_seeders,
          category: row.release_category,
          parsed: withDefault(row.release_parsed, '{}'),
          score: withDefault(row.release_score, 0),
          verdict: parseVerdict(row.release_verdict),
          rejected_reason: row.release_rejected_reason,
          reasons: withDefault(row.release_reasons, '[]'),
          published_at: row.release_published_at,
          fetched_at: withDefault(row.release_fetched_at, ''),
        }),
});

export const mapQueueTransition = (row: QueueTransitionRow): QueueTransition => ({
  from: parseNullableQueueState(row.from_state),
  to: parseQueueState(row.to_state),
  eventId: row.event_id,
  at: row.at,
});
