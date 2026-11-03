import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DEFAULT_SCORE_PROFILE, mergeScoreProfile } from '@ravileal/anime-tracker-indexers';
import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import {
  DATABASE_CONTEXT,
  EPISODE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
  SETTINGS_REPOSITORY,
} from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import type {
  EpisodeRepository,
  ReleaseRepository,
  SeriesRepository,
  SettingsRepository,
} from '../db/ports.js';
import { readScoringProfile } from '../db/repositories/settings.repository.js';
import type { Release, Series } from '../db/types.js';
import { ReleaseDescriptionsService } from '../releases/release-descriptions.service.js';
import {
  ReleasesService,
  keepForSeriesTitle,
  scoringProfile,
  searchAliases,
} from '../releases/releases.service.js';
import {
  buildAttributes,
  mergeProfilePatches,
  profilesEqual,
  resolveProfile,
  toProfilePatch,
} from '../scoring/scoring.attributes.js';
import {
  buildPreview,
  readPreviewPages,
  resolvePreviewEpisode,
} from '../scoring/scoring.preview.js';
import { PREVIEW_DESCRIPTION_FETCHES } from '../scoring/scoring.service.js';
import type { ScoringDto, ScoringPreviewDto, ScoringProfilePatch } from './series.scoring.dto.js';

/**
 * `GET/PATCH/DELETE /api/v1/series/:id/scoring` and the series preview (tasks T9.11, T11.2).
 *
 * Reads are database-only (stored `releases` rows, never an indexer call), mirroring the coverage
 * endpoint. The effective profile is the series override over the one global profile over the
 * defaults; a PATCH stores **only the patch** so every key it does not name keeps inheriting the
 * global row, and DELETE clears the column so the series follows the global profile again.
 * Validation goes through `validateScoreProfile`, which reports every problem at once (400) and
 * persists nothing.
 */
@Injectable()
export class SeriesScoringService {
  private readonly logger = new Logger(SeriesScoringService.name);

  constructor(
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releaseRepo: ReleaseRepository,
    @Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository,
    @Inject(EPISODE_REPOSITORY) private readonly episodeRepo: EpisodeRepository,
    @Inject(DATABASE_CONTEXT) private readonly database: DatabaseContext,
    @Inject(ReleasesService) private readonly releaseSearch: ReleasesService,
    @Inject(ReleaseDescriptionsService)
    private readonly descriptions: ReleaseDescriptionsService,
  ) {}

  async get(seriesId: number): Promise<ScoringDto> {
    const series = await this.findSeriesOrThrow(seriesId);
    const [stored, global, releases] = await Promise.all([
      this.database.readStoredScoreProfile(seriesId),
      readScoringProfile(this.settings),
      this.releaseRepo.listBySeries(seriesId),
    ]);
    return this.toDto(series, stored, global, releases);
  }

  /** Persists only the keys the body names, merged over the keys the series already had. */
  async patch(seriesId: number, body: unknown): Promise<ScoringDto> {
    const series = await this.findSeriesOrThrow(seriesId);
    const patch = toProfilePatch(body);
    const [stored, global] = await Promise.all([
      this.database.readStoredScoreProfile(seriesId),
      readScoringProfile(this.settings),
    ]);

    const combined = mergeProfilePatches((stored as ScoringProfilePatch | null) ?? {}, patch);
    const base = resolveProfile(null, global).profile;
    // A patch that changes nothing over the global layer is not stored: the series keeps inheriting.
    const next = profilesEqual(mergeScoreProfile(base, combined), base) ? null : combined;

    // `score_profile` is typed as a complete profile for pre-T11.2 rows; this task stores the patch.
    const updated = await this.seriesRepo.update(seriesId, {
      scoreProfile: next as SeriesScoreProfile | null,
    });
    if (updated === null) throw new NotFoundException({ error: 'not_found' });

    const releases = await this.releaseRepo.listBySeries(seriesId);
    return this.toDto(series, next as SeriesScoreProfile | null, global, releases);
  }

  /** `DELETE`: clears the column so the series inherits the global profile again. */
  async remove(seriesId: number): Promise<void> {
    await this.findSeriesOrThrow(seriesId);
    const updated = await this.seriesRepo.update(seriesId, { scoreProfile: null });
    if (updated === null) throw new NotFoundException({ error: 'not_found' });
  }

  /**
   * Re-scores the series' stored releases with a candidate profile and persists nothing. The
   * candidate is merged over the effective profile and every row is re-parsed with the candidate's
   * value sets, so a changed pattern changes the preview exactly as a refresh would.
   *
   * T15.2: the answer is the download's own ranking for one episode (`?episode=`, or the next one
   * without a file), so `rows[0]` is the release the grab takes; the old per-episode block is gone.
   */
  async preview(
    seriesId: number,
    body: unknown,
    options: { season?: number; episode?: number } = {},
  ): Promise<ScoringPreviewDto> {
    const series = await this.findSeriesOrThrow(seriesId);
    // T14.3: the per-series preview searches once when the series has no stored row yet, exactly
    // like the global preview, so both screens answer about a feed somebody read.
    await this.releaseSearch.ensureStored(seriesId, { season: series.seasonIndex });

    const patch = toProfilePatch(body);
    const [stored, global, releases] = await Promise.all([
      this.database.readStoredScoreProfile(seriesId),
      readScoringProfile(this.settings),
      this.releaseRepo.listBySeries(seriesId),
    ]);

    // T9.11 + T14.2: the candidate is the profile the feed scores with — the derived title aliases
    // included — so a row the feed rejected for its title cannot look approved here.
    const base = scoringProfile({ scoreProfile: stored }, searchAliases(series), global);
    const candidate = mergeScoreProfile(base, patch);

    // T19.1: the preview ranks what the list serves. A row archived before the title gate existed
    // names another show, so it is neither ranked nor counted here; the gate reads the base aliases
    // so a preview patch cannot resurrect it.
    const served = keepForSeriesTitle(releases, base.aliases);

    // T15.2: the season the feed scores with (one tracked series owns one season, T9.15) and the
    // episode the download would work on — both are the scoring context of every row below.
    const season = options.season ?? series.seasonIndex;
    const episode = await resolvePreviewEpisode({
      series,
      requestedEpisode: options.episode,
      releases: served,
      episodes: this.episodeRepo,
    });

    // Level 2 (T17.2): the same walk the global preview and the refresh call — evidence first, the
    // pack file as decoration afterwards. One ranking, one page rule, three call sites.
    const reading = await readPreviewPages({
      releases: served,
      candidate,
      context: { season, episode },
      service: this.descriptions,
      budget: PREVIEW_DESCRIPTION_FETCHES,
    });
    this.logger.log(`preview series ${seriesId}: ${reading.logLine}`);

    const preview = buildPreview(
      served,
      candidate,
      { season, episode },
      reading.pages,
      reading.decoration,
    );
    return {
      ...preview,
      descriptionFetches: reading.stats.fetched,
      descriptionCacheHits: reading.stats.cached,
      descriptionFailures: reading.stats.failed,
      descriptionElapsedMs: reading.stats.elapsedMs,
    };
  }

  private toDto(
    series: Series,
    stored: SeriesScoreProfile | null,
    global: SeriesScoreProfile | null,
    releases: Release[],
  ): ScoringDto {
    const { profile, source } = resolveProfile(stored, global);
    // Counts describe the rows the list serves (T19.1): a stale row whose title names another show
    // is not a row of this series' screen, so it is not counted or summarised here.
    const served = keepForSeriesTitle(
      releases,
      scoringProfile({ scoreProfile: stored }, searchAliases(series), global).aliases,
    );
    return {
      seriesId: series.id,
      source,
      profile,
      defaults: mergeScoreProfile(DEFAULT_SCORE_PROFILE, {}),
      stored: stored !== null,
      attributes: buildAttributes(profile, served),
      releaseCount: served.length,
    };
  }

  private async findSeriesOrThrow(id: number): Promise<Series> {
    const series = await this.seriesRepo.findById(id);
    if (series === null) throw new NotFoundException({ error: 'not_found' });
    return series;
  }
}
