import type { Knex } from 'knex';

/**
 * Sizes of the files a release page lists (task T22.2).
 *
 * `files` keeps the names the extractor already stored; `file_sizes` holds a JSON object mapping
 * each name to its size in bytes. The column is **nullable on purpose**: a row written before this
 * task has no sizes, and `NULL` is how the cache tells "this row predates sizes" apart from
 * "the page listed no sizes" (`{}`). The service re-reads a NULL row once instead of answering
 * "size unknown" forever.
 */

const TABLE = 'release_descriptions';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('file_sizes').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('file_sizes');
  });
}
