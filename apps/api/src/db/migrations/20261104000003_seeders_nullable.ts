import type { Knex } from 'knex';

/**
 * `releases.seeders` learns the difference between "the feed said zero" and "this indexer does not
 * report a count" (task T23.1).
 *
 * TokyoTosho's feed carries no seeder count (`tokyotosho.ts` sends `seeders: null`) and the persist
 * path used to flatten that to `0`, so all 1214 stored tokyotosho rows read `0` — the same value as
 * a genuinely dead nyaa torrent. A read rule that hides a `0` would therefore have hidden every
 * TokyoTosho release. Nullable is the honest shape: `null` is unknown, `0` is dead.
 *
 * The `up` also repairs what the old persist poisoned, and only that: a tokyotosho row at `0` was
 * never a measurement, it was the `?? 0`. A nyaa `0` is real data and stays exactly as stored, so
 * what is dead and what is merely unmeasured can be told apart from here on.
 */

const TABLE = 'releases';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.integer('seeders').nullable().alter();
  });

  // Only the rows the flattening invented: tokyotosho never reported a count at all.
  await knex(TABLE).where({ indexer: 'tokyotosho', seeders: 0 }).update({ seeders: null });
}

export async function down(knex: Knex): Promise<void> {
  // A not-null column cannot hold the nulls this migration introduced: restore the old flattening
  // first, so the rollback leaves a schema and data pair the pre-T23.1 code can read.
  await knex(TABLE).whereNull('seeders').update({ seeders: 0 });

  await knex.schema.alterTable(TABLE, (table) => {
    table.integer('seeders').notNullable().defaultTo(0).alter();
  });
}
