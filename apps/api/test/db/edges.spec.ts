import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMigrationSource,
  DuplicateAnilistIdError,
  openDatabase,
} from '../../src/db/index.js';
import type {
  DatabaseContext,
  EpisodeRepository,
  QueueRepository,
  Series,
} from '../../src/db/index.js';
import { createTempDatabase } from './helpers.js';
import type { TempDatabase } from './helpers.js';

/**
 * Defensive/recovery branches: the paths that only fire when the database misbehaves. They are
 * covered with spies instead of contrived schemas, because the app relies on the unique index and
 * on read-back for correctness.
 */

const SERIES_INPUT = {
  anilistId: 104103,
  titleRomaji: 'Yagate Kimi ni Naru',
  format: 'TV',
  rootFolder: './data/animes/Yagate Kimi ni Naru',
};

describe('repository recovery branches', () => {
  let temp: TempDatabase;
  let series: Series;

  beforeEach(async () => {
    temp = await createTempDatabase();
    series = await temp.context.series.create(SERIES_INPUT);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await temp.cleanup();
  });

  it('maps a unique-index violation to DuplicateAnilistIdError even if the pre-check is bypassed', async () => {
    const repo = temp.context.series;
    vi.spyOn(repo, 'findByAnilistId').mockResolvedValue(null);

    await expect(repo.create(SERIES_INPUT)).rejects.toBeInstanceOf(DuplicateAnilistIdError);
    vi.restoreAllMocks();
    expect(await temp.context.series.count()).toBe(1);
  });

  it('rethrows non-unique database errors unchanged', async () => {
    const broken: DatabaseContext = await openDatabase({ path: temp.path });
    const repo = broken.series;
    vi.spyOn(repo, 'findByAnilistId').mockResolvedValue(null);
    await broken.close();

    await expect(repo.create({ ...SERIES_INPUT, anilistId: 7 })).rejects.toThrow(/connection/i);
  });

  it('treats an empty patch as a read', async () => {
    const unchanged = await temp.context.series.update(series.id, {});
    expect(unchanged?.id).toBe(series.id);
  });

  it('lists no episodes for a series without episodes', async () => {
    expect(await temp.context.episodes.listBySeries(series.id)).toEqual([]);
  });

  it('throws when an episode file cannot be read back after the upsert', async () => {
    const [episode] = await temp.context.episodes.createMany(series.id, [{ number: 1 }]);
    const repo: EpisodeRepository = temp.context.episodes;
    vi.spyOn(repo, 'findFile').mockResolvedValue(null);

    await expect(
      repo.saveFile({ episodeId: episode?.id ?? 0, path: '/x.mkv', size: 1 }),
    ).rejects.toThrow(/cannot be read back/);
  });

  it('throws when a queue item cannot be read back after the insert', async () => {
    const repo: QueueRepository = temp.context.queue;
    vi.spyOn(repo, 'findById').mockResolvedValue(null);

    await expect(repo.create({ seriesId: series.id })).rejects.toThrow(/cannot be read back/);
    vi.restoreAllMocks();
    expect(await temp.context.queue.count()).toBe(1);
  });

  it('breaks release sort ties by insertion id', async () => {
    await temp.context.releases.insertMany([
      { seriesId: series.id, indexer: 'nyaa', title: 'a', guid: 'g1', size: 1, seeders: 1 },
      { seriesId: series.id, indexer: 'nyaa', title: 'b', guid: 'g2', size: 1, seeders: 1 },
      { seriesId: series.id, indexer: 'nyaa', title: 'c', guid: 'g3', size: 1, seeders: 1 },
    ]);

    const listed = await temp.context.releases.listBySeries(series.id);
    expect(listed.map((item) => item.guid)).toEqual(['g1', 'g2', 'g3']);
  });
});

describe('createMigrationSource', () => {
  it('lists migrations in name order and exposes the module name', async () => {
    const noop = async (): Promise<void> => undefined;
    const source = createMigrationSource([
      { name: '20260101000002_b', up: noop, down: noop },
      { name: '20260101000001_a', up: noop, down: noop },
    ]);

    const listed = await source.getMigrations();
    expect(listed.map((migration) => migration.name)).toEqual([
      '20260101000001_a',
      '20260101000002_b',
    ]);
    expect(source.getMigrationName(listed[0]!)).toBe('20260101000001_a');
    expect(await source.getMigration(listed[0]!)).toEqual({ up: noop, down: noop });
  });

  it('rejects an unknown migration instead of silently skipping it', async () => {
    const noop = async (): Promise<void> => undefined;
    const source = createMigrationSource([]);

    await expect(
      source.getMigration({ name: '20260101000003_missing', up: noop, down: noop }),
    ).rejects.toThrow(/unknown migration/);
  });
});
