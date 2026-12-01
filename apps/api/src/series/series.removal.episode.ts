import { unlink } from 'node:fs/promises';
import { ConflictException, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import type { Logger } from '@nestjs/common';
import type { Episode, EpisodeFile, Series } from '../db/types.js';
import type { FileRemovedPayload } from './series.events.js';
import { fileRemovedKey } from './series.events.js';
import { isMissingFileError } from './series.errors.js';
import { publishBestEffort } from './series.publish.js';
import type { RemovalDeps } from './series.removal.support.js';
import {
  afterFileRemoved,
  isInsideLibrary,
  releasePlayerSessions,
} from './series.removal.support.js';
import { packTorrentAction, stillHasFile, torrentForEpisode } from './series.torrent.js';

/**
 * `DELETE /api/v1/series/:id/episodes/:season/:number/file` (T20.1, hardened by T47, T52, T64).
 *
 * Unlinks only a path inside `LIBRARY_PATH` (the same guard the series delete uses), then removes
 * the `episode_files` row **and** clears `episodes.has_file` in one transaction, drops the player
 * verdict of the paths that just disappeared, and publishes `file.removed` with the key of the
 * file row that just disappeared. A missing file on disk (ENOENT) still means "removed"; a
 * non-ENOENT failure leaves the row intact instead of pretending the file went away.
 *
 * The resolved path and the `unlink` outcome are logged at info level: the measured complaint
 * ("nada foi realmente deletado") is only diagnosable if the log names the exact path the delete
 * touched.
 *
 * T25.3 adds the pack verdict: a file from a multi-episode torrent must not take the whole pack
 * down, so the siblings are re-read *after* the writes and the event says `keep` while any of them
 * still has a file.
 */

/** The row being deleted, with the file the guard just proved is there. */
interface FileEpisode {
  readonly episode: Episode;
  readonly file: EpisodeFile;
}

/** The row named by `(season, number)` with a file, or the 404 the route answers. */
const requireFileEpisode = async (
  deps: RemovalDeps,
  seriesId: number,
  season: number,
  number: number,
): Promise<FileEpisode> => {
  const episodes = await deps.episodeRepo.listBySeries(seriesId);
  const episode = episodes.find((row) => row.season === season && row.number === number);
  if (episode === undefined || episode.file === null) {
    throw new NotFoundException({ error: 'not_found' });
  }
  return { episode, file: episode.file };
};

/** Unlink with the ENOENT exception: a row can outlive its file, and that still means "removed". */
const unlinkEpisodeFile = async (
  logger: Logger,
  file: EpisodeFile,
  series: Series,
  episode: Episode,
): Promise<void> => {
  try {
    await unlink(file.path);
    logger.log(
      `episode file delete: unlinked ${file.path} (series ${series.id} S${episode.season}E${episode.number})`,
    );
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
    logger.log(
      `episode file delete: ${file.path} was already gone (ENOENT), counted as removed (series ${series.id} S${episode.season}E${episode.number})`,
    );
  }
};

/**
 * T64: the golden rule of the episode controls, enforced where it can be. The screens ask "is it
 * over?" after every removal and only take the card out on a yes, so a `204` may never describe a
 * row that still has a file — that contradiction is exactly the "deleted episode still plays" the
 * user reported. A write that did not clear the row is a 500, not a success.
 */
const assertFileGone = (
  logger: Logger,
  remaining: readonly Episode[],
  series: Series,
  episode: Episode,
  path: string,
): void => {
  if (!stillHasFile(remaining, episode.season, episode.number)) return;
  logger.error(
    `episode file delete: ${path} is gone but episode ${episode.id} still reports a file (series ${series.id} S${episode.season}E${episode.number})`,
  );
  throw new InternalServerErrorException({ error: 'file_not_removed' });
};

export const deleteEpisodeFile = async (
  deps: RemovalDeps,
  series: Series,
  season: number,
  number: number,
): Promise<void> => {
  const { episode, file } = await requireFileEpisode(deps, series.id, season, number);
  if (!isInsideLibrary(deps.config.libraryPath, file.path)) {
    throw new ConflictException({ error: 'outside_library' });
  }

  // Resolve the torrent before the row goes away: `file.removed` carries it so the executor can
  // remove the torrent from the client and the next grab of the same release downloads again.
  const downloads = await deps.queueRepo.listBySeriesWithContext(series.id);
  const torrent = torrentForEpisode(downloads, episode.season, episode.number);

  await unlinkEpisodeFile(deps.logger, file, series, episode);

  // T47: one transaction — the file row, `has_file` and the progress row are one fact, and a
  // failure between them would leave the database claiming a file the user just deleted.
  await deps.episodeRepo.removeFile(episode.id);
  // The player's verdict about a file that no longer exists must not survive the removal.
  deps.playerVerdicts?.forgetFiles([file.path, file.sourcePath]);
  // T52: the player also kept its own copy — session and cached HLS. It is told to drop it in the
  // same flow; an unreachable player leaves the stop pending and never fails the delete.
  await releasePlayerSessions(deps, [file.path, file.sourcePath], `episode ${episode.id}`);
  await afterFileRemoved(deps, series.id, episode.season, episode.number);

  // Re-read after the writes above: the sibling verdict has to see the row that just lost its
  // file, so a pack of two that lost both episodes answers `remove`, not `keep` (T25.3).
  const remaining = await deps.episodeRepo.listBySeries(series.id);
  assertFileGone(deps.logger, remaining, series, episode, file.path);
  const torrentAction = packTorrentAction(remaining, torrent, episode.season, episode.number);

  await publishBestEffort<FileRemovedPayload>(deps.publisher, deps.logger, {
    topic: 'file.removed',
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
      torrent_action: torrentAction,
    },
    idempotencyKey: fileRemovedKey(file.id),
  });
};
