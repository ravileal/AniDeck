import { describe } from './series.errors.js';
import type { RemovalDeps } from './series.removal.deps.js';

/**
 * The side effects a series or episode delete owes after the database write (T25.1, T49, T52).
 *
 * The filesystem guards and the payload/prune helpers moved to `series.removal.paths.ts` (T96) and
 * are re-exported here, so the callers keep one import site for "what a removal shares".
 */
export type { RemovalDeps } from './series.removal.deps.js';
export {
  isInsideDownloads,
  isInsideLibrary,
  isInsideRoot,
  payloadPathOf,
  pruneEmptyDirectories,
  unlinkEpisodeCopies,
  unlinkIfPresent,
} from './series.removal.paths.js';

/**
 * Tells the player to drop its copy of files a delete just removed (T52).
 *
 * Never throws and never changes the answer of the delete: the user's file is gone either way, and
 * an unreachable player only leaves the stop pending (retried on the next cycle). A stack without a
 * player has nothing to stop and skips the call entirely.
 */
export const releasePlayerSessions = async (
  deps: RemovalDeps,
  paths: readonly (string | null | undefined)[],
  subject: string,
): Promise<void> => {
  if (deps.playerSessions === null) return;
  try {
    const answer = await deps.playerSessions.releaseSessions(paths);
    deps.logger.log(
      `episode file delete: player stopped ${answer.stopped} session(s) for ${subject}` +
        (answer.incomplete ? ` (${answer.pending} still pending)` : ''),
    );
  } catch (error) {
    deps.logger.warn(`could not stop the player session of ${subject}: ${describe(error)}`);
  }
};

/**
 * What the queue must know once a library file is gone (T25.1).
 *
 * Two writes, both derived from the same fact — the user deleted a file to download it again:
 *
 * - every queue row of the series that imported that episode is stamped with `removedEpisodes`,
 *   so the queue screen shows "arquivo excluído" instead of a row that still claims a complete
 *   import;
 * - the series' `target_exists` refusals are dropped. That blocklist reason means "a *different*
 *   file already sits on the target path", which is exactly what the delete just resolved; keeping
 *   the row made the next grab answer `409 release_blocked` and the re-download impossible from
 *   the screen. A failure here never fails the 204: the file is already gone.
 */
export const afterFileRemoved = async (
  deps: RemovalDeps,
  seriesId: number,
  season: number,
  number: number,
): Promise<void> => {
  try {
    const items = await deps.queueRepo.listBySeriesWithContext(seriesId);
    for (const item of items) {
      if (item.season !== season || !item.episodes.includes(number)) continue;
      if (item.state !== 'imported' && item.state !== 'failed') continue;
      await deps.queueRepo.markEpisodeRemoved(item.id, number);
    }

    const dropped = await deps.queueRepo.unblockSeries(seriesId, 'target_exists');
    if (dropped > 0) {
      deps.logger.log(
        `episode file removed: dropped ${dropped} target_exists refusal(s) of series ${seriesId}`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.logger.error(
      `could not record the removal of series ${seriesId} episode ${number}: ${message}`,
    );
  }
};
