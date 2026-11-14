import type { Knex } from 'knex';

/**
 * AniList `bannerImage` per series (T37 F5, `/tmp/t37-f5-contract.md` §Banner da série).
 *
 * The TV series page paints the banner behind the title, and the wide artwork simply was not stored:
 * the add only copied `coverImage`. Nullable on purpose — an entry AniList has no banner for answers
 * `null`, and rows created before this migration stay `null` until the airing scan (the existing
 * metadata refresh) reads a banner for them. Nothing invents a URL and no external CDN is involved.
 */
const TABLE = 'series';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('banner_image');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('banner_image');
  });
}
