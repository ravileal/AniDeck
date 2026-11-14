import type { Knex } from 'knex';

/**
 * AniList `description` per series, as one normalised plain-text blob.
 *
 * The TV series page had nothing to print under the title: the add only copied the title, the
 * artwork and the appearance facts, and AniList's synopsis was never asked for. Nullable on purpose —
 * an entry AniList has no synopsis for answers `null`, and rows created before this migration stay
 * `null` until the metadata refresh (`POST /api/v1/series/:id/refresh`, or the batch backfill) reads
 * one. The value stored is the normalised text (tags stripped, whitespace collapsed, capped), never
 * AniList's raw HTML, so no client has to sanitise it.
 */
const TABLE = 'series';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('description');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('description');
  });
}
