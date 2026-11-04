import type { Knex } from 'knex';

/**
 * Which parser wrote a cached release page (task T22.3).
 *
 * T22.2 stored file sizes, but its parser read `1.0 GiB` and not the `(1.0 GiB)` Nyaa actually
 * prints, so every poisoned row answered `{}` — and a `{}` row is a cache hit, which meant fixing the
 * parser alone would never re-read them. `parser_version` remembers the shape of the description a
 * row was written with; a row whose version is not the current one is a miss and is read once more.
 *
 * Nullable with `DEFAULT 0` on purpose: rows written before this column existed (all of T22.2) read
 * back `0`, so they are re-read exactly like any older parser's output.
 */

const TABLE = 'release_descriptions';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.integer('parser_version').nullable().defaultTo(0);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('parser_version');
  });
}
