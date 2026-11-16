import type { Knex } from 'knex';

/**
 * `no_healthy_peers` stops being a blocklist reason (T39).
 *
 * "No peers right now" is transient — the peers come back — and the watchdog used to write one
 * `blocklist` row per dropped hash. `GrabService` answers `409 release_blocked` for a row in that
 * table, so a release that lost its seeds for a few minutes could never be grabbed again. The
 * measured sandbox held 12 such rows, all written between 7 and 14/nov, and nothing ever expired
 * them. The chain (the swap table and `TORRENT_WATCHDOG_MAX_SWAPS`) is what stops a loop, not a
 * permanent refusal.
 *
 * `up()` deletes exactly the rows whose `reason` is `no_healthy_peers` and nothing else: every
 * other reason (`target_exists` is not written at all, `no_video_files` and the other import
 * failures are) still means a real, non-transient refusal.
 *
 * `down()` does **not** restore the deleted rows — a rollback cannot invent facts it never stored.
 * It recreates the table with the exact structural shape `20261030000003_blocklist` created
 * (columns, NOT NULLs, unique `info_hash`), empty. Rolling back to a schema that no longer knows
 * the reason is only meaningful structurally; the rows are gone either way, and the next
 * `down()` in the chain drops the table.
 */

const TABLE = 'blocklist';

/** The transient reason, written by the old swap path and read by nothing after this task. */
export const TRANSIENT_BLOCKLIST_REASON = 'no_healthy_peers';

export async function up(knex: Knex): Promise<void> {
  await knex.table(TABLE).where('reason', TRANSIENT_BLOCKLIST_REASON).del();
}

export async function down(knex: Knex): Promise<void> {
  // Recreated from `20261030000003_blocklist.up()`, not restored: no row is invented here.
  await knex.schema.dropTableIfExists(TABLE);
  await knex.schema.createTable(TABLE, (table) => {
    table.increments('id').primary();
    table.text('info_hash').notNullable().unique();
    table.integer('series_id').notNullable();
    table.integer('release_id');
    table.text('reason').notNullable();
    table.text('created_at').notNullable();
  });
}
