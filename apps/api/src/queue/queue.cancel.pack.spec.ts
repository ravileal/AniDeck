import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { openDatabase } from '../db/index.js';
import type { DatabaseContext } from '../db/index.js';
import { deleteEpisodeFile } from '../series/series.removal.episode.js';
import type { TransmissionPort, TorrentFile } from './transmission.port.js';
import { QueueLifecycleService } from './queue.lifecycle.js';
import { QueueReadService } from './queue.reads.js';
import { removeQueueImportedFiles } from './queue.cancel.removal.js';
import type { CancelRemovalDeps } from './queue.cancel.removal.js';

/**
 * Spec 50 — cancelling one item of a pack must not wipe the pack.
 *
 * K1 (FS proof): the sole active owner is removed with `deleteLocalData=false` and only the
 * cancelled row's own payload is unlinked; a sibling file in the same pack directory keeps its
 * inode and bytes. K5 (journey): cancel the active item, the imported sibling row and files stay
 * intact, and only deleting that sibling's episode then answers `remove`.
 */

const HASH = 'abcdef0123456789abcdef0123456789abcdef01';

const root = mkdtempSync(join(tmpdir(), 'anideck-cancel-pack-'));
const library = join(root, 'library');
const downloads = join(root, 'downloads');
let context: DatabaseContext;
let config: AppConfig;
let payload1Path = '';
let payload2Path = '';

const loggerStub = {
  log: () => undefined,
  warn: () => undefined,
  error: () => undefined,
} as unknown as Logger;

class FakeTransmission implements TransmissionPort {
  readonly removed: [string, boolean][] = [];
  readonly atRemove: { payload1: boolean; payload2: boolean }[] = [];
  files: TorrentFile[] = [];

  async listFiles(): Promise<TorrentFile[]> {
    return this.files;
  }
  async listTorrentHashes(): Promise<string[]> {
    return [];
  }
  async selectFiles(): Promise<void> {}
  async removeTorrent(infoHash: string, deleteLocalData: boolean): Promise<void> {
    this.removed.push([infoHash, deleteLocalData]);
    this.atRemove.push({
      payload1: existsSync(payload1Path),
      payload2: existsSync(payload2Path),
    });
  }
  async stopTorrent(): Promise<void> {}
  async startTorrent(): Promise<void> {}
  async moveToTop(): Promise<boolean> {
    return false;
  }
}

let transmission: FakeTransmission;
const published: { topic: string; payload: Record<string, unknown> }[] = [];
const publisher = {
  publish: async (topic: string, payload: Record<string, unknown>) => {
    published.push({ topic, payload });
    return { eventId: published.length, status: 202 };
  },
} as never;

beforeEach(async () => {
  context = await openDatabase({ path: ':memory:', migrate: true });
  config = loadConfig({
    DB_PATH: ':memory:',
    LIBRARY_PATH: library,
    DOWNLOADS_PATH: downloads,
    WEB_DIST: '/tmp/none',
    HUB_URL: 'http://127.0.0.1:8095',
  });
  transmission = new FakeTransmission();
  published.length = 0;
});

afterEach(async () => {
  await context.close();
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
});

const cancelDeps = (): CancelRemovalDeps => ({
  seriesRepo: context.series,
  episodeRepo: context.episodes,
  queueRepo: context.queue,
  publisher,
  config,
  playerVerdicts: null,
  playerSessions: null,
});

const lifecycle = (): QueueLifecycleService => {
  const reads = new QueueReadService({
    queue: context.queue,
    releases: context.releases,
    series: context.series,
  });
  return new QueueLifecycleService(
    {
      queue: context.queue,
      releases: context.releases,
      series: context.series,
      transmission,
      player: null,
      clock: { wake: async () => undefined } as never,
      removal: (item) => removeQueueImportedFiles(cancelDeps(), item),
      publisher,
      config,
      outbox: { rearmAndAttempt: async () => null },
    },
    (id) => reads.detail(id),
  );
};

interface Seeded {
  seriesId: number;
  title: string;
  library1: string;
  library2: string;
  itemA: string;
  itemB: string;
  episode2Id: number;
}

const placeFile = async (
  episodeId: number,
  libraryPath: string,
  payloadPath: string,
  queueItemId: string,
  bytes: string,
): Promise<void> => {
  writeFileSync(libraryPath, `lib-${bytes}`);
  writeFileSync(payloadPath, `pay-${bytes}`);
  await context.episodes.saveFile({
    episodeId,
    path: libraryPath,
    sourcePath: payloadPath,
    size: bytes.length + 4,
    queueItemId,
  });
  await context.episodes.setHasFile(episodeId, true);
};

/** A active (downloading, episode 1) and B imported (episode 2) on one pack hash. */
const seedPack = async (withItemAFile: boolean): Promise<Seeded> => {
  mkdirSync(join(library, 'Show'), { recursive: true });
  mkdirSync(join(downloads, 'pack'), { recursive: true });
  const series = await context.series.create({
    anilistId: 50,
    titleRomaji: 'Show',
    format: 'TV',
    rootFolder: join(library, 'Show'),
    episodesTotal: 2,
  });
  const rows = await context.episodes.createMany(series.id, [
    { season: 1, number: 1 },
    { season: 1, number: 2 },
  ]);
  const first = rows[0];
  const second = rows[1];
  if (first === undefined || second === undefined) throw new Error('seed rows missing');
  const itemA = await context.queue.create({
    seriesId: series.id,
    season: 1,
    episodes: [1],
    infoHash: HASH,
    state: 'downloading',
  });
  const itemB = await context.queue.create({
    seriesId: series.id,
    season: 1,
    episodes: [2],
    infoHash: HASH,
    state: 'imported',
  });
  const library1 = join(library, 'Show', 'Show - 01.mkv');
  payload1Path = join(downloads, 'pack', 'Show - 01.mkv');
  const library2 = join(library, 'Show', 'Show - 02.mkv');
  payload2Path = join(downloads, 'pack', 'Show - 02.mkv');
  if (withItemAFile) {
    await placeFile(first.id, library1, payload1Path, itemA.id, 'one');
  } else {
    writeFileSync(payload1Path, 'pay-one');
  }
  await placeFile(second.id, library2, payload2Path, itemB.id, 'two');
  transmission.files = [
    { index: 0, name: 'pack/Show - 01.mkv', size: 7, bytesCompleted: 7, wanted: true },
    { index: 1, name: 'pack/Show - 02.mkv', size: 7, bytesCompleted: 7, wanted: true },
  ];
  return {
    seriesId: series.id,
    title: series.titleRomaji,
    library1,
    library2,
    itemA: itemA.id,
    itemB: itemB.id,
    episode2Id: second.id,
  };
};

describe('cancel a pack item keeps the pack (spec 50)', () => {
  it('K1: sole active owner — removeTorrent(hash, false) once, own payload unlinked, sibling payload intact', async () => {
    const seeded = await seedPack(true);
    const inodeBefore = statSync(payload2Path).ino;
    const bytesBefore = readFileSync(payload2Path, 'utf8');

    // ANTES
    expect(existsSync(payload1Path)).toBe(true);
    expect(existsSync(payload2Path)).toBe(true);
    expect(transmission.removed).toEqual([]);

    await lifecycle().cancel(seeded.itemA);

    // DURANTE: when the client was told to drop the entry, no payload had been unlinked yet.
    expect(transmission.atRemove).toEqual([{ payload1: true, payload2: true }]);
    // DEPOIS
    expect(transmission.removed).toEqual([[HASH, false]]);
    const rowA = await context.queue.findById(seeded.itemA);
    expect(rowA?.state).toBe('cancelled');
    expect(rowA?.downloadRemovedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(existsSync(seeded.library1)).toBe(false);
    expect(existsSync(payload1Path)).toBe(false);
    expect(existsSync(payload2Path)).toBe(true);
    expect(statSync(payload2Path).ino).toBe(inodeBefore);
    expect(readFileSync(payload2Path, 'utf8')).toBe(bytesBefore);
    expect(existsSync(seeded.library2)).toBe(true);
    await expect(context.queue.findById(seeded.itemB)).resolves.toMatchObject({
      state: 'imported',
      episodes: [2],
    });
    const rows = await context.episodes.listBySeries(seeded.seriesId);
    expect(rows[0]?.file).toBeNull();
    expect(rows[1]?.file?.path).toBe(seeded.library2);
    expect(published).toHaveLength(1);
    expect(published[0]?.payload).toMatchObject({
      episodes: [1],
      torrent_action: 'remove',
      torrent_delete_data: false,
    });
  });

  it('K5: journey — cancel A leaves B intact; deleting B episode answers remove only then, payload pinned', async () => {
    const seeded = await seedPack(false);
    const inodeB = statSync(payload2Path).ino;

    // ANTES
    expect(existsSync(payload1Path)).toBe(true);
    expect(existsSync(payload2Path)).toBe(true);
    expect(transmission.removed).toEqual([]);

    await lifecycle().cancel(seeded.itemA);

    // DURANTE/DEPOIS do cancel: entry dropped without data, B row and files untouched.
    expect(transmission.removed).toEqual([[HASH, false]]);
    expect(existsSync(payload1Path)).toBe(true);
    expect(existsSync(payload2Path)).toBe(true);
    expect(statSync(payload2Path).ino).toBe(inodeB);
    await expect(context.queue.findById(seeded.itemB)).resolves.toMatchObject({
      state: 'imported',
      episodes: [2],
    });
    expect(published.filter((call) => call.topic === 'file.removed')).toEqual([]);

    const series = await context.series.findById(seeded.seriesId);
    if (series === null) throw new Error('series missing');
    await deleteEpisodeFile(
      {
        seriesRepo: context.series,
        episodeRepo: context.episodes,
        queueRepo: context.queue,
        publisher,
        config,
        logger: loggerStub,
        playerVerdicts: null,
        playerSessions: null,
        transmission,
      },
      series,
      1,
      2,
    );

    // DEPOIS do delete de B: verdict remove, direct drop without data, B copies unlinked by name,
    // the rest of the pack (episode 1 payload) stays on disk as cache.
    expect(transmission.removed).toEqual([
      [HASH, false],
      [HASH, false],
    ]);
    expect(existsSync(seeded.library2)).toBe(false);
    expect(existsSync(payload2Path)).toBe(false);
    expect(existsSync(payload1Path)).toBe(true);
    const removedEvents = published.filter((call) => call.topic === 'file.removed');
    expect(removedEvents).toHaveLength(1);
    expect(removedEvents[0]?.payload).toEqual({
      event: 'EpisodeFileDelete',
      title: seeded.title,
      series_id: seeded.seriesId,
      season: 1,
      episodes: [2],
      path: seeded.library2,
      torrent_path: payload2Path,
      info_hash: HASH,
      download_id: seeded.itemB,
      torrent_action: 'remove',
      torrent_delete_data: false,
    });
  });
});
