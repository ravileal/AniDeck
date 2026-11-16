import type { Knex } from 'knex';

/**
 * The pt-BR synopsis, plus when it was produced (T41).
 *
 * The original AniList `description` stays exactly where it was: it is the source of truth and the
 * fallback whenever a translation is missing. `description_pt` is filled by the metadata refresh
 * through the stack's translator and is only overwritten when the original changes. Both columns
 * are nullable: a series AniList has no synopsis for, and every row written before this migration,
 * answers `null` until a refresh translates one — and the DTO keeps serving the original then.
 *
 * `description_translated_at` records *when* the stored translation was made, so a changed original
 * can be told apart from a translation that simply predates the current text. It is internal: the
 * API contract exposes the translated text, not the timestamp.
 */
const TABLE = 'series';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.text('description_pt');
    table.text('description_translated_at');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('description_translated_at');
    table.dropColumn('description_pt');
  });
}
