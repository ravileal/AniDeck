import type { Series } from '../db/types.js';
import type { RemovalDeps } from './series.removal.deps.js';
import { publishSeriesRemovals } from './series.removal.series.events.js';
import { releasePlayerSessions } from './series.removal.support.js';
import type { TorrentRemovalFailure, TorrentRemovalOutcome } from './series.removal.torrents.js';
import { pruneRemovedTrees, removeTorrents } from './series.removal.torrents.js';
import type { UnlinkedFile } from './series.removal.unlink.js';
import { libraryFiles, unlinkAll } from './series.removal.unlink.js';

/**
 * `DELETE /api/v1/series/:id?deleteFiles=` (T2.2, T25.3, T49, T96).
 *
 * Persists the delete (the cascade removes episodes, files, releases and queue rows) and publishes
 * one `file.removed` per unlinked file — each carrying the torrent that produced it, so the executor
 * can drop it — then `series.removed` last.
 *
 * **Both origins go (T96).** A file the tracker downloaded and a file the library scan adopted are
 * the same `episode_files` row; what differs is where the bytes live:
 *
 *   - the library copy (`path`), always inside `LIBRARY_PATH`;
 *   - the torrent payload (`source_path`), a *copy* under `DOWNLOADS_PATH` for a normal import and
 *     the very same path as `path` for an in-place one. Unlinking only `path` left that copy behind
 *     as an orphan on every non-in-place delete;
 *   - the torrent itself: the api asks the client to drop it instead of relying only on the hub
 *     delivery, which is best effort and absent from a stack without the executor.
 *
 * The files are unlinked by `series.removal.unlink.ts`, the client and the emptied directories by
 * `series.removal.torrents.ts`, and the events by `series.removal.series.events.ts`; this module is
 * the order they happen in. That order is the contract: the torrent is dropped only after its bytes
 * are gone, so a client left seeding missing files is the *reported* failure of a step, never a
 * deletion done in the wrong sequence.
 *
 * The series row and its bookkeeping always go; the files only with `deleteFiles=true`, and only
 * when they live inside `LIBRARY_PATH`. `deletedFiles` is the count the removal actually unlinked
 * — the screen prints it instead of hiding the outcome (T49). `deleteFiles=false` answers `0`.
 */

/** Answer of `DELETE /api/v1/series/:id` (T49, extended by T96). */
export interface RemoveSeriesResultDto {
  /** Library files this call unlinked — the number the screen shows. */
  deletedFiles: number;
  /** Torrent payload copies unlinked below `DOWNLOADS_PATH` (T96). `0` when the files are kept. */
  deletedPayloads: number;
  /** Lower-case infohashes the client confirmed it dropped (T96). */
  torrentsRemoved: string[];
  /**
   * Torrents that stayed in the client, with the reason. The database and the disk are already
   * consistent in that case; what remains is a client pointing at files that no longer exist, which
   * the still-published `file.removed` retries.
   */
  torrentsFailed: TorrentRemovalFailure[];
}

/** The empty verdict of a delete that kept its files. */
const EMPTY_TORRENTS: TorrentRemovalOutcome = { removed: [], failed: [] };

/** A hash the batch can ask the client to drop. */
const isHash = (hash: string | null): hash is string => hash !== null;

/** Drops the client side once per hash, unless the caller chose to keep the files. */
const dropTorrents = async (
  deps: RemovalDeps,
  unlinked: readonly UnlinkedFile[],
  deleteFiles: boolean,
): Promise<TorrentRemovalOutcome> =>
  deleteFiles
    ? removeTorrents(deps, unlinked.map((entry) => entry.payload.info_hash).filter(isHash))
    : EMPTY_TORRENTS;

export const removeSeries = async (
  deps: RemovalDeps,
  series: Series,
  deleteFiles: boolean,
): Promise<RemoveSeriesResultDto> => {
  const files = libraryFiles(await deps.episodeRepo.listBySeries(series.id));

  // The queue rows die with the series cascade below, so resolve each file's torrent now, from
  // one read of the list, and let every `file.removed` carry the hash of the download behind it.
  const downloads = await deps.queueRepo.listBySeriesWithContext(series.id);
  const unlinked = deleteFiles ? await unlinkAll(deps, series, files, downloads) : [];
  const torrents = await dropTorrents(deps, unlinked, deleteFiles);

  await deps.seriesRepo.delete(series.id);
  if (deleteFiles)
    await pruneRemovedTrees(
      deps,
      unlinked.flatMap((entry) => entry.directories),
    );

  // T52: the player kept its own copy of every file this removal unlinked; it is told to drop them
  // too, so "play" cannot start a file the user just deleted with the whole series.
  await releasePlayerSessions(
    deps,
    unlinked.flatMap((entry) => [entry.payload.path, entry.payload.torrent_path]),
    `series ${series.id}`,
  );
  await publishSeriesRemovals(deps, series, unlinked, deleteFiles);

  return {
    deletedFiles: unlinked.length,
    deletedPayloads: unlinked.filter((entry) => entry.payloadRemoved).length,
    torrentsRemoved: torrents.removed,
    torrentsFailed: torrents.failed,
  };
};
