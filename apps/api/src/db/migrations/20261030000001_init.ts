import type { Knex } from 'knex';

/**
 * Initial schema (plan §4). SQLite has no native date/JSON types, so timestamps and JSON payloads
 * are TEXT and are encoded/decoded in TypeScript by `codec.ts`.
 *
 * Types match docs/contracts.md DTOs, which adds two columns the plan §4 list omits:
 * `releases.verdict` and `releases.reasons` (plus `series.cover_image`, needed by `SeriesDTO`).
 * The task spec records that reconciliation.
 */

const TABLE_SERIES = 'series';
const TABLE_EPISODES = 'episodes';
const TABLE_EPISODE_FILES = 'episode_files';
const TABLE_RELEASES = 'releases';
const TABLE_QUEUE_ITEMS = 'queue_items';
const TABLE_QUEUE_TRANSITIONS = 'queue_item_transitions';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(TABLE_SERIES, (table) => {
    table.increments('id').primary();
    table.integer('anilist_id').notNullable().unique();
    table.integer('mal_id');
    table.text('title_romaji').notNullable();
    table.text('title_english');
    table.text('title_native');
    table.text('synonyms').notNullable().defaultTo('[]');
    table.text('format').notNullable();
    table.integer('year');
    table.integer('episodes_total');
    table.text('root_folder').notNullable();
    table.integer('monitored').notNullable().defaultTo(1);
    table.text('cover_image');
    table.text('created_at').notNullable();
  });

  await knex.schema.createTable(TABLE_EPISODES, (table) => {
    table.increments('id').primary();
    table
      .integer('series_id')
      .notNullable()
      .references('id')
      .inTable(TABLE_SERIES)
      .onDelete('CASCADE');
    table.integer('season').notNullable().defaultTo(1);
    table.integer('number').notNullable();
    table.text('title');
    table.text('air_date');
    table.integer('monitored').notNullable().defaultTo(1);
    table.integer('has_file').notNullable().defaultTo(0);
    table.unique(['series_id', 'season', 'number']);
  });

  await knex.schema.createTable(TABLE_EPISODE_FILES, (table) => {
    table.increments('id').primary();
    table
      .integer('episode_id')
      .notNullable()
      .unique()
      .references('id')
      .inTable(TABLE_EPISODES)
      .onDelete('CASCADE');
    table.text('path').notNullable();
    table.bigInteger('size').notNullable();
    table.text('quality');
    table.text('release_group');
    table.text('imported_at').notNullable();
  });

  await knex.schema.createTable(TABLE_RELEASES, (table) => {
    table.increments('id').primary();
    table
      .integer('series_id')
      .notNullable()
      .references('id')
      .inTable(TABLE_SERIES)
      .onDelete('CASCADE');
    table.text('indexer').notNullable();
    table.text('title').notNullable();
    table.text('guid').notNullable();
    table.text('info_hash');
    table.bigInteger('size').notNullable().defaultTo(0);
    table.integer('seeders').notNullable().defaultTo(0);
    table.text('category');
    table.text('parsed').notNullable().defaultTo('{}');
    table.float('score').notNullable().defaultTo(0);
    table.text('verdict').notNullable().defaultTo('unsure');
    table.text('rejected_reason');
    table.text('reasons').notNullable().defaultTo('[]');
    table.text('fetched_at').notNullable();
  });

  await knex.schema.createTable(TABLE_QUEUE_ITEMS, (table) => {
    table.text('id').primary();
    table
      .integer('series_id')
      .notNullable()
      .references('id')
      .inTable(TABLE_SERIES)
      .onDelete('CASCADE');
    table.integer('release_id').references('id').inTable(TABLE_RELEASES).onDelete('SET NULL');
    table.integer('season').notNullable().defaultTo(1);
    table.text('episodes').notNullable().defaultTo('[]');
    table.text('magnet');
    table.text('torrent_url');
    table.text('info_hash');
    table.text('state').notNullable().defaultTo('queued');
    table.integer('attempts').notNullable().defaultTo(0);
    table.text('last_error');
    table.text('created_at').notNullable();
    table.text('updated_at').notNullable();
  });

  await knex.schema.createTable(TABLE_QUEUE_TRANSITIONS, (table) => {
    table.increments('id').primary();
    table
      .text('queue_item_id')
      .notNullable()
      .references('id')
      .inTable(TABLE_QUEUE_ITEMS)
      .onDelete('CASCADE');
    table.text('from_state');
    table.text('to_state').notNullable();
    table.integer('event_id');
    table.text('at').notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE_QUEUE_TRANSITIONS);
  await knex.schema.dropTableIfExists(TABLE_QUEUE_ITEMS);
  await knex.schema.dropTableIfExists(TABLE_RELEASES);
  await knex.schema.dropTableIfExists(TABLE_EPISODE_FILES);
  await knex.schema.dropTableIfExists(TABLE_EPISODES);
  await knex.schema.dropTableIfExists(TABLE_SERIES);
}
