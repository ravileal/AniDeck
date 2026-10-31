import type { Knex } from 'knex';

/**
 * Per-series scoring profile (task T9.11).
 *
 * The column holds the JSON of a validated `SeriesScoreProfile` — the title lists, the size
 * ceiling and every editable weight. `NULL` means "never saved": the scorer falls back to
 * `DEFAULT_SCORE_PROFILE`, so the upgrade changes no score. A column that stops validating is
 * treated as `NULL` by `mapSeries`, not as a crash.
 */

const TABLE = 'series';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('score_profile').nullable().defaultTo(null);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('score_profile');
  });
}
