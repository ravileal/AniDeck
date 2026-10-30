/**
 * Guards and formatting helpers shared by the queue api, the hub subscriber and the importer.
 *
 * `shouldImport` is the gate in front of the importer: a `download.completed` payload only belongs
 * to a queue item when the infohash matches (case-insensitively — Transmission reports uppercase
 * hex, feeds report lowercase) and the item is still in flight.
 */
import type { QueueItem } from './entities.js';
import type { QueueState } from './queue-state.js';

/**
 * States that may still receive a completion event: `published` covers a torrent that finished
 * before the `downloading` write landed, `downloading` is the normal case.
 */
export const IMPORT_ELIGIBLE_STATES: readonly QueueState[] = ['published', 'downloading'];

/** Lowercase, trimmed, no `urn:btih:` prefix handling needed — feeds and Transmission both send hex. */
export const normaliseInfoHash = (hash: string): string => hash.trim().toLowerCase();

const pad2 = (value: number): string => String(value).padStart(2, '0');

/**
 * `S01E03` — the key the scorer, the importer and the event payloads agree on. Two-digit padding is
 * a minimum, not a maximum (`season 10` -> `S10`), so long-runners and split cours stay sortable.
 */
export const episodeKey = (season: number, number: number): string =>
  `S${pad2(season)}E${pad2(number)}`;

/**
 * Does this completion belong to this queue item?
 *
 * False when the item never had an infohash (magnet-only grabs), when it already left the in-flight
 * window, or when the hashes differ — a mismatch must never import someone else's torrent.
 */
export const shouldImport = (item: QueueItem, completedInfoHash: string): boolean => {
  if (item.infoHash === null) {
    return false;
  }
  if (!IMPORT_ELIGIBLE_STATES.includes(item.state)) {
    return false;
  }
  return normaliseInfoHash(item.infoHash) === normaliseInfoHash(completedInfoHash);
};
