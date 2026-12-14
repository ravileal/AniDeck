import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { openDatabase } from '../db/index.js';
import type { DatabaseContext } from '../db/index.js';
import { removeQueueImportedFiles } from './queue.cancel.removal.js';
import type { CancelRemovalDeps } from './queue.cancel.removal.js';

/**
 * Spec 49 item 3 (D3): a cancel takes back the files its row imported — library **and** torrent
 * payload below `DOWNLOADS_PATH` — and touches neither a sibling's copies nor a payload that
 * lives outside the downloads tree.
 */

const root = mkdtempSync(join(tmpdir(), 'anideck-cancel-payload-'));
const library = join(root, 'library');
const downloads = join(root, 'downloads');
const outside = join(root, 'outside');
let context: DatabaseContext;
let config: AppConfig;

beforeEach(async () => {
  context = await openDatabase({ path: ':memory:', migrate: true });
  config = loadConfig({
    DB_PATH: ':memory:',
    LIBRARY_PATH: library,
    DOWNLOADS_PATH: downloads,
    WEB_DIST: '/tmp/none',
    HUB_URL: 'http://127.0.0.1:8095',
  });
});

afterEach(async () => {
  await context.close();
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
});

const deps = (): CancelRemovalDeps => ({
  seriesRepo: context.series,
  episodeRepo: context.episodes,
  queueRepo: context.queue,
  publisher: {
    publish: async () => ({ eventId: 1, status: 202 }),
  } as never,
  config,
  playerVerdicts: null,
  playerSessions: null,
});

const seedSeries = async () => {
  mkdirSync(join(library, 'Show'), { recursive: true });
  mkdirSync(join(downloads, 'pack'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  const series = await context.series.create({
    anilistId: 49,
    titleRomaji: 'Show',
    format: 'TV',
    rootFolder: join(library, 'Show'),
    episodesTotal: 2,
  });
  const rows = await context.episodes.createMany(series.id, [
    { season: 1, number: 1 },
    { season: 1, number: 2 },
  ]);
  return { series, rows };
};

const placeFile = async (
  episodeId: number,
  libraryPath: string,
  payloadPath: string,
  queueItemId: string,
): Promise<void> => {
  writeFileSync(libraryPath, 'lib');
  writeFileSync(payloadPath, 'pay');
  await context.episodes.saveFile({
    episodeId,
    path: libraryPath,
    sourcePath: payloadPath,
    size: 3,
    queueItemId,
  });
  await context.episodes.setHasFile(episodeId, true);
};

describe('cancel removal unlinks the payload (spec 49 D3)', () => {
  it('unlinks the cancelled item payload inside DOWNLOADS_PATH and leaves the sibling intact', async () => {
    const { series, rows } = await seedSeries();
    const first = rows[0];
    const second = rows[1];
    if (first === undefined || second === undefined) throw new Error('seed rows missing');
    const item = await context.queue.create({
      seriesId: series.id,
      season: 1,
      episodes: [1, 2],
      state: 'cancelled',
    });
    const library1 = join(library, 'Show', 'Show - 01.mkv');
    const payload1 = join(downloads, 'pack', 'Show - 01.mkv');
    const library2 = join(library, 'Show', 'Show - 02.mkv');
    const payload2 = join(downloads, 'pack', 'Show - 02.mkv');
    await placeFile(first.id, library1, payload1, item.id);
    await placeFile(second.id, library2, payload2, 'another-item');

    // ANTES
    expect(existsSync(payload1)).toBe(true);
    expect(existsSync(payload2)).toBe(true);

    const removed = await removeQueueImportedFiles(deps(), item);

    // DEPOIS
    expect(removed).toBe(1);
    expect(existsSync(library1)).toBe(false);
    expect(existsSync(payload1)).toBe(false);
    expect(existsSync(library2)).toBe(true);
    expect(existsSync(payload2)).toBe(true);
    const after = await context.episodes.listBySeries(series.id);
    expect(after[0]?.file).toBeNull();
    expect(after[1]?.file?.path).toBe(library2);
  });

  it('leaves a payload outside DOWNLOADS_PATH alone', async () => {
    const { series, rows } = await seedSeries();
    const first = rows[0];
    if (first === undefined) throw new Error('seed rows missing');
    const item = await context.queue.create({
      seriesId: series.id,
      season: 1,
      episodes: [1],
      state: 'cancelled',
    });
    const library1 = join(library, 'Show', 'Show - 01.mkv');
    const payloadOutside = join(outside, 'Show - 01.mkv');
    await placeFile(first.id, library1, payloadOutside, item.id);

    const removed = await removeQueueImportedFiles(deps(), item);

    expect(removed).toBe(1);
    expect(existsSync(library1)).toBe(false);
    expect(existsSync(payloadOutside)).toBe(true);
  });
});
