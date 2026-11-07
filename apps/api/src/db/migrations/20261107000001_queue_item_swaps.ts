import type { Knex } from 'knex';

/**
 * The watchdog's swap chain (T28.3).
 *
 * `queue_items` gains a chain identity and the snapshot of the last peer-health probe:
 *
 * - `chain_id` is the root download id; `NULL` means "this row is the root". Reads fall back to
 *   `id`, so rows created before this migration need no backfill and a chain of one row is never a
 *   special case.
 * - `swap_index` counts replacements from 0 (root) upwards, `swap_reason` says why **this** row
 *   replaced the previous torrent (`no_peers` / `idle` / `missing`).
 * - `health_verdict` / `health_checked_at` / `health_details` are the last probe (`health_details`
 *   is the validated `TorrentHealth` JSON) and `strikes` counts consecutive bad verdicts.
 *
 * `download_swaps` is the audit/notification feed: one row per replacement attempt, including the
 * `no_candidate` outcome (`next_download_id` then stays `NULL`). It stores the provenance of both
 * torrents so the feed can render without joining `releases`, which expire. No foreign key to
 * `queue_items`: a swap is a historical fact and must survive the row being pruned.
 *
 * Note: `queue_items.state` never carried a SQL `CHECK` constraint in this schema — the state
 * vocabulary is enforced in TypeScript (`packages/domain` and `db/types.ts`) — so this migration
 * only adds columns instead of rebuilding the table. Rebuilding it under SQLite would drop and
 * re-create the parent of `queue_item_transitions`, cascading the audit rows away for no gain.
 */
const ITEMS = 'queue_items';
const SWAPS = 'download_swaps';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(ITEMS, (table) => {
    table.text('chain_id');
    table.integer('swap_index').notNullable().defaultTo(0);
    table.text('swap_reason');
    table.text('health_verdict');
    table.text('health_checked_at');
    table.text('health_details');
    table.integer('strikes').notNullable().defaultTo(0);
  });

  await knex.schema.alterTable(ITEMS, (table) => {
    table.index(['chain_id'], 'queue_items_chain_id_index');
  });

  await knex.schema.createTable(SWAPS, (table) => {
    table.text('id').primary();
    table.text('download_id').notNullable();
    table.text('next_download_id');
    table.integer('series_id').notNullable();
    table.integer('season').notNullable();
    table.text('episodes').notNullable();
    table.text('from_info_hash');
    table.text('from_title').notNullable();
    table.text('from_indexer');
    table.text('to_info_hash');
    table.text('to_title');
    table.text('to_indexer');
    table.text('reason').notNullable();
    table.text('details');
    table.text('created_at').notNullable();
    table.index(['created_at'], 'download_swaps_created_at_index');
    table.index(['download_id'], 'download_swaps_download_id_index');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(SWAPS);
  await knex.schema.alterTable(ITEMS, (table) => {
    table.dropIndex(['chain_id'], 'queue_items_chain_id_index');
  });
  await knex.schema.alterTable(ITEMS, (table) => {
    table.dropColumn('strikes');
    table.dropColumn('health_details');
    table.dropColumn('health_checked_at');
    table.dropColumn('health_verdict');
    table.dropColumn('swap_reason');
    table.dropColumn('swap_index');
    table.dropColumn('chain_id');
  });
}
