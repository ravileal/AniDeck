import { Inject, Injectable } from '@nestjs/common';
import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import { readScoringProfile } from '../db/repositories/settings.repository.js';
import { DATABASE_CONTEXT, SETTINGS_REPOSITORY } from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import type { SettingsRepository } from '../db/ports.js';
import type { Series } from '../db/types.js';
import { scoringProfile } from './releases.query.js';

/**
 * The effective scoring profile of one series: its stored override over the global profile over
 * the defaults, plus the derived title aliases.
 *
 * One reader, four consumers (T19.1): the refresh scores with it, the read path and the coverage
 * summary gate with its `aliases`, and the rules preview starts from it. Keeping the merge here is
 * what makes "not stored", "not served" and "not previewed" the same statement about the same
 * series — the profile the feed scores with is the profile the screens compare against.
 *
 * The two layers are read concurrently: the series override lives in the database context and the
 * global row in `settings`, and neither read depends on the other.
 */
@Injectable()
export class ReleaseProfiles {
  constructor(
    @Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository,
    @Inject(DATABASE_CONTEXT) private readonly database: DatabaseContext,
  ) {}

  async effective(series: Series, aliases: readonly string[]): Promise<SeriesScoreProfile> {
    const [stored, global] = await Promise.all([
      this.database.readStoredScoreProfile(series.id),
      readScoringProfile(this.settings),
    ]);
    return scoringProfile({ scoreProfile: stored }, aliases, global);
  }
}
