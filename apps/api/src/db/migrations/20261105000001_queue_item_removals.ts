import type { Knex } from 'knex';

/**
 * Two removal markers on the queue row (T25.1).
 *
 * `removed_episodes` is the JSON array of episode numbers whose library file the user deleted from
 * the series screen while this row was the one that imported them. It is not a state: the row keeps
 * `imported` (the torrent *did* import) and the screen reads the marker to show the row as
 * "arquivo excluído" instead of pretending nothing happened. `download_removed_at` is the timestamp
 * of the other removal — the torrent payload under the download dir was deleted from the queue
 * screen — because that frees disk without touching the library file.
 *
 * Both default empty, so a migrated database answers `[]`/`null` for every existing row and no
 * backfill is needed.
 */
const TABLE = 'queue_items';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('removed_episodes').notNullable().defaultTo('[]');
    table.text('download_removed_at');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('download_removed_at');
    table.dropColumn('removed_episodes');
  });
}
