import type { Knex } from 'knex';

/**
 * The feed's release date on every stored release (task T9.17).
 *
 * `published_at` is nullable ISO-8601 UTC, the same codec `fetched_at` uses: the indexer port
 * already parses the feed date (`RawRelease.publishedAt`), but releases persisted before this
 * migration have no value and stay `null` until the next refresh writes one. The column is a
 * fact about the release, not a pipeline timestamp, so it is never defaulted to "now".
 */

const TABLE = 'releases';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('published_at');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('published_at');
  });
}
