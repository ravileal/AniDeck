import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rollbackMigrations, runMigrations } from '../../src/db/index.js';
import { createTempDatabase, indexNames, tableNames } from './helpers.js';
import type { TempDatabase } from './helpers.js';

const PLAN_TABLES = [
  'blocklist',
  'episode_files',
  'episodes',
  'queue_item_transitions',
  'queue_items',
  'releases',
  'series',
];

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
    ]);

    const tables = await tableNames(temp.context);
    for (const table of PLAN_TABLES) expect(tables).toContain(table);
    expect(tables).toContain('knex_migrations');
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
    expect(result.migrations).toHaveLength(7);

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
    expect(result.migrations).toHaveLength(7);

    const tables = await tableNames(temp.context);
    for (const table of PLAN_TABLES) expect(tables).toContain(table);
    expect(await temp.context.series.count()).toBe(0);
  });
});
