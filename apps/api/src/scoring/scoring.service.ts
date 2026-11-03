import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DEFAULT_SCORE_PROFILE, mergeScoreProfile } from '@ravileal/anime-tracker-indexers';
import type { ScoringValueSets, SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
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
import {
  clearScoringProfile,
  parseScoringProfile,
  readScoringProfile,
  SCORING_PROFILE_KEY,
  writeScoringProfile,
} from '../db/repositories/settings.repository.js';
import type { ScoringDto, ScoringPreviewDto } from '../series/series.scoring.dto.js';
import { ReleaseDescriptionsService } from '../releases/release-descriptions.service.js';
import {
  ReleasesService,
  keepForSeriesTitle,
  scoringProfile,
  searchAliases,
} from '../releases/releases.service.js';
import { buildAttributes, resolveProfile, toProfilePatch } from './scoring.attributes.js';
import { buildPreview, readPreviewPages, resolvePreviewEpisode } from './scoring.preview.js';

/** Pages a single preview may read: a preview must answer fast, so it gets half a refresh budget. */
export const PREVIEW_DESCRIPTION_FETCHES = 10;

/**
 * The global row without the four pre-T12.1 alias arrays (T12.2). They are derived from
 * `values.sets`, so storing them adds nothing — and an alias array the new list no longer carries
 * would be read back as an empty set (or, being empty, fail validation). One criterion list, stored
 * exactly as edited.
 */
const withoutLegacyAliases = (profile: SeriesScoreProfile): SeriesScoreProfile => ({
  ...profile,
  values: {
    sets: profile.values.sets,
    seederTiers: profile.values.seederTiers,
  } as ScoringValueSets,
});

/** The one profile every series inherits (task T11.2), stored under `scoring.profile`. */
@Injectable()
export class ScoringService {
  private readonly logger = new Logger(ScoringService.name);

  constructor(
    @Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository,
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releaseRepo: ReleaseRepository,
    @Inject(EPISODE_REPOSITORY) private readonly episodeRepo: EpisodeRepository,
    @Inject(DATABASE_CONTEXT) private readonly database: DatabaseContext,
    @Inject(ReleaseDescriptionsService)
    private readonly descriptions: ReleaseDescriptionsService,
    @Inject(ReleasesService) private readonly releaseSearch: ReleasesService,
  ) {}

  /**
   * The global profile. There is no single series to count against, so `seriesId` is `null`, every
   * attribute count is `0` and `stored` reports whether the settings row exists at all.
   */
  async get(): Promise<ScoringDto> {
    const raw = await this.settings.get(SCORING_PROFILE_KEY);
    const global = parseScoringProfile(raw);
    const { profile, source } = resolveProfile(null, global);
    return {
      seriesId: null,
      source,
      profile,
      defaults: mergeScoreProfile(DEFAULT_SCORE_PROFILE, {}),
      stored: raw !== null,
      attributes: buildAttributes(profile, []),
      releaseCount: 0,
    };
  }

  /**
   * Merges the validated body over the stored global profile and writes the complete profile.
   * A patch therefore changes only the keys it names; nothing may go behind the defaults.
   */
  async patch(body: unknown): Promise<ScoringDto> {
    const patch = toProfilePatch(body, 'invalid_profile');
    const current = await readScoringProfile(this.settings);
    const next = mergeScoreProfile(current ?? DEFAULT_SCORE_PROFILE, patch);
    await writeScoringProfile(this.settings, withoutLegacyAliases(next));
    return this.get();
  }

  /** `DELETE`: back to `DEFAULT_SCORE_PROFILE`, idempotent. */
  async remove(): Promise<void> {
    await clearScoringProfile(this.settings);
  }

  /**
   * Re-scores one series' stored releases with `profile` merged over that series' effective
   * profile (series override over global over defaults). Persists nothing and needs a real series:
   * a preview is always measured against stored rows.
   *
   * T15.2: the answer is the download's own ranking for one episode — `episode` from the body, or
   * the one the automatic download would work on next — so the first row is the release the grab
   * takes. The earlier per-episode block (`episodePreview`) is gone: it was a second ranking beside
   * the table, and the two disagreed.
   */
  async preview(body: unknown): Promise<ScoringPreviewDto> {
    const record =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const seriesId = record['seriesId'];
    if (typeof seriesId !== 'number' || !Number.isInteger(seriesId) || seriesId < 1) {
      throw new BadRequestException({ error: 'invalid_series_id' });
    }
    const requestedEpisode = requestedEpisodeOf(record['episode']);

    const series = await this.seriesRepo.findById(seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });

    // T14.3: a series whose queue was never filled has nothing to re-score, so the preview asks the
    // indexers once before it answers. Any stored row keeps the preview a pure read.
    await this.releaseSearch.ensureStored(seriesId, { season: series.seasonIndex });

    const patch =
      record['profile'] === undefined ? {} : toProfilePatch(record['profile'], 'invalid_profile');
    const [stored, global, storedReleases] = await Promise.all([
      this.database.readStoredScoreProfile(seriesId),
      readScoringProfile(this.settings),
      this.releaseRepo.listBySeries(seriesId),
    ]);

    // Same base profile the feed scores with, derived title aliases included (T9.11/T14.2).
    const base = scoringProfile({ scoreProfile: stored }, searchAliases(series), global);
    const candidate = mergeScoreProfile(base, patch);

    // The preview answers about the rows the list serves (T19.1): a row archived before the title
    // gate existed names another show and must not be ranked, counted or described here either. The
    // gate reads the base aliases, not the patched ones: a preview edit must not resurrect a row the
    // series itself does not name.
    const releases = keepForSeriesTitle(storedReleases, base.aliases);

    // The episode comes first: it is the context every row is scored with, so the ranking below is
    // the download's ranking and not a context-free one.
    const episode = await resolvePreviewEpisode({
      series,
      requestedEpisode,
      releases,
      episodes: this.episodeRepo,
    });

    // Level 2 (T17.2): one walk, evidence first. The page of the row that could still change the
    // answer is bought, its evidence is priced into that row, and the list is re-ranked until a page
    // changes nothing. The pages read only to name a pack's file are resolved afterwards, for the
    // rows on screen, under what is left of the same budget — and never reach the parser.
    const reading = await readPreviewPages({
      releases,
      candidate,
      // Same context the feed scores with: one tracked series owns one season (T9.15), and the
      // total lets that gate read a cross-season number as continuity (T18.3).
      context: {
        season: series.seasonIndex,
        episode,
        episodesTotal: series.episodesTotal ?? undefined,
      },
      service: this.descriptions,
      budget: PREVIEW_DESCRIPTION_FETCHES,
    });
    this.logger.log(`preview series ${series.id}: ${reading.logLine}`);

    const preview = buildPreview(
      releases,
      candidate,
      { season: series.seasonIndex, episode, episodesTotal: series.episodesTotal ?? undefined },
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
}

/**
 * The optional `episode` of a preview body: `undefined` when absent, a positive integer otherwise,
 * `400 invalid_episode` for anything else. No upper bound: asking about episode 900 of a 12-episode
 * show is a legitimate (empty) answer, not a bad request.
 */
const requestedEpisodeOf = (value: unknown): number | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new BadRequestException({ error: 'invalid_episode' });
  }
  return value;
};
