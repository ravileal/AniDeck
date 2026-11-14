import type { Knex } from 'knex';

/**
 * AniList's `genres`, `studios` and `averageScore` per series (the "Plex-like" info block on the TV
 * series page).
 *
 * Three facts the screen needs and the row did not store: what the show *is* (genre chips), who made
 * it (the main studio in the metadata line) and how it is rated (the score badge). Two JSON arrays
 * because both are lists of plain strings with no fixed length — `genres` in AniList's own order,
 * `studios` with the main studio first — and one nullable integer because AniList leaves
 * `averageScore` null for entries nobody rated yet: `NULL` is "unknown", never `0`.
 *
 * The arrays default to `'[]'` rather than `NULL` so a row written before this migration reads as
 * "no genres" instead of a second kind of empty; the existing metadata refresh (the airing scan)
 * backfills all three when AniList answers them, and never clears a stored value with a `null`.
 */
const TABLE = 'series';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('genres').notNullable().defaultTo('[]');
    table.text('studios').notNullable().defaultTo('[]');
    table.integer('average_score');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('genres');
    table.dropColumn('studios');
    table.dropColumn('average_score');
  });
}
