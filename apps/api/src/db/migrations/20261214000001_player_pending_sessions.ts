import type { Knex } from 'knex';

/**
 * Player stops a delete could not confirm, persisted (S71).
 *
 * The delete-side stop (`DELETE /api/local/session` on the player) used to be
 * retried from a process map only: an api restart forgot every refused stop and
 * the player kept the deleted episode's session and thumbnails. One row per
 * pending `ref`, with the attempt count the retry bookkeeping already tracks.
 */
const TABLE = 'player_pending_sessions';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(TABLE, (table) => {
    table.text('ref').primary();
    table.integer('attempts').notNullable().defaultTo(0);
    table.text('created_at').notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE);
}
