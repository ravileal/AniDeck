import { unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { normaliseInfoHash } from '@ravileal/anime-tracker-domain';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type { AppTopic, EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { DuplicateAnilistIdError } from '../db/errors.js';
import {
  EPISODE_REPOSITORY,
  QUEUE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
} from '../db/nest.providers.js';
import type {
  EpisodeRepository,
  QueueRepository,
  ReleaseRepository,
  SeriesRepository,
} from '../db/ports.js';
import type { Episode, QueueItemWithContext, Series, SeriesUpdate } from '../db/types.js';
import { queuePhaseOf } from '../db/types.js';
import { DownloadAllService } from '../downloads/download-all.service.js';
import type { AnimeMetadata } from '../metadata/index.js';
import { PLAYER_FILE_VERDICTS, PLAYER_SESSION_PORT } from '../player/player.port.js';
import type {
  PlayerFileVerdict,
  PlayerFileVerdictPort,
  PlayerSessionPort,
} from '../player/player.port.js';
import type {
  CreateSeriesDto,
  EpisodeDownloadDto,
  EpisodeDto,
  SeriesDto,
  SeriesWithEpisodesDto,
  SeriesRelationDto,
  UpdateSeriesDto,
} from './series.dto.js';
import type {
  FileRemovedPayload,
  MediaAddedPayload,
  SeriesRemovedPayload,
  TorrentAction,
} from './series.events.js';
import { fileRemovedKey, mediaAddedKey, seriesRemovedKey } from './series.events.js';
import { deriveAiring } from './series.airing.js';
import { buildEpisodeList, findEpisodeDownload } from './series.episodes.js';
import { toEpisodeFileDto, toSeriesDto, toSeriesRelationDto } from './series.mapper.js';
import { ANILIST_CLIENT } from './series.providers.js';
import type { AniListPort } from './series.providers.js';
import { resolveSeasonIndex } from './series.season.js';

/** `format` is non-nullable in `series`; AniList may omit it for a freshly announced entry. */
export const UNKNOWN_FORMAT = 'UNKNOWN';

/**
 * Answer of `DELETE /api/v1/series/:id` (T49).
 *
 * `deletedFiles` counts the library files this removal actually unlinked: every file of the series
 * when `deleteFiles=true` and the path is inside `LIBRARY_PATH`, and `0` for the default
 * `deleteFiles=false`, which never touches the disk. The screen prints the number so a removal
 * with files is visible instead of silent.
 */
export interface RemoveSeriesResultDto {
  deletedFiles: number;
}

/**
 * True when `target` is inside `libraryRoot` (lexical check, the path does not have to exist).
 * `DELETE ?deleteFiles=true` only ever unlinks paths that pass this test.
 */
export const isInsideLibrary = (libraryRoot: string, target: string): boolean => {
  if (target.trim() === '') return false;
  const root = resolve(libraryRoot);
  const absolute = resolve(target);
  const path = relative(root, absolute);
  return path !== '' && !path.startsWith('..') && !isAbsolute(path);
};

/** The torrent behind an episode's file; both fields are null when no queue row covers it. */
interface EpisodeTorrent {
  /** Lower-case, as the executor matches it against `torrent-get`. */
  infoHash: string | null;
  /** The queue row's uuid, the `download_id` of every hub event about that torrent. */
  downloadId: string | null;
  /**
   * The episodes that queue row names in its own season — what the torrent is known to back. Empty
   * when no row covers the episode, which is also the case that has nothing to keep alive.
   */
  episodes: readonly number[];
}

/**
 * The torrent that produced an episode's file. Reads the already-loaded download list, so callers
 * resolve every file from a single `listBySeriesWithContext`. The queue row's own hash wins over
 * the release's (the release FK can be nulled), and the release is the fallback for rows imported
 * before the hash was copied onto the queue item.
 */
const torrentForEpisode = (
  downloads: readonly QueueItemWithContext[],
  season: number,
  number: number,
): EpisodeTorrent => {
  const item = findEpisodeDownload(downloads, season, number)?.item;
  if (item === undefined) return { infoHash: null, downloadId: null, episodes: [] };
  const hash = item.infoHash ?? item.release?.infoHash ?? null;
  return {
    infoHash: hash === null ? null : normaliseInfoHash(hash),
    downloadId: item.id,
    episodes: item.episodes,
  };
};

/** True when the season still has a row of that number whose file sits in the library. */
const stillHasFile = (episodes: readonly Episode[], season: number, number: number): boolean =>
  episodes.some((row) => row.season === season && row.number === number && row.file !== null);

/**
 * Whether the torrent behind one removed file still has work in the library (T25.3).
 *
 * A season pack backs several episodes at once, so the file that just left decides nothing by
 * itself: the torrent is `keep` while any *sibling* episode the same queue row names still has a
 * file, and `remove` only once none is left. Siblings are read from the roster the row itself
 * declared, never from "every episode of the season" — an episode grabbed in a separate torrent
 * must not keep an unrelated pack alive. With no covering row there is no roster to consult and
 * nothing the executor can act on, so the verdict is `remove`.
 */
const packTorrentAction = (
  episodes: readonly Episode[],
  torrent: EpisodeTorrent,
  season: number,
  number: number,
): TorrentAction =>
  torrent.episodes.some((sibling) => sibling !== number && stillHasFile(episodes, season, sibling))
    ? 'keep'
    : 'remove';

/**
 * The `torrent_action` of every `file.removed` a series delete publishes (T25.3).
 *
 * The whole series is going away, so the grouping is only about the torrents: two files of the same
 * hash collapse into one client-side removal, and dropping the torrent after the first one would
 * make the second event re-remove something that is already gone. Every event of a hash is
 * therefore `keep` except the last, which is `remove`. A null hash is always `remove`: there is no
 * torrent to keep, and the executor skips it anyway.
 */
const seriesRemovalActions = (
  payloads: readonly Pick<FileRemovedPayload, 'info_hash'>[],
): TorrentAction[] => {
  const pendingByHash = new Map<string, number>();
  for (const payload of payloads) {
    if (payload.info_hash === null) continue;
    pendingByHash.set(payload.info_hash, (pendingByHash.get(payload.info_hash) ?? 0) + 1);
  }

  return payloads.map((payload) => {
    if (payload.info_hash === null) return 'remove';
    const pending = pendingByHash.get(payload.info_hash) ?? 1;
    pendingByHash.set(payload.info_hash, pending - 1);
    return pending > 1 ? 'keep' : 'remove';
  });
};

/**
 * Business logic of the tracking list endpoints (task T2.2).
 *
 * Contract points encoded here, not in the controller:
 * - persistence happens before publishing; a hub failure is logged and swallowed, because the
 *   event is best-effort in v1 and must never roll back a write the user already sees;
 * - one tracked item is one season (T9.15): `seasonIndex` is resolved from AniList's prequel chain
 *   before the row exists, and episodes are materialised for that season only;
 * - `DELETE ?deleteFiles=true` unlinks only paths inside `LIBRARY_PATH`; anything outside is
 *   logged and left on disk, but its database row still goes away with the series cascade.
 *
 * No SQL in this file: only the repository ports from T1.1 are used.
 */
@Injectable()
export class SeriesService {
  private readonly logger = new Logger(SeriesService.name);

  constructor(
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
    @Inject(EPISODE_REPOSITORY) private readonly episodeRepo: EpisodeRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releaseRepo: ReleaseRepository,
    @Inject(QUEUE_REPOSITORY) private readonly queueRepo: QueueRepository,
    @Inject(ANILIST_CLIENT) private readonly aniList: AniListPort,
    @Inject(EVENT_PUBLISHER) private readonly publisher: EventPublisherPort,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DownloadAllService) private readonly downloadAll: DownloadAllService,
    /**
     * T47: the last player verdict of each library file. Optional because the tracker must work on
     * a stack without a player (and the specs build the service without one): absent means "nothing
     * was ever judged", never a failure.
     */
    @Optional()
    @Inject(PLAYER_FILE_VERDICTS)
    private readonly playerVerdicts: PlayerFileVerdictPort | null = null,
    /**
     * T52: the player's own copy of a deleted file. Optional for the same reason as the verdict
     * store above — a stack without a player has nothing to stop, and the delete still deletes.
     */
    @Optional()
    @Inject(PLAYER_SESSION_PORT)
    private readonly playerSessions: PlayerSessionPort | null = null,
  ) {}

  /**
   * `POST /api/v1/series` (task T2.2), plus the T9.18 automatic download.
   *
   * The response is 201 as soon as the row, the episodes and `media.added` are durable: the
   * automatic download is launched in the background and **never** awaited. Indexer time therefore
   * is not part of the add, and a failed search/grab is logged, never surfaced as a failed add —
   * the series the user just created stays created.
   */
  async create(input: CreateSeriesDto): Promise<SeriesDto> {
    const anilistId = input.anilistId;
    if (!Number.isInteger(anilistId) || anilistId < 1) {
      throw new BadRequestException('anilistId must be a positive integer');
    }

    // Friendly 409 before spending an AniList call; the unique index still wins the race.
    if (await this.seriesRepo.findByAnilistId(anilistId)) {
      throw new ConflictException({ error: 'already_tracked' });
    }

    const media = await this.aniList.getById(anilistId);
    if (media === null) throw new NotFoundException({ error: 'anilist_not_found' });

    const monitored = input.mode === undefined ? (input.monitored ?? true) : input.mode !== 'none';
    const autoDownload =
      input.mode === undefined ? (input.autoDownload ?? true) : input.mode !== 'none';
    // `future` follows the airing scan, so only `all` sweeps the backlog at add time. Without a
    // mode the T9.18 behaviour is unchanged: the sweep follows `autoDownload`.
    const sweepBacklog = input.mode === undefined ? autoDownload : input.mode === 'all';
    const rootFolder = this.resolveRootFolder(input.rootFolder, media);
    // Identity before persistence (T9.15): the season is an input of the row, never a later guess.
    const seasonIndex = await resolveSeasonIndex(this.aniList, media.anilistId);
    // Airing state from the payload already in hand (T10.1): no extra AniList call, and the add
    // persists the same derivation the T10.2 scan will refresh later.
    const airing = deriveAiring(media);

    let created: Series;
    try {
      created = await this.seriesRepo.create({
        anilistId: media.anilistId,
        malId: media.malId,
        titleRomaji: media.titleRomaji,
        titleEnglish: media.titleEnglish,
        titleNative: media.titleNative,
        synonyms: media.synonyms,
        format: media.format ?? UNKNOWN_FORMAT,
        year: media.year,
        episodesTotal: media.episodesTotal,
        rootFolder,
        monitored,
        autoDownload,
        coverImage: media.coverImage,
        // T37 F5: the wide artwork the TV series page paints, straight from the same payload.
        bannerImage: media.bannerImage,
        // The "Plex-like" info block: genre chips, the main studio and the score badge, from the
        // same AniList answer the add already holds.
        genres: media.genres ?? [],
        studios: media.studios ?? [],
        averageScore: media.averageScore ?? null,
        description: media.description ?? null,
        seasonIndex,
        airingStatus: airing.airingStatus,
        nextEpisodeNumber: airing.nextEpisodeNumber,
        nextEpisodeAt: airing.nextEpisodeAt,
      });
    } catch (error) {
      if (error instanceof DuplicateAnilistIdError) {
        throw new ConflictException({ error: 'already_tracked' });
      }
      throw error;
    }

    await this.materialiseEpisodes(created.id, media.episodesTotal, monitored, created.seasonIndex);

    await this.publish<MediaAddedPayload>(
      'media.added',
      {
        event: 'SeriesAdd',
        title: created.titleRomaji,
        series_id: created.id,
        anilist_id: created.anilistId,
        path: created.rootFolder,
      },
      mediaAddedKey(created.id),
    );

    // T9.18: the queue fills in the background; the add never waits for the indexers. T20.2:
    // `future` deliberately skips this sweep and leaves the backlog to the airing scan.
    if (sweepBacklog) {
      void this.downloadAll.run(created.id).catch((error: unknown) => {
        this.logger.warn(`auto download for series ${created.id} failed: ${describe(error)}`);
      });
    }

    return toSeriesDto(created);
  }

  async list(filter: { monitored?: boolean } = {}): Promise<SeriesDto[]> {
    const series = await this.seriesRepo.list({
      ...(filter.monitored === undefined ? {} : { monitored: filter.monitored }),
    });
    return series.map(toSeriesDto);
  }

  async get(id: number): Promise<SeriesWithEpisodesDto> {
    const series = await this.findSeriesOrThrow(id);
    const [episodes, relations] = await Promise.all([
      this.completeEpisodeList(series),
      this.resolveRelations(series),
    ]);
    return {
      ...toSeriesDto(series),
      episodes,
      relations,
    };
  }

  async update(id: number, patch: UpdateSeriesDto): Promise<SeriesDto> {
    const changes: SeriesUpdate = {};
    if (patch.monitored !== undefined) changes.monitored = patch.monitored;
    if (patch.autoDownload !== undefined) changes.autoDownload = patch.autoDownload;
    if (patch.titleRomaji !== undefined) {
      const title = patch.titleRomaji.trim();
      if (title === '') throw new BadRequestException('titleRomaji must not be empty');
      changes.titleRomaji = title;
    }

    if (Object.keys(changes).length === 0) {
      return toSeriesDto(await this.findSeriesOrThrow(id));
    }

    const updated = await this.seriesRepo.update(id, changes);
    if (updated === null) throw new NotFoundException({ error: 'not_found' });
    return toSeriesDto(updated);
  }

  async listEpisodes(id: number, season?: number): Promise<EpisodeDto[]> {
    const series = await this.findSeriesOrThrow(id);
    // The api knows exactly one season per series (T9.15); another requested season is empty.
    if (season !== undefined && season !== series.seasonIndex) return [];
    return this.completeEpisodeList(series);
  }

  /**
   * `PATCH /api/v1/series/:id/episodes/:season/:number` (T20.1, T45).
   *
   * Two independent flags share the route: `monitored` (the stopwatch that follows future
   * releases) and `watched` (the user's own "assistido" marker, which is not the same fact as
   * "downloaded"). At least one has to be present, and each value has to be a boolean.
   *
   * The row has to exist in the complete list the screen sees, so an out-of-season number is a 404
   * just like an unknown episode. A synthetic row has no persisted id — there is nothing to write
   * and the api never invents one — so it answers 409 `synthetic`. The updated row, re-read from
   * the same complete list, is the answer: the client never has to guess the derived status.
   */
  async updateEpisode(
    id: number,
    season: number,
    number: number,
    patch: { monitored?: unknown; watched?: unknown },
  ): Promise<EpisodeDto> {
    if (patch.monitored === undefined && patch.watched === undefined) {
      throw new BadRequestException('monitored or watched must be a boolean');
    }
    if (patch.monitored !== undefined && typeof patch.monitored !== 'boolean') {
      throw new BadRequestException('monitored must be a boolean');
    }
    if (patch.watched !== undefined && typeof patch.watched !== 'boolean') {
      throw new BadRequestException('watched must be a boolean');
    }

    const series = await this.findSeriesOrThrow(id);
    const before = await this.completeEpisodeList(series);
    const row = before.find((episode) => episode.season === season && episode.number === number);
    if (row === undefined) throw new NotFoundException({ error: 'not_found' });
    if (row.id === null) throw new ConflictException({ error: 'synthetic' });

    if (patch.monitored !== undefined) {
      await this.episodeRepo.setMonitored(row.id, patch.monitored);
    }
    if (patch.watched !== undefined) {
      await this.episodeRepo.setWatched(row.id, patch.watched);
    }

    const after = await this.completeEpisodeList(series);
    const updated = after.find((episode) => episode.season === season && episode.number === number);
    if (updated === undefined) throw new NotFoundException({ error: 'not_found' });
    return updated;
  }

  /** The monitor-only spelling the existing callers and tests use (T20.1). */
  updateEpisodeMonitored(
    id: number,
    season: number,
    number: number,
    monitored: unknown,
  ): Promise<EpisodeDto> {
    return this.updateEpisode(id, season, number, { monitored });
  }

  /**
   * `DELETE /api/v1/series/:id/episodes/:season/:number/file` (T20.1, hardened by T47).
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
  async deleteEpisodeFile(id: number, season: number, number: number): Promise<void> {
    const series = await this.findSeriesOrThrow(id);
    const episodes = await this.episodeRepo.listBySeries(id);
    const episode = episodes.find((row) => row.season === season && row.number === number);
    if (episode === undefined || episode.file === null) {
      throw new NotFoundException({ error: 'not_found' });
    }

    const file = episode.file;
    if (!isInsideLibrary(this.config.libraryPath, file.path)) {
      throw new ConflictException({ error: 'outside_library' });
    }

    // Resolve the torrent before the row goes away: `file.removed` carries it so the executor can
    // remove the torrent from the client and the next grab of the same release downloads again.
    const downloads = await this.queueRepo.listBySeriesWithContext(series.id);
    const torrent = torrentForEpisode(downloads, episode.season, episode.number);

    try {
      await unlink(file.path);
      this.logger.log(
        `episode file delete: unlinked ${file.path} (series ${series.id} S${episode.season}E${episode.number})`,
      );
    } catch (error) {
      // A row can outlive its file (manual cleanup); ENOENT still means "removed".
      if (!isMissingFileError(error)) throw error;
      this.logger.log(
        `episode file delete: ${file.path} was already gone (ENOENT), counted as removed (series ${series.id} S${episode.season}E${episode.number})`,
      );
    }

    // T47: one transaction — the file row, `has_file` and the progress row are one fact, and a
    // failure between them would leave the database claiming a file the user just deleted.
    await this.episodeRepo.removeFile(episode.id);
    // The player's verdict about a file that no longer exists must not survive the removal.
    this.playerVerdicts?.forgetFiles([file.path, file.sourcePath]);
    // T52: the player also kept its own copy — session and cached HLS. It is told to drop it in the
    // same flow; an unreachable player leaves the stop pending and never fails the delete.
    await this.releasePlayerSessions([file.path, file.sourcePath], `episode ${episode.id}`);
    await this.afterFileRemoved(series.id, episode.season, episode.number);

    // Re-read after the writes above: the sibling verdict has to see the row that just lost its
    // file, so a pack of two that lost both episodes answers `remove`, not `keep` (T25.3).
    const remaining = await this.episodeRepo.listBySeries(series.id);
    // T64: the golden rule of the episode controls, enforced where it can be. The screens ask "is it
    // over?" after every removal and only take the card out on a yes, so a `204` may never describe a
    // row that still has a file — that contradiction is exactly the "deleted episode still plays" the
    // user reported. A write that did not clear the row is a 500, not a success.
    if (stillHasFile(remaining, episode.season, episode.number)) {
      this.logger.error(
        `episode file delete: ${file.path} is gone but episode ${episode.id} still reports a file (series ${series.id} S${episode.season}E${episode.number})`,
      );
      throw new InternalServerErrorException({ error: 'file_not_removed' });
    }
    const torrentAction = packTorrentAction(remaining, torrent, episode.season, episode.number);

    await this.publish<FileRemovedPayload>(
      'file.removed',
      {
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
      fileRemovedKey(file.id),
    );
  }

  /**
   * Tells the player to drop its copy of files a delete just removed (T52).
   *
   * Never throws and never changes the answer of the delete: the user's file is gone either way, and
   * an unreachable player only leaves the stop pending (retried on the next cycle). A stack without a
   * player has nothing to stop and skips the call entirely.
   */
  private async releasePlayerSessions(
    paths: readonly (string | null | undefined)[],
    subject: string,
  ): Promise<void> {
    if (this.playerSessions === null) return;
    try {
      const answer = await this.playerSessions.releaseSessions(paths);
      this.logger.log(
        `episode file delete: player stopped ${answer.stopped} session(s) for ${subject}` +
          (answer.incomplete ? ` (${answer.pending} still pending)` : ''),
      );
    } catch (error) {
      this.logger.warn(`could not stop the player session of ${subject}: ${describe(error)}`);
    }
  }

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
  private async afterFileRemoved(seriesId: number, season: number, number: number): Promise<void> {
    try {
      const items = await this.queueRepo.listBySeriesWithContext(seriesId);
      for (const item of items) {
        if (item.season !== season || !item.episodes.includes(number)) continue;
        if (item.state !== 'imported' && item.state !== 'failed') continue;
        await this.queueRepo.markEpisodeRemoved(item.id, number);
      }

      const dropped = await this.queueRepo.unblockSeries(seriesId, 'target_exists');
      if (dropped > 0) {
        this.logger.log(
          `episode file removed: dropped ${dropped} target_exists refusal(s) of series ${seriesId}`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `could not record the removal of series ${seriesId} episode ${number}: ${message}`,
      );
    }
  }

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
  async remove(id: number, deleteFiles: boolean): Promise<RemoveSeriesResultDto> {
    const series = await this.findSeriesOrThrow(id);
    const episodes = await this.episodeRepo.listBySeries(id);
    const files = episodes.flatMap((episode) =>
      episode.file === null ? [] : [{ episode, file: episode.file }],
    );

    // The queue rows die with the series cascade below, so resolve each file's torrent now, from
    // one read of the list, and let every `file.removed` carry the hash of the download behind it.
    const downloads = await this.queueRepo.listBySeriesWithContext(series.id);

    const unlinked: { payload: Omit<FileRemovedPayload, 'torrent_action'>; fileId: number }[] = [];
    if (deleteFiles) {
      for (const { episode, file } of files) {
        if (!isInsideLibrary(this.config.libraryPath, file.path)) {
          this.logger.warn(
            `refusing to delete ${file.path}: outside LIBRARY_PATH (${this.config.libraryPath})`,
          );
          continue;
        }
        try {
          await unlink(file.path);
        } catch (error) {
          // A row can outlive its file (manual cleanup); ENOENT still means "removed".
          if (!isMissingFileError(error)) {
            this.logger.warn(`could not unlink ${file.path}: ${describe(error)}`);
            continue;
          }
        }
        const torrent = torrentForEpisode(downloads, episode.season, episode.number);
        unlinked.push({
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
        });
      }
    }

    await this.seriesRepo.delete(id);

    // T52: the player kept its own copy of every file this removal unlinked; it is told to drop them
    // too, so "play" cannot start a file the user just deleted with the whole series.
    await this.releasePlayerSessions(
      unlinked.flatMap((entry) => [entry.payload.path, entry.payload.torrent_path]),
      `series ${series.id}`,
    );

    const actions = seriesRemovalActions(unlinked.map((entry) => entry.payload));
    for (const [index, entry] of unlinked.entries()) {
      await this.publish<FileRemovedPayload>(
        'file.removed',
        { ...entry.payload, torrent_action: actions[index] ?? 'remove' },
        fileRemovedKey(entry.fileId),
      );
    }
    await this.publish<SeriesRemovedPayload>(
      'series.removed',
      {
        event: 'SeriesDelete',
        title: series.titleRomaji,
        series_id: series.id,
        path: series.rootFolder,
        deleted_files: deleteFiles,
      },
      seriesRemovedKey(series.id),
    );

    return { deletedFiles: unlinked.length };
  }

  /**
   * Relations for the detail screen (task T9.3). Metadata is best-effort: a missing/outage call
   * yields `[]` so the series payload (and its episodes) still answers 200. The library is small,
   * so `list()` is a cheap way to mark the related entries the user already tracks.
   */
  private async resolveRelations(series: Series): Promise<SeriesRelationDto[]> {
    let media: AnimeMetadata | null;
    try {
      media = await this.aniList.getById(series.anilistId);
    } catch (error) {
      this.logger.warn(
        `could not load AniList relations for series ${series.id}: ${describe(error)}`,
      );
      return [];
    }
    if (media === null) return [];

    const tracked = new Map((await this.seriesRepo.list()).map((row) => [row.anilistId, row.id]));
    return media.relations.map((relation) =>
      toSeriesRelationDto(relation, tracked.get(relation.anilistId) ?? null),
    );
  }

  /**
   * `GET /api/v1/series/:id/episodes/:season/:number/download` (task T9.17).
   *
   * Reads the queue rows once and picks the newest active item covering the episode, falling back
   * to the newest in any state: that is how an imported episode still shows the torrent that
   * produced its file. A row whose `release_id` was nulled answers `torrent: null` instead of
   * inventing provenance, and no covering row is a 404 `no_download`.
   */
  async download(seriesId: number, season: number, number: number): Promise<EpisodeDownloadDto> {
    const series = await this.findSeriesOrThrow(seriesId);
    const downloads = await this.queueRepo.listBySeriesWithContext(series.id);
    const match = findEpisodeDownload(downloads, season, number);
    if (match === null) throw new NotFoundException({ error: 'no_download' });

    const item = match.item;
    const [transitions, rows] = await Promise.all([
      this.queueRepo.listTransitions(item.id),
      this.episodeRepo.listBySeries(series.id),
    ]);
    const row = rows.find((episode) => episode.season === season && episode.number === number);

    return {
      queueItemId: item.id,
      state: item.state,
      phase: queuePhaseOf(item.state, item.prepareState ?? null),
      prepareError: item.prepareError ?? null,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      pack: item.episodes.length > 1,
      season: item.season,
      episodes: [...item.episodes],
      torrent:
        item.release === null
          ? null
          : {
              indexer: item.release.indexer,
              title: item.release.title,
              guid: item.release.guid,
              infoHash: item.release.infoHash,
              size: item.release.size,
              seeders: item.release.seeders,
              category: item.release.category,
              publishedAt: item.release.publishedAt,
              score: item.release.score,
              verdict: item.release.verdict,
            },
      transitions: transitions.map((transition) => ({
        from: transition.from,
        to: transition.to,
        at: transition.at,
      })),
      file: row?.file === null || row?.file === undefined ? null : toEpisodeFileDto(row.file),
    };
  }

  /**
   * The complete episode list of the series' one season (tasks T9.10, T9.15, T9.17): persisted
   * rows unioned with the numbers a persisted same-season release proves exist, enriched with the
   * AniList schedule and the queue rows behind each episode. Called once per detail request so
   * `GET /series/:id` and `GET /series/:id/episodes` can never disagree; it reads only, never
   * materialises a row.
   */
  private async completeEpisodeList(series: Series): Promise<EpisodeDto[]> {
    const [rows, releases, downloads, airDates] = await Promise.all([
      this.episodeRepo.listBySeries(series.id),
      // T18.7: the episode list is not a price read, so it must stay on the stored rows. It reads
      // only their `parsed` (`namedNumbers` ← `parsedEpisodes`, `belongsToSeason` ← `parsedSeason`);
      // no verdict, score or reason reaches `GET /series/:id`. A rule change therefore cannot make
      // this list stale, and `ReleasesService` must not be injected here to "fix" it a second time.
      this.releaseRepo.listBySeries(series.id),
      this.queueRepo.listBySeriesWithContext(series.id),
      this.loadAirDates(series),
    ]);
    return buildEpisodeList(rows, releases, series.episodesTotal, {
      seriesId: series.id,
      monitored: series.monitored,
      season: series.seasonIndex,
      airDates,
      downloads,
      // T10.1 state, so a season whose count AniList does not know keeps the episodes it is about
      // to have on the list instead of stopping at the last release (T9.10 rule 4).
      airingStatus: series.airingStatus,
      nextEpisodeNumber: series.nextEpisodeNumber,
      // T20.1: the screen's clock, read here so the builder stays pure.
      now: new Date().toISOString(),
      // T47: what the player said about each file on its last probe (empty on a player-less stack).
      playerVerdicts: this.playerVerdictsOf(rows),
    });
  }

  /**
   * The last player verdict of every persisted row's library file (T47), read once per list so a
   * row costs no probe. A row without a file, or a stack without a player, contributes nothing —
   * "never judged" must stay distinct from "judged and failed".
   */
  private playerVerdictsOf(rows: readonly Episode[]): Map<number, PlayerFileVerdict> {
    const verdicts = new Map<number, PlayerFileVerdict>();
    if (this.playerVerdicts === null) return verdicts;
    for (const row of rows) {
      const path = row.file?.path;
      if (path === undefined || path === null) continue;
      const verdict = this.playerVerdicts.verdictFor(path);
      if (verdict !== null) verdicts.set(row.number, verdict);
    }
    return verdicts;
  }

  /**
   * AniList's airing schedule for the series, or `{}` on any failure. One call per listing (the
   * client caches it for 30 minutes) — never one per episode or per row, and an AniList outage
   * degrades the dates to `null` instead of failing the episode list.
   */
  private async loadAirDates(series: Series): Promise<Record<number, string>> {
    try {
      const media = await this.aniList.getById(series.anilistId);
      return media?.airDates ?? {};
    } catch (error) {
      this.logger.warn(
        `could not load AniList air dates for series ${series.id}: ${describe(error)}`,
      );
      return {};
    }
  }

  private async materialiseEpisodes(
    seriesId: number,
    episodesTotal: number | null,
    monitored: boolean,
    season: number,
  ): Promise<void> {
    const total = Math.max(0, Math.trunc(episodesTotal ?? 0));
    if (total === 0) return;

    await this.episodeRepo.createMany(
      seriesId,
      Array.from({ length: total }, (_unused, index) => ({
        season,
        number: index + 1,
        title: null,
        airDate: null,
        monitored,
      })),
    );
  }

  private resolveRootFolder(rootFolder: string | undefined, media: AnimeMetadata): string {
    const explicit = rootFolder?.trim();
    return explicit !== undefined && explicit !== ''
      ? explicit
      : join(this.config.libraryPath, media.titleRomaji);
  }

  private async findSeriesOrThrow(id: number) {
    const series = await this.seriesRepo.findById(id);
    if (series === null) throw new NotFoundException({ error: 'not_found' });
    return series;
  }

  /**
   * Best-effort publish: the write is already durable, so a hub outage must not turn a successful
   * add/delete into a 5xx (documented v1 decision, task T2.2 requirement).
   */
  private async publish<T>(topic: AppTopic, payload: T, idempotencyKey: string): Promise<void> {
    try {
      await this.publisher.publish(topic, payload, { idempotencyKey });
    } catch (error) {
      this.logger.error(`could not publish ${topic} (${idempotencyKey}): ${describe(error)}`);
    }
  }
}

const isMissingFileError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
