import 'reflect-metadata';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItem, QueueState } from '../../src/db/types.js';
import {
  activeEpisodesForHash,
  recomputeWantedAfterTerminal,
} from '../../src/queue/active-episodes.js';
import { selectedFileIndices } from '../../src/queue/transmission.wanted.js';
import { TORRENT_MISSING } from '../../src/queue/queue.reconcile.js';
import { TorrentWatchdogService } from '../../src/queue/torrent-watchdog.service.js';
import { TRANSMISSION_PORT } from '../../src/queue/transmission.port.js';
import type { TransmissionClient } from '../../src/queue/transmission.client.js';
import type {
  TorrentHealth,
  TorrentHealthVerdict,
} from '../../src/queue/dto/torrent-health.dto.js';
import type { TorrentHealthPort } from '../../src/queue/torrent-health.port.js';
import { startFakeTransmissionServer } from './fake-transmission.js';
import type {
  FakeStateSnapshot,
  FakeTorrentState,
  FakeTransmissionServer,
} from './fake-transmission.js';
import { createQueueTestApp, seedQueueItem } from './helpers.js';
import type { QueueTestApp } from './helpers.js';

/**
 * Task 6 of the fake Transmission plan: the safety matrix. Every case drives the REAL api over real
 * HTTP (`createQueueTestApp` + `TRANSMISSION_URL`) with the REAL `TransmissionClient` pointed at the
 * CLI fake server, and proves isolation by snapshotting the fake's `/__control/state` before and
 * after: operating on one torrent must never touch a neighbour, a sibling season, another series, or
 * the queue of a different episode. Cases that pin a known baseline (a pack missing an episode stays
 * `published`, an ambiguous duplicate selects both) are labelled `characterization` — they describe
 * today's contract, they do not approve the future fallback policy (that is the next plan).
 */

const sha1 = (seed: string): string => createHash('sha1').update(seed).digest('hex');
const basename = (name: string): string => name.replace(/\\/g, '/').split('/').pop()?.trim() ?? '';

const openApps: QueueTestApp[] = [];
const openServers: FakeTransmissionServer[] = [];

let uid = 0;
const nextUid = (): number => (uid += 1);

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(openServers.splice(0).map((server) => server.stop()));
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.stubEnv('TRANSMISSION_USER', '');
  vi.stubEnv('TRANSMISSION_PASS', '');
});

const startFake = async (
  scenario: string | Record<string, unknown>,
): Promise<FakeTransmissionServer> => {
  const server = await startFakeTransmissionServer({ scenario });
  openServers.push(server);
  return server;
};

const WATCHDOG_ENV = {
  TORRENT_WATCHDOG: '1',
  TORRENT_WATCHDOG_STRIKES: '1',
  TORRENT_WATCHDOG_MIN_AGE_SECONDS: '0',
  TORRENT_RECONCILE_MIN_AGE_SECONDS: '0',
  TORRENT_WATCHDOG_MAX_SWAPS: '2',
};

const bootWith = async (
  fake: FakeTransmissionServer,
  env: Record<string, string> = {},
): Promise<QueueTestApp> => {
  const app = await createQueueTestApp({ env: { TRANSMISSION_URL: fake.url, ...env } });
  openApps.push(app);
  return app;
};

const realTransmission = (app: QueueTestApp): TransmissionClient =>
  app.app.get(TRANSMISSION_PORT) as TransmissionClient;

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

const filesOf = (app: QueueTestApp, id: string) =>
  request(app.app.getHttpServer()).get(`/api/v1/queue/${id}/files`);

const postFiles = (app: QueueTestApp, id: string, wanted: unknown) =>
  request(app.app.getHttpServer()).post(`/api/v1/queue/${id}/files`).send({ wanted });

const asDto = (body: Array<Record<string, unknown>>) =>
  body.map((file) => ({
    index: file['index'] as number,
    name: file['name'] as string,
    size: file['size'] as number,
    bytesCompleted: file['bytesCompleted'] as number,
    wanted: file['wanted'] as boolean,
  }));

// ---------- seeding helpers (multi-row / multi-series scenarios) ----------

const PATH_TO: Readonly<Record<QueueState, readonly QueueState[]>> = {
  queued: [],
  published: ['published'],
  downloading: ['published', 'downloading'],
  importing: ['published', 'downloading', 'importing'],
  imported: ['published', 'downloading', 'importing', 'imported'],
  failed: ['failed'],
  cancelled: ['cancelled'],
  swapped: ['published', 'swapped'],
};

const mkSeries = async (app: QueueTestApp, title: string) =>
  app.db.series.create({
    anilistId: 900_000 + nextUid(),
    titleRomaji: title,
    format: 'TV',
    rootFolder: `/library/${title}`,
    episodesTotal: 24,
    monitored: true,
  });

interface ReleaseSeed {
  infoHash: string;
  season?: number;
  episodes?: number[];
  indexer?: string;
  title?: string;
  seeders?: number;
  score?: number;
  verdict?: 'accepted' | 'rejected';
}

const mkRelease = async (app: QueueTestApp, seriesId: number, seed: ReleaseSeed) => {
  const season = seed.season ?? 1;
  const episodes = seed.episodes ?? [1];
  const [release] = await app.db.releases.insertMany([
    {
      seriesId,
      indexer: seed.indexer ?? 'nyaa',
      title: seed.title ?? `Release ${nextUid()}`,
      guid: `https://nyaa.si/view/${9_000_000 + nextUid()}`,
      infoHash: seed.infoHash,
      size: 1_000_000_000,
      seeders: seed.seeders ?? 42,
      category: 'Anime - English-translated',
      parsed: { resolution: '1080p', season, episodes },
      score: seed.score ?? 55,
      verdict: seed.verdict ?? 'accepted',
      reasons: [],
    },
  ]);
  if (release === undefined) throw new Error('release insert returned no row');
  return release;
};

interface RowSeed {
  seriesId: number;
  releaseId?: number;
  season: number;
  episodes: number[];
  hash: string;
  state?: QueueState;
  lastError?: string | null;
}

const seedRow = async (app: QueueTestApp, seed: RowSeed): Promise<QueueItem> => {
  const releaseId =
    seed.releaseId ??
    (
      await mkRelease(app, seed.seriesId, {
        infoHash: seed.hash,
        season: seed.season,
        episodes: seed.episodes,
      })
    ).id;
  let row = await app.db.queue.create({
    seriesId: seed.seriesId,
    releaseId,
    season: seed.season,
    episodes: seed.episodes,
    magnet: `magnet:?xt=urn:btih:${seed.hash}`,
    torrentUrl: null,
    infoHash: seed.hash,
  });
  for (const next of PATH_TO[seed.state ?? 'published']) {
    const updated = await app.db.queue.transition(row.id, next, {
      lastError: next === 'failed' ? (seed.lastError ?? 'previous_failure') : null,
    });
    if (updated === null) throw new Error(`queue item ${row.id} disappeared while seeding`);
    row = updated;
  }
  return row;
};

// ---------- health probe helpers (watchdog/swap) ----------

const healthOf = (
  verdict: TorrentHealthVerdict,
  over: Partial<TorrentHealth> = {},
): TorrentHealth => ({
  verdict,
  found: true,
  peersConnected: 0,
  status: 4,
  statusName: 'downloading',
  percent: 10,
  rateDownload: 0,
  ageSeconds: 10,
  idleSeconds: 10,
  trackers: [],
  reason: 'probe',
  ...over,
});

const noPeersHealth = healthOf('no_peers', { peersConnected: 0, rateDownload: 0 });
// percent/rate 0 + idle < 300 keeps a healthy row published: no strike, no stall, no DL-13 transition.
const quietHealthyHealth = healthOf('healthy', {
  peersConnected: 10,
  percent: 0,
  rateDownload: 0,
  idleSeconds: 10,
});

const healthPortReturning = (verdicts: Record<string, TorrentHealth>): TorrentHealthPort => ({
  probe: async (hashes) => ({
    checkedAt: new Date().toISOString(),
    byHash: new Map(hashes.map((hash) => [hash, verdicts[hash] ?? quietHealthyHealth])),
  }),
});

const runWatchdog = async (app: QueueTestApp, health: TorrentHealthPort) => {
  const watchdog = app.app.get(TorrentWatchdogService);
  (watchdog as unknown as { health: TorrentHealthPort }).health = health;
  return watchdog.runOnce(new Date());
};

const blocklistRows = async (app: QueueTestApp): Promise<Array<Record<string, unknown>>> =>
  app.db.knex('blocklist').select('*');

// =====================================================================================
// Item 1 + 9 — reading the diverse torrent configurations, and the DBZ fixture numbers.
// =====================================================================================

describe('fake-transmission safety — configuration matrix reads (item 1)', () => {
  const cases = [
    { preset: 'single-episode', season: 1, episodes: [1], files: 1 },
    { preset: 'season-pack-12', season: 1, episodes: [1, 2], files: 14 },
    { preset: 'duplicate-same-episode', season: 1, episodes: [3], files: 2 },
    { preset: 'versioned-duplicates', season: 1, episodes: [1], files: 2 },
    { preset: 'batch-unnamed-absolute', season: 1, episodes: [8, 9], files: 2 },
    { preset: 'multi-season-pack', season: 1, episodes: [1], files: 24 },
    { preset: 'nested-paths-extras', season: 1, episodes: [1], files: 7 },
    { preset: 'zero-byte-and-oversized', season: 1, episodes: [1, 2, 3], files: 3 },
    { preset: 'stalled-zero-peers', season: 1, episodes: [1], files: 1 },
    { preset: 'two-series-isolation', season: 1, episodes: [1], files: 2, pick: 0 },
  ] as const;

  it.each(cases)(
    '$preset exposes $files files and classifies the target episodes',
    async (testCase) => {
      const fake = await startFake(testCase.preset);
      const app = await bootWith(fake);
      const state = await fake.client.state();
      const torrent = state.torrents[testCase.pick ?? 0] as FakeTorrentState;
      const hash = torrent.infoHash;
      const { item } = await seedQueueItem(app.db, {
        infoHash: hash,
        releaseOverrides: { infoHash: hash },
      });

      const response = await filesOf(app, item.id).expect(200);
      expect(response.body).toHaveLength(testCase.files);
      for (const file of response.body) {
        expect(file).toHaveProperty('index');
        expect(file).toHaveProperty('name');
        expect(typeof file.size).toBe('number');
        expect(typeof file.bytesCompleted).toBe('number');
        expect(typeof file.wanted).toBe('boolean');
      }

      const { indices, missing } = selectedFileIndices(asDto(response.body), [
        { season: testCase.season, episodes: testCase.episodes },
      ]);
      expect(missing).toEqual([]);
      expect(indices.length).toBeGreaterThan(0);
    },
  );

  it('characterization: the DBZ pack has 291 files, no E08 and two E18', async () => {
    const fake = await startFake('pack-missing-e08-duplicate-e18');
    const app = await bootWith(fake);
    const hash = sha1('pack-missing-e08-duplicate-e18');
    const { item } = await seedQueueItem(app.db, {
      infoHash: hash,
      releaseOverrides: { infoHash: hash },
    });

    const response = await filesOf(app, item.id).expect(200);
    const names = (response.body as Array<Record<string, string>>).map((file) =>
      basename(file['name']),
    );
    expect(names).toHaveLength(291);
    expect(names.filter((name) => /S01E08(?!\d)/.test(name))).toHaveLength(0);
    expect(names.filter((name) => /S01E18(?!\d)/.test(name))).toHaveLength(2);

    // The episode the production pack lacks is reported missing, never silently covered.
    const e08 = selectedFileIndices(asDto(response.body), [{ season: 1, episodes: [8] }]);
    expect(e08.indices).toEqual([]);
    expect(e08.missing).toEqual([8]);
    // The duplicated episode names two files — ambiguous, and both are returned (baseline).
    const e18 = selectedFileIndices(asDto(response.body), [{ season: 1, episodes: [18] }]);
    expect(e18.indices).toHaveLength(2);
    expect(e18.missing).toEqual([]);
  });

  it('reads the shared-hash two-season pack without flattening seasons (item 4 read side)', async () => {
    const fake = await startFake('shared-hash-two-seasons');
    const app = await bootWith(fake);
    const hash = sha1('shared-hash-two-seasons');
    const { item } = await seedQueueItem(app.db, {
      infoHash: hash,
      releaseOverrides: { infoHash: hash },
    });

    const response = await filesOf(app, item.id).expect(200);
    const dto = asDto(response.body);
    expect(dto).toHaveLength(2);
    // Season 1 target selects only the S01 file; the S02 file stays out (no season flattening).
    const s1 = selectedFileIndices(dto, [{ season: 1, episodes: [5] }]);
    expect(s1.indices).toHaveLength(1);
    expect(basename(dto[s1.indices[0] as number]?.name ?? '')).toContain('S01E05');
    const s2 = selectedFileIndices(dto, [{ season: 2, episodes: [1] }]);
    expect(s2.indices).toHaveLength(1);
    expect(basename(dto[s2.indices[0] as number]?.name ?? '')).toContain('S02E01');
  });
});

// =====================================================================================
// Item 2 — delayed / missing metadata stays `torrent_not_live` and never invents files.
// =====================================================================================

describe('fake-transmission safety — metadata visibility (item 2)', () => {
  it('characterization: delayed metadata answers torrent_not_live until revealed, neighbour intact', async () => {
    const delayedHash = sha1('safety-delayed');
    const neighbourHash = sha1('safety-delayed-neighbour');
    const fake = await startFake({
      torrents: [
        {
          infoHash: delayedHash,
          name: 'Delayed Show - S01E01',
          files: [{ name: 'Delayed Show - S01E01.mkv', length: 350_000_000 }],
          metadata: { afterGets: 3 },
          present: false,
        },
        {
          infoHash: neighbourHash,
          name: 'Neighbour Show - S01E01',
          files: [{ name: 'Neighbour Show - S01E01.mkv', length: 100_000_000 }],
        },
      ],
    });
    const app = await bootWith(fake);

    // The delayed torrent is not present yet: adding it (as the executor would) keeps files hidden.
    await fake.client.rpc('torrent-add', { filename: `magnet:?xt=urn:btih:${delayedHash}` });
    const neighbourBefore = snapshot(torrentOf(await fake.client.state(), neighbourHash));

    const { item } = await seedQueueItem(app.db, {
      infoHash: delayedHash,
      releaseOverrides: { infoHash: delayedHash },
    });
    // ANTES/DURANTE: three reads while metadata is withheld answer 409 and never invent a file.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await filesOf(app, item.id).expect(409);
      expect(response.body).toMatchObject({ error: 'torrent_not_live' });
    }
    // DEPOIS: the fourth read reveals the real file list.
    const revealed = await filesOf(app, item.id).expect(200);
    expect(revealed.body).toHaveLength(1);
    expect((revealed.body[0] as Record<string, string>)['name']).toContain('S01E01');

    const neighbourAfter = snapshot(torrentOf(await fake.client.state(), neighbourHash));
    expect(neighbourAfter).toEqual(neighbourBefore);
  });

  it('characterization: a torrent whose metadata never arrives stays torrent_not_live forever', async () => {
    const hash = sha1('safety-never');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hash,
          name: 'Never Show - S01E01',
          files: [{ name: 'Never Show - S01E01.mkv', length: 350_000_000 }],
          metadata: { never: true },
          present: false,
        },
      ],
    });
    const app = await bootWith(fake);
    await fake.client.rpc('torrent-add', { filename: `magnet:?xt=urn:btih:${hash}` });
    const { item } = await seedQueueItem(app.db, {
      infoHash: hash,
      releaseOverrides: { infoHash: hash },
    });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await filesOf(app, item.id).expect(409);
      expect(response.body).toMatchObject({ error: 'torrent_not_live' });
    }
    const state = await fake.client.state();
    expect(torrentOf(state, hash).files).toEqual([]);
    expect(torrentOf(state, hash).metadataPercentComplete).toBe(0);
  });
});

// =====================================================================================
// Item 3 — a shared torrent survives a sibling terminal row and is removed only at the last one.
// =====================================================================================

describe('fake-transmission safety — shared torrent across episodes (item 3)', () => {
  const setup = async () => {
    const hash = sha1('shared-hash-two-episodes');
    const fake = await startFake('shared-hash-two-episodes');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Shared Show');
    // The preset names season 2 episodes 5 and 8; two active rows share the one torrent.
    const rowA = await seedRow(app, {
      seriesId: series.id,
      season: 2,
      episodes: [5],
      hash,
      state: 'published',
    });
    const rowB = await seedRow(app, {
      seriesId: series.id,
      season: 2,
      episodes: [8],
      hash,
      state: 'published',
    });
    return { fake, app, hash, series, rowA, rowB };
  };

  it('activeEpisodesForHash unions the siblings before any terminal', async () => {
    const { app, hash } = await setup();
    expect(await activeEpisodesForHash(app.db.queue, hash, 2)).toEqual([5, 8]);
  });

  it('recompute republishes the sibling union, then removes the torrent only at the last terminal', async () => {
    const { fake, app, hash, rowA, rowB } = await setup();
    const transmission = realTransmission(app);

    // ANTES: both rows active, torrent present, nothing published by a terminal yet.
    expect(await activeEpisodesForHash(app.db.queue, hash, 2)).toEqual([5, 8]);
    expect(torrentOf(await fake.client.state(), hash)).toBeTruthy();

    // rowA -> imported, recompute: the union left behind is rowB's episode 8, republished.
    let terminatedA = rowA;
    for (const next of ['downloading', 'importing', 'imported'] as const) {
      const updated = await app.db.queue.transition(rowA.id, next, {});
      if (updated === null) throw new Error('rowA disappeared');
      terminatedA = updated;
    }
    await recomputeWantedAfterTerminal(
      {
        queue: app.db.queue,
        publisher: app.publisher,
        transmission,
        warn: () => undefined,
      },
      terminatedA,
    );

    expect(
      app.publisher.calls.filter((call) => call.topic === 'download.files-selected'),
    ).toHaveLength(1);
    expect(app.publisher.calls[0]?.payload).toMatchObject({
      info_hash: hash,
      season: 2,
      episodes: [8],
    });
    // The torrent survives: a sibling is still downloading it.
    expect(torrentOf(await fake.client.state(), hash)).toBeTruthy();
    expect((await fake.client.state()).removed).toEqual([]);

    // rowB -> imported, recompute: no active row left, the entry is removed without local data.
    let terminatedB = rowB;
    for (const next of ['downloading', 'importing', 'imported'] as const) {
      const updated = await app.db.queue.transition(rowB.id, next, {});
      if (updated === null) throw new Error('rowB disappeared');
      terminatedB = updated;
    }
    await recomputeWantedAfterTerminal(
      {
        queue: app.db.queue,
        publisher: app.publisher,
        transmission,
        warn: () => undefined,
      },
      terminatedB,
    );

    const after = await fake.client.state();
    expect(after.torrents.map((torrent) => torrent.infoHash)).not.toContain(hash);
    expect(after.removed).toEqual([{ infoHash: hash, deleteLocalData: false }]);
    // No global blocklist row is created by the terminal recompute path.
    expect(await blocklistRows(app)).toEqual([]);
  });
});

// =====================================================================================
// Item 4 — closing one season of a shared torrent does not remove it while another season lives.
// =====================================================================================

describe('fake-transmission safety — shared torrent across seasons (item 4)', () => {
  it('cancel of one season re-selects the sibling season instead of removing the torrent', async () => {
    const hash = sha1('shared-hash-two-seasons');
    const fake = await startFake('shared-hash-two-seasons');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Shared Seasons Show');
    const rowS1 = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: [5],
      hash,
      state: 'published',
    });
    const rowS2 = await seedRow(app, {
      seriesId: series.id,
      season: 2,
      episodes: [1],
      hash,
      state: 'published',
    });

    const before = snapshot(torrentOf(await fake.client.state(), hash));
    await request(app.app.getHttpServer()).post(`/api/v1/queue/${rowS1.id}/cancel`).expect(202);

    // The sibling season is still active: the torrent stays, narrowed to the sibling's file.
    const after = await fake.client.state();
    expect(after.torrents.map((torrent) => torrent.infoHash)).toContain(hash);
    const torrent = torrentOf(after, hash);
    expect(torrent.fileStats.filter((stat) => stat.wanted)).toHaveLength(1);
    const wantedFile = torrent.files[torrent.fileStats.findIndex((stat) => stat.wanted)];
    expect(wantedFile?.name).toContain('S02E01');
    expect(before.files).toHaveLength(2);
    expect(rowS2.state ?? 'published').not.toBe('cancelled');
    await expect(app.db.queue.findById(rowS2.id)).resolves.toMatchObject({ state: 'published' });
  });

  it('characterization: terminal recompute is now hash-wide for removal, season-scoped for republish', async () => {
    // PC-6 fix: removal decision is now hash-wide (sibling season keeps the torrent),
    // but republish remains season-scoped. This test verifies the corrected behavior.
    const hash = sha1('shared-hash-two-seasons');
    const fake = await startFake('shared-hash-two-seasons');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Shared Seasons Show');
    const rowS1 = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: [5],
      hash,
      state: 'published',
    });
    await seedRow(app, { seriesId: series.id, season: 2, episodes: [1], hash, state: 'published' });

    let terminated = rowS1;
    for (const next of ['downloading', 'importing', 'imported'] as const) {
      const updated = await app.db.queue.transition(rowS1.id, next, {});
      if (updated === null) throw new Error('rowS1 disappeared');
      terminated = updated;
    }
    await recomputeWantedAfterTerminal(
      {
        queue: app.db.queue,
        publisher: app.publisher,
        transmission: realTransmission(app),
        warn: () => undefined,
      },
      terminated,
    );

    // Season 1's union is empty, but Season 2 is still active → torrent is KEPT (hash-wide removal).
    const state = await fake.client.state();
    expect(state.torrents.map((torrent) => torrent.infoHash)).toContain(hash);
    expect(state.removed).toEqual([]);
    // The season-scoped republish for Season 1 should have been skipped (no active episodes in S1).
    // No download.files-selected should be published for the empty union.
    const filesSelectedCalls = app.publisher.calls.filter(
      (c) => c.topic === 'download.files-selected',
    );
    expect(filesSelectedCalls.length).toBe(0);
  });
});

// =====================================================================================
// Item 5 — cancelling one row's torrent leaves a neighbour torrent and row byte-identical.
// =====================================================================================

describe('fake-transmission safety — cancel isolation (item 5)', () => {
  it('cancels one torrent and leaves the other series untouched', async () => {
    const hashA = sha1('two-series-isolation-a');
    const hashB = sha1('two-series-isolation-b');
    const fake = await startFake('two-series-isolation');
    const app = await bootWith(fake);
    const seriesA = await mkSeries(app, 'Alpha Show');
    const seriesB = await mkSeries(app, 'Beta Show');
    const rowA = await seedRow(app, {
      seriesId: seriesA.id,
      season: 1,
      episodes: [1],
      hash: hashA,
      state: 'published',
    });
    const rowB = await seedRow(app, {
      seriesId: seriesB.id,
      season: 1,
      episodes: [1],
      hash: hashB,
      state: 'published',
    });

    const neighbourBefore = snapshot(torrentOf(await fake.client.state(), hashB));
    await request(app.app.getHttpServer()).post(`/api/v1/queue/${rowA.id}/cancel`).expect(202);

    const after = await fake.client.state();
    expect(after.torrents.map((torrent) => torrent.infoHash)).not.toContain(hashA);
    expect(after.removed).toEqual([{ infoHash: hashA, deleteLocalData: false }]);
    // The neighbour torrent is byte-identical and still present.
    expect(snapshot(torrentOf(after, hashB))).toEqual(neighbourBefore);
    // The neighbour row is untouched.
    await expect(app.db.queue.findById(rowB.id)).resolves.toMatchObject({ state: 'published' });
    await expect(app.db.queue.findById(rowA.id)).resolves.toMatchObject({ state: 'cancelled' });
  });
});

// =====================================================================================
// Item 6 + 11 — a bad torrent swaps away; a healthy neighbour torrent and row stay identical.
// =====================================================================================

describe('fake-transmission safety — watchdog swap isolation (items 6 and 11)', () => {
  // CHARACTERIZATION of the HEALTH-BASED swap path (watchdog). The watchdog probes torrent A as
  // `no_peers` and a healthier stored candidate exists, but the replacement grab is refused by
  // `GrabService.rejectEpisodeAlreadyActive`: the row being replaced is itself still active on that
  // episode, so `findActiveByEpisode` finds it and the grab throws `already_active`. The swap service
  // therefore answers null and KEEPS the torrent (the documented T39/S56 "keep instead of fail"
  // contract) — no removal, no transition, no blocklist.
  //
  // NOTE: This characterization describes the HEALTH path only. The COVERAGE path (Task 4) now passes
  // `excludeDownloadId` to the grab, so a coverage failure will swap/fail instead of keeping the
  // torrent. The isolation invariants below hold regardless of which path is taken.
  it('a bad torrent never touches the healthy neighbour and is kept, not failed', async () => {
    const hashA = sha1('safety-swap-a');
    const hashC = sha1('safety-swap-c');
    const hashB = sha1('safety-swap-b');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hashA,
          name: 'Swap Show A - S01E01',
          files: [{ name: 'Swap Show A - S01E01.mkv', length: 350_000_000 }],
          status: 4,
          peersConnected: 0,
        },
        {
          infoHash: hashB,
          name: 'Healthy Show B - S01E01',
          files: [{ name: 'Healthy Show B - S01E01.mkv', length: 350_000_000 }],
          status: 4,
          peersConnected: 10,
        },
      ],
    });
    const app = await bootWith(fake, WATCHDOG_ENV);
    const seriesA = await mkSeries(app, 'Swap Show');
    const seriesB = await mkSeries(app, 'Healthy Show');

    // The titles must name the series: the swap's stored-candidate read filters by series title
    // (keepForSeriesTitle), and a non-matching title would send the pick down the refresh path.
    const releaseA = await mkRelease(app, seriesA.id, {
      infoHash: hashA,
      episodes: [1],
      score: 55,
      title: 'Swap Show - 01 (1080p)',
    });
    const releaseC = await mkRelease(app, seriesA.id, {
      infoHash: hashC,
      episodes: [1],
      score: 70,
      seeders: 60,
      title: 'Swap Show - 01 [v2] (1080p)',
    });
    const rowA = await seedRow(app, {
      seriesId: seriesA.id,
      releaseId: releaseA.id,
      season: 1,
      episodes: [1],
      hash: hashA,
      state: 'published',
    });
    const rowB = await seedRow(app, {
      seriesId: seriesB.id,
      season: 1,
      episodes: [1],
      hash: hashB,
      state: 'published',
    });

    const neighbourBefore = snapshot(torrentOf(await fake.client.state(), hashB));
    const tick = await runWatchdog(
      app,
      healthPortReturning({ [hashA]: noPeersHealth, [hashB]: quietHealthyHealth }),
    );

    expect(tick.ok).toBe(true);

    // Hard isolation invariants — true whether the swap keeps or replaces.
    const after = await fake.client.state();
    expect(snapshot(torrentOf(after, hashB))).toEqual(neighbourBefore);
    await expect(app.db.queue.findById(rowB.id)).resolves.toMatchObject({ state: 'published' });
    // A transient no_peers verdict never writes a global blocklist row (T39).
    expect(await blocklistRows(app)).toEqual([]);
    // Row A is never failed for lack of a healthier candidate (the keep-instead-of-fail contract).
    const storedA = await app.db.queue.findById(rowA.id);
    expect(storedA?.state).not.toBe('failed');
    expect(['downloading', 'published', 'swapped']).toContain(storedA?.state);

    // CHARACTERIZATION (health path behaviour): the replacement grab is refused by already_active, so
    // torrent A is KEPT and no replacement row/event for hashC is produced.
    // The coverage path (Task 4) avoids this by passing excludeDownloadId.
    expect(after.torrents.map((torrent) => torrent.infoHash)).toContain(hashA);
    expect(after.removed).toEqual([]);
    expect(app.publisher.calls.filter((call) => call.topic === 'download.queued')).toEqual([]);
    expect(after.calls.filter((call) => call.method === 'torrent-remove')).toEqual([]);
    void releaseC;
  });
});

// =====================================================================================
// Item 7 — a different episode/series grab still publishes download.queued during a failing pack.
// =====================================================================================

describe('fake-transmission safety — other grabs keep working (item 7)', () => {
  it('grabs another series while the incomplete pack row is still published', async () => {
    const packHash = sha1('pack-missing-e08-duplicate-e18');
    const otherHash = sha1('safety-other-series');
    const fake = await startFake({
      torrents: [
        {
          infoHash: packHash,
          name: '[King Cold] Incomplete Pack',
          files: [{ name: 'Pack - S01E01.mkv', length: 150_000_000 }],
          status: 4,
        },
      ],
    });
    const app = await bootWith(fake);
    const packSeries = await mkSeries(app, 'Pack Series');
    const packRelease = await mkRelease(app, packSeries.id, {
      infoHash: packHash,
      episodes: [1, 2, 3],
    });
    const packRow = await seedRow(app, {
      seriesId: packSeries.id,
      releaseId: packRelease.id,
      season: 1,
      episodes: [1, 2, 3],
      hash: packHash,
      state: 'published',
    });

    const before = snapshot(torrentOf(await fake.client.state(), packHash));
    app.publisher.calls.length = 0;

    // A fresh, accepted release for a DIFFERENT series is grabbed while the pack row sits published.
    const otherSeries = await mkSeries(app, 'Other Series');
    const otherRelease = await mkRelease(app, otherSeries.id, {
      infoHash: otherHash,
      episodes: [4],
      score: 80,
    });
    const response = await request(app.app.getHttpServer())
      .post('/api/v1/queue')
      .send({ releaseId: otherRelease.id })
      .expect(202);

    // A fresh grab publishes download.queued and lands the row in `published` in the same request.
    expect(response.body).toMatchObject({ state: 'published' });
    const queued = app.publisher.calls.filter((call) => call.topic === 'download.queued');
    expect(queued).toHaveLength(1);
    expect(queued[0]?.payload).toMatchObject({ info_hash: otherHash });
    expect(queued[0]?.options.idempotencyKey).toBeTruthy();

    // The pack row and its torrent are exactly as they were (baseline: no fallback rewrites them).
    await expect(app.db.queue.findById(packRow.id)).resolves.toMatchObject({ state: 'published' });
    expect(snapshot(torrentOf(await fake.client.state(), packHash))).toEqual(before);
  });
});

// =====================================================================================
// Item 8 — identity and selective removal: refused removal, external removal, unknown hash.
// =====================================================================================

describe('fake-transmission safety — identity and removal (item 8)', () => {
  it('a refused removal leaves the torrent intact and the row unstamped', async () => {
    const hash = sha1('remove-refused');
    const fake = await startFake('remove-refused');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Refused Show');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: [1],
      hash,
      state: 'published',
    });

    await request(app.app.getHttpServer()).post(`/api/v1/queue/${row.id}/cancel`).expect(202);

    // The fake refused the removal: the torrent is still there, and the row is not stamped removed.
    const state = await fake.client.state();
    expect(state.torrents.map((torrent) => torrent.infoHash)).toContain(hash);
    expect(state.removed).toEqual([]);
    const stored = await app.db.queue.findById(row.id);
    expect(stored?.downloadRemovedAt ?? null).toBeNull();
  });

  it('an externally removed torrent fails only its own row as torrent_missing', async () => {
    const hashA = sha1('two-series-isolation-a');
    const hashB = sha1('two-series-isolation-b');
    const fake = await startFake('two-series-isolation');
    const app = await bootWith(fake, WATCHDOG_ENV);
    const seriesA = await mkSeries(app, 'Alpha Show');
    const seriesB = await mkSeries(app, 'Beta Show');
    const rowA = await seedRow(app, {
      seriesId: seriesA.id,
      season: 1,
      episodes: [1],
      hash: hashA,
      state: 'published',
    });
    const rowB = await seedRow(app, {
      seriesId: seriesB.id,
      season: 1,
      episodes: [1],
      hash: hashB,
      state: 'published',
    });

    const neighbourBefore = snapshot(torrentOf(await fake.client.state(), hashB));
    // The client drops torrent A outside the api (manual delete / reset).
    await fake.client.patchTorrent(hashA, { removed: true });

    await runWatchdog(app, healthPortReturning({ [hashB]: quietHealthyHealth }));

    await expect(app.db.queue.findById(rowA.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: TORRENT_MISSING,
    });
    const after = await fake.client.state();
    expect(after.torrents.map((torrent) => torrent.infoHash)).not.toContain(hashA);
    expect(snapshot(torrentOf(after, hashB))).toEqual(neighbourBefore);
    await expect(app.db.queue.findById(rowB.id)).resolves.toMatchObject({ state: 'published' });
    void rowA;
  });

  it('reading an unknown hash changes nothing in the fake', async () => {
    const fake = await startFake('single-episode');
    const app = await bootWith(fake);
    const before = await fake.client.state();
    const client = realTransmission(app);

    await expect(client.listFiles(sha1('does-not-exist'))).resolves.toEqual([]);

    const after = await fake.client.state();
    expect(after.torrents).toEqual(before.torrents);
    expect(after.removed).toEqual([]);
    expect(after.calls.filter((call) => call.method === 'torrent-remove')).toEqual([]);
  });
});

// =====================================================================================
// Item 10 — the same hash from two indexers is one torrent; cancelling one row keeps the sibling.
// =====================================================================================

describe('fake-transmission safety — same hash, two indexers (item 10)', () => {
  it('two releases on one hash share a single torrent and a sibling cancel keeps it', async () => {
    const hash = sha1('same-hash-two-indexers');
    const fake = await startFake('same-hash-two-indexers');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Same Show');
    const releaseNyaa = await mkRelease(app, series.id, {
      infoHash: hash,
      indexer: 'nyaa',
      title: '[Nyaa] Same Show - S01E01',
      episodes: [1],
    });
    const releaseToku = await mkRelease(app, series.id, {
      infoHash: hash,
      indexer: 'tokyotosho',
      title: '[TokyoTosho] Same Show - S01E01',
      episodes: [2],
    });
    const rowNyaa = await seedRow(app, {
      seriesId: series.id,
      releaseId: releaseNyaa.id,
      season: 1,
      episodes: [1],
      hash,
      state: 'published',
    });
    const rowToku = await seedRow(app, {
      seriesId: series.id,
      releaseId: releaseToku.id,
      season: 1,
      episodes: [2],
      hash,
      state: 'published',
    });

    // One torrent for the hash, however many indexers named it.
    expect((await fake.client.state()).torrents).toHaveLength(1);

    // A second add of the same hash is a duplicate, never a second torrent.
    const duplicate = await fake.client.rpc('torrent-add', {
      filename: `magnet:?xt=urn:btih:${hash}`,
    });
    expect(duplicate.result).toBe('success');
    expect((await fake.client.state()).torrents).toHaveLength(1);

    // Cancelling one row keeps the torrent for the sibling and re-selects to the sibling's episode.
    await request(app.app.getHttpServer()).post(`/api/v1/queue/${rowNyaa.id}/cancel`).expect(202);
    const after = await fake.client.state();
    expect(after.torrents.map((torrent) => torrent.infoHash)).toContain(hash);
    expect(after.removed).toEqual([]);
    await expect(app.db.queue.findById(rowToku.id)).resolves.toMatchObject({ state: 'published' });
    expect(await blocklistRows(app)).toEqual([]);
    void releaseToku;
  });
});

// =====================================================================================
// Item 12 — retry republishes durably; a cancelled row never resurfaces; nothing is blocklisted.
// =====================================================================================

describe('fake-transmission safety — retry and cancel lifecycle (item 12)', () => {
  it('retries a failed row through the durable outbox without touching the fake', async () => {
    const hash = sha1('safety-retry');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hash,
          name: 'Retry Show - S01E01',
          files: [{ name: 'Retry Show - S01E01.mkv', length: 350_000_000 }],
          status: 4,
        },
      ],
    });
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Retry Show');
    const release = await mkRelease(app, series.id, { infoHash: hash, episodes: [1] });
    let row = await seedRow(app, {
      seriesId: series.id,
      releaseId: release.id,
      season: 1,
      episodes: [1],
      hash,
      state: 'failed',
    });

    const before = await fake.client.state();
    app.publisher.calls.length = 0;

    const response = await request(app.app.getHttpServer())
      .post(`/api/v1/queue/${row.id}/retry`)
      .expect(202);
    expect(response.body).toMatchObject({ state: 'queued', attempts: 1, lastError: null });

    const queued = app.publisher.calls.filter((call) => call.topic === 'download.queued');
    expect(queued).toHaveLength(1);
    expect(queued[0]?.options.idempotencyKey).toBe(row.id);
    expect(queued[0]?.payload).toMatchObject({ info_hash: hash });

    // Retry never adds or removes a torrent: the fake is untouched.
    const after = await fake.client.state();
    expect(after.torrents).toEqual(before.torrents);
    expect(after.removed).toEqual([]);
    expect(await blocklistRows(app)).toEqual([]);

    row = (await app.db.queue.findById(row.id)) as QueueItem;
    void row;
  });

  it('a cancelled row cannot be retried and never resurfaces', async () => {
    const hash = sha1('safety-cancel-retry');
    const fake = await startFake('single-episode');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Cancel Retry Show');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: [1],
      hash: sha1('single-episode'),
      state: 'published',
    });

    await request(app.app.getHttpServer()).post(`/api/v1/queue/${row.id}/cancel`).expect(202);
    const retry = await request(app.app.getHttpServer())
      .post(`/api/v1/queue/${row.id}/retry`)
      .expect(409);
    expect(retry.body).toMatchObject({ error: 'not_failed' });
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({ state: 'cancelled' });
  });
});

// =====================================================================================
// Item 13 — a complete torrent and a partial one read coherently; complete never false-fails.
// =====================================================================================

describe('fake-transmission safety — complete vs partial (item 13)', () => {
  it('reads complete and partial torrents with coherent progress and per-file bytes', async () => {
    const completeHash = sha1('already-complete');
    const partialHash = sha1('already-partial');
    const fake = await startFake('already-complete-partial');
    const app = await bootWith(fake);

    const complete = torrentOf(await fake.client.state(), completeHash);
    const partial = torrentOf(await fake.client.state(), partialHash);
    expect(complete.status).toBe(6);
    expect(complete.percentDone).toBe(1);
    expect(complete.leftUntilDone).toBe(0);
    expect(partial.percentDone).toBeLessThan(1);
    expect(partial.leftUntilDone).toBeGreaterThan(0);
    expect(partial.files.every((file) => file.bytesCompleted <= file.length)).toBe(true);

    // Both read through the real adapter without error.
    const client = realTransmission(app);
    await expect(client.listFiles(completeHash)).resolves.toHaveLength(1);
    await expect(client.listFiles(partialHash)).resolves.toHaveLength(2);
  });

  it('a complete torrent is never swapped or failed by the watchdog', async () => {
    const completeHash = sha1('already-complete');
    const fake = await startFake('already-complete-partial');
    const app = await bootWith(fake, WATCHDOG_ENV);
    const series = await mkSeries(app, 'Complete Show');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: [1],
      hash: completeHash,
      state: 'published',
    });

    // The probe reports the torrent complete at 100%: healthy, never accused.
    await runWatchdog(
      app,
      healthPortReturning({
        [completeHash]: healthOf('complete', {
          percent: 100,
          status: 6,
          statusName: 'seeding',
          peersConnected: 0,
        }),
      }),
    );

    const stored = await app.db.queue.findById(row.id);
    expect(stored?.state === 'failed' || stored?.state === 'swapped').toBe(false);
    expect((await fake.client.state()).torrents.map((torrent) => torrent.infoHash)).toContain(
      completeHash,
    );
  });
});
