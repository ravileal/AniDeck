import { unlink } from 'node:fs/promises';
import { Logger } from '@nestjs/common';
import { normaliseInfoHash } from '@ravileal/anime-tracker-domain';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import type { AppConfig } from '../config/config.js';
import type { EpisodeRepository, QueueRepository, SeriesRepository } from '../db/ports.js';
import type { Episode, EpisodeFile, QueueItem, Series } from '../db/types.js';
import type { PlayerFileVerdictPort, PlayerSessionPort } from '../player/player.port.js';
import { describe, isMissingFileError } from '../series/series.errors.js';
import { publishFileRemoved } from '../series/series.removal.publish.js';
import type { RemovalDeps } from '../series/series.removal.support.js';
import {
  afterFileRemoved,
  isInsideLibrary,
  releasePlayerSessions,
} from '../series/series.removal.support.js';
import type { EpisodeTorrent } from '../series/series.torrent.js';
import { packTorrentAction } from '../series/series.torrent.js';

/**
 * Cancelling a queue row takes back the library files **that row itself imported** (T65).
 *
 * The importer runs after the row left the active states, but not atomically with the transition:
 * a cancel that arrives while the import is copying can find a row that already owns file rows. The
 * attribution column is the only thing that can answer "whose file is this" — `episodes` names a
 * whole roster, and a pack grab keeps the parser's range, so two rows routinely name the same
 * number and a roster match would delete a file another row placed.
 *
 * Every step after the attribution is the episode-delete flow, reused rather than rewritten:
 * `series.removal.support.ts` owns the library guard, the player stop and the queue stamp, and
 * `series.torrent.ts` owns the pack verdict. A file whose origin is `null` (every row written
 * before the column existed) is never touched: unknown origin is not an invitation to guess.
 *
 * The whole function is best effort — the caller already wrote `cancelled`, so a failure here is one
 * log line per file, never a 5xx after the state changed.
 */

/** Everything the removal reads, minus the logger this module owns. */
export interface CancelRemovalDeps {
  readonly seriesRepo: SeriesRepository;
  readonly episodeRepo: EpisodeRepository;
  readonly queueRepo: QueueRepository;
  readonly publisher: EventPublisherPort;
  readonly config: AppConfig;
  /** Absent means "nothing was ever judged" — never a failure (T47). */
  readonly playerVerdicts: PlayerFileVerdictPort | null;
  /** Absent means the stack has no player, so there is no session to stop (T52). */
  readonly playerSessions: PlayerSessionPort | null;
}

const logger = new Logger('QueueCancelRemoval');

/**
 * Removes every library file attributed to `item`, returning how many rows it took. Idempotent: a
 * file that is already gone leaves nothing to list, so a second call answers `0` and publishes
 * nothing.
 */
export const removeQueueImportedFiles = async (
  deps: CancelRemovalDeps,
  item: QueueItem,
): Promise<number> => {
  const removal: RemovalDeps = { ...deps, transmission: null, logger };
  try {
    const series = await deps.seriesRepo.findById(item.seriesId);
    if (series === null) return 0;
    const episodes = await deps.episodeRepo.listBySeries(item.seriesId, { season: item.season });
    let removed = 0;
    for (const episode of episodes) {
      const file = episode.file;
      if (file === null || file.queueItemId !== item.id) continue;
      try {
        if (await removeOwnedFile(removal, item, series, episode, file)) removed += 1;
      } catch (error) {
        logger.warn(`cancel of ${item.id}: could not remove ${file.path}: ${describe(error)}`);
      }
    }
    return removed;
  } catch (error) {
    logger.warn(`cancel of ${item.id}: could not read the files it imported: ${describe(error)}`);
    return 0;
  }
};

/** One file: unlink, drop its rows, tell the player and the hub — the delete's own flow, reused. */
const removeOwnedFile = async (
  deps: RemovalDeps,
  item: QueueItem,
  series: Series,
  episode: Episode,
  file: EpisodeFile,
): Promise<boolean> => {
  if (!isInsideLibrary(deps.config.libraryPath, file.path)) {
    // The episode delete answers 409 here; a cancel cannot, so it leaves the file and says so.
    deps.logger.warn(`cancel of ${item.id}: ${file.path} is outside the library, left alone`);
    return false;
  }

  await unlinkOwned(deps, item, episode, file);
  await deps.episodeRepo.removeFile(episode.id);
  deps.playerVerdicts?.forgetFiles([file.path, file.sourcePath]);
  await releasePlayerSessions(deps, [file.path, file.sourcePath], `queue ${item.id}`);
  // The sibling rows that imported this episode lose the file too, and the series' `target_exists`
  // refusals are dropped — the same bookkeeping the episode delete does after its writes.
  await afterFileRemoved(deps, series.id, episode.season, episode.number);
  // ...and this row is one of them, but it is `cancelled`, which `afterFileRemoved` skips on
  // purpose: a cancelled row never claims a complete import, so the stamp is written here.
  await deps.queueRepo.markEpisodeRemoved(item.id, episode.number);
  await publishRemovedFile(deps, item, series, episode, file);
  return true;
};

/** Unlink with the delete's ENOENT rule: a row can outlive its file, and that still means removed. */
const unlinkOwned = async (
  deps: RemovalDeps,
  item: QueueItem,
  episode: Episode,
  file: EpisodeFile,
): Promise<void> => {
  const where = `series ${item.seriesId} S${episode.season}E${episode.number}`;
  try {
    await unlink(file.path);
    deps.logger.log(`cancel of ${item.id}: unlinked ${file.path} (${where})`);
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
    deps.logger.log(
      `cancel of ${item.id}: ${file.path} was already gone (ENOENT), counted as removed (${where})`,
    );
  }
};

/**
 * `file.removed` for the file that just disappeared, with the same key the episode delete uses.
 *
 * The torrent is the cancelled row itself — attribution, not a covering-row lookup: its hash, its
 * id and its own roster decide the pack verdict, re-read after the writes so a pack whose last file
 * left answers `remove`.
 */
const publishRemovedFile = async (
  deps: RemovalDeps,
  item: QueueItem,
  series: Series,
  episode: Episode,
  file: EpisodeFile,
): Promise<void> => {
  const remaining = await deps.episodeRepo.listBySeries(series.id, { season: item.season });
  const torrent: EpisodeTorrent = {
    infoHash: item.infoHash === null ? null : normaliseInfoHash(item.infoHash),
    downloadId: item.id,
    episodes: item.episodes,
  };

  await publishFileRemoved(deps.publisher, deps.logger, {
    seriesId: series.id,
    title: series.titleRomaji,
    season: episode.season,
    episode: episode.number,
    file,
    torrent,
    action: packTorrentAction(remaining, torrent, episode.season, episode.number),
  });
};
