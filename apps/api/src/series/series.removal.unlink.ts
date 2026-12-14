import { dirname } from 'node:path';
import type { Episode, EpisodeFile, QueueItemWithContext, Series } from '../db/types.js';
import type { FileRemovedPayload } from './series.events.js';
import type { RemovalDeps } from './series.removal.deps.js';
import {
  isInsideDownloads,
  isInsideLibrary,
  payloadPathOf,
  unlinkIfPresent,
} from './series.removal.paths.js';
import { torrentForEpisode } from './series.torrent.js';

/**
 * The unlink half of a series delete (T96): every file the series owns, in both places it may live.
 *
 * A file the tracker downloaded has a library copy (`path`) and a payload copy (`source_path` under
 * `DOWNLOADS_PATH`); a file the library scan adopted has only the library one. This module unlinks
 * what it can prove it owns, and answers one `UnlinkedFile` per episode that really went — the
 * event body included, so the caller publishes without re-reading anything.
 */

/** One library file of the series, with the episode row that names it. */
export interface LibraryFile {
  readonly episode: Episode;
  readonly file: EpisodeFile;
}

/** A file this removal unlinked, and the event body it will publish. */
export interface UnlinkedFile {
  readonly fileId: number;
  readonly payload: Omit<FileRemovedPayload, 'torrent_action' | 'torrent_delete_data'>;
  /** `true` when the torrent's own copy below `DOWNLOADS_PATH` went with the library one. */
  readonly payloadRemoved: boolean;
  /** Directories the unlink may have emptied, for the prune pass. */
  readonly directories: string[];
}

/** Every persisted row of the series that still has a file. */
export const libraryFiles = (episodes: readonly Episode[]): LibraryFile[] =>
  episodes.flatMap((episode) => (episode.file === null ? [] : [{ episode, file: episode.file }]));

/** The directories one unlink can empty: the library folder, and the payload's when it went. */
const emptiedDirectories = (
  file: EpisodeFile,
  payload: string | null,
  payloadRemoved: boolean,
): string[] => {
  const directories = [dirname(file.path)];
  if (payload !== null && payloadRemoved) directories.push(dirname(payload));
  return directories;
};

/**
 * The payload path the delete is allowed to touch, or `null` when there is none.
 *
 * A `source_path` outside `DOWNLOADS_PATH` is a configuration mismatch, not an invitation: the
 * file is left on disk with one warning, because the delete only owns the download tree it was
 * configured with.
 */
const removablePayload = (
  deps: RemovalDeps,
  file: EpisodeFile,
  episode: Episode,
): string | null => {
  const payload = payloadPathOf(file);
  if (payload === null) return null;
  if (isInsideDownloads(deps.config.downloadsPath, payload)) return payload;
  deps.logger.warn(
    `leaving the payload ${payload} of episode ${episode.id} alone: outside DOWNLOADS_PATH (${deps.config.downloadsPath})`,
  );
  return null;
};

/**
 * Unlink the library copy **and** the torrent payload of one file, and build its event.
 *
 * `null` when the library path is outside `LIBRARY_PATH` or its unlink failed — the file was not
 * removed, so the caller must not publish it as gone.
 */
const unlinkOne = async (
  deps: RemovalDeps,
  series: Series,
  entry: LibraryFile,
  downloads: readonly QueueItemWithContext[],
): Promise<UnlinkedFile | null> => {
  const { episode, file } = entry;
  const subject = `series ${series.id} S${episode.season}E${episode.number}`;
  if (!isInsideLibrary(deps.config.libraryPath, file.path)) {
    deps.logger.warn(
      `refusing to delete ${file.path}: outside LIBRARY_PATH (${deps.config.libraryPath})`,
    );
    return null;
  }
  if (!(await unlinkIfPresent(deps.logger, file.path, 'file', subject))) return null;

  const payload = removablePayload(deps, file, episode);
  const payloadRemoved =
    payload === null ? false : await unlinkIfPresent(deps.logger, payload, 'payload', subject);
  const torrent = torrentForEpisode(downloads, episode.season, episode.number);
  return {
    fileId: file.id,
    payloadRemoved,
    directories: emptiedDirectories(file, payload, payloadRemoved),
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

/** Unlink every file of the series, in order, keeping the ones that really went. */
export const unlinkAll = async (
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
