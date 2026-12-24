import 'reflect-metadata';
import { createHash } from 'node:crypto';
import type { RawRelease, ReleaseDescription } from '@ravileal/anideck-indexers';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config/config.js';
import type { Series } from '../../src/db/types.js';
import type { TorrentFileDto } from '../../src/queue/queue.files.dto.js';
import { TransmissionClient } from '../../src/queue/transmission.client.js';
import type { ReleaseDescriptionFetcher } from '../../src/releases/release-descriptions.service.js';
import type { ReleaseDto } from '../../src/releases/releases.dto.js';
import type { ReleaseSearchInput, ReleaseSearchPort } from '../../src/releases/releases.port.js';
import { startFakeTransmissionServer } from './fake-transmission.js';
import type {
  FakeStateSnapshot,
  FakeTorrentState,
  FakeTransmissionServer,
} from './fake-transmission.js';
import { createQueueTestApp } from './helpers.js';
import type { QueueTestApp } from './helpers.js';

/**
 * Spec 64: end-to-end regression of the DBZ `1145` case (own-season rescue + walk past the silent
 * `1147` page + selection/grab) over the real API, the real `TransmissionClient` and the CLI fake
 * Transmission server. No production code changes: the fix of spec 63 is already on `main`.
 */

const sha1 = (seed: string): string => createHash('sha1').update(seed).digest('hex');

const PACK_HASH = sha1('own-season-pack-vs-batch-pack');
const BATCH_HASH = sha1('own-season-pack-vs-batch-batch');
const FOREIGN_HASH = sha1('own-season-pack-vs-batch-foreign');

const GUID_1145 = 'https://nyaa.si/view/1478354';
const GUID_1147 = 'https://nyaa.si/view/2186298';
const GUID_1148 = 'https://nyaa.si/view/9999003';

const TITLE_1145 =
  '[iKaos] [SoM] Dragon Ball Z - S01 (001-039) v4 - [LEVEL SETS] Multi-Audio [Broadcast JPN+ENG+Ocean Dubs][1080p][x264][8bit]';
const TITLE_1147 = '[King Cold] Dragon Ball Z 1-291 English Dub 1080p Bluray x265';
const TITLE_1148 = '[Group] Dragon Ball Z S03E04 [1080p][x264]';

const PUBLISHED_AT = new Date('2025-07-01T00:00:00.000Z');

const rawRelease = (
  title: string,
  guid: string,
  infoHash: string,
  seeders: number,
): RawRelease => ({
  indexer: 'nyaa',
  title,
  guid,
  link: guid,
  torrentUrl: null,
  infoHash,
  size: 5_000_000_000,
  seeders,
  leechers: null,
  category: 'Anime - English-translated',
  trusted: false,
  publishedAt: PUBLISHED_AT,
  raw: {},
});

const RAW_RELEASES: readonly RawRelease[] = [
  rawRelease(TITLE_1145, GUID_1145, PACK_HASH, 22),
  rawRelease(TITLE_1147, GUID_1147, BATCH_HASH, 11),
  rawRelease(TITLE_1148, GUID_1148, FOREIGN_HASH, 30),
];

const range = (start: number, end: number): number[] =>
  Array.from({ length: end - start + 1 }, (_, index) => start + index);

const openApps: QueueTestApp[] = [];
const openServers: FakeTransmissionServer[] = [];

let seriesCounter = 0;

beforeEach(() => {
  vi.stubEnv('TRANSMISSION_USER', '');
  vi.stubEnv('TRANSMISSION_PASS', '');
});

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(openServers.splice(0).map((server) => server.stop()));
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const torrentOf = (state: FakeStateSnapshot, hash: string): FakeTorrentState => {
  const torrent = state.torrents.find((item) => item.infoHash === hash);
  if (torrent === undefined) throw new Error(`torrent ${hash} not found in fake state`);
  return torrent;
};

/** The fields an isolation assertion compares byte-for-byte between before/after snapshots. */
const snapshot = (torrent: FakeTorrentState) => ({
  id: torrent.id,
  name: torrent.name,
  infoHash: torrent.infoHash,
  status: torrent.status,
  labels: [...torrent.labels].sort(),
  downloadDir: torrent.downloadDir,
  percentDone: torrent.percentDone,
  leftUntilDone: torrent.leftUntilDone,
  files: torrent.files,
  fileStats: torrent.fileStats,
});

interface Scene {
  fake: FakeTransmissionServer;
  app: QueueTestApp;
  series: Series;
  asked: string[];
  searches: ReleaseSearchInput[];
  initialBatch: ReturnType<typeof snapshot>;
}

const PAGES: Readonly<Record<string, string>> = {
  [GUID_1147]: 'English dub only, no subtitles.',
  [GUID_1145]: 'Subtitles: English',
  [GUID_1148]: 'Subtitles: English',
};

const setupScene = async (): Promise<Scene> => {
  const fake = await startFakeTransmissionServer({ scenario: 'own-season-pack-vs-batch' });
  openServers.push(fake);
  const initial = await fake.client.state();
  const initialBatch = snapshot(torrentOf(initial, BATCH_HASH));

  const asked: string[] = [];
  const searches: ReleaseSearchInput[] = [];
  const descriptionFetcher: ReleaseDescriptionFetcher = async (
    url: string,
  ): Promise<ReleaseDescription> => {
    asked.push(url);
    const text = PAGES[url];
    if (text === undefined) throw new Error(`unexpected description fetch: ${url}`);
    return { url, text, files: [] };
  };
  const searchPort: ReleaseSearchPort = {
    async search(input) {
      searches.push(input);
      return [{ indexer: 'nyaa', releases: RAW_RELEASES, error: null }];
    },
  };

  const app = await createQueueTestApp({
    env: { TRANSMISSION_URL: fake.url },
    searchPort,
    descriptionFetcher,
  });
  openApps.push(app);

  seriesCounter += 1;
  const series = await app.db.series.create({
    anilistId: 200_000 + seriesCounter,
    titleRomaji: 'Dragon Ball Z',
    synonyms: ['DBZ', 'Dragonball Z'],
    format: 'TV',
    seasonIndex: 2,
    episodesTotal: 291,
    monitored: true,
    rootFolder: '/library/Dragon Ball Z',
  });
  await app.db.episodes.createMany(
    series.id,
    range(1, 291).map((number) => ({ season: 2, number, monitored: true })),
  );
  await app.db
    .knex('episodes')
    .where({ series_id: series.id, season: 2 })
    .where('number', '>=', 40)
    .update({ has_file: 1 });

  return { fake, app, series, asked, searches, initialBatch };
};

const expectFakeUntouched = async (
  scene: Scene,
  expectedHashes: readonly string[],
): Promise<FakeStateSnapshot> => {
  const state = await scene.fake.client.state();
  expect(state.calls).toEqual([]);
  expect(state.torrents.map((torrent) => torrent.infoHash).sort()).toEqual(
    [...expectedHashes].sort(),
  );
  expect(snapshot(torrentOf(state, BATCH_HASH))).toEqual(scene.initialBatch);
  return state;
};

const releaseByGuid = (releases: readonly ReleaseDto[], guid: string): ReleaseDto => {
  const release = releases.find((row) => row.guid === guid);
  if (release === undefined) throw new Error(`release ${guid} not found in response`);
  return release;
};

const expectOwnSeasonEvidence = (row: ReleaseDto | Record<string, unknown>): void => {
  const candidate = row as ReleaseDto;
  expect(candidate.verdict).toBe('accepted');
  expect(candidate.rejectedReason).toBeNull();
  expect(candidate.score).toBe(53);
  expect(candidate.parsed.subs).toBe('eng');
  expect(candidate.reasons).toEqual(
    expect.arrayContaining(['season:own', 'subs:eng', 'category:english', 'page_subs:en']),
  );
  expect(candidate.reasons).not.toContain('season_mismatch');
  expect(candidate.reasons).not.toContain('season:match');
};

const expectSilentBatch = (row: ReleaseDto | Record<string, unknown>): void => {
  const candidate = row as ReleaseDto;
  expect(candidate.verdict).toBe('accepted');
  expect(candidate.score).toBe(53);
  expect(candidate.parsed.subs).toBe('unknown');
  expect(candidate.reasons.some((reason) => reason.startsWith('page_subs:'))).toBe(false);
};

const refreshReleases = async (scene: Scene): Promise<ReleaseDto[]> => {
  const response = await request(scene.app.app.getHttpServer())
    .get(`/api/v1/series/${scene.series.id}/releases?refresh=true&episode=4`)
    .expect(200);
  return response.body as ReleaseDto[];
};

const grabFirstPack = async (scene: Scene) => {
  await refreshReleases(scene);
  const response = await request(scene.app.app.getHttpServer())
    .post(`/api/v1/series/${scene.series.id}/download-all`)
    .expect(200);
  const rows = await scene.app.db.queue.list({});
  const item = rows[0];
  if (item === undefined) throw new Error('download-all did not create a queue row');
  const queued = scene.app.publisher.calls.find((call) => call.topic === 'download.queued');
  if (queued === undefined) throw new Error('download.queued was not published');
  return { response, rows, item, queued };
};

describe('spec 64: DBZ 1145 own-season grab over fake Transmission', () => {
  it('case 1 — refresh walks 1147 then 1145 and keeps 1145 first with own-season evidence', async () => {
    const scene = await setupScene();
    const { fake, app, series, asked, searches } = scene;
    const server = app.app.getHttpServer();

    // ANTES: nothing stored, no page requested, no search, publisher idle, fake holding only the batch.
    const before = await request(server)
      .get(`/api/v1/series/${series.id}/releases?refresh=false`)
      .expect(200);
    expect(before.body).toEqual([]);
    expect(await app.db.releases.listBySeries(series.id)).toEqual([]);
    expect(app.publisher.calls).toEqual([]);
    expect(asked).toEqual([]);
    expect(searches).toEqual([]);
    await expectFakeUntouched(scene, [BATCH_HASH]);
    expect((await fake.client.state()).torrents.some((t) => t.infoHash === PACK_HASH)).toBe(false);

    // AÇÃO: refresh for episode 4.
    const body = await refreshReleases(scene);
    expect(body.map((row) => row.guid)).toEqual([GUID_1145, GUID_1147, GUID_1148]);

    const r1145 = releaseByGuid(body, GUID_1145);
    expectOwnSeasonEvidence(r1145);
    const r1147 = releaseByGuid(body, GUID_1147);
    expectSilentBatch(r1147);
    const r1148 = releaseByGuid(body, GUID_1148);
    expect(r1148.verdict).toBe('rejected');
    expect(r1148.rejectedReason).toBe('season_mismatch');
    expect(r1148.reasons).not.toContain('season:own');

    expect(asked).toEqual([GUID_1147, GUID_1145]);

    const persisted = await app.db.releases.listBySeries(series.id);
    expect(persisted.map((row) => row.guid)).toEqual([GUID_1145, GUID_1147, GUID_1148]);
    const p1145 = persisted.find((row) => row.guid === GUID_1145)!;
    const p1147 = persisted.find((row) => row.guid === GUID_1147)!;
    const p1148 = persisted.find((row) => row.guid === GUID_1148)!;
    expectOwnSeasonEvidence(p1145 as unknown as Record<string, unknown>);
    expectSilentBatch(p1147 as unknown as Record<string, unknown>);
    expect(p1148.verdict).toBe('rejected');
    expect(p1148.rejectedReason).toBe('season_mismatch');
    expect(p1148.reasons).not.toContain('season:own');

    expect(searches).toHaveLength(1);
    expect(searches[0]?.aliases).toContain('Dragon Ball Z');
    expect(searches[0]?.season).toBe(2);
    expect(searches[0]?.episode).toBe(4);

    // DEPOIS: refresh neither grabs nor touches the download client.
    expect(app.publisher.calls).toEqual([]);
    await expectFakeUntouched(scene, [BATCH_HASH]);
  });

  it('case 2 — download-all grabs the 1145 pack, publishes it and applies file selection on the fake', async () => {
    const scene = await setupScene();
    const { fake, app, series, asked, initialBatch } = scene;
    const server = app.app.getHttpServer();

    // ANTES: same empty state as case 1.
    expect(await app.db.releases.listBySeries(series.id)).toEqual([]);
    expect(await app.db.queue.list({})).toEqual([]);
    expect(app.publisher.calls).toEqual([]);
    expect(asked).toEqual([]);
    await expectFakeUntouched(scene, [BATCH_HASH]);

    // DURANTE: refresh + walk.
    const refreshed = await refreshReleases(scene);
    expect(refreshed.map((row) => row.guid)).toEqual([GUID_1145, GUID_1147, GUID_1148]);
    expectOwnSeasonEvidence(releaseByGuid(refreshed, GUID_1145));
    expectSilentBatch(releaseByGuid(refreshed, GUID_1147));
    expect(asked).toEqual([GUID_1147, GUID_1145]);
    expect(await app.db.queue.list({})).toEqual([]);
    expect(app.publisher.calls).toEqual([]);
    await expectFakeUntouched(scene, [BATCH_HASH]);

    const persisted = await app.db.releases.listBySeries(series.id);
    const release1145 = persisted.find((row) => row.guid === GUID_1145);
    if (release1145 === undefined) throw new Error('1145 was not persisted');
    const release1147 = persisted.find((row) => row.guid === GUID_1147);
    if (release1147 === undefined) throw new Error('1147 was not persisted');

    // AÇÃO: POST /download-all.
    const download = await request(server)
      .post(`/api/v1/series/${series.id}/download-all`)
      .expect(200);
    expect(download.body).toEqual({
      seriesId: series.id,
      queued: 39,
      skipped: 252,
      episodes: range(1, 39),
      failed: [],
    });

    // DEPOIS: one published queue row for the pack, never the batch.
    expect(asked).toEqual([GUID_1147, GUID_1145]);
    const rows = await app.db.queue.list({});
    expect(rows).toHaveLength(1);
    const item = rows[0]!;
    expect(item.state).toBe('published');
    expect(item.releaseId).toBe(release1145.id);
    expect(item.releaseId).not.toBe(release1147.id);
    expect(item.infoHash).toBe(PACK_HASH);
    expect(item.episodes).toEqual(range(1, 39));
    expect(item.season).toBe(2);
    expect(rows.some((row) => row.infoHash === BATCH_HASH)).toBe(false);

    expect(app.publisher.calls.map((call) => call.topic)).toEqual([
      'download.queued',
      'episode.grabbed',
    ]);
    const [queuedCall, grabbedCall] = app.publisher.calls;
    expect(queuedCall).toBeDefined();
    expect(grabbedCall).toBeDefined();
    expect(queuedCall!.payload.info_hash).toBe(PACK_HASH);
    expect(queuedCall!.payload.magnet).toContain(PACK_HASH);
    expect(queuedCall!.payload.episodes).toEqual(range(1, 39));
    expect(queuedCall!.payload.narrow_to_episodes).toBe(false);
    expect(queuedCall!.payload).not.toHaveProperty('season_agnostic');
    expect(queuedCall!.payload.download_id).toBe(item.id);
    expect(queuedCall!.options.idempotencyKey).toBe(item.id);
    expect(JSON.stringify(queuedCall!.payload)).not.toContain(BATCH_HASH);

    expect(grabbedCall!.payload.event).toBe('Grab');
    expect(grabbedCall!.payload.series_id).toBe(series.id);
    expect(grabbedCall!.payload.episodes).toEqual(range(1, 39));
    expect(grabbedCall!.payload.download_id).toBe(item.id);
    expect(grabbedCall!.options.idempotencyKey).toBe(`${item.id}:grabbed`);
    expect(
      app.publisher.calls.every((call) => !JSON.stringify(call.payload).includes(BATCH_HASH)),
    ).toBe(true);

    // The API grab never talks to Transmission: the executor owns `torrent-add`.
    await expectFakeUntouched(scene, [BATCH_HASH]);

    // Simulated executor: add the published magnet.
    const magnet = queuedCall!.payload.magnet;
    expect(typeof magnet).toBe('string');
    const added = await fake.client.rpc('torrent-add', {
      filename: magnet as string,
      paused: true,
    });
    expect(added.result).toBe('success');
    expect(added.arguments).not.toHaveProperty('torrent-duplicate');
    expect(added.arguments?.['torrent-added']).toMatchObject({ hashString: PACK_HASH });

    const afterAdd = await fake.client.state();
    expect(afterAdd.torrents.map((torrent) => torrent.infoHash).sort()).toEqual(
      [PACK_HASH, BATCH_HASH].sort(),
    );
    const packAfterAdd = torrentOf(afterAdd, PACK_HASH);
    expect(packAfterAdd.files).toHaveLength(39);
    expect(packAfterAdd.files[3]?.name).toContain('.004.');
    expect(snapshot(torrentOf(afterAdd, BATCH_HASH))).toEqual(initialBatch);

    // GET /queue/:id/files reads the 39 pack files, never the 291 batch files.
    const filesResponse = await request(server).get(`/api/v1/queue/${item.id}/files`).expect(200);
    const files = filesResponse.body as TorrentFileDto[];
    expect(files).toHaveLength(39);
    expect(files[0]?.name).toContain('.001.');
    expect(files[3]?.name).toContain('.004.');
    expect(files.every((file) => file.wanted)).toBe(true);
    expect(files.every((file) => !file.name.includes('[King Cold]'))).toBe(true);

    const afterGet = await fake.client.state();
    const gets = afterGet.calls.filter((call) => call.method === 'torrent-get');
    expect(gets).toHaveLength(1);
    expect(gets[0]?.arguments).toMatchObject({ ids: [PACK_HASH] });
    expect(
      afterGet.calls.every((call) => !JSON.stringify(call.arguments).includes(BATCH_HASH)),
    ).toBe(true);
    expect(snapshot(torrentOf(afterGet, BATCH_HASH))).toEqual(initialBatch);

    // POST /files publishes the selection and does not write to Transmission.
    const selection = await request(server)
      .post(`/api/v1/queue/${item.id}/files`)
      .send({ wanted: [3] })
      .expect(202);
    expect(selection.body).toEqual({ downloadId: item.id, files: [3] });
    expect(app.publisher.calls.map((call) => call.topic)).toEqual([
      'download.queued',
      'episode.grabbed',
      'download.files-selected',
    ]);
    const selectionCall = app.publisher.calls[2];
    expect(selectionCall).toEqual({
      topic: 'download.files-selected',
      payload: {
        download_id: item.id,
        info_hash: PACK_HASH,
        files: [3],
      },
      options: { idempotencyKey: `${item.id}:files:3` },
    });
    expect(
      app.publisher.calls.every((call) => !JSON.stringify(call.payload).includes(BATCH_HASH)),
    ).toBe(true);

    // Executor applies the selection through the real client.
    const client = new TransmissionClient(loadConfig({ TRANSMISSION_URL: fake.url }));
    await client.selectFiles(PACK_HASH, [3]);

    const finalState = await fake.client.state();
    const finalPack = torrentOf(finalState, PACK_HASH);
    expect(finalPack.fileStats.map((stat) => stat.wanted)).toEqual(
      range(0, 38).map((index) => index === 3),
    );
    expect(finalPack.files).toHaveLength(39);
    expect(snapshot(torrentOf(finalState, BATCH_HASH))).toEqual(initialBatch);
    expect(finalState.removed).toEqual([]);
    expect(finalState.calls.some((call) => call.method === 'torrent-remove')).toBe(false);
    expect(
      finalState.calls.every((call) => !JSON.stringify(call.arguments).includes(BATCH_HASH)),
    ).toBe(true);
  });

  it('case 3 — a second download-all is idempotent and leaves queue, pages and fake unchanged', async () => {
    const scene = await setupScene();
    const { fake, app, series, asked, initialBatch } = scene;
    const server = app.app.getHttpServer();

    const { rows: rowsBefore, item, queued } = await grabFirstPack(scene);
    expect(rowsBefore).toHaveLength(1);
    expect(item.infoHash).toBe(PACK_HASH);
    expect(item.season).toBe(2);
    expect(asked).toEqual([GUID_1147, GUID_1145]);

    const added = await fake.client.rpc('torrent-add', {
      filename: queued.payload.magnet as string,
      paused: true,
    });
    expect(added.result).toBe('success');

    const beforeSecond = await fake.client.state();
    const publisherBefore = [...app.publisher.calls];
    const askedBefore = [...asked];

    const second = await request(server)
      .post(`/api/v1/series/${series.id}/download-all`)
      .expect(200);
    expect(second.body).toEqual({
      seriesId: series.id,
      queued: 0,
      skipped: 291,
      episodes: [],
      failed: [],
    });

    expect(asked).toEqual(askedBefore);
    expect(asked).toEqual([GUID_1147, GUID_1145]);
    const rowsAfter = await app.db.queue.list({});
    expect(rowsAfter).toHaveLength(1);
    expect(rowsAfter[0]?.id).toBe(item.id);
    expect(rowsAfter[0]?.infoHash).toBe(PACK_HASH);
    expect(rowsAfter[0]?.episodes).toEqual(range(1, 39));
    expect(rowsAfter).toEqual(rowsBefore);
    expect(app.publisher.calls).toEqual(publisherBefore);

    const afterSecond = await fake.client.state();
    expect(afterSecond.calls).toEqual(beforeSecond.calls);
    expect(afterSecond.torrents).toEqual(beforeSecond.torrents);
    expect(afterSecond.removed).toEqual(beforeSecond.removed);
    expect(snapshot(torrentOf(afterSecond, BATCH_HASH))).toEqual(initialBatch);
    expect(torrentOf(afterSecond, PACK_HASH).files).toHaveLength(39);
  });
});
