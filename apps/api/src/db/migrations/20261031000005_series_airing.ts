import type { Knex } from 'knex';

/**
 * The airing state of a series (task T10.1).
 *
 * Three derived facts, all nullable: `airing_status` is AniList's `status` verbatim (`RELEASING`,
 * `FINISHED`, `NOT_YET_RELEASED`, `CANCELLED`, `HIATUS`), `next_episode_number` is the first episode
 * AniList reports as not yet aired, and `next_episode_at` is that episode's ISO-8601 UTC airing
 * time. The tracker writes them (`SeriesRepository.updateAiring`), never the user, so there is no
 * default and no backfill: a row created before this task honestly carries `null` in all three
 * until the next add or the T10.2 scan refreshes it.
 */

const TABLE = 'series';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('airing_status');
    table.integer('next_episode_number');
    table.text('next_episode_at');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('airing_status');
    table.dropColumn('next_episode_number');
    table.dropColumn('next_episode_at');
  });
}
