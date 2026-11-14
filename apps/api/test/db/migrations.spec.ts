import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rollbackMigrations, runMigrations } from '../../src/db/index.js';
import { createTempDatabase, indexNames, tableNames } from './helpers.js';
import type { TempDatabase } from './helpers.js';

const PLAN_TABLES = [
  'blocklist',
  'download_swaps',
  'episode_files',
  'episode_progress',
  'episodes',
  'queue_item_translations',
  'queue_item_transitions',
  'queue_items',
  'release_descriptions',
  'releases',
  'series',
  'settings',
];

/** Columns of one table, in declaration order — proves a migration `down()` really dropped them. */
const columnNames = async (temp: TempDatabase, table: string): Promise<string[]> => {
  const rows: unknown = await temp.context.knex.raw(`pragma table_info(${table})`);
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => (typeof row === 'object' && row !== null ? (row as { name?: unknown }).name : ''))
    .filter((name): name is string => typeof name === 'string');
};

const AIRING_COLUMNS = ['airing_status', 'next_episode_number', 'next_episode_at'];

describe('migrations', () => {
  let temp: TempDatabase;

  beforeAll(async () => {
    temp = await createTempDatabase({ migrate: false });
  });

  afterAll(async () => {
    await temp.cleanup();
  });

  it('starts from an empty database', async () => {
    expect(await tableNames(temp.context)).toEqual([]);
  });

  it('migrates up from empty and creates the plan tables', async () => {
    const result = await runMigrations(temp.context.knex);
    expect(result.batch).toBe(1);
    expect(result.migrations).toEqual([
      '20261030000001_init',
      '20261030000002_indexes',
      '20261030000003_blocklist',
      '20261031000001_series_score_profile',
      '20261031000002_series_season_index',
      '20261031000003_series_auto_download',
      '20261031000004_release_published_at',
      '20261031000005_series_airing',
      '20261031000006_settings',
      '20261101000001_release_descriptions',
      '20261102000001_drop_episode_pack_weight',
      '20261104000001_description_file_sizes',
      '20261104000002_description_parser_version',
      '20261104000003_seeders_nullable',
      '20261105000001_queue_item_removals',
      '20261105000002_episode_file_source_path',
      '20261106000001_queue_item_translations',
      '20261107000001_queue_item_swaps',
      '20261113000001_episode_file_method',
      '20261113000002_episode_progress',
      '20261113000003_series_banner_image',
      '20261113000004_series_genres_studios_score',
      '20261113000005_series_description',
    ]);

    const tables = await tableNames(temp.context);
    for (const table of PLAN_TABLES) expect(tables).toContain(table);
    expect(tables).toContain('knex_migrations');
  });

  it('creates the three nullable airing columns (T10.1)', async () => {
    expect(await columnNames(temp, 'series')).toEqual(expect.arrayContaining(AIRING_COLUMNS));

    const rows = (await temp.context.knex.raw('pragma table_info(series)')) as {
      name: string;
      notnull: number;
      dflt_value: unknown;
    }[];
    for (const column of AIRING_COLUMNS) {
      const row = rows.find((candidate) => candidate.name === column);
      expect(row).toBeDefined();
      // Nullable and undefaulted: a row created before T10.1 honestly stays unknown.
      expect(row?.notnull).toBe(0);
      expect(row?.dflt_value).toBeNull();
    }
  });

  it('creates the appearance columns with their documented defaults', async () => {
    const rows = (await temp.context.knex.raw('pragma table_info(series)')) as {
      name: string;
      notnull: number;
      dflt_value: unknown;
    }[];
    const column = (name: string) => rows.find((candidate) => candidate.name === name);

    // The two arrays default to `'[]'`, so a row created before the migration reads as "no genres"
    // instead of a second kind of empty.
    expect(column('genres')).toMatchObject({ notnull: 1 });
    expect(String(column('genres')?.dflt_value)).toContain('[]');
    expect(column('studios')).toMatchObject({ notnull: 1 });
    expect(String(column('studios')?.dflt_value)).toContain('[]');

    // The score is honestly unknown until AniList rates the entry: nullable and undefaulted.
    expect(column('average_score')).toMatchObject({ notnull: 0 });
    expect(column('average_score')?.dflt_value).toBeNull();
  });

  it('defaults a row inserted without the appearance columns to empty arrays and a null score', async () => {
    const temp2 = await createTempDatabase();
    try {
      const inserted = (await temp2.context.knex
        .table('series')
        .insert({
          anilist_id: 424242,
          title_romaji: 'Defaults',
          format: 'TV',
          root_folder: '/library/Defaults',
          created_at: '2026-11-13T00:00:00.000Z',
        })
        .returning('id')) as { id: number }[];
      const row = await temp2.context
        .knex<{ genres: string; studios: string; average_score: number | null }>('series')
        .where('id', inserted[0]?.id ?? 0)
        .first();

      expect(row?.genres).toBe('[]');
      expect(row?.studios).toBe('[]');
      expect(row?.average_score).toBeNull();
    } finally {
      await temp2.cleanup();
    }
  });

  it('is idempotent: a second up applies nothing', async () => {
    const result = await runMigrations(temp.context.knex);
    expect(result.migrations).toEqual([]);
  });

  it('creates the query indexes', async () => {
    const indexes = await indexNames(temp.context);
    expect(indexes).toEqual(
      expect.arrayContaining([
        'releases_series_id_index',
        'releases_fetched_at_index',
        'queue_items_state_index',
        'episodes_series_id_index',
      ]),
    );
  });

  it('migrates down: every plan table and index is dropped', async () => {
    const result = await rollbackMigrations(temp.context.knex);
    expect(result.migrations).toHaveLength(23);

    const tables = await tableNames(temp.context);
    for (const table of PLAN_TABLES) expect(tables).not.toContain(table);
    // Only knex's own bookkeeping survives; `sqlite_sequence` is SQLite's AUTOINCREMENT counter.
    expect(tables.filter((name) => !name.startsWith('sqlite_'))).toEqual([
      'knex_migrations',
      'knex_migrations_lock',
    ]);

    const indexes = await indexNames(temp.context);
    expect(indexes).toEqual([]);
  });

  it('re-migrates up after the down', async () => {
    const result = await runMigrations(temp.context.knex);
    expect(result.batch).toBe(1);
    expect(result.migrations).toHaveLength(23);

    const tables = await tableNames(temp.context);
    for (const table of PLAN_TABLES) expect(tables).toContain(table);
    // The airing columns come back with the rest: `down()` dropped them, `up()` re-created them.
    expect(await columnNames(temp, 'series')).toEqual(expect.arrayContaining(AIRING_COLUMNS));
    // So do the appearance columns, in one write with their defaults.
    expect(await columnNames(temp, 'series')).toEqual(
      expect.arrayContaining(['genres', 'studios', 'average_score']),
    );
    expect(await temp.context.series.count()).toBe(0);
  });
});
