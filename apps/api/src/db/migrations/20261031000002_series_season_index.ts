import type { Knex } from 'knex';

/**
 * The season a tracked item is (task T9.15).
 *
 * AniList already keys one media entry per cour, so a tracked item is exactly one season of the
 * franchise — the one it was when it was added. `season_index` records that identity: `1` for an
 * entry with no prequel in AniList's relation chain, `2` for its sequel, and so on (resolved at
 * add time by `series.season.ts`).
 *
 * The default is `1` on purpose: rows that existed before this migration stay "season 1" until they
 * are removed and re-added, which is honest, and the sandbox database is disposable.
 */

const TABLE = 'series';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.integer('season_index').notNullable().defaultTo(1);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('season_index');
  });
}
