import type { Knex } from 'knex';

/**
 * The settings key/value table (task T11.2).
 *
 * One row per setting: a stable text key, its value as TEXT (JSON when the setting is structured)
 * and the ISO-8601 instant of the last write. The table exists so state that is not owned by a
 * single entity — the one global scoring profile, under `scoring.profile` — has a home that is not
 * a fake series or a column on an unrelated table. Nothing here is seeded: a missing key means
 * "never set", and every consumer falls back to its defaults.
 */

const TABLE = 'settings';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(TABLE, (table) => {
    table.text('key').primary().notNullable();
    table.text('value').notNullable();
    table.text('updated_at').notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable(TABLE);
}
