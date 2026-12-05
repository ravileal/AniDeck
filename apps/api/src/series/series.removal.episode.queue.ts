import { normaliseInfoHash } from '@ravileal/anime-tracker-domain';
import { TERMINAL_QUEUE_STATES } from '../db/types.js';
import type { QueueItemWithContext } from '../db/types.js';
import type { RemovalDeps } from './series.removal.deps.js';

/**
 * The queue-side half of the episode-file delete (lane api-episode-lifecycle).
 *
 * Kept beside `series.removal.episode.ts` instead of inside `series.removal.support.ts`: that module
 * is shared with the series delete and the queue cancel, while this purge belongs to the one route
 * whose contract is "all data of the EP".
 */

/** A settled row is history: it no longer carries work the download client is running. */
const isSettled = (state: string): boolean =>
  (TERMINAL_QUEUE_STATES as readonly string[]).includes(state);

/** The row names this episode in its own season. */
const covers = (item: QueueItemWithContext, season: number, number: number): boolean =>
  item.season === season && item.episodes.includes(number);

/** Everything the delete made grabbable again: the queue row's hash, else its release's. */
const hashesOf = (
  items: readonly QueueItemWithContext[],
  season: number,
  number: number,
): string[] =>
  items
    .filter((item) => covers(item, season, number))
    .flatMap((item) => {
      const hash = item.infoHash ?? item.release?.infoHash ?? null;
      return hash === null ? [] : [normaliseInfoHash(hash)];
    });

/** What one row asked of the purge. */
type RowOutcome = 'deleted' | 'trimmed' | 'kept';

/**
 * One matching row: a settled single-episode row goes, a settled pack row loses this episode, and
 * a live row is left alone — it is a download in progress, not stale history.
 */
const settleRow = async (
  deps: RemovalDeps,
  item: QueueItemWithContext,
  season: number,
  number: number,
): Promise<RowOutcome> => {
  if (!covers(item, season, number) || !isSettled(item.state)) return 'kept';
  if (item.episodes.length > 1) {
    await deps.queueRepo.setEpisodes(
      item.id,
      item.episodes.filter((sibling) => sibling !== number),
    );
    return 'trimmed';
  }
  return (await deps.queueRepo.deleteById(item.id)) ? 'deleted' : 'kept';
};

/**
 * Drops every queue-side fact of one deleted episode (lane api-episode-lifecycle).
 *
 * The owner's contract for the episode delete is "all data of the EP": the settled queue row that
 * imported the file, its transition history (the FK cascade) and the blocklist refusals that would
 * answer the next grab `409 release_blocked`. The episode's removal stamp is cleared everywhere in
 * the same pass, so a re-grab is born without it.
 *
 * Best effort, like `afterFileRemoved`: the file is already gone, so a queue write that fails is a
 * log line, never a 5xx that would tell the screen the delete did not happen.
 */
export const purgeEpisodeDownloads = async (
  deps: RemovalDeps,
  seriesId: number,
  season: number,
  number: number,
  downloads: readonly QueueItemWithContext[],
): Promise<void> => {
  try {
    const outcomes: RowOutcome[] = [];
    for (const item of downloads) {
      outcomes.push(await settleRow(deps, item, season, number));
    }
    const deleted = outcomes.filter((outcome) => outcome === 'deleted').length;
    const trimmed = outcomes.filter((outcome) => outcome === 'trimmed').length;

    if (deleted > 0 || trimmed > 0) {
      await deps.queueRepo.clearEpisodeRemoved(seriesId, season, number);
    }
    const unblocked = await deps.queueRepo.unblockInfoHashes(hashesOf(downloads, season, number));
    const targetExists = await deps.queueRepo.unblockSeries(seriesId, 'target_exists');
    deps.logger.log(
      `episode file removed: series ${seriesId} S${season}E${number} — ${deleted} queue row(s) deleted, ${trimmed} trimmed, ${unblocked} hash(es) and ${targetExists} target_exists refusal(s) unblocked`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.logger.error(
      `could not purge the queue data of series ${seriesId} episode ${number}: ${message}`,
    );
  }
};
