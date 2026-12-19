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
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { openDatabase } from '../db/index.js';
import type { DatabaseContext } from '../db/index.js';
import { QueueLifecycleService } from './queue.lifecycle.js';
import { QueueReadService } from './queue.reads.js';
import { removeQueueImportedFiles } from './queue.cancel.removal.js';
import type { CancelRemovalDeps } from './queue.cancel.removal.js';
import type { TransmissionPort, TorrentFile } from './transmission.port.js';

/**
 * Spec 51 — cancel one episode inside a multi-episode pack item.
 *
 * E1: trimming episode 11 of `[11,26]` keeps the item alive on `[26]`, re-selects the torrent
 * to the remaining episodes plus the active sibling's, unlinks only episode 11's copies, drops
 * its progress and purges its player index once. E1b is the still-downloading shape (no
 * `episode_files` row for 11): the payload path and the purge index resolve from the torrent
 * file list. E2: trimming the last episode delegates to the whole-item cancel exactly once.
 * E3/E4 pin the guards and the warn-only selection failure.
 */

const HASH = 'abcdef0123456789abcdef0123456789abcdef01';
const PAUSED_AT = '2026-11-05T12:00:00.000Z';

const root = mkdtempSync(join(tmpdir(), 'anideck-cancel-episode-'));
const library = join(root, 'library');
const downloads = join(root, 'downloads');
let context: DatabaseContext;
let config: AppConfig;

const published: { topic: string; payload: Record<string, unknown> }[] = [];
const publisher = {
  publish: async (topic: string, payload: Record<string, unknown>) => {
    published.push({ topic, payload });
    return { eventId: published.length, status: 202 };
  },
} as never;

const purgeCalls: [string, number][] = [];
const playerSessions = {
  purgeTorrentIndex: async (hash: string, index: number): Promise<boolean> => {
    purgeCalls.push([hash, index]);
    return true;
  },
  releaseSessions: async () => ({ stopped: 0, pending: 0, incomplete: false }),
  retryPendingSessions: async () => 0,
};

interface DuringSelect {
  episodes: number[] | null;
  payload11Exists: boolean;
}

class FakeTransmission implements TransmissionPort {
  files: TorrentFile[] = [];
  readonly selected: [string, number[]][] = [];
  readonly removed: [string, boolean][] = [];
  readonly duringSelect: DuringSelect[] = [];
  failList = false;
  duringSelectProbe: (() => Promise<DuringSelect>) | null = null;

  async listFiles(): Promise<TorrentFile[]> {
    if (this.failList) throw new Error('transmission is down');
    return this.files;
  }
  async listTorrentHashes(): Promise<string[]> {
    return [];
  }
  async selectFiles(infoHash: string, wanted: readonly number[]): Promise<void> {
    this.selected.push([infoHash, [...wanted]]);
    if (this.duringSelectProbe !== null) this.duringSelect.push(await this.duringSelectProbe());
  }
  async removeTorrent(infoHash: string, deleteLocalData: boolean): Promise<void> {
    this.removed.push([infoHash, deleteLocalData]);
  }
  async stopTorrent(): Promise<void> {}
  async startTorrent(): Promise<void> {}
  async moveToTop(): Promise<boolean> {
    return false;
  }
}

let transmission: FakeTransmission;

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
  purgeCalls.length = 0;
});

afterEach(async () => {
  await context.close();
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  vi.restoreAllMocks();
});

const cancelDeps = (): CancelRemovalDeps => ({
  seriesRepo: context.series,
  episodeRepo: context.episodes,
  queueRepo: context.queue,
  publisher,
  config,
  playerVerdicts: null,
  playerSessions: playerSessions as never,
  transmission,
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
      removal: (item, episodeNumber) => removeQueueImportedFiles(cancelDeps(), item, episodeNumber),
      publisher,
      config,
      outbox: { rearmAndAttempt: async () => null },
    },
    (id) => reads.detail(id),
  );
};

/** Nest's error body, whatever exception type carried it. */
const errorBody = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse;
    return typeof response === 'function' ? response.call(error) : undefined;
  }
};

interface Seeded {
  seriesId: number;
  itemId: string;
  siblingId: string;
  episodeIds: Map<number, number>;
  lib: Map<number, string>;
  pay: Map<number, string>;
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

/**
 * `[11,26]` downloading on HASH with an active `[1]` sibling on the same hash. Episode 11's
 * file row exists only when `episode11HasFileRow` — the still-downloading shape writes the
 * payload partial but has imported nothing yet.
 */
const seedPack = async (episode11HasFileRow: boolean): Promise<Seeded> => {
  mkdirSync(join(library, 'Show'), { recursive: true });
  mkdirSync(join(downloads, 'pack'), { recursive: true });
  const series = await context.series.create({
    anilistId: 51,
    titleRomaji: 'Show',
    format: 'TV',
    rootFolder: join(library, 'Show'),
    episodesTotal: 26,
  });
  const rows = await context.episodes.createMany(series.id, [
    { season: 1, number: 1 },
    { season: 1, number: 11 },
    { season: 1, number: 26 },
  ]);
  const episodeIds = new Map(rows.map((row) => [row.number, row.id]));
  const idOf = (number: number): number => {
    const id = episodeIds.get(number);
    if (id === undefined) throw new Error(`seed missing episode ${number}`);
    return id;
  };
  const item = await context.queue.create({
    seriesId: series.id,
    season: 1,
    episodes: [11, 26],
    infoHash: HASH,
    state: 'downloading',
  });
  const sibling = await context.queue.create({
    seriesId: series.id,
    season: 1,
    episodes: [1],
    infoHash: HASH.toUpperCase(),
    state: 'downloading',
  });
  const lib = new Map<number, string>();
  const pay = new Map<number, string>();
  for (const number of [1, 11, 26]) {
    lib.set(number, join(library, 'Show', `Show - ${String(number).padStart(2, '0')}.mkv`));
    pay.set(number, join(downloads, 'pack', `Show - ${String(number).padStart(2, '0')}.mkv`));
  }
  const libOf = (number: number): string => lib.get(number) as string;
  const payOf = (number: number): string => pay.get(number) as string;
  await placeFile(idOf(26), libOf(26), payOf(26), item.id, 'twentysix');
  await placeFile(idOf(1), libOf(1), payOf(1), sibling.id, 'one');
  if (episode11HasFileRow) {
    await placeFile(idOf(11), libOf(11), payOf(11), item.id, 'eleven');
  } else {
    writeFileSync(payOf(11), 'pay-eleven-partial');
  }
  for (const number of [1, 11, 26]) {
    await context.progress.upsert({
      episodeId: idOf(number),
      positionSeconds: 10,
      durationSeconds: 1000,
    });
  }
  transmission.files = [
    { index: 0, name: 'pack/Show - 01.mkv', size: 7, bytesCompleted: 7, wanted: true },
    { index: 1, name: 'pack/Show - 11.mkv', size: 7, bytesCompleted: 3, wanted: true },
    { index: 2, name: 'pack/Show - 26.mkv', size: 7, bytesCompleted: 7, wanted: true },
  ];
  return { seriesId: series.id, itemId: item.id, siblingId: sibling.id, episodeIds, lib, pay };
};

const progressOf = async (episodeId: number) => context.progress.find(episodeId);

describe('cancelEpisode — POST /api/v1/queue/:id/episodes/:number/cancel (spec 51)', () => {
  it('E1: trims 11 first, re-selects 1+26, unlinks only 11, purge (hash, idx11) once', async () => {
    const seeded = await seedPack(true);
    const pay11 = seeded.pay.get(11) as string;
    const inode26 = statSync(seeded.pay.get(26) as string).ino;
    const inode1 = statSync(seeded.pay.get(1) as string).ino;
    // ANTES: both episodes in flight under one item; nothing selected or purged by us yet.
    await expect(context.queue.findById(seeded.itemId)).resolves.toMatchObject({
      state: 'downloading',
      episodes: [11, 26],
    });
    expect(existsSync(pay11)).toBe(true);
    expect(await progressOf(seeded.episodeIds.get(11) as number)).not.toBeNull();
    expect(transmission.selected).toEqual([]);
    expect(purgeCalls).toEqual([]);

    transmission.duringSelectProbe = async () => {
      const row = await context.queue.findById(seeded.itemId);
      return { episodes: row?.episodes ?? null, payload11Exists: existsSync(pay11) };
    };

    const dto = await lifecycle().cancelEpisode(seeded.itemId, 11);

    // DURANTE: at select time the trim was already persisted and 11's payload still existed —
    // the cleanup runs after the re-selection, never before the trim.
    expect(transmission.duringSelect).toEqual([{ episodes: [26], payload11Exists: true }]);
    // DEPOIS: the item lives on with only 26; wanted is exactly episodes 1 and 26 (indices 0, 2).
    expect(dto.episodes).toEqual([26]);
    expect(dto.state).toBe('downloading');
    expect(dto.downloadRemovedAt).toBeNull();
    expect(transmission.selected).toEqual([[HASH, [0, 2]]]);
    expect(transmission.removed).toEqual([]);
    // Only episode 11's copies are gone; 26 and the sibling's 1 keep inode and bytes.
    expect(existsSync(seeded.lib.get(11) as string)).toBe(false);
    expect(existsSync(pay11)).toBe(false);
    expect(statSync(seeded.pay.get(26) as string).ino).toBe(inode26);
    expect(readFileSync(seeded.pay.get(26) as string, 'utf8')).toBe('pay-twentysix');
    expect(statSync(seeded.pay.get(1) as string).ino).toBe(inode1);
    expect(readFileSync(seeded.pay.get(1) as string, 'utf8')).toBe('pay-one');
    expect(existsSync(seeded.lib.get(26) as string)).toBe(true);
    expect(existsSync(seeded.lib.get(1) as string)).toBe(true);
    // Progress of 11 is gone; the others survive. The player purge hit idx11 exactly once.
    expect(await progressOf(seeded.episodeIds.get(11) as number)).toBeNull();
    expect(await progressOf(seeded.episodeIds.get(26) as number)).not.toBeNull();
    expect(await progressOf(seeded.episodeIds.get(1) as number)).not.toBeNull();
    expect(purgeCalls).toEqual([[HASH, 1]]);
    await expect(context.queue.findById(seeded.siblingId)).resolves.toMatchObject({
      state: 'downloading',
      episodes: [1],
    });
  });

  it('E1: a paused item stays paused through the trim', async () => {
    const seeded = await seedPack(true);
    await context.queue.markPaused(seeded.itemId, PAUSED_AT);

    const dto = await lifecycle().cancelEpisode(seeded.itemId, 11);

    expect(dto.episodes).toEqual([26]);
    expect(dto.state).toBe('downloading');
    expect(dto.pausedAt).toBe(PAUSED_AT);
    expect(transmission.selected).toEqual([[HASH, [0, 2]]]);
    expect(transmission.removed).toEqual([]);
  });

  it('E1b: still downloading with no episode_files row — payload and purge resolve from the torrent list', async () => {
    const seeded = await seedPack(false);
    const pay11 = seeded.pay.get(11) as string;
    // ANTES: no file row for 11 (nothing imported), but a partial payload and a progress row.
    const before = await context.episodes.listBySeries(seeded.seriesId);
    expect(before.find((row) => row.number === 11)?.file).toBeNull();
    expect(existsSync(pay11)).toBe(true);
    expect(await progressOf(seeded.episodeIds.get(11) as number)).not.toBeNull();

    const dto = await lifecycle().cancelEpisode(seeded.itemId, 11);

    // DEPOIS: the partial payload resolved via the torrent list is unlinked, progress dropped
    // by removeFile (file row or not), purge resolved by episode name, siblings untouched.
    expect(dto.episodes).toEqual([26]);
    expect(transmission.selected).toEqual([[HASH, [0, 2]]]);
    expect(existsSync(pay11)).toBe(false);
    expect(existsSync(seeded.pay.get(26) as string)).toBe(true);
    expect(existsSync(seeded.pay.get(1) as string)).toBe(true);
    expect(await progressOf(seeded.episodeIds.get(11) as number)).toBeNull();
    expect(await progressOf(seeded.episodeIds.get(26) as number)).not.toBeNull();
    expect(purgeCalls).toEqual([[HASH, 1]]);
  });

  it('E1c: a file another row imported is never touched by this item’s episode cancel', async () => {
    const seeded = await seedPack(true);
    // Re-attribute episode 11's file to the sibling row: the roster names it, the origin does not.
    await placeFile(
      seeded.episodeIds.get(11) as number,
      seeded.lib.get(11) as string,
      seeded.pay.get(11) as string,
      seeded.siblingId,
      'eleven',
    );

    const dto = await lifecycle().cancelEpisode(seeded.itemId, 11);

    expect(dto.episodes).toEqual([26]);
    expect(transmission.selected).toEqual([[HASH, [0, 2]]]);
    expect(existsSync(seeded.lib.get(11) as string)).toBe(true);
    expect(readFileSync(seeded.pay.get(11) as string, 'utf8')).toBe('pay-eleven');
    expect(await progressOf(seeded.episodeIds.get(11) as number)).not.toBeNull();
    expect(purgeCalls).toEqual([]);
  });

  it('E2: trimming the last episode delegates to the whole-item cancel exactly once', async () => {
    mkdirSync(join(library, 'Show'), { recursive: true });
    mkdirSync(join(downloads, 'pack'), { recursive: true });
    const series = await context.series.create({
      anilistId: 52,
      titleRomaji: 'Show',
      format: 'TV',
      rootFolder: join(library, 'Show'),
      episodesTotal: 26,
    });
    const rows = await context.episodes.createMany(series.id, [{ season: 1, number: 26 }]);
    const episodeId = rows[0]?.id as number;
    const item = await context.queue.create({
      seriesId: series.id,
      season: 1,
      episodes: [26],
      infoHash: HASH,
      state: 'downloading',
    });
    const libPath = join(library, 'Show', 'Show - 26.mkv');
    const payPath = join(downloads, 'pack', 'Show - 26.mkv');
    await placeFile(episodeId, libPath, payPath, item.id, 'twentysix');
    transmission.files = [
      { index: 2, name: 'pack/Show - 26.mkv', size: 7, bytesCompleted: 7, wanted: true },
    ];

    // ANTES
    expect(existsSync(libPath)).toBe(true);
    expect(transmission.removed).toEqual([]);

    const dto = await lifecycle().cancelEpisode(item.id, 26);

    // DEPOIS: one transition to cancelled, one entry-only torrent removal, the stamp, files gone.
    expect(dto.state).toBe('cancelled');
    expect(dto.lastError).toBe('cancelled_by_user');
    expect(dto.downloadRemovedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const transitions = await context.queue.listTransitions(item.id);
    expect(transitions.filter((row) => row.to === 'cancelled')).toHaveLength(1);
    expect(transmission.removed).toEqual([[HASH, false]]);
    expect(transmission.selected).toEqual([]);
    expect(existsSync(libPath)).toBe(false);
    expect(existsSync(payPath)).toBe(false);
    const after = await context.episodes.listBySeries(series.id);
    expect(after[0]?.file).toBeNull();
  });

  it('E3: guards refuse without touching disk or torrent', async () => {
    const seeded = await seedPack(true);

    // Episode outside the item.
    expect(await errorBody(lifecycle().cancelEpisode(seeded.itemId, 99))).toEqual({
      error: 'episode_not_in_item',
    });
    await expect(context.queue.findById(seeded.itemId)).resolves.toMatchObject({
      episodes: [11, 26],
    });

    // Terminal and importing rows are not cancellable by episode either.
    const imported = await context.queue.create({
      seriesId: seeded.seriesId,
      season: 1,
      episodes: [11],
      infoHash: HASH,
      state: 'imported',
    });
    const importing = await context.queue.create({
      seriesId: seeded.seriesId,
      season: 1,
      episodes: [11],
      infoHash: HASH,
      state: 'importing',
    });
    for (const row of [imported, importing]) {
      expect(await errorBody(lifecycle().cancelEpisode(row.id, 11))).toEqual({
        error: 'not_cancellable',
      });
      expect((await context.queue.findById(row.id))?.state).toBe(row.state);
    }

    // Unknown id.
    expect(
      await errorBody(lifecycle().cancelEpisode('00000000-0000-4000-8000-000000000000', 11)),
    ).toEqual({ error: 'not_found' });

    // Negative: nothing anywhere was touched.
    expect(transmission.selected).toEqual([]);
    expect(transmission.removed).toEqual([]);
    expect(purgeCalls).toEqual([]);
    expect(existsSync(seeded.pay.get(11) as string)).toBe(true);
    expect(existsSync(seeded.pay.get(26) as string)).toBe(true);
    expect(existsSync(seeded.pay.get(1) as string)).toBe(true);
  });

  it('E4: a failing selection still answers the trimmed item, warns, and touches no other episode', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const seeded = await seedPack(true);
    const inode26 = statSync(seeded.pay.get(26) as string).ino;
    const inode1 = statSync(seeded.pay.get(1) as string).ino;
    transmission.failList = true;

    const dto = await lifecycle().cancelEpisode(seeded.itemId, 11);

    expect(dto.episodes).toEqual([26]);
    expect(dto.state).toBe('downloading');
    expect(warn.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(transmission.selected).toEqual([]);
    expect(transmission.removed).toEqual([]);
    expect(purgeCalls).toEqual([]);
    // Negative: no other episode's payload was unlinked.
    expect(statSync(seeded.pay.get(26) as string).ino).toBe(inode26);
    expect(statSync(seeded.pay.get(1) as string).ino).toBe(inode1);
    expect(existsSync(seeded.lib.get(26) as string)).toBe(true);
    expect(existsSync(seeded.lib.get(1) as string)).toBe(true);
    await expect(context.queue.findById(seeded.siblingId)).resolves.toMatchObject({
      state: 'downloading',
      episodes: [1],
    });
  });

  it('E4b (review): a failing siblings read skips the re-selection entirely — never a partial wanted set', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const seeded = await seedPack(true);
    const inode1 = statSync(seeded.pay.get(1) as string).ino;
    const inode26 = statSync(seeded.pay.get(26) as string).ino;
    // The siblings lookup reads the live rows through `queue.list`; make that read fail.
    vi.spyOn(context.queue, 'list').mockRejectedValue(new Error('queue read failed'));

    const dto = await lifecycle().cancelEpisode(seeded.itemId, 11);

    // The trim still answers and the episode-scoped cleanup still runs (11 gone, purge fired)…
    expect(dto.episodes).toEqual([26]);
    expect(dto.state).toBe('downloading');
    expect(warn.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(existsSync(seeded.pay.get(11) as string)).toBe(false);
    expect(purgeCalls).toEqual([[HASH, 1]]);
    // …but the wanted set is never recomputed from a partial union (spec 51 §3): selecting only
    // the remaining episodes would deselect the live sibling's files.
    expect(transmission.selected).toEqual([]);
    expect(transmission.removed).toEqual([]);
    expect(statSync(seeded.pay.get(1) as string).ino).toBe(inode1);
    expect(statSync(seeded.pay.get(26) as string).ino).toBe(inode26);
    expect(existsSync(seeded.lib.get(1) as string)).toBe(true);
  });
});
