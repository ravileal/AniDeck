import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MIGRATION_TABLE,
  createMigrationSource,
  migrations,
  rollbackMigrations,
  runMigrations,
} from '../../src/db/index.js';
import * as blocklistTransientPeers from '../../src/db/migrations/20261116000001_blocklist_transient_peers.js';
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
  'player_pending_sessions',
  'queue_outbox',
  'release_descriptions',
  'releases',
  'series',
  'settings',
  'translation_jobs',
  'translation_lease',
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
      '20261116000001_blocklist_transient_peers',
      '20261116000002_series_description_pt',
      '20261116000003_queue_paused_at',
      '20261116000004_episode_watched',
      '20261121000001_queue_item_prepare_state',
      '20261201000001_episode_file_queue_item',
      '20261204000001_queue_item_jump',
      '20261214000001_player_pending_sessions',
      '20261219000001_episode_file_playback',
      '20261219000002_queue_outbox',
      '20261225000001_translation_jobs',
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

  it('adds the nullable pt-BR synopsis pair (T41) and keeps the original column', async () => {
    const rows = (await temp.context.knex.raw('pragma table_info(series)')) as {
      name: string;
      notnull: number;
      dflt_value: unknown;
    }[];
    for (const column of ['description', 'description_pt', 'description_translated_at']) {
      const row = rows.find((candidate) => candidate.name === column);
      expect(row).toBeDefined();
      expect(row?.notnull).toBe(0);
      expect(row?.dflt_value).toBeNull();
    }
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

  it('adds the nullable pause marker to the queue row (T43)', async () => {
    const rows = (await temp.context.knex.raw('pragma table_info(queue_items)')) as {
      name: string;
      notnull: number;
      dflt_value: unknown;
    }[];
    const column = rows.find((candidate) => candidate.name === 'paused_at');

    // Nullable and undefaulted: a row written before T43 was never paused, so `NULL` is the truth
    // and no backfill is required.
    expect(column).toBeDefined();
    expect(column?.notnull).toBe(0);
    expect(column?.dflt_value).toBeNull();
  });

  it('adds the watched marker to the episode row with a truthful default (T45)', async () => {
    const rows = (await temp.context.knex.raw('pragma table_info(episodes)')) as {
      name: string;
      notnull: number;
      dflt_value: unknown;
    }[];
    const column = rows.find((candidate) => candidate.name === 'watched');

    // Not nullable and defaulting to 0: every episode written before the control existed is
    // honestly unwatched, and no backfill is needed.
    expect(column).toBeDefined();
    expect(column?.notnull).toBe(1);
    // SQLite reports the literal default as a quoted string (`'0'`).
    expect(String(column?.dflt_value)).toBe("'0'");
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
    expect(result.migrations).toHaveLength(34);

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
    expect(result.migrations).toHaveLength(34);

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

/**
 * T39 — the transient blocklist reason. `up()` deletes the `no_healthy_peers` rows and nothing else;
 * `down()` cannot restore data it never stored, so it rebuilds the table's original shape empty.
 */
describe('20261116000001_blocklist_transient_peers', () => {
  const AT = '2026-11-08T00:00:00.000Z';

  const blocklistRows = async (
    temp: TempDatabase,
  ): Promise<{ info_hash: string; reason: string }[]> =>
    temp.context
      .knex<{ info_hash: string; reason: string }>('blocklist')
      .select('info_hash', 'reason')
      .orderBy('id', 'asc');

  it('deletes exactly the no_healthy_peers rows on up', async () => {
    const temp = await createTempDatabase({ migrate: false });
    try {
      // Everything before the T39 migration, so the rows exist when it runs. The T41 migration is
      // held back too, so this spec keeps pinning the blocklist migration's own effect.
      const held = new Set([
        '20261116000001_blocklist_transient_peers',
        '20261116000002_series_description_pt',
        '20261116000003_queue_paused_at',
        '20261116000004_episode_watched',
        '20261121000001_queue_item_prepare_state',
        '20261201000001_episode_file_queue_item',
        '20261204000001_queue_item_jump',
        '20261214000001_player_pending_sessions',
        '20261219000001_episode_file_playback',
        '20261219000002_queue_outbox',
        '20261225000001_translation_jobs',
      ]);
      const before = migrations.filter((migration) => !held.has(migration.name));
      expect(before.at(-1)?.name).toBe('20261113000005_series_description');
      await temp.context.knex.migrate.latest({
        migrationSource: createMigrationSource(before),
        tableName: MIGRATION_TABLE,
      });
      await temp.context.knex('blocklist').insert([
        {
          info_hash: 'a'.repeat(40),
          series_id: 1,
          release_id: 5,
          reason: 'no_healthy_peers',
          created_at: AT,
        },
        {
          info_hash: 'b'.repeat(40),
          series_id: 1,
          release_id: 6,
          reason: 'no_video_files',
          created_at: AT,
        },
        {
          info_hash: 'c'.repeat(40),
          series_id: 2,
          release_id: null,
          reason: 'no_healthy_peers',
          created_at: AT,
        },
      ]);

      const applied = await runMigrations(temp.context.knex);

      expect(applied.batch).toBe(2);
      expect(applied.migrations).toEqual([
        '20261116000001_blocklist_transient_peers',
        '20261116000002_series_description_pt',
        '20261116000003_queue_paused_at',
        '20261116000004_episode_watched',
        '20261121000001_queue_item_prepare_state',
        '20261201000001_episode_file_queue_item',
        '20261204000001_queue_item_jump',
        '20261214000001_player_pending_sessions',
        '20261219000001_episode_file_playback',
        '20261219000002_queue_outbox',
        '20261225000001_translation_jobs',
      ]);
      expect(await blocklistRows(temp)).toEqual([
        { info_hash: 'b'.repeat(40), reason: 'no_video_files' },
      ]);
    } finally {
      await temp.cleanup();
    }
  });

  it('rebuilds the table structurally on down and invents no row', async () => {
    const temp = await createTempDatabase();
    try {
      await temp.context.knex('blocklist').insert([
        {
          info_hash: 'a'.repeat(40),
          series_id: 1,
          release_id: 5,
          reason: 'target_exists',
          created_at: AT,
        },
      ]);
      const columns = await columnNames(temp, 'blocklist');

      await blocklistTransientPeers.down(temp.context.knex);

      expect(await tableNames(temp.context)).toContain('blocklist');
      expect(await columnNames(temp, 'blocklist')).toEqual(columns);
      expect(await blocklistRows(temp)).toEqual([]);
    } finally {
      await temp.cleanup();
    }
  });
});

/**
 * Spec 58 — the additive playback-verdict columns. An existing `episode_files` row (and its
 * `has_file` / bytes claim) is preserved and becomes `unverified`, never `ready`.
 */
describe('20261219000001_episode_file_playback', () => {
  it('marks existing rows unverified while preserving has_file and the stored bytes claim', async () => {
    const temp = await createTempDatabase({ migrate: false });
    try {
      const before = migrations.filter(
        (migration) => migration.name < '20261219000001_episode_file_playback',
      );
      await temp.context.knex.migrate.latest({
        migrationSource: createMigrationSource(before),
        tableName: MIGRATION_TABLE,
      });
      await temp.context.knex('series').insert({
        id: 1,
        anilist_id: 101573,
        title_romaji: 'Yagate Kimi ni Naru',
        format: 'TV',
        root_folder: '/animes/Yagate Kimi ni Naru',
        created_at: '2026-01-01T00:00:00.000Z',
      });
      await temp.context.knex('episodes').insert({
        id: 1,
        series_id: 1,
        season: 1,
        number: 1,
        has_file: 1,
      });
      await temp.context.knex('episode_files').insert({
        episode_id: 1,
        path: '/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01.mkv',
        size: 12345,
        imported_at: '2026-01-01T00:00:00.000Z',
      });

      const applied = await runMigrations(temp.context.knex);

      expect(applied.migrations).toEqual([
        '20261219000001_episode_file_playback',
        '20261219000002_queue_outbox',
        '20261225000001_translation_jobs',
      ]);
      const row = await temp.context.knex('episode_files').first<Record<string, unknown>>();
      expect(row).toMatchObject({
        path: '/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01.mkv',
        size: 12345,
        playback_state: 'unverified',
        playback_reason: null,
        playback_path: null,
        playback_size: null,
        playback_mtime: null,
      });
      const episode = await temp.context.knex('episodes').first<Record<string, unknown>>();
      expect(episode?.has_file).toBe(1);
    } finally {
      await temp.cleanup();
    }
  });
});

/** Spec 59 — the durable outbox table is additive: queue rows survive and `down()` drops only it. */
describe('20261219000002_queue_outbox', () => {
  it('adds the table and indexes without touching an existing queued row', async () => {
    const temp = await createTempDatabase({ migrate: false });
    try {
      const before = migrations.filter(
        (migration) => migration.name < '20261219000002_queue_outbox',
      );
      await temp.context.knex.migrate.latest({
        migrationSource: createMigrationSource(before),
        tableName: MIGRATION_TABLE,
      });
      const [seriesId] = await temp.context.knex('series').insert({
        anilist_id: 101573,
        title_romaji: 'Yagate Kimi ni Naru',
        format: 'TV',
        root_folder: '/library/Yagate Kimi ni Naru',
        created_at: '2026-12-01T00:00:00.000Z',
      });
      await temp.context.knex('queue_items').insert({
        id: 'legacy-queued-1',
        series_id: seriesId,
        season: 1,
        episodes: '[1]',
        state: 'queued',
        last_error: 'hub_unavailable',
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      });

      const applied = await runMigrations(temp.context.knex);

      expect(applied.migrations).toEqual([
        '20261219000002_queue_outbox',
        '20261225000001_translation_jobs',
      ]);
      expect(await tableNames(temp.context)).toContain('queue_outbox');
      expect(await columnNames(temp, 'queue_outbox')).toEqual([
        'id',
        'queue_item_id',
        'topic',
        'idempotency_key',
        'payload',
        'state',
        'origin',
        'attempts',
        'last_status',
        'last_error',
        'next_attempt_at',
        'hub_event_id',
        'created_at',
        'updated_at',
        'delivered_at',
      ]);
      expect(await indexNames(temp.context)).toEqual(
        expect.arrayContaining([
          'queue_outbox_state_next_attempt_at_index',
          'queue_outbox_queue_item_id_index',
        ]),
      );
      expect(
        await temp.context.knex('queue_items').where('id', 'legacy-queued-1').first(),
      ).toMatchObject({ state: 'queued', last_error: 'hub_unavailable' });

      const outboxMigration = migrations.find(
        (migration) => migration.name === '20261219000002_queue_outbox',
      );
      if (outboxMigration === undefined) throw new Error('outbox migration not registered');
      await outboxMigration.down(temp.context.knex);
      expect(await tableNames(temp.context)).not.toContain('queue_outbox');
      expect(
        await temp.context.knex('queue_items').where('id', 'legacy-queued-1').first(),
      ).toMatchObject({ state: 'queued', last_error: 'hub_unavailable' });
    } finally {
      await temp.cleanup();
    }
  });
});

/**
 * Translation control plane (Task 1): the job table and the DB-backed lease are additive, with
 * the status check constraint and the two query indexes; `down()` drops both tables and indexes.
 */
describe('20261225000001_translation_jobs', () => {
  it('creates both tables with their indexes and drops them on down', async () => {
    const temp = await createTempDatabase();
    try {
      expect(await tableNames(temp.context)).toEqual(
        expect.arrayContaining(['translation_jobs', 'translation_lease']),
      );
      expect(await columnNames(temp, 'translation_jobs')).toEqual([
        'id',
        'path',
        'fingerprint',
        'status',
        'reason',
        'attempts',
        'defer_count',
        'priority',
        'next_attempt_at',
        'lease_token',
        'lease_expires_at',
        'last_error',
        'created_at',
        'updated_at',
      ]);
      expect(await columnNames(temp, 'translation_lease')).toEqual(['name', 'owner', 'expires_at']);
      expect(await indexNames(temp.context)).toEqual(
        expect.arrayContaining(['translation_jobs_path_unique', 'translation_jobs_due']),
      );

      const migration = migrations.find(
        (candidate) => candidate.name === '20261225000001_translation_jobs',
      );
      if (migration === undefined) throw new Error('translation jobs migration not registered');
      await migration.down(temp.context.knex);

      const tables = await tableNames(temp.context);
      expect(tables).not.toContain('translation_jobs');
      expect(tables).not.toContain('translation_lease');
      const indexes = await indexNames(temp.context);
      expect(indexes).not.toContain('translation_jobs_path_unique');
      expect(indexes).not.toContain('translation_jobs_due');
    } finally {
      await temp.cleanup();
    }
  });

  it('rejects a status outside the enum', async () => {
    const temp = await createTempDatabase();
    try {
      await expect(
        temp.context.knex('translation_jobs').insert({
          id: 'bad',
          path: '/animes/bad.mkv',
          fingerprint: '1:1',
          status: 'unknown',
          next_attempt_at: '2026-12-25T10:00:00.000Z',
          created_at: '2026-12-25T10:00:00.000Z',
          updated_at: '2026-12-25T10:00:00.000Z',
        }),
      ).rejects.toThrow(/CHECK constraint/i);
    } finally {
      await temp.cleanup();
    }
  });
});
