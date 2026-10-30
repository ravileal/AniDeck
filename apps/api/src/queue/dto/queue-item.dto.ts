import type { QueueItem, QueueState, QueueTransition } from '../../db/types.js';

/**
 * Response shape of the grab endpoint (task T4.2). Mirrors `QueueItemDTO` in
 * docs/contracts.md field for field; the queue row's magnet/torrent_url/info_hash stay internal
 * because the contract does not expose them (they exist so a retry can republish the event).
 *
 * `transitions` is optional in the contract and included here: the POST response doubles as the
 * audit trail, and each row carries the hub event id that caused it.
 */
export interface QueueTransitionDto {
  from: QueueState | null;
  to: QueueState;
  eventId: number | null;
  at: string;
}

export interface QueueItemDto {
  id: string;
  seriesId: number;
  releaseId: number | null;
  season: number;
  episodes: number[];
  state: QueueState;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  transitions?: QueueTransitionDto[];
}

export const toQueueTransitionDto = (transition: QueueTransition): QueueTransitionDto => ({
  from: transition.from,
  to: transition.to,
  eventId: transition.eventId,
  at: transition.at,
});

/** Domain queue item → HTTP shape; `transitions` is attached by the service when available. */
export const toQueueItemDto = (item: QueueItem): QueueItemDto => ({
  id: item.id,
  seriesId: item.seriesId,
  releaseId: item.releaseId,
  season: item.season,
  episodes: [...item.episodes],
  state: item.state,
  attempts: item.attempts,
  lastError: item.lastError,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});
