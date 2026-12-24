import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Logger } from '@nestjs/common';
import { normaliseInfoHash } from '@ravileal/anideck-domain';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { AppConfig } from '../config/config.js';
import type {
  EpisodeRepository,
  QueueRepository,
  ReleaseRepository,
  SeriesRepository,
} from '../db/ports.js';
import { isUnlabeledBatch } from '../releases/releases.parsed.js';
import type { Episode, EpisodeFile, QueueItem, Series } from '../db/types.js';
import type {
  PlayerFileVerdictPort,
  PlayerSessionPort,
  PlayerTorrent,
} from '../player/player.port.js';
import { pickVideoIndex } from '../player/thumb.js';
import { describe } from '../series/series.errors.js';
import {
  isInsideDownloads,
  pruneEmptyDirectories,
  unlinkEpisodeCopies,
  unlinkIfPresent,
} from '../series/series.removal.paths.js';
import type { TorrentFile, TransmissionPort } from './transmission.port.js';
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
  /**
   * The download client, only for the episode-scoped cancel (spec 51): it names the torrent
   * files a still-downloading episode has no `episode_files` row for, so the payload path and
   * the player purge index resolve from the live list. Absent answers "cannot resolve" (warn
   * and skip), never a guess — the tape path the episode delete already takes.
   */
  readonly transmission?: TransmissionPort | null;
  /** Release provenance for the unlabeled-batch rule; absent answers false (strict). */
  readonly releases?: ReleaseRepository | null;
}

const logger = new Logger('QueueCancelRemoval');

/**
 * Removes every library file attributed to `item`, returning how many rows it took. Idempotent: a
 * file that is already gone leaves nothing to list, so a second call answers `0` and publishes
 * nothing. With an `episodeNumber` (spec 51) the same entry point removes only that episode's
 * footprint and touches no other episode's file or row.
 */
export const removeQueueImportedFiles = async (
  deps: CancelRemovalDeps,
  item: QueueItem,
  episodeNumber?: number,
): Promise<number> => {
  if (episodeNumber !== undefined) return removeQueueEpisode(deps, item, episodeNumber);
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
  await deps.playerVerdicts?.forgetFiles([file.path, file.sourcePath]);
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

/**
 * Unlink with the delete's own copies rule (spec 49 item 3): the library copy under its ENOENT
 * rule, and the torrent payload too — but only inside `DOWNLOADS_PATH`, exactly as the episode
 * delete unlinks them. A payload outside that tree is left alone with a warn.
 */
const unlinkOwned = async (
  deps: RemovalDeps,
  item: QueueItem,
  episode: Episode,
  file: EpisodeFile,
): Promise<void> => {
  const where = `series ${item.seriesId} S${episode.season}E${episode.number}`;
  await unlinkEpisodeCopies(deps, file, `cancel of ${item.id}: ${where}`);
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

/**
 * Spec 51, the episode-scoped half. One episode only: its library and payload copies when an
 * `episode_files` row names them, `removeFile` for the row and the progress (the progress goes
 * even when no file was ever imported — `removeFile` deletes it either way), and the player
 * purge of its torrent index. The whole-cancel bookkeeping (`file.removed`, the removed stamp)
 * is deliberately not replayed: the item stays active on its remaining episodes.
 *
 * A still-downloading episode has no file row to name its payload or its torrent index, so both
 * resolve from the live torrent list: the payload is the one existing file under `DOWNLOADS_PATH`
 * (or its `anime/` landing folder) whose torrent name the shared matcher (`pickVideoIndex`)
 * answers for this episode, and the purge index is that same answer. Unresolvable — client
 * down, no client, no or several named files — skips with a warn; a refused purge stays pending
 * in `PlayerSessions`. Nothing here throws: the trim is already durable when this runs.
 */
const removeQueueEpisode = async (
  deps: CancelRemovalDeps,
  item: QueueItem,
  episodeNumber: number,
): Promise<number> => {
  try {
    const series = await deps.seriesRepo.findById(item.seriesId);
    if (series === null) return 0;
    const episodes = await deps.episodeRepo.listBySeries(item.seriesId, { season: item.season });
    const episode = episodes.find((row) => row.number === episodeNumber) ?? null;
    const file = episode?.file ?? null;
    // T65's attribution rule, scoped: a file another row imported is that row's to lose — this
    // cancel neither unlinks it, drops its progress nor purges its index. Unknown origin
    // (`null`, every row from before the column) is likewise never guessed at.
    if (file !== null && file.queueItemId !== item.id) return 0;
    const files = await torrentFilesOf(deps, item);

    let removed = 0;
    let dropProgress = episode !== null && file === null;
    if (episode !== null && file !== null) {
      if (!isInsideLibrary(deps.config.libraryPath, file.path)) {
        logger.warn(
          `cancel of ${item.id} episode ${episodeNumber}: ${file.path} is outside the library, left alone`,
        );
      } else {
        try {
          await unlinkEpisodeCopies(
            { logger, config: deps.config },
            file,
            `cancel of ${item.id}: series ${item.seriesId} S${episode.season}E${episode.number}`,
          );
          await deps.playerVerdicts?.forgetFiles([file.path, file.sourcePath]);
          removed = 1;
          dropProgress = true;
        } catch (error) {
          logger.warn(
            `cancel of ${item.id} episode ${episodeNumber}: could not remove ${file.path}: ${describe(error)}`,
          );
        }
      }
    } else if (episode !== null) {
      await unlinkPayloadByTorrentName(deps, item, episodeNumber, files);
    }
    if (dropProgress && episode !== null) await deps.episodeRepo.removeFile(episode.id);
    await purgeEpisodeIndex(deps, item, episodeNumber, files, file);
    return removed;
  } catch (error) {
    logger.warn(
      `cancel of ${item.id} episode ${episodeNumber}: could not clean that episode up: ${describe(error)}`,
    );
    return 0;
  }
};

/** The item's infohash normalised, or '' when the row names no torrent. */
const infoHashOf = (item: QueueItem): string =>
  item.infoHash === null ? '' : normaliseInfoHash(item.infoHash);

/** The torrent's live files; `null` (one warn) when the client cannot answer or is absent. */
const torrentFilesOf = async (
  deps: CancelRemovalDeps,
  item: QueueItem,
): Promise<readonly TorrentFile[] | null> => {
  const infoHash = infoHashOf(item);
  if (infoHash === '') return null;
  if (deps.transmission === null || deps.transmission === undefined) {
    logger.warn(
      `cancel of ${item.id}: no download client configured; cannot resolve the torrent index of ${infoHash} to purge`,
    );
    return null;
  }
  try {
    return await deps.transmission.listFiles(infoHash);
  } catch (error) {
    logger.warn(
      `cancel of ${item.id}: could not list the files of ${infoHash}: ${describe(error)}`,
    );
    return null;
  }
};

/**
 * The torrent index of one episode: the delete's own rule (`pickVideoIndex`) over the live file
 * list — the recorded `source_path` wins when there is a file row, else the episode the file
 * name numbers, and a one-video torrent needs neither. `null` when nothing resolves it.
 */
const torrentIndexOf = (
  files: readonly TorrentFile[],
  infoHash: string,
  sourcePath: string | null,
  season: number,
  episodeNumber: number,
  unlabeledBatch = false,
): number | null => {
  const torrent: PlayerTorrent = {
    hash: infoHash,
    name: '',
    percentDone: 1,
    files: files.map((entry) => ({
      index: entry.index,
      name: entry.name,
      length: entry.size,
      bytesCompleted: entry.bytesCompleted,
    })),
  };
  return pickVideoIndex(
    torrent,
    sourcePath,
    { episode: episodeNumber, season },
    { unlabeledBatch },
  );
};

const unlabeledBatchFor = async (deps: CancelRemovalDeps, item: QueueItem): Promise<boolean> => {
  if (deps.releases == null || item.releaseId === null) return false;
  const release = await deps.releases.findById(item.releaseId);
  return release !== null && isUnlabeledBatch(release.parsed);
};

/**
 * Without a file row, the payload still has a name: the torrent file the index rule answers for
 * this episode. Only an existing candidate under `DOWNLOADS_PATH` (its root, or the `anime/`
 * landing folder a pack downloads into) is unlinked; anything else is left alone.
 */
const unlinkPayloadByTorrentName = async (
  deps: CancelRemovalDeps,
  item: QueueItem,
  episodeNumber: number,
  files: readonly TorrentFile[] | null,
): Promise<void> => {
  const infoHash = infoHashOf(item);
  if (files === null || infoHash === '') return;
  const index = torrentIndexOf(
    files,
    infoHash,
    null,
    item.season,
    episodeNumber,
    await unlabeledBatchFor(deps, item),
  );
  const entry = index === null ? undefined : files.find((file) => file.index === index);
  if (entry === undefined) {
    logger.warn(
      `cancel of ${item.id} episode ${episodeNumber}: could not resolve its payload from the torrent files, leaving it`,
    );
    return;
  }
  const subject = `queue ${item.id} episode ${episodeNumber}`;
  for (const root of [deps.config.downloadsPath, join(deps.config.downloadsPath, 'anime')]) {
    const candidate = join(root, entry.name);
    if (!isInsideDownloads(deps.config.downloadsPath, candidate)) continue;
    if (!existsSync(candidate)) continue;
    if (!(await unlinkIfPresent(logger, candidate, 'payload', subject))) continue;
    await pruneEmptyDirectories(
      logger,
      { root: deps.config.downloadsPath, protected: [join(deps.config.downloadsPath, 'anime')] },
      [dirname(candidate)],
    );
  }
};

/** Purges the player's thumbnails of this episode's torrent index; skipped with a warn if unresolved. */
const purgeEpisodeIndex = async (
  deps: CancelRemovalDeps,
  item: QueueItem,
  episodeNumber: number,
  files: readonly TorrentFile[] | null,
  file: EpisodeFile | null,
): Promise<void> => {
  const infoHash = infoHashOf(item);
  if (deps.playerSessions === null || infoHash === '') return;
  const index =
    files === null
      ? null
      : torrentIndexOf(
          files,
          infoHash,
          file?.sourcePath ?? file?.path ?? null,
          item.season,
          episodeNumber,
          await unlabeledBatchFor(deps, item),
        );
  if (index === null) {
    logger.warn(
      `cancel of ${item.id} episode ${episodeNumber}: could not resolve its torrent index (hash ${infoHash}); skipping the player purge`,
    );
    return;
  }
  try {
    await deps.playerSessions.purgeTorrentIndex(infoHash, index);
  } catch (error) {
    logger.warn(
      `cancel of ${item.id} episode ${episodeNumber}: player purge of ${infoHash}/${index} failed: ${describe(error)}`,
    );
  }
};
