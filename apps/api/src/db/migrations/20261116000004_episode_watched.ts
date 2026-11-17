import type { Knex } from 'knex';

/**
 * The user's own "assistido" marker on an episode (T45).
 *
 * Playback progress already answers *where* the player stopped, and its `watched` verdict is
 * derived from the remaining-15% rule. That verdict cannot answer the other half of the question:
 * an episode with no file at all can still be watched (a film seen somewhere else, a season marked
 * done by hand), and the user asked for a control that says so and survives a reload.
 *
 * The flag therefore lives on the episode row, is written only by the episode PATCH and is never
 * derived from a file. `0` is the truthful default for every row written before the control existed
 * — nobody has asserted those episodes were watched.
 */
const TABLE = 'episodes';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.integer('watched').notNullable().defaultTo(0);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('watched');
  });
}
