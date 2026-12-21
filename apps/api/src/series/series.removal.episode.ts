import { existsSync } from 'node:fs';
import { ConflictException, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import type { Logger } from '@nestjs/common';
import type { Episode, EpisodeFile, Series } from '../db/types.js';
import type { PlayerTorrent } from '../player/player.port.js';
import { pickVideoIndex } from '../player/thumb.js';
import { describe } from './series.errors.js';
import { publishFileRemoved } from './series.removal.publish.js';
import type { RemovalDeps } from './series.removal.deps.js';
import { purgeEpisodeDownloads } from './series.removal.episode.queue.js';
import {
  isInsideLibrary,
  releasePlayerSessions,
  unlinkEpisodeCopies,
} from './series.removal.support.js';
import { removeTorrents } from './series.removal.torrents.js';
import type { EpisodeTorrent } from './series.torrent.js';
import { packTorrentAction, stillHasFile, torrentForEpisode } from './series.torrent.js';

/**
 * `DELETE /api/v1/series/:id/episodes/:season/:number/file` (T20.1, T47, T52, T64).
 *
 * Unlinks a path inside `LIBRARY_PATH`, removes the file row and clears `has_file`/`watched` in one
 * transaction, drops the player verdicts, purges the queue facts and publishes `file.removed`. ENOENT
 * still means removed; any other failure leaves the row intact. The pack verdict considers every
 * row sharing the torrent's infohash (spec 50), so a `remove` also retires the live row whose
 * torrent the executor drops.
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

/**
 * The index of the deleted file inside its torrent, or `null` when it cannot be resolved (spec 49).
 *
 * The file list comes from the tracker client (`TransmissionPort.listFiles`): same torrent, same
 * file indices the player's own routes take. Resolution is the thumb rule itself — `pickVideoIndex`
 * over the basename of `source_path`, then the episode the name numbers — so a delete purges the
 * index a thumb would have named, never a guessed largest video. No client, a failing client or
 * no match answers `null` and the purge is skipped with a warn.
 */
const resolvePurgeIndex = async (
  deps: RemovalDeps,
  torrent: EpisodeTorrent,
  file: EpisodeFile,
  episode: Episode,
): Promise<number | null> => {
  if (torrent.infoHash === null) return null;
  if (deps.transmission === null) {
    deps.logger.warn(
      `episode file delete: no download client configured; cannot resolve the torrent index of ${torrent.infoHash} to purge`,
    );
    return null;
  }
  let files;
  try {
    files = await deps.transmission.listFiles(torrent.infoHash);
  } catch (error) {
    deps.logger.warn(
      `episode file delete: could not list the files of ${torrent.infoHash} to purge: ${describe(error)}`,
    );
    return null;
  }
  const playerTorrent: PlayerTorrent = {
    hash: torrent.infoHash,
    name: '',
    percentDone: 1,
    files: files.map((entry) => ({
      index: entry.index,
      name: entry.name,
      length: entry.size,
      bytesCompleted: entry.bytesCompleted,
    })),
  };
  return pickVideoIndex(playerTorrent, file.sourcePath ?? file.path, {
    episode: episode.number,
    season: episode.season,
  });
};

/**
 * Purges the player's thumbnails of the deleted file's torrent index (spec 49).
 *
 * Runs before the tracker torrent is dropped, while its file list still resolves. Best effort
 * like the session stop: a refused purge stays pending in `PlayerSessions`, and an index that
 * cannot be resolved is skipped with a warn — neither ever fails the delete.
 */
const purgeEpisodeIndex = async (
  deps: RemovalDeps,
  torrent: EpisodeTorrent,
  file: EpisodeFile,
  episode: Episode,
): Promise<void> => {
  if (deps.playerSessions === null || torrent.infoHash === null) return;
  const index = await resolvePurgeIndex(deps, torrent, file, episode);
  if (index === null) {
    deps.logger.warn(
      `episode file delete: could not resolve the torrent index of episode ${episode.id} (hash ${torrent.infoHash}); skipping the player purge`,
    );
    return;
  }
  try {
    await deps.playerSessions.purgeTorrentIndex(torrent.infoHash, index);
  } catch (error) {
    deps.logger.warn(
      `episode file delete: player purge of ${torrent.infoHash}/${index} failed: ${describe(error)}`,
    );
  }
};

/**
 * Drops the tracker torrent itself when no sibling keeps it alive (spec 49).
 *
 * Direct, with the series delete's own helper (`deleteLocalData=false`: both copies were already
 * unlinked by name above), instead of waiting for the best-effort `file.removed` delivery on the
 * hub. `keep` (siblings in the pack) changes nothing.
 */
const removeEpisodeTorrent = async (
  deps: RemovalDeps,
  torrent: EpisodeTorrent,
  torrentAction: string,
): Promise<void> => {
  if (torrentAction !== 'remove' || torrent.infoHash === null) return;
  await removeTorrents(deps, [torrent.infoHash]);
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
  await deps.playerVerdicts?.forgetFiles([file.path, file.sourcePath]);
  // T52: the player also kept its own copy; an unreachable player never fails the delete.
  await releasePlayerSessions(deps, [file.path, file.sourcePath], `episode ${episode.id}`);
  // Spec 49: purge the deleted file's index in the player (pending on refusal), then drop the
  // tracker torrent directly when no sibling keeps it — resolution first, while the client still
  // lists the torrent's files.
  await purgeEpisodeIndex(deps, torrent, file, episode);
  await removeEpisodeTorrent(deps, torrent, torrentAction);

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
    // Spec 50: an episode delete never asks the executor to delete torrent data — the file above
    // was unlinked by name and the rest of the pack stays as cache, even on `remove`.
    torrentDeleteData: false,
  });
};
