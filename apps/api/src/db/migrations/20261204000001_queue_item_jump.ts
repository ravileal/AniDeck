import type { Knex } from 'knex';

/**
 * The local order a jumped download asked for (T-jumpq).
 *
 * The real queue belongs to the download client: with `download-queue-enabled`, Transmission holds
 * the torrents it is not running in status 3 (download-wait). `queue-move-top` is what makes a
 * torrent the next one the client starts, and this column is the API's own record of that user
 * intent, so `GET /queue` keeps the jumped row first instead of falling back to newest-first.
 *
 * `queue_priority` starts at 0 for every existing row (never jumped) and grows by one on each jump,
 * which is why a later jump still lands ahead of an earlier one. `jumped_at` is nullable: `NULL`
 * honestly reads as "the user never jumped this row", and no backfill is needed.
 */
const TABLE = 'queue_items';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.integer('queue_priority').notNullable().defaultTo(0);
    table.text('jumped_at');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('queue_priority');
    table.dropColumn('jumped_at');
  });
}
