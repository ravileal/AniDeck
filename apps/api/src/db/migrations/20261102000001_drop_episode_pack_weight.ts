import type { Knex } from 'knex';

/**
 * Drop the retired `episodePack` weight from every stored scoring profile (T16.0).
 *
 * The pack rule is gone: `packages/indexers` no longer carries the key in `FIXED_WEIGHT_KEYS`, so a
 * stored profile that still names it fails validation and reads as `null` — the whole global row
 * would silently fall back to the defaults, taking every other weight the user tuned with it. This
 * migration removes exactly that key from the two places a profile is stored, and touches nothing
 * else: every other weight keeps its value, byte for byte.
 *
 * Rows are JSON text, so the rewrite is a read/parse/delete/write per row. A row that is not valid
 * JSON is left alone (it already reads as `null`), and a `down()` cannot restore a weight that no
 * longer exists in the code — it is a forward-only data edit written as one, and it answers by
 * doing nothing so a rollback never invents a number.
 */

const SETTINGS_TABLE = 'settings';
const PROFILE_KEY = 'scoring.profile';
const SERIES_TABLE = 'series';
const SERIES_COLUMN = 'score_profile';
const RETIRED_KEY = 'episodePack';

/** The profile JSON with the retired weight removed, or `null` when nothing had to change. */
const withoutRetiredWeight = (raw: string): string | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

  const profile = parsed as Record<string, unknown>;
  const weights = profile['weights'];
  if (typeof weights !== 'object' || weights === null || Array.isArray(weights)) return null;

  const record = weights as Record<string, unknown>;
  if (!(RETIRED_KEY in record)) return null;

  delete record[RETIRED_KEY];
  return JSON.stringify(profile);
};

export async function up(knex: Knex): Promise<void> {
  const row = await knex(SETTINGS_TABLE).where({ key: PROFILE_KEY }).first();
  if (row !== undefined) {
    const next = withoutRetiredWeight(String(row.value));
    if (next !== null) {
      await knex(SETTINGS_TABLE)
        .where({ key: PROFILE_KEY })
        .update({ value: next, updated_at: new Date().toISOString() });
    }
  }

  const series = await knex(SERIES_TABLE).whereNotNull(SERIES_COLUMN).select('id', SERIES_COLUMN);
  for (const entry of series) {
    const current = entry[SERIES_COLUMN];
    if (typeof current !== 'string') continue;
    const next = withoutRetiredWeight(current);
    if (next === null) continue;
    await knex(SERIES_TABLE)
      .where({ id: entry.id })
      .update({ [SERIES_COLUMN]: next });
  }
}

export async function down(): Promise<void> {
  // Forward-only: the key it removed is no longer a weight the code knows, so re-adding it would
  // store a value the scorer cannot read. Nothing to undo.
}
