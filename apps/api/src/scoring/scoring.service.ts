import { Inject, Injectable } from '@nestjs/common';
import { DEFAULT_SCORE_PROFILE, mergeScoreProfile } from '@ravileal/anime-tracker-indexers';
import type { ScoringValueSets, SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import { SETTINGS_REPOSITORY } from '../db/nest.providers.js';
import type { SettingsRepository } from '../db/ports.js';
import {
  clearScoringProfile,
  parseScoringProfile,
  readScoringProfile,
  SCORING_PROFILE_KEY,
  writeScoringProfile,
} from '../db/repositories/settings.repository.js';
import type { ScoringDto, ScoringPreviewDto } from '../series/series.scoring.dto.js';
import { buildAttributes, resolveProfile, toProfilePatch } from './scoring.attributes.js';
import { ScoringPreview } from './scoring.preview.run.js';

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

/**
 * The one profile every series inherits (task T11.2), stored under `scoring.profile`.
 *
 * Two use cases share the route prefix and not much else: the global row (read, patch, delete —
 * this class, one settings row) and the rules preview (`scoring.preview.run.ts`, which reads four
 * tables). Keeping the first one here means the class that owns the row is the only writer of it.
 */
@Injectable()
export class ScoringService {
  constructor(
    @Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository,
    @Inject(ScoringPreview) private readonly previewer: ScoringPreview,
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

  /** Re-scores one series' stored releases against a candidate profile (T15.2); read-only. */
  async preview(body: unknown): Promise<ScoringPreviewDto> {
    return this.previewer.run(body);
  }
}

/** The preview's page budget stays reachable here, where the route's callers already knew it. */
export { PREVIEW_DESCRIPTION_FETCHES } from './scoring.preview.run.js';
