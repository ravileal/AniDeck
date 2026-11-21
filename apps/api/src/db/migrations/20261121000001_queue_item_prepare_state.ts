import type { Knex } from 'knex';

/**
 * `queue_items` gains the player preparation leg (T71).
 *
 * The pipeline `state` describes what the download client is doing; `prepare_state` describes what
 * the **player** was asked to do when a submission grabbed this row, and it is what lets the
 * submission answer before the player does. Two columns instead of a new state, because the two
 * facts are orthogonal: a row can be `published` (hub delivered, client working) while the player
 * is still accepting the magnet, and a player that never accepted it must not rewrite the download.
 *
 * `NULL` stays meaningful: a bulk grab never prepared anything.
 */
const TABLE = 'queue_items';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('prepare_state');
    table.text('prepare_error');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('prepare_error');
    table.dropColumn('prepare_state');
  });
}
