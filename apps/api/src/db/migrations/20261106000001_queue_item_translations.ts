import type { Knex } from 'knex';

/**
 * The subtitle translations the hub reported for a library file (T26.1).
 *
 * The translator publishes `subtitle.status` once per file it handled, and the queue screen shows
 * that outcome on the row the file came from. The row is kept here instead of on `queue_items`
 * because a torrent has one row per file, and because a *redelivery* of the same file must update
 * the outcome rather than append a second one: `(download_id, file)` is therefore the primary key.
 *
 * Deliberately no foreign key to `queue_items`: queue rows are pruned (`deleteExpired` on the
 * release behind them, the series cascade, the TTL), while a translation is a fact about a file
 * that stays in the library. Cascading here would erase the only record of what the translator did
 * the moment the queue forgot the torrent.
 *
 * `status` is stored verbatim as the translator sent it (`ok` / `skipped` / `failure`): the api is a
 * recorder here, and rejecting an unknown value would make the hub retry forever.
 */
const TABLE = 'queue_item_translations';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(TABLE, (table) => {
    table.text('download_id').notNullable();
    table.text('status').notNullable();
    table.text('reason');
    table.text('file').notNullable();
    table.text('translated_at').notNullable();
    table.primary(['download_id', 'file']);
    // The subscriber resolves a delivery by the file it names, without knowing the download yet.
    table.index(['file'], 'queue_item_translations_file_index');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable(TABLE);
}
