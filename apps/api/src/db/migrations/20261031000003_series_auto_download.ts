import type { Knex } from 'knex';

/**
 * The per-series automatic-download switch (task T9.18).
 *
 * `true` (the default) means "when this series is added, queue the best release of every episode
 * that has no file yet". It is a user preference, not a pipeline state: it never gates the manual
 * button and it never changes what a queue row does.
 *
 * The default is `true` on purpose: rows that existed before this migration keep the behaviour the
 * add screen promised, and the sandbox database is disposable.
 */

const TABLE = 'series';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.boolean('auto_download').notNullable().defaultTo(true);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('auto_download');
  });
}
