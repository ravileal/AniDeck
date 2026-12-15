import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { openDatabase } from '../db/index.js';
import type { DatabaseContext } from '../db/index.js';
import { KnexPendingPlayerSessionsRepository } from '../db/repositories/pending-player-sessions.repository.js';
import type { Episode, QueueItem, Series } from '../db/types.js';
import { PlayerSessions } from '../player/player.sessions.js';
import type { PlayerPort, PlayerSessionPort, PlayerTorrent } from '../player/player.port.js';
import { EpisodeListEnricher } from '../progress/episode-list.enricher.js';
import type { TransmissionPort, TorrentFile } from '../queue/transmission.port.js';
import type { EpisodeDto } from './series.dto.js';
import { toEpisodeDto } from './series.mapper.js';
import { deleteEpisodeFile } from './series.removal.episode.js';

const HASH = 'abcdef0123456789abcdef0123456789abcdef01';

class FakeTransmission implements TransmissionPort {
  readonly removed: [string, boolean][] = [];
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
  }
  async stopTorrent(): Promise<void> {}
  async startTorrent(): Promise<void> {}
  async moveToTop(): Promise<boolean> {
    return false;
  }
}

class FakePlayer implements PlayerPort {
  torrents: PlayerTorrent[] = [];
  readonly purgeCalls: [string, number][] = [];
  purgeOk = true;
  purgeThrows = false;

  async listTorrents(): Promise<PlayerTorrent[]> {
    return this.torrents;
  }
  async addTorrent(): Promise<never> {
    throw new Error('unused');
  }
  async subtitleInfo(): Promise<never> {
    throw new Error('unused');
  }
  async localSubtitleInfo(): Promise<never> {
    throw new Error('unused');
  }
  async enableLiveTranslation(): Promise<null> {
    return null;
  }
  async stopLibrarySession(): Promise<boolean> {
    return true;
  }
  async purgeTorrentIndex(hash: string, index: number): Promise<boolean> {
    this.purgeCalls.push([hash, index]);
    if (this.purgeThrows) throw new Error('player down');
    if (this.purgeOk) {
      const torrent = this.torrents.find((entry) => entry.hash === hash);
      if (torrent !== undefined) {
        torrent.files = torrent.files.filter((file) => file.index !== index);
      }
    }
    return this.purgeOk;
  }
}

const root = mkdtempSync(join(tmpdir(), 'anideck-episode-delete-'));
const library = join(root, 'library');
const downloads = join(root, 'downloads');
let context: DatabaseContext;
let config: AppConfig;
let transmission: FakeTransmission;
let player: FakePlayer;
let store: KnexPendingPlayerSessionsRepository;
const published: { topic: string; payload: Record<string, unknown> }[] = [];
const atPublish: {
  libraryExists: boolean;
  removed: [string, boolean][];
  purgeCalls: [string, number][];
}[] = [];
let libraryFile1 = '';

const loggerStub = {
  log: () => undefined,
  warn: () => undefined,
  error: () => undefined,
} as unknown as Logger;

beforeEach(async () => {
  context = await openDatabase({ path: ':memory:', migrate: true });
  config = loadConfig({
    DB_PATH: ':memory:',
    LIBRARY_PATH: library,
    DOWNLOADS_PATH: downloads,
    WEB_DIST: '/tmp/none',
    HUB_URL: 'http://127.0.0.1:8095',
    PLAYER_ENABLED: '1',
    PLAYER_URL: 'http://player.test:8498',
    PLAYER_TOKEN: 'tok',
  });
  transmission = new FakeTransmission();
  player = new FakePlayer();
  store = new KnexPendingPlayerSessionsRepository(context.knex);
  published.length = 0;
  atPublish.length = 0;
});

afterEach(async () => {
  await context.close();
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
});

const playerSessionsPort = (sessions: PlayerSessions): PlayerSessionPort => ({
  releaseSessions: (paths) => sessions.release(paths),
  retryPendingSessions: () => sessions.retry(),
  purgeTorrentIndex: (hash, index) => sessions.purgeTorrentIndex(hash, index),
});

const newSessions = (): PlayerSessions =>
  new PlayerSessions({ config, player, logger: loggerStub, pendingStore: store });

interface Seeded {
  series: Series;
  episodes: Episode[];
  item: QueueItem;
  library1: string;
  payload1: string;
  library2: string;
  payload2: string;
}

const seed = async (itemEpisodes: number[], withSiblingFile: boolean): Promise<Seeded> => {
  mkdirSync(join(library, 'Show'), { recursive: true });
  mkdirSync(join(downloads, 'pack'), { recursive: true });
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
  const item = await context.queue.create({
    seriesId: series.id,
    season: 1,
    episodes: itemEpisodes,
    infoHash: HASH,
    state: 'imported',
  });
  const library1 = join(library, 'Show', 'Show - 01.mkv');
  const payload1 = join(downloads, 'pack', 'Show - 01.mkv');
  const library2 = join(library, 'Show', 'Show - 02.mkv');
  const payload2 = join(downloads, 'pack', 'Show - 02.mkv');
  writeFileSync(library1, 'lib1');
  writeFileSync(payload1, 'pay1');
  const first = rows[0];
  if (first === undefined) throw new Error('seed rows missing');
  await context.episodes.saveFile({
    episodeId: first.id,
    path: library1,
    sourcePath: payload1,
    size: 4,
    queueItemId: item.id,
  });
  await context.episodes.setHasFile(first.id, true);
  if (withSiblingFile) {
    writeFileSync(library2, 'lib2');
    writeFileSync(payload2, 'pay2');
    const second = rows[1];
    if (second === undefined) throw new Error('seed rows missing');
    await context.episodes.saveFile({
      episodeId: second.id,
      path: library2,
      sourcePath: payload2,
      size: 4,
      queueItemId: item.id,
    });
    await context.episodes.setHasFile(second.id, true);
  }
  await context.progress.upsert({
    episodeId: first.id,
    positionSeconds: 100,
    durationSeconds: 1000,
  });
  transmission.files = [
    { index: 1, name: 'Show - 02.mkv', size: 900, bytesCompleted: 900, wanted: true },
    { index: 0, name: 'Show - 01.mkv', size: 700, bytesCompleted: 700, wanted: true },
    { index: 2, name: 'Show - 01.srt', size: 10, bytesCompleted: 10, wanted: true },
  ];
  player.torrents = [
    {
      hash: HASH,
      name: 'Show pack',
      percentDone: 1,
      files: [
        { index: 0, name: 'Show - 01.mkv', length: 700, bytesCompleted: 700 },
        { index: 1, name: 'Show - 02.mkv', length: 900, bytesCompleted: 900 },
      ],
    },
  ];
  libraryFile1 = library1;
  return {
    series,
    episodes: await context.episodes.listBySeries(series.id),
    item,
    library1,
    payload1,
    library2,
    payload2,
  };
};

const deps = (sessions: PlayerSessions) => ({
  seriesRepo: context.series,
  episodeRepo: context.episodes,
  queueRepo: context.queue,
  publisher: {
    publish: async (topic: string, payload: Record<string, unknown>) => {
      published.push({ topic, payload });
      atPublish.push({
        libraryExists: existsSync(libraryFile1),
        removed: [...transmission.removed],
        purgeCalls: [...player.purgeCalls],
      });
      return { eventId: published.length, status: 202 };
    },
  } as never,
  config,
  logger: loggerStub,
  playerVerdicts: null,
  playerSessions: playerSessionsPort(sessions),
  transmission,
});

const downloadDto = (item: QueueItem): EpisodeDto['download'] => ({
  queueItemId: item.id,
  state: 'imported',
  infoHash: HASH,
  phase: 'imported',
  prepareError: null,
  lastError: null,
  jumpedAt: null,
});

describe('episode delete purge (spec 49)', () => {
  it('D1: sole episode — torrent removed direct, player purged at the episode index, no residue', async () => {
    const seeded = await seed([1], false);
    const first = seeded.episodes[0];
    if (first === undefined || first.file === null) throw new Error('seed missing file');

    // ANTES
    expect(existsSync(seeded.library1)).toBe(true);
    expect(existsSync(seeded.payload1)).toBe(true);
    expect(transmission.removed).toEqual([]);
    expect(player.purgeCalls).toEqual([]);

    await deleteEpisodeFile(deps(newSessions()), seeded.series, 1, 1);

    // DURANTE (snapshot inside the publish, before the answer completes)
    expect(atPublish[0]?.libraryExists).toBe(false);
    expect(atPublish[0]?.removed).toEqual([[HASH, false]]);
    expect(atPublish[0]?.purgeCalls).toEqual([[HASH, 0]]);

    // DEPOIS
    expect(existsSync(seeded.library1)).toBe(false);
    expect(existsSync(seeded.payload1)).toBe(false);
    expect(transmission.removed).toEqual([[HASH, false]]);
    expect(player.purgeCalls).toEqual([[HASH, 0]]);
    const progress = await context.progress.listBySeries(seeded.series.id);
    expect(progress.get(first.id)).toBeUndefined();
    const rows = await context.episodes.listBySeries(seeded.series.id);
    expect(rows[0]?.file).toBeNull();
    expect(published[0]?.payload).toMatchObject({
      torrent_action: 'remove',
      torrent_delete_data: false,
      info_hash: HASH,
    });
  });

  it('K3: cross-row sibling — E1 deleted, sibling imported in a separate row of the same hash keeps the torrent', async () => {
    const seeded = await seed([1], true);
    // A second row on the same hash names episode 2 — the file that row imported. The covering
    // row of episode 1 knows nothing about it; the verdict must look across every row of the hash.
    const siblingItem = await context.queue.create({
      seriesId: seeded.series.id,
      season: 1,
      episodes: [2],
      infoHash: HASH,
      state: 'imported',
    });

    // ANTES
    expect(existsSync(seeded.library1)).toBe(true);
    expect(existsSync(seeded.library2)).toBe(true);
    expect(transmission.removed).toEqual([]);
    expect(player.purgeCalls).toEqual([]);

    await deleteEpisodeFile(deps(newSessions()), seeded.series, 1, 1);

    // DURANTE (snapshot inside the publish)
    expect(atPublish[0]?.removed).toEqual([]);
    expect(atPublish[0]?.purgeCalls).toEqual([[HASH, 0]]);

    // DEPOIS: torrent kept, E1 gone, sibling row and both copies intact, its index untouched.
    expect(transmission.removed).toEqual([]);
    expect(player.purgeCalls).toEqual([[HASH, 0]]);
    expect(existsSync(seeded.library1)).toBe(false);
    expect(existsSync(seeded.payload1)).toBe(false);
    expect(existsSync(seeded.library2)).toBe(true);
    expect(existsSync(seeded.payload2)).toBe(true);
    const rows = await context.episodes.listBySeries(seeded.series.id);
    expect(rows[0]?.file).toBeNull();
    expect(rows[1]?.file?.path).toBe(seeded.library2);
    expect(await context.queue.findById(seeded.item.id)).toBeNull();
    await expect(context.queue.findById(siblingItem.id)).resolves.toMatchObject({
      state: 'imported',
      episodes: [2],
    });
    expect(published[0]?.payload).toMatchObject({
      torrent_action: 'keep',
      torrent_delete_data: false,
      info_hash: HASH,
      download_id: seeded.item.id,
    });
  });

  it('D2: siblings in the pack — torrent kept, only the deleted index purged, sibling intact both sides', async () => {
    const seeded = await seed([1, 2], true);

    await deleteEpisodeFile(deps(newSessions()), seeded.series, 1, 1);

    expect(transmission.removed).toEqual([]);
    expect(player.purgeCalls).toEqual([[HASH, 0]]);
    expect(existsSync(seeded.library1)).toBe(false);
    expect(existsSync(seeded.payload1)).toBe(false);
    expect(existsSync(seeded.library2)).toBe(true);
    expect(existsSync(seeded.payload2)).toBe(true);
    const rows = await context.episodes.listBySeries(seeded.series.id);
    expect(rows[0]?.file).toBeNull();
    expect(rows[1]?.file?.path).toBe(seeded.library2);
    expect(published[0]?.payload).toMatchObject({
      torrent_action: 'keep',
      torrent_delete_data: false,
    });
  });

  it('D4: player purge failing — delete still succeeds and the purge stays pending persisted', async () => {
    const seeded = await seed([1], false);
    player.purgeThrows = true;

    await expect(
      deleteEpisodeFile(deps(newSessions()), seeded.series, 1, 1),
    ).resolves.toBeUndefined();

    expect(existsSync(seeded.library1)).toBe(false);
    expect(transmission.removed).toEqual([[HASH, false]]);
    const pending = await store.listPendingPlayerSessions();
    expect(pending.map((row) => row.ref)).toEqual([`purge:${HASH}:0`]);

    // Retry with the player back clears the persisted purge (fresh instance = restart).
    player.purgeThrows = false;
    const restarted = newSessions();
    expect(await restarted.retry()).toBe(0);
    expect(await store.listPendingPlayerSessions()).toEqual([]);
    expect(player.purgeCalls).toEqual([
      [HASH, 0],
      [HASH, 0],
    ]);
  });

  it('D6: journey — imported episode with progress and covering download leaves zero residue', async () => {
    const seeded = await seed([1], false);
    const first = seeded.episodes[0];
    if (first === undefined || first.file === null) throw new Error('seed missing file');
    const enricher = new EpisodeListEnricher(context.progress, context.episodes, player, config);

    // ANTES
    const before = await enricher.enrich(
      seeded.series.id,
      seeded.episodes.map((row) => toEpisodeDto(row, { download: downloadDto(seeded.item) })),
    );
    expect(before[0]?.progress).toMatchObject({ positionSeconds: 100 });
    // Spec 52: the covering download is `imported` (not live), so the torrent source no longer
    // wins over the library file — the imported episode answers its library thumb, still
    // versioned by the episode_files id. (Under spec 49 this pinned `/thumb/<HASH>/0?`.)
    expect(before[0]?.thumbUrl).toContain('/thumb/local/');
    expect(before[0]?.thumbUrl).not.toContain(`/thumb/${HASH}/0?`);
    expect(before[0]?.thumbUrl).toContain(`v=${first.file.id}`);
    expect(transmission.removed).toEqual([]);
    expect(player.purgeCalls).toEqual([]);

    await deleteEpisodeFile(deps(newSessions()), seeded.series, 1, 1);

    // DEPOIS: files gone both sides, torrent removed, purge called once, enricher sees nothing.
    expect(existsSync(seeded.library1)).toBe(false);
    expect(existsSync(seeded.payload1)).toBe(false);
    expect(transmission.removed).toEqual([[HASH, false]]);
    expect(player.purgeCalls).toEqual([[HASH, 0]]);
    const afterRows = await context.episodes.listBySeries(seeded.series.id);
    const after = await enricher.enrich(
      seeded.series.id,
      afterRows.map((row) => toEpisodeDto(row, { download: null })),
    );
    expect(after[0]?.progress).toBeNull();
    expect(after[0]?.thumbUrl).toBeNull();
    expect(after[0]?.file).toBeNull();
  });
});
