import type { Knex } from 'knex';

/**
 * How the file in `episode_files` got into the library (docs/contracts.md §Import contract).
 *
 * The contract always spoke of `method: none` for the in-place import — the download client writes
 * straight into `<LIBRARY_PATH>/<Series>/`, so the import only records the file where it already is.
 * The column itself was never created, which left the library scan with no way to state the same
 * fact: it registers files it found on disk and never copies, links, renames or deletes anything.
 *
 * Values are `copy` / `hardlink` (the file was placed by the importer) and `none` (the file was
 * already where it belongs). Nullable on purpose: every row written before this migration answers
 * `null` and nothing re-derives it — the placement is a fact of the moment, and a torrent may be
 * long gone.
 */
const TABLE = 'episode_files';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('method');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('method');
  });
}
