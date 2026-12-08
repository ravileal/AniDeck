import { existsSync } from 'node:fs';
import { ConflictException, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import type { Logger } from '@nestjs/common';
import type { Episode, EpisodeFile, Series } from '../db/types.js';
import { publishFileRemoved } from './series.removal.publish.js';
import type { RemovalDeps } from './series.removal.deps.js';
import { purgeEpisodeDownloads } from './series.removal.episode.queue.js';
import {
  isInsideLibrary,
  releasePlayerSessions,
  unlinkEpisodeCopies,
} from './series.removal.support.js';
import { packTorrentAction, stillHasFile, torrentForEpisode } from './series.torrent.js';

/**
 * `DELETE /api/v1/series/:id/episodes/:season/:number/file` (T20.1, T47, T52, T64).
 *
 * Unlinks a path inside `LIBRARY_PATH`, removes the file row and clears `has_file`/`watched` in one
 * transaction, drops the player verdicts, purges the queue facts and publishes `file.removed`. ENOENT
 * still means removed; any other failure leaves the row intact. The pack verdict comes from the row's
 * own sibling roster, so a `remove` also retires the live row whose torrent the executor drops.
 */

/** The row being deleted, with the file the guard just proved is there. */
interface FileEpisode {
  readonly episode: Episode;
  readonly file: EpisodeFile;
  readonly episodes: readonly Episode[];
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
  return { episode, file: episode.file, episodes };
};

/** Unlink the library copy; a non-ENOENT failure throws, so a file that stayed is never cleared. */
const unlinkEpisodeFile = async (
  deps: RemovalDeps,
  file: EpisodeFile,
  series: Series,
  episode: Episode,
): Promise<void> =>
  unlinkEpisodeCopies(deps, file, `series ${series.id} S${episode.season}E${episode.number}`);

/** T64: a `204` may never describe a row that still has a file — that is a 500, not a success. */
const assertFileGone = async (
  logger: Logger,
  remaining: readonly Episode[],
  series: Series,
  episode: Episode,
  path: string,
): Promise<void> => {
  const inDatabase = stillHasFile(remaining, episode.season, episode.number);
  // S8.3: `has_file=0` is only a claim; the disk is what a re-import checks. ENOENT means gone.
  const onDisk = existsSync(path);
  const remains = [inDatabase, onDisk].some(Boolean);
  if (!remains) return;
  logger.error(
    `episode file delete: ${path} — database file=${inDatabase}, disk file=${onDisk} (series ${series.id} S${episode.season}E${episode.number}, episode ${episode.id})`,
  );
  throw new InternalServerErrorException({ error: 'file_not_removed' });
};

export const deleteEpisodeFile = async (
  deps: RemovalDeps,
  series: Series,
  season: number,
  number: number,
): Promise<void> => {
  const { episode, file, episodes } = await requireFileEpisode(deps, series.id, season, number);
  if (!isInsideLibrary(deps.config.libraryPath, file.path)) {
    throw new ConflictException({ error: 'outside_library' });
  }

  // Read the pack verdict before the purge: the same decision says whether to retire a live row.
  const downloads = await deps.queueRepo.listBySeriesWithContext(series.id);
  const torrent = torrentForEpisode(downloads, episode.season, episode.number);
  const torrentAction = packTorrentAction(episodes, torrent, episode.season, episode.number);

  await purgeEpisodeDownloads(deps, series.id, downloads, {
    season: episode.season,
    number: episode.number,
    removeTorrent: torrentAction === 'remove',
    at: new Date().toISOString(),
  });
  await unlinkEpisodeFile(deps, file, series, episode);

  // T47: one transaction — the file row, `has_file` and the progress row are one fact.
  await deps.episodeRepo.removeFile(episode.id, { clearWatched: true });
  // The player's verdict about a file that no longer exists must not survive the removal.
  deps.playerVerdicts?.forgetFiles([file.path, file.sourcePath]);
  // T52: the player also kept its own copy; an unreachable player never fails the delete.
  await releasePlayerSessions(deps, [file.path, file.sourcePath], `episode ${episode.id}`);

  const remaining = await deps.episodeRepo.listBySeries(series.id);
  await assertFileGone(deps.logger, remaining, series, episode, file.path);

  await publishFileRemoved(deps.publisher, deps.logger, {
    seriesId: series.id,
    title: series.titleRomaji,
    season: episode.season,
    episode: episode.number,
    file,
    torrent,
    action: torrentAction,
  });
};
