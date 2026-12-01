import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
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
import type { Series, SeriesUpdate } from '../db/types.js';
import { DownloadAllService } from '../downloads/download-all.service.js';
import { PLAYER_FILE_VERDICTS, PLAYER_SESSION_PORT } from '../player/player.port.js';
import type { PlayerFileVerdictPort, PlayerSessionPort } from '../player/player.port.js';
import { createSeries } from './series.create.js';
import type { SeriesDeps } from './series.deps.js';
import { downloadEpisode } from './series.download.js';
import type { EpisodePatch } from './series.episode.update.js';
import { validateEpisodePatch, writeEpisodeFlags } from './series.episode.update.js';
import type {
  CreateSeriesDto,
  EpisodeDownloadDto,
  EpisodeDto,
  SeriesDto,
  SeriesWithEpisodesDto,
  UpdateSeriesDto,
} from './series.dto.js';
import { completeEpisodeList, resolveRelations } from './series.read.js';
import { deleteEpisodeFile, removeSeries } from './series.removal.js';
import type { RemoveSeriesResultDto } from './series.removal.js';
import { toSeriesDto } from './series.mapper.js';
import { ANILIST_CLIENT } from './series.providers.js';
import type { AniListPort } from './series.providers.js';

export { UNKNOWN_FORMAT } from './series.create.js';
export { isInsideLibrary } from './series.removal.js';
export type { RemoveSeriesResultDto } from './series.removal.js';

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
 * No SQL in this file: only the repository ports from T1.1 are used. The use cases themselves live
 * in their own modules — `series.create`, `series.read`, `series.download` and the two
 * `series.removal.*` flows — and this class is the Nest-owned orchestration that injects them.
 */
@Injectable()
export class SeriesService {
  private readonly logger = new Logger(SeriesService.name);
  private readonly deps: SeriesDeps;

  constructor(
    @Inject(SERIES_REPOSITORY) seriesRepo: SeriesRepository,
    @Inject(EPISODE_REPOSITORY) episodeRepo: EpisodeRepository,
    @Inject(RELEASE_REPOSITORY) releaseRepo: ReleaseRepository,
    @Inject(QUEUE_REPOSITORY) queueRepo: QueueRepository,
    @Inject(ANILIST_CLIENT) aniList: AniListPort,
    @Inject(EVENT_PUBLISHER) publisher: EventPublisherPort,
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(DownloadAllService) downloadAll: DownloadAllService,
    /**
     * T47: the last player verdict of each library file. Optional because the tracker must work on
     * a stack without a player (and the specs build the service without one): absent means "nothing
     * was ever judged", never a failure.
     */
    @Optional()
    @Inject(PLAYER_FILE_VERDICTS)
    playerVerdicts: PlayerFileVerdictPort | null = null,
    /**
     * T52: the player's own copy of a deleted file. Optional for the same reason as the verdict
     * store above — a stack without a player has nothing to stop, and the delete still deletes.
     */
    @Optional()
    @Inject(PLAYER_SESSION_PORT)
    playerSessions: PlayerSessionPort | null = null,
  ) {
    this.deps = {
      seriesRepo,
      episodeRepo,
      releaseRepo,
      queueRepo,
      aniList,
      publisher,
      config,
      downloadAll,
      playerVerdicts,
      playerSessions,
      logger: this.logger,
    };
  }

  /** `POST /api/v1/series` (T2.2), plus the T9.18 automatic download and the T20.2 add modes. */
  async create(input: CreateSeriesDto): Promise<SeriesDto> {
    return createSeries(this.deps, input);
  }

  async list(filter: { monitored?: boolean } = {}): Promise<SeriesDto[]> {
    const series = await this.deps.seriesRepo.list({
      ...(filter.monitored === undefined ? {} : { monitored: filter.monitored }),
    });
    return series.map(toSeriesDto);
  }

  async get(id: number): Promise<SeriesWithEpisodesDto> {
    const series = await this.findSeriesOrThrow(id);
    const [episodes, relations] = await Promise.all([
      completeEpisodeList(this.deps, series),
      resolveRelations(this.deps, series),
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

    const updated = await this.deps.seriesRepo.update(id, changes);
    if (updated === null) throw new NotFoundException({ error: 'not_found' });
    return toSeriesDto(updated);
  }

  async listEpisodes(id: number, season?: number): Promise<EpisodeDto[]> {
    const series = await this.findSeriesOrThrow(id);
    // The api knows exactly one season per series (T9.15); another requested season is empty.
    if (season !== undefined && season !== series.seasonIndex) return [];
    return completeEpisodeList(this.deps, series);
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
    patch: EpisodePatch,
  ): Promise<EpisodeDto> {
    // Validation first: an invalid body is a 400 even when the series does not exist.
    const flags = validateEpisodePatch(patch);
    const series = await this.findSeriesOrThrow(id);
    return writeEpisodeFlags(this.deps, series, season, number, flags);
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

  /** `DELETE /api/v1/series/:id/episodes/:season/:number/file` (T20.1, T47, T52, T64). */
  async deleteEpisodeFile(id: number, season: number, number: number): Promise<void> {
    const series = await this.findSeriesOrThrow(id);
    await deleteEpisodeFile(this.deps, series, season, number);
  }

  /** `GET /api/v1/series/:id/episodes/:season/:number/download` (T9.17). */
  async download(seriesId: number, season: number, number: number): Promise<EpisodeDownloadDto> {
    const series = await this.findSeriesOrThrow(seriesId);
    return downloadEpisode(this.deps, series, season, number);
  }

  /** `DELETE /api/v1/series/:id?deleteFiles=` (T2.2, T25.3, T49). */
  async remove(id: number, deleteFiles: boolean): Promise<RemoveSeriesResultDto> {
    const series = await this.findSeriesOrThrow(id);
    return removeSeries(this.deps, series, deleteFiles);
  }

  private async findSeriesOrThrow(id: number): Promise<Series> {
    const series = await this.deps.seriesRepo.findById(id);
    if (series === null) throw new NotFoundException({ error: 'not_found' });
    return series;
  }
}
