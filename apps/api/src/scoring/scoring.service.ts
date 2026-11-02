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
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
  SETTINGS_REPOSITORY,
} from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import type { ReleaseRepository, SeriesRepository, SettingsRepository } from '../db/ports.js';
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
import { buildAttributes, resolveProfile, toProfilePatch } from './scoring.attributes.js';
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
    @Inject(DATABASE_CONTEXT) private readonly database: DatabaseContext,
    @Inject(ReleaseDescriptionsService)
    private readonly descriptions: ReleaseDescriptionsService,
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
   */
  async preview(body: unknown): Promise<ScoringPreviewDto> {
    const record =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const seriesId = record['seriesId'];
    if (typeof seriesId !== 'number' || !Number.isInteger(seriesId) || seriesId < 1) {
      throw new BadRequestException({ error: 'invalid_series_id' });
    }

    const series = await this.seriesRepo.findById(seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });

    const patch =
      record['profile'] === undefined ? {} : toProfilePatch(record['profile'], 'invalid_profile');
    const [stored, global, releases] = await Promise.all([
      this.database.readStoredScoreProfile(seriesId),
      readScoringProfile(this.settings),
      this.releaseRepo.listBySeries(seriesId),
    ]);

    const candidate = mergeScoreProfile(resolveProfile(stored, global).profile, patch);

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

    const preview = buildPreview(releases, candidate, {}, described?.descriptions ?? new Map());
    return {
      ...preview,
      descriptionFetches: described?.stats.fetched ?? 0,
      descriptionCacheHits: described?.stats.cached ?? 0,
      descriptionFailures: described?.stats.failed ?? 0,
      descriptionElapsedMs: described?.stats.elapsedMs ?? 0,
    };
  }
}
