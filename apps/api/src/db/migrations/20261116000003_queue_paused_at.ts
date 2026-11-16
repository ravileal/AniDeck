import type { Knex } from 'knex';

/**
 * When the user paused this download (T43).
 *
 * Pausing is a client operation, not a state: the row keeps `published`/`downloading` (it is still
 * the live download for its release) and this marker is what says the torrent was stopped on
 * purpose. Three consequences depend on it:
 *
 * - the DTO exposes it as `pausedAt`, so the screen says "Pausado" and offers Retomar;
 * - the watchdog skips the row: a torrent stopped by hand is not a dead torrent, and judging it
 *   would swap or fail it within `strikes × 60 s`;
 * - `resume` clears it after `torrent-start`.
 *
 * Nullable and undefaulted: every row written before this migration was never paused, so no
 * backfill is needed and `NULL` honestly reads as "not paused".
 */
const TABLE = 'queue_items';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('paused_at');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('paused_at');
  });
}
