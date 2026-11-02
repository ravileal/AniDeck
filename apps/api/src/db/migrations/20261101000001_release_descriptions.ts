import type { Knex } from 'knex';

/**
 * Cache of release pages read for the description criteria (task T14.1).
 *
 * A torrent's page is immutable: the description and the file list of a release never change, so a
 * row never expires — it is reused until the record is evicted, and `used_at` is what LRU evicts by.
 * The URL is the key (one page per release, shared by every series that lands on the same torrent).
 *
 * `text` is the normalised description and `files` the JSON array of file names the page lists; both
 * are exactly what `parseRelease` consumes, so a cached row and a fresh fetch score identically.
 */

const TABLE = 'release_descriptions';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(TABLE, (table) => {
    table.text('url').primary().notNullable();
    table.text('indexer').notNullable();
    table.text('text').notNullable();
    table.text('files').notNullable();
    table.text('fetched_at').notNullable();
    table.text('used_at').notNullable();
    table.index(['used_at'], 'release_descriptions_used_at_index');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable(TABLE);
}
