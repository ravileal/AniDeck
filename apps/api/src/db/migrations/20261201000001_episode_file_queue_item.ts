import type { Knex } from 'knex';

/**
 * Which queue row imported this library file (T65).
 *
 * `episode_files` knew the episode, the torrent-relative source path and how the bytes arrived, but
 * never who brought them: a cancel therefore could not touch the library, because the importer runs
 * while the row is `importing` and a row that is cancelled mid-import may already own a file.
 * Guessing from the roster does not replace it — a pack grab keeps the parser's whole range
 * (`grab.service.ts`), so two rows routinely name the same episode and the guess deletes a file the
 * other row imported.
 *
 * Nullable on purpose: every row imported before this migration answers `null`, and a file whose
 * origin is unknown is never removed by a cancel. Nothing backfills it — the queue row that produced
 * an old file is a fact of that moment, and the row may be long gone.
 */
const TABLE = 'episode_files';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('queue_item_id');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('queue_item_id');
  });
}
