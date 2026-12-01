import type { Knex } from 'knex';
import { validateScoreProfile } from '@ravileal/anime-tracker-indexers';
import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import { nowIso } from '../codec.js';
import type { SettingsRepository } from '../ports.js';
import type { SettingsRow } from '../rows/settings.row.js';

const TABLE = 'settings';
/**
 * The one global scoring profile (task T11.2). The value is the JSON of a validated
 * `SeriesScoreProfile`; a missing row means "the app defaults still score".
 */
export const SCORING_PROFILE_KEY = 'scoring.profile';
/** knex implementation of `SettingsRepository`; pure class, no Nest imports. */
export class KnexSettingsRepository implements SettingsRepository {
  constructor(private readonly db: Knex) {}

  async get(key: string): Promise<string | null> {
    const row = await this.db<SettingsRow>(TABLE).where('key', key).first('value');
    return row?.value ?? null;
  }

  async put(key: string, value: string): Promise<void> {
    const row: SettingsRow = { key, value, updated_at: nowIso() };
    await this.db<SettingsRow>(TABLE)
      .insert(row)
      .onConflict('key')
      .merge({ value: row.value, updated_at: row.updated_at });
  }

  async delete(key: string): Promise<void> {
    await this.db(TABLE).where('key', key).del();
  }
}

/**
 * Parse a stored profile, treating anything that no longer validates as "not stored" (the
 * defaults still score). Never throws: a corrupt row must not break a read.
 */
export const parseScoringProfile = (raw: string | null): SeriesScoreProfile | null => {
  if (raw === null || raw.trim() === '') return null;
  try {
    const value: unknown = JSON.parse(raw);
    return validateScoreProfile(value);
  } catch {
    return null;
  }
};

/** The effective global profile, or `null` when the row is missing or no longer validates. */
export const readScoringProfile = async (
  settings: SettingsRepository,
): Promise<SeriesScoreProfile | null> =>
  parseScoringProfile(await settings.get(SCORING_PROFILE_KEY));

/** Persist a complete validated profile under the single global key. */
export const writeScoringProfile = async (
  settings: SettingsRepository,
  profile: SeriesScoreProfile,
): Promise<void> => {
  await settings.put(SCORING_PROFILE_KEY, JSON.stringify(profile));
};

/** Back to `DEFAULT_SCORE_PROFILE`: removes the row. Idempotent. */
export const clearScoringProfile = async (settings: SettingsRepository): Promise<void> => {
  await settings.delete(SCORING_PROFILE_KEY);
};
