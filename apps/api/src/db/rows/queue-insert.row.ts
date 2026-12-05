import { randomUUID } from 'node:crypto';
import type { QueueState, NewQueueItem } from '../types.js';
import type { QueueItemRow } from './queue.row.js';
import { withDefault } from './row-values.js';

/**
 * The insert row of `queue_items` — the inverse of {@link mapQueueItem}, kept beside it.
 *
 * One place for the column names, so `QueueItemWrites.create` reads as the transaction it is.
 * Defaults are named instead of inlined because every `??` in a twenty-column literal is a branch
 * as far as the complexity meter is concerned, and this function takes no decisions of its own.
 */
export const buildQueueItemRow = (
  input: NewQueueItem,
  state: QueueState,
  timestamp: string,
): QueueItemRow => ({
  id: withDefault(input.id, randomUUID()),
  series_id: input.seriesId,
  release_id: withDefault(input.releaseId, null),
  season: withDefault(input.season, 1),
  episodes: JSON.stringify(withDefault(input.episodes, [])),
  magnet: withDefault(input.magnet, null),
  torrent_url: withDefault(input.torrentUrl, null),
  info_hash: withDefault(input.infoHash, null),
  state,
  attempts: withDefault(input.attempts, 0),
  last_error: null,
  removed_episodes: '[]',
  download_removed_at: null,
  paused_at: null,
  queue_priority: withDefault(input.queuePriority, 0),
  jumped_at: null,
  prepare_state: withDefault(input.prepareState, null),
  prepare_error: null,
  chain_id: withDefault(input.chainId, null),
  swap_index: withDefault(input.swapIndex, 0),
  swap_reason: withDefault(input.swapReason, null),
  health_verdict: null,
  health_checked_at: null,
  health_details: null,
  strikes: 0,
  created_at: timestamp,
  updated_at: timestamp,
});
