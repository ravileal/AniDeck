import { unlink } from 'node:fs/promises';
import type { Episode, EpisodeFile, QueueItemWithContext, Series } from '../db/types.js';
import type { FileRemovedPayload, SeriesRemovedPayload } from './series.events.js';
import { fileRemovedKey, seriesRemovedKey } from './series.events.js';
import { describe, isMissingFileError } from './series.errors.js';
import { publishBestEffort } from './series.publish.js';
import type { RemovalDeps } from './series.removal.support.js';
import { isInsideLibrary, releasePlayerSessions } from './series.removal.support.js';
import { seriesRemovalActions, torrentForEpisode } from './series.torrent.js';

/**
 * `DELETE /api/v1/series/:id?deleteFiles=` (T2.2, T25.3, T49).
 *
 * Persists the delete first (cascade removes episodes, files, releases and queue rows), then
 * publishes one `file.removed` per unlinked file — each carrying the torrent that produced it, so
 * the executor can drop it — and `series.removed` last.
 *
 * The payloads are collected while the files are unlinked, then the torrent verdict is assigned
 * across the whole batch (T25.3): a torrent backing two of the series' files is only removed once,
 * on the last of its events, so the executor never strips a selection it still has work for.
 *
 * The series row and its bookkeeping always go; the files only with `deleteFiles=true`, and only
 * when they live inside `LIBRARY_PATH`. `deletedFiles` is the count the removal actually unlinked
 * — the screen prints it instead of hiding the outcome (T49). `deleteFiles=false` answers `0`.
 */

/** Answer of `DELETE /api/v1/series/:id` (T49). */
export interface RemoveSeriesResultDto {
  deletedFiles: number;
}

/** One library file of the series, with the episode row that names it. */
interface LibraryFile {
  readonly episode: Episode;
  readonly file: EpisodeFile;
}

/** A file this removal unlinked, and the event body it will publish. */
interface UnlinkedFile {
  readonly fileId: number;
  readonly payload: Omit<FileRemovedPayload, 'torrent_action'>;
}

/** Every persisted row of the series that still has a file. */
const libraryFiles = (episodes: readonly Episode[]): LibraryFile[] =>
  episodes.flatMap((episode) => (episode.file === null ? [] : [{ episode, file: episode.file }]));

/**
 * Unlink one library file and build its event, or `null` when the path is outside the library or
 * the unlink failed for a reason other than ENOENT — both are logged and the file is left alone.
 */
const unlinkOne = async (
  deps: RemovalDeps,
  series: Series,
  { episode, file }: LibraryFile,
  downloads: readonly QueueItemWithContext[],
): Promise<UnlinkedFile | null> => {
  if (!isInsideLibrary(deps.config.libraryPath, file.path)) {
    deps.logger.warn(
      `refusing to delete ${file.path}: outside LIBRARY_PATH (${deps.config.libraryPath})`,
    );
    return null;
  }
  try {
    await unlink(file.path);
  } catch (error) {
    // A row can outlive its file (manual cleanup); ENOENT still means "removed".
    if (!isMissingFileError(error)) {
      deps.logger.warn(`could not unlink ${file.path}: ${describe(error)}`);
      return null;
    }
  }
  const torrent = torrentForEpisode(downloads, episode.season, episode.number);
  return {
    fileId: file.id,
    payload: {
      event: 'EpisodeFileDelete',
      title: series.titleRomaji,
      series_id: series.id,
      season: episode.season,
      episodes: [episode.number],
      path: file.path,
      torrent_path: file.sourcePath ?? null,
      info_hash: torrent.infoHash,
      download_id: torrent.downloadId,
    },
  };
};

const unlinkEveryFile = async (
  deps: RemovalDeps,
  series: Series,
  files: readonly LibraryFile[],
  downloads: readonly QueueItemWithContext[],
): Promise<UnlinkedFile[]> => {
  const unlinked: UnlinkedFile[] = [];
  for (const entry of files) {
    const outcome = await unlinkOne(deps, series, entry, downloads);
    if (outcome !== null) unlinked.push(outcome);
  }
  return unlinked;
};

/** The `file.removed` events (with their batch-scoped verdicts) followed by `series.removed`. */
const publishRemovals = async (
  deps: RemovalDeps,
  series: Series,
  unlinked: readonly UnlinkedFile[],
  deleteFiles: boolean,
): Promise<void> => {
  const actions = seriesRemovalActions(unlinked.map((entry) => entry.payload));
  for (const [index, entry] of unlinked.entries()) {
    await publishBestEffort<FileRemovedPayload>(deps.publisher, deps.logger, {
      topic: 'file.removed',
      payload: { ...entry.payload, torrent_action: actions[index] ?? 'remove' },
      idempotencyKey: fileRemovedKey(entry.fileId),
    });
  }
  await publishBestEffort<SeriesRemovedPayload>(deps.publisher, deps.logger, {
    topic: 'series.removed',
    payload: {
      event: 'SeriesDelete',
      title: series.titleRomaji,
      series_id: series.id,
      path: series.rootFolder,
      deleted_files: deleteFiles,
    },
    idempotencyKey: seriesRemovedKey(series.id),
  });
};

export const removeSeries = async (
  deps: RemovalDeps,
  series: Series,
  deleteFiles: boolean,
): Promise<RemoveSeriesResultDto> => {
  const files = libraryFiles(await deps.episodeRepo.listBySeries(series.id));

  // The queue rows die with the series cascade below, so resolve each file's torrent now, from
  // one read of the list, and let every `file.removed` carry the hash of the download behind it.
  const downloads = await deps.queueRepo.listBySeriesWithContext(series.id);
  const unlinked = deleteFiles ? await unlinkEveryFile(deps, series, files, downloads) : [];

  await deps.seriesRepo.delete(series.id);

  // T52: the player kept its own copy of every file this removal unlinked; it is told to drop them
  // too, so "play" cannot start a file the user just deleted with the whole series.
  await releasePlayerSessions(
    deps,
    unlinked.flatMap((entry) => [entry.payload.path, entry.payload.torrent_path]),
    `series ${series.id}`,
  );
  await publishRemovals(deps, series, unlinked, deleteFiles);

  return { deletedFiles: unlinked.length };
};
