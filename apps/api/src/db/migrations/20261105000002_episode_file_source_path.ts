import type { Knex } from 'knex';

/**
 * The torrent-relative path of the file a library row came from (T25.3).
 *
 * A `keep` verdict for `file.removed` has to unselect *one* file inside the torrent, and the library
 * path cannot be matched against the client's file list: the importer renames the file to the Sonarr
 * shape (`<Series> - S01E02 - <Title>.mkv`), so `basename(library path)` is not a name Transmission
 * knows. The source path the torrent itself carries is the only stable key, and import is the last
 * moment anybody sees it — so it is recorded here.
 *
 * Nullable on purpose: every row imported before this migration answers `null`, and the executor
 * falls back to the basename match it had before (which is right for a release whose file names the
 * importer left alone). No backfill is possible: the torrent may be long gone.
 */
const TABLE = 'episode_files';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('source_path');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('source_path');
  });
}
