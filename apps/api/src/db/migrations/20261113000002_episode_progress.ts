import type { Knex } from 'knex';

/**
 * Where the user stopped watching each episode (T37 F5, `/tmp/t37-f5-contract.md`
 * §Progresso de episódio).
 *
 * One row per episode, keyed by `episodes.id`, so the player's report is an upsert and a rewatch
 * overwrites the previous position instead of appending history. `position_seconds` and
 * `duration_seconds` are REAL because the player reports fractions of a second; the watched verdict
 * is **not** stored — it is derived on every read from the 15% threshold, so changing
 * `WATCHED_REMAINING_RATIO` re-judges the library without a backfill.
 *
 * The cascade is what keeps the table honest: deleting an episode (or the series, which cascades to
 * it) drops the progress with it, so no row can ever name an episode that is gone.
 */
const TABLE = 'episode_progress';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(TABLE, (table) => {
    table.integer('episode_id').primary().references('id').inTable('episodes').onDelete('CASCADE');
    table.float('position_seconds').notNullable();
    table.float('duration_seconds').notNullable();
    table.text('updated_at').notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE);
}
