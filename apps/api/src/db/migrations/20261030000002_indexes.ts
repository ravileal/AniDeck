import type { Knex } from 'knex';

/**
 * Query indexes for the read paths the endpoints need: releases per series and the 7-day TTL
 * sweep, queue items per series and per state, and the transition log per queue item.
 *
 * Unique constraints already created their own indexes in the init migration
 * (`series.anilist_id`, `episodes(series_id, season, number)`, `episode_files.episode_id`).
 */

const INDEXES: { name: string; table: string; columns: string[] }[] = [
  { name: 'releases_series_id_index', table: 'releases', columns: ['series_id'] },
  { name: 'releases_fetched_at_index', table: 'releases', columns: ['fetched_at'] },
  { name: 'queue_items_state_index', table: 'queue_items', columns: ['state'] },
  { name: 'queue_items_series_id_index', table: 'queue_items', columns: ['series_id'] },
  { name: 'queue_items_release_id_index', table: 'queue_items', columns: ['release_id'] },
  {
    name: 'queue_item_transitions_item_index',
    table: 'queue_item_transitions',
    columns: ['queue_item_id'],
  },
  { name: 'episodes_series_id_index', table: 'episodes', columns: ['series_id'] },
];

export async function up(knex: Knex): Promise<void> {
  for (const index of INDEXES) {
    await knex.schema.alterTable(index.table, (table) => {
      table.index(index.columns, index.name);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const index of [...INDEXES].reverse()) {
    await knex.schema.alterTable(index.table, (table) => {
      table.dropIndex(index.columns, index.name);
    });
  }
}
