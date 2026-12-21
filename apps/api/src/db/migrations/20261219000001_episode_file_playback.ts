import type { Knex } from 'knex';

/**
 * Episode file playback readiness persisted (spec 58).
 *
 * The disk truth (`episodes.has_file` + `episode_files`) and the playback truth are two facts.
 * Before this table gained these columns, the player verdict lived only in memory: a failed probe
 * was forgotten on restart/eviction, and an absence of verdict read as `ready`. Old rows get the
 * truthful default `unverified`; `has_file`, `size` and the bytes on disk are untouched.
 *
 * The identity columns (`playback_path`, `playback_size`, `playback_mtime`) snapshot the file the
 * verdict was recorded against, so replacing the file on disk invalidates the old verdict on the
 * next read. Nullable because an unverified/legacy row has no verdict identity yet.
 */
const TABLE = 'episode_files';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('playback_state').notNullable().defaultTo('unverified');
    table.text('playback_reason');
    table.text('playback_path');
    table.bigInteger('playback_size');
    table.float('playback_mtime');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('playback_mtime');
    table.dropColumn('playback_size');
    table.dropColumn('playback_path');
    table.dropColumn('playback_reason');
    table.dropColumn('playback_state');
  });
}
