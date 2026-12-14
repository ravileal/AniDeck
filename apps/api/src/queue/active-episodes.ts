/**
 * The active set of a torrent hash FOR ONE SEASON (S71): the union of the episodes
 * named by the hash's ACTIVE queue rows of that season —
 * `queued|published|downloading|importing`, paused included because the pause
 * marker never changes the state. Settled rows
 * (`imported|cancelled|failed|swapped`) are history, not work, and never count.
 * The set is a (season, episode) set: episode numbers are only meaningful inside
 * their season, so rows of another season on the same hash never flatten into it.
 *
 * This is the single computation behind every wanted publish: the grab's
 * `download.queued.active_episodes`, the extend's `download.files-selected`
 * replace set and the retry republish. (The cancel's sibling lookup stays
 * hash-wide and matches per sibling season — the matcher there is pair-aware.)
 * The port filters by one state at a time, so the lookup asks once per live
 * state and keeps the hash/season match here (the candidate-then-filter shape
 * `findActiveByEpisode` uses). Deleted episodes are absent by construction:
 * the episode delete trims the number from every row that named it.
 */
import { LIVE_DOWNLOAD_STATES, normaliseInfoHash } from '@ravileal/anideck-domain';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem } from '../db/types.js';

/** Every live row carrying this infohash (and season, when given), across all live states. */
export const activeRowsForHash = async (
  queue: QueueRepository,
  infoHash: string,
  season?: number,
): Promise<QueueItem[]> => {
  const normalised = normaliseInfoHash(infoHash);
  const perState = await Promise.all(LIVE_DOWNLOAD_STATES.map((state) => queue.list({ state })));
  return perState
    .flat()
    .filter(
      (row) =>
        row.infoHash !== null &&
        normaliseInfoHash(row.infoHash) === normalised &&
        (season === undefined || row.season === season),
    );
};

/** The episodes the hash's active rows of `season` still want, ascending; `[]` without a hash. */
export const activeEpisodesForHash = async (
  queue: QueueRepository,
  infoHash: string | null | undefined,
  season: number,
): Promise<number[]> => {
  if (infoHash === null || infoHash === undefined || infoHash.trim() === '') return [];
  const rows = await activeRowsForHash(queue, infoHash, season);
  return [...new Set(rows.flatMap((row) => row.episodes))]
    .filter((episode) => Number.isInteger(episode) && episode > 0)
    .sort((left, right) => left - right);
};
