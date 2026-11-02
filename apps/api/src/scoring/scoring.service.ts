import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  DEFAULT_SCORE_PROFILE,
  mergeScoreProfile,
  needsDescription,
  parseRelease,
} from '@ravileal/anime-tracker-indexers';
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
import {
  canReadDescription,
  ReleaseDescriptionsService,
} from '../releases/release-descriptions.service.js';
import type { DescriptionCandidate } from '../releases/release-descriptions.service.js';
import { ReleasesService, scoringProfile, searchAliases } from '../releases/releases.service.js';
import { buildAttributes, resolveProfile, toProfilePatch } from './scoring.attributes.js';
import { resolveEpisodePreview } from './scoring.episode-preview.js';
import { buildPreview } from './scoring.preview.js';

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
   * T14.2 adds the decision the automatic download takes: for an episode-carrying format the answer
   * also names the release the grab would choose for one episode — the `episode` in the body, or
   * the next one without a file when the body names none.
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
    const [stored, global, releases] = await Promise.all([
      this.database.readStoredScoreProfile(seriesId),
      readScoringProfile(this.settings),
      this.releaseRepo.listBySeries(seriesId),
    ]);

    // Same base profile the feed scores with, derived title aliases included (T9.11/T14.2).
    const candidate = mergeScoreProfile(
      scoringProfile({ scoreProfile: stored }, searchAliases(series), global),
      patch,
    );

    // Level 2 (T14.1): read the pages the candidate's criteria need, capped and cache-first, then
    // score with them. Rows without a page keep the title-only parse, exactly like the feed does.
    const candidates: DescriptionCandidate[] = [];
    for (const release of releases) {
      const parsed = parseRelease(release.title, candidate.values, release.category);
      if (!needsDescription(parsed, candidate.values)) continue;
      const entry = {
        url: release.guid,
        indexer: release.indexer as DescriptionCandidate['indexer'],
      };
      if (canReadDescription(entry)) candidates.push(entry);
    }
    const described =
      candidates.length === 0
        ? null
        : await this.descriptions.describe(candidates, {
            maxFetches: PREVIEW_DESCRIPTION_FETCHES,
          });

    const descriptions = described?.descriptions ?? new Map();
    // Same context the feed scores with: one tracked series owns one season (T9.15).
    const preview = buildPreview(releases, candidate, { season: series.seasonIndex }, descriptions);
    const episodePreview = await resolveEpisodePreview({
      series,
      candidate,
      requestedEpisode,
      releases,
      descriptions,
      episodes: this.episodeRepo,
    });
    return {
      ...preview,
      episodePreview,
      descriptionFetches: described?.stats.fetched ?? 0,
      descriptionCacheHits: described?.stats.cached ?? 0,
      descriptionFailures: described?.stats.failed ?? 0,
      descriptionElapsedMs: described?.stats.elapsedMs ?? 0,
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
