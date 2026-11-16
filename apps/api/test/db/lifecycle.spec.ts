import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_DB_PATH,
  ensureDatabaseDirectory,
  openDatabase,
  resolveDatabasePath,
  rollbackMigrations,
  runMigrations,
} from '../../src/db/index.js';
import type {
  DatabaseContext,
  EpisodeRepository,
  QueueRepository,
  ReleaseRepository,
  SeriesRepository,
} from '../../src/db/index.js';
import { DatabaseModule } from '../../src/db/database.module.js';
import {
  createDatabaseProviders,
  DATABASE_CONTEXT,
  EPISODE_REPOSITORY,
  QUEUE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
} from '../../src/db/nest.providers.js';
import { seedDemoData } from '../../src/db/seed.js';
import { createTempDatabase } from './helpers.js';

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'anime-tracker-lifecycle-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('database lifecycle', () => {
  it('creates the parent directory for a nested DB_PATH', async () => {
    const root = tempDir();
    const path = join(root, 'nested', 'deeper', 'anime.db');

    const context = await openDatabase({ path, migrate: true });
    expect(existsSync(path)).toBe(true);
    expect(await context.ping()).toBe(true);
    expect(await context.series.count()).toBe(0);

    await context.close();
    expect(await context.ping()).toBe(false);
  });

  it('falls back to the contract default path and honours DB_PATH', () => {
    const previous = process.env.DB_PATH;
    try {
      delete process.env.DB_PATH;
      expect(resolveDatabasePath()).toBe(DEFAULT_DB_PATH);
      expect(resolveDatabasePath('/tmp/explicit.db')).toBe('/tmp/explicit.db');
      process.env.DB_PATH = '/tmp/from-env.db';
      expect(resolveDatabasePath()).toBe('/tmp/from-env.db');
    } finally {
      if (previous === undefined) delete process.env.DB_PATH;
      else process.env.DB_PATH = previous;
    }
  });

  it('skips directory creation for in-memory databases', () => {
    expect(ensureDatabaseDirectory(':memory:')).toBeNull();
    expect(ensureDatabaseDirectory('file::memory:?cache=shared')).toBeNull();
  });

  it('can roll back and re-apply from the open context', async () => {
    const temp = await createTempDatabase();
    try {
      expect((await rollbackMigrations(temp.context.knex)).migrations).toHaveLength(26);
      expect((await runMigrations(temp.context.knex)).migrations).toHaveLength(26);
    } finally {
      await temp.cleanup();
    }
  });

  it('seeds an empty database once', async () => {
    const temp = await createTempDatabase();
    try {
      const first = await seedDemoData(temp.context);
      expect(first).toEqual({ seeded: true, seriesId: 1, episodeCount: 13 });
      expect(await temp.context.episodes.countBySeries(first.seriesId ?? 0)).toBe(13);

      const second = await seedDemoData(temp.context);
      expect(second).toEqual({ seeded: false, seriesId: null, episodeCount: 0 });
      expect(await temp.context.series.count()).toBe(1);
    } finally {
      await temp.cleanup();
    }
  });
});

describe('DatabaseModule', () => {
  it('provides the four repository ports through DI tokens', async () => {
    const path = join(tempDir(), 'di.db');
    const moduleRef = await Test.createTestingModule({
      providers: createDatabaseProviders({ path, migrate: true }),
    }).compile();

    const seriesRepo = moduleRef.get<SeriesRepository>(SERIES_REPOSITORY);
    const episodeRepo = moduleRef.get<EpisodeRepository>(EPISODE_REPOSITORY);
    const releaseRepo = moduleRef.get<ReleaseRepository>(RELEASE_REPOSITORY);
    const queueRepo = moduleRef.get<QueueRepository>(QUEUE_REPOSITORY);

    const series = await seriesRepo.create({
      anilistId: 1,
      titleRomaji: 'Cowboy Bebop',
      format: 'TV',
      rootFolder: './data/animes/Cowboy Bebop',
    });
    expect((await episodeRepo.createMany(series.id, [{ number: 1 }])).length).toBe(1);
    expect(await releaseRepo.listBySeries(series.id)).toEqual([]);
    expect((await queueRepo.create({ seriesId: series.id })).state).toBe('queued');

    await moduleRef.close();
  });

  it('closes the connection on module destroy', async () => {
    const path = join(tempDir(), 'module.db');
    const previous = process.env.DB_PATH;
    process.env.DB_PATH = path;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [DatabaseModule] }).compile();

      const context = moduleRef.get<DatabaseContext>(DATABASE_CONTEXT);
      expect(await context.ping()).toBe(true);
      expect(existsSync(path)).toBe(true);

      await moduleRef.close();
      expect(await context.ping()).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.DB_PATH;
      else process.env.DB_PATH = previous;
    }
  });
});
