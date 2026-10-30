import type { Knex } from 'knex';

/**
 * Permanent refusal list for finished downloads the importer could not accept (task T6.2).
 *
 * One row per infohash: once a torrent produced `target_exists`, `no_video_files` or any other
 * non-transient failure, grabbing the same release again would only repeat the same import. The
 * unique constraint is the whole point — a retry of the import path may race, but the blocklist
 * itself stays a single row per hash. `download_dir_missing` is deliberately NOT recorded: the
 * torrent may still be finishing, so it stays retryable.
 *
 * No foreign keys: a release row expires after 7 days and a series can be deleted, while the
 * refusal has to outlive both to keep the grab endpoint honest. `series_id` / `release_id` are
 * audit columns, not ownership.
 */

const TABLE = 'blocklist';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(TABLE, (table) => {
    table.increments('id').primary();
    table.text('info_hash').notNullable().unique();
    table.integer('series_id').notNullable();
    table.integer('release_id');
    table.text('reason').notNullable();
    table.text('created_at').notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE);
}
