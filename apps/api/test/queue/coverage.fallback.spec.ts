import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItem, QueueState } from '../../src/db/types.js';
import { QueueCoverageService } from '../../src/queue/coverage.service.js';
import { startFakeTransmissionServer } from './fake-transmission.js';
import type {
  FakeStateSnapshot,
  FakeTorrentState,
  FakeTransmissionServer,
} from './fake-transmission.js';
import { createQueueTestApp } from './helpers.js';
import type { QueueTestApp } from './helpers.js';
// The preset module is plain JS with no declaration file; the spec reads the one field it needs.
import { buildPreset } from '../../../../tests/fake-transmission/scenario.mjs';

/**
 * Pack Coverage & Fallback (plan `2026-12-22-pack-coverage-fallback`, task 3): `checkRow` reads a
 * row's torrent REAL file list over the fake Transmission harness, classifies it with the shared
 * `classifyCoverage`, and on a coverage failure removes ONLY the paused torrent entry-only
 * (`deleteLocalData: false` — the payload stays as cache) and answers a legible reason. No global
 * blocklist row is ever written, and a neighbour torrent/row in the same fake is byte-identical.
 *
 * Task 3 owns the legible verdict and the removal; the row's own `failed`/`swapped` transition and
 * the fallback grab are Task 4's, so every case also asserts the row is left exactly as it was.
 * `not_ready` (listFiles `[]`: torrent absent or metadata withheld) never fails the row and never
 * removes anything; a pack that serves every requested episode is `ok` with zero mutating ops.
 *
 * Every case classifies with a SINGLE-season target — the season's `activeEpisodesForHash` union —
 * so a row's coverage never depends on another season's files (the multi-season collision the task
 * 2 review flagged): the season-scope cases below pin it against the `shared-hash-two-seasons`
 * fixture, where episode 1 exists in season 2 and must never cover a season-1 row.
 */

const sha1 = (seed: string): string => createHash('sha1').update(seed).digest('hex');
const range = (start: number, end: number): number[] =>
  Array.from({ length: end - start + 1 }, (_, index) => start + index);

interface PresetScenario {
  readonly torrents: ReadonlyArray<Record<string, unknown>>;
}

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

const bootWith = async (fake: FakeTransmissionServer): Promise<QueueTestApp> => {
  const app = await createQueueTestApp({ env: { TRANSMISSION_URL: fake.url } });
  openApps.push(app);
  return app;
};

const coverage = (app: QueueTestApp): QueueCoverageService => app.app.get(QueueCoverageService);

const torrentOf = (state: FakeStateSnapshot, hash: string): FakeTorrentState => {
  const torrent = state.torrents.find((item) => item.infoHash === hash);
  if (torrent === undefined) throw new Error(`torrent ${hash} not found in fake state`);
  return torrent;
};

/** The fields an isolation assertion compares between before/after snapshots. */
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

const blocklistRows = async (app: QueueTestApp): Promise<Array<Record<string, unknown>>> =>
  app.db.knex('blocklist').select('*');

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

interface RowSeed {
  seriesId: number;
  season: number;
  episodes: number[];
  hash: string;
  state?: QueueState;
}

const seedRow = async (app: QueueTestApp, seed: RowSeed): Promise<QueueItem> => {
  const [release] = await app.db.releases.insertMany([
    {
      seriesId: seed.seriesId,
      indexer: 'nyaa',
      title: `Release ${nextUid()}`,
      guid: `https://nyaa.si/view/${9_000_000 + nextUid()}`,
      infoHash: seed.hash,
      size: 1_000_000_000,
      seeders: 42,
      category: 'Anime - English-translated',
      parsed: { resolution: '1080p', season: seed.season, episodes: seed.episodes },
      score: 55,
      verdict: 'accepted',
      reasons: [],
    },
  ]);
  if (release === undefined) throw new Error('release insert returned no row');
  let row = await app.db.queue.create({
    seriesId: seed.seriesId,
    releaseId: release.id,
    season: seed.season,
    episodes: seed.episodes,
    magnet: `magnet:?xt=urn:btih:${seed.hash}`,
    torrentUrl: null,
    infoHash: seed.hash,
  });
  for (const next of PATH_TO[seed.state ?? 'published']) {
    const updated = await app.db.queue.transition(row.id, next, {
      lastError: next === 'failed' ? 'previous_failure' : null,
    });
    if (updated === null) throw new Error(`queue item ${row.id} disappeared while seeding`);
    row = updated;
  }
  return row;
};

// =====================================================================================
// The coverage failure itself: legible verdict, entry-only removal, isolation, no blocklist.
// =====================================================================================

describe('QueueCoverageService.checkRow — coverage failure', () => {
  it('removes only the paused torrent and answers the legible missing-episode reason', async () => {
    const dbzHash = sha1('pack-missing-e08-duplicate-e18');
    const neighbourHash = sha1('coverage-fallback-neighbour');
    const dbzPreset = buildPreset('pack-missing-e08-duplicate-e18') as PresetScenario;
    const fake = await startFake({
      torrents: [
        ...dbzPreset.torrents,
        {
          infoHash: neighbourHash,
          name: '[Group] Neighbour Show - S01E01',
          files: [{ name: 'Neighbour Show - S01E01.mkv', length: 300_000_000 }],
          status: 4,
          peersConnected: 12,
        },
      ],
    });
    const app = await bootWith(fake);
    const dbzSeries = await mkSeries(app, 'Dragon Ball Z');
    const neighbourSeries = await mkSeries(app, 'Neighbour Show');
    // ANTES: the season row is published; the neighbour torrent is healthy and its row published.
    const row = await seedRow(app, {
      seriesId: dbzSeries.id,
      season: 1,
      episodes: range(1, 26),
      hash: dbzHash,
      state: 'published',
    });
    const neighbourRow = await seedRow(app, {
      seriesId: neighbourSeries.id,
      season: 1,
      episodes: [1],
      hash: neighbourHash,
      state: 'published',
    });
    const neighbourBefore = snapshot(torrentOf(await fake.client.state(), neighbourHash));
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({ state: 'published' });

    const outcome = await coverage(app).checkRow(row);

    // DEPOIS — the legible verdict: E08 is absent from the 291-file pack (E18's `v2` duplicate
    // resolves, so the reason names the missing episode, never the duplicate).
    expect(outcome).toEqual({ status: 'failed', reason: 'pack_missing_episode:8' });

    // The paused torrent is removed entry-only: the payload stays as cache.
    const after = await fake.client.state();
    expect(after.removed).toEqual([{ infoHash: dbzHash, deleteLocalData: false }]);
    expect(after.torrents.map((torrent) => torrent.infoHash)).not.toContain(dbzHash);

    // Isolation: the neighbour torrent is byte-identical, its row untouched, and NO global
    // blocklist row is written for a transient coverage failure.
    expect(snapshot(torrentOf(after, neighbourHash))).toEqual(neighbourBefore);
    await expect(app.db.queue.findById(neighbourRow.id)).resolves.toMatchObject({
      state: 'published',
    });
    expect(await blocklistRows(app)).toEqual([]);

    // Task 3 owns the verdict and the removal; the row's failed/swapped transition is Task 4's,
    // so the row is left exactly as it was — still published, no error stamped yet.
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({
      state: 'published',
      lastError: null,
    });
  });

  it('ends a genuine duplicate as ambiguous with the reason naming the episode', async () => {
    const hash = sha1('duplicate-same-episode');
    const fake = await startFake('duplicate-same-episode');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Duplicate Show');
    // ANTES: two distinct files name S01E03 (no `vN` version rule can resolve them).
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: [3],
      hash,
      state: 'published',
    });

    const outcome = await coverage(app).checkRow(row);

    expect(outcome).toEqual({ status: 'ambiguous', reason: 'pack_ambiguous_episode:3' });
    const after = await fake.client.state();
    expect(after.removed).toEqual([{ infoHash: hash, deleteLocalData: false }]);
    expect(after.torrents.map((torrent) => torrent.infoHash)).not.toContain(hash);
    expect(await blocklistRows(app)).toEqual([]);
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({ state: 'published' });
  });
});

// =====================================================================================
// never a false positive: not_ready stays not_ready, a complete pack is untouched.
// =====================================================================================

describe('QueueCoverageService.checkRow — no false positive', () => {
  it('answers not_ready while metadata is withheld and never fails the row', async () => {
    const hash = sha1('metadata-delayed');
    const fake = await startFake('metadata-delayed');
    const app = await bootWith(fake);
    // The executor adds the torrent; the fake withholds its metadata until later gets.
    await fake.client.rpc('torrent-add', { filename: `magnet:?xt=urn:btih:${hash}` });
    const series = await mkSeries(app, 'Delayed Show');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: [1],
      hash,
      state: 'published',
    });

    // ANTES: the torrent is present but its file list is empty — metadata not revealed yet.
    const before = await fake.client.state();
    expect(torrentOf(before, hash).files).toEqual([]);
    expect(torrentOf(before, hash).metadataPercentComplete).toBe(0);

    const outcome = await coverage(app).checkRow(row);

    // DEPOIS: not_ready — no transition, no removal, the torrent is still there.
    expect(outcome).toEqual({ status: 'not_ready' });
    const after = await fake.client.state();
    expect(after.removed).toEqual([]);
    expect(after.torrents.map((torrent) => torrent.infoHash)).toContain(hash);
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({
      state: 'published',
      lastError: null,
    });
    expect(await blocklistRows(app)).toEqual([]);
  });

  it('leaves a pack that serves every requested episode untouched', async () => {
    const hash = sha1('season-pack-12');
    const fake = await startFake('season-pack-12');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Complete Show');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: range(1, 12),
      hash,
      state: 'published',
    });

    const before = await fake.client.state();
    const callsBefore = before.calls.length;

    const outcome = await coverage(app).checkRow(row);

    // DEPOIS: ok, and the only torrent op the check makes is the read it must make.
    expect(outcome).toEqual({ status: 'ok' });
    const after = await fake.client.state();
    expect(after.calls.slice(callsBefore).map((call) => call.method)).toEqual(['torrent-get']);
    expect(after.removed).toEqual([]);
    expect(snapshot(torrentOf(after, hash))).toEqual(snapshot(torrentOf(before, hash)));
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({ state: 'published' });
    expect(await blocklistRows(app)).toEqual([]);
  });
});

// =====================================================================================
// Season scope: a row's coverage never depends on another season's files (task 2 review).
// =====================================================================================

describe('QueueCoverageService.checkRow — season scope', () => {
  it("never lets another season's file cover this row's episode", async () => {
    const hash = sha1('shared-hash-two-seasons');
    const fake = await startFake('shared-hash-two-seasons');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Shared Seasons Show');
    // ANTES: the torrent holds S01E05 and S02E01; the row asks season 1 episode 1.
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: [1],
      hash,
      state: 'published',
    });

    const outcome = await coverage(app).checkRow(row);

    // DEPOIS: S02E01 names episode 1 of SEASON 2, so it never covers season 1's episode 1 —
    // the multi-season collision the task 2 review flagged cannot leak through the service.
    expect(outcome).toEqual({ status: 'failed', reason: 'pack_missing_episode:1' });
    const after = await fake.client.state();
    expect(after.removed).toEqual([{ infoHash: hash, deleteLocalData: false }]);
  });

  it("covers a season from its own season's files only", async () => {
    const hash = sha1('shared-hash-two-seasons');
    const fake = await startFake('shared-hash-two-seasons');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Shared Seasons Show');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: [5],
      hash,
      state: 'published',
    });

    const outcome = await coverage(app).checkRow(row);

    // DEPOIS: S01E05 covers the row even though an S02 file sits in the same torrent.
    expect(outcome).toEqual({ status: 'ok' });
    const after = await fake.client.state();
    expect(after.removed).toEqual([]);
    expect(after.torrents.map((torrent) => torrent.infoHash)).toContain(hash);
  });
});

// =====================================================================================
// Cross-season isolation: a coverage failure in one season must NOT remove a torrent
// that another season's active row still depends on. The verdict/reason is kept for
// Task 4, but the torrent stays (entry-only removal is skipped).
// =====================================================================================

describe('QueueCoverageService.checkRow — cross-season isolation', () => {
  it('keeps the torrent when S1 fails but S2 has an active row on the same hash', async () => {
    const hash = sha1('shared-hash-two-seasons');
    const fake = await startFake('shared-hash-two-seasons');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Shared Seasons Show');
    // ANTES: two rows on the same hash, different seasons. S1 asks episode 1 (absent),
    // S2 asks episode 1 (present as S02E01). Both rows are published.
    const rowS1 = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: [1],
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
    const before = await fake.client.state();
    const torrentBefore = snapshot(torrentOf(before, hash));

    // S1 check: coverage fails (episode 1 missing in season 1), but S2 still needs the torrent.
    const outcomeS1 = await coverage(app).checkRow(rowS1);

    // DEPOIS: S1 gets the failure verdict for Task 4, but the torrent is NOT removed
    // because S2's active row depends on it. S2's row and torrent survive byte-identical.
    expect(outcomeS1).toEqual({ status: 'failed', reason: 'pack_missing_episode:1' });
    const afterS1 = await fake.client.state();
    expect(afterS1.removed).toEqual([]);
    expect(afterS1.torrents.map((t) => t.infoHash)).toContain(hash);
    expect(snapshot(torrentOf(afterS1, hash))).toEqual(torrentBefore);
    await expect(app.db.queue.findById(rowS1.id)).resolves.toMatchObject({ state: 'published' });
    await expect(app.db.queue.findById(rowS2.id)).resolves.toMatchObject({ state: 'published' });
    expect(await blocklistRows(app)).toEqual([]);
  });

  it('keeps the torrent when S2 fails but S1 has an active row on the same hash', async () => {
    const hash = sha1('shared-hash-two-seasons');
    const fake = await startFake('shared-hash-two-seasons');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Shared Seasons Show');
    // ANTES: S1 asks episode 5 (present as S01E05), S2 asks episode 2 (absent).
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
      episodes: [2],
      hash,
      state: 'published',
    });
    const before = await fake.client.state();
    const torrentBefore = snapshot(torrentOf(before, hash));

    // S2 check: coverage fails (episode 2 missing in season 2), but S1 still needs the torrent.
    const outcomeS2 = await coverage(app).checkRow(rowS2);

    // DEPOIS: S2 gets the failure verdict, torrent stays because S1's active row depends on it.
    expect(outcomeS2).toEqual({ status: 'failed', reason: 'pack_missing_episode:2' });
    const afterS2 = await fake.client.state();
    expect(afterS2.removed).toEqual([]);
    expect(afterS2.torrents.map((t) => t.infoHash)).toContain(hash);
    expect(snapshot(torrentOf(afterS2, hash))).toEqual(torrentBefore);
    await expect(app.db.queue.findById(rowS1.id)).resolves.toMatchObject({ state: 'published' });
    await expect(app.db.queue.findById(rowS2.id)).resolves.toMatchObject({ state: 'published' });
    expect(await blocklistRows(app)).toEqual([]);
  });
});

// =====================================================================================
// Shared hash: the season's active union is what the torrent is judged on.
// =====================================================================================

describe('QueueCoverageService.checkRow — shared hash union', () => {
  it('judges a shared torrent on the union of the active rows of the season', async () => {
    const hash = sha1('shared-hash-two-episodes');
    const fake = await startFake('shared-hash-two-episodes');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Shared Show');
    // ANTES: two rows share one torrent of season 2, asking episodes 5 and 8.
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

    // DEPOIS: both rows see the union {5, 8}, which the pack serves in full — neither check
    // removes the torrent the sibling still needs.
    expect(await coverage(app).checkRow(rowA)).toEqual({ status: 'ok' });
    expect(await coverage(app).checkRow(rowB)).toEqual({ status: 'ok' });
    const after = await fake.client.state();
    expect(after.removed).toEqual([]);
    expect(after.torrents.map((torrent) => torrent.infoHash)).toContain(hash);
  });

  it("fails a row whose sibling's episode the shared pack cannot serve, but keeps the torrent for the sibling", async () => {
    const hash = sha1('shared-hash-partial');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hash,
          name: '[Group] Shared Show S02 Pack',
          files: [{ name: 'Shared Show - S02E05.mkv', length: 350_000_000 }],
          status: 4,
          labels: ['shared-pack'],
        },
      ],
    });
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Shared Show');
    // ANTES: row A asks episode 5 (the one file present), row B asks episode 8 (absent).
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
    const before = await fake.client.state();
    const torrentBefore = snapshot(torrentOf(before, hash));

    const outcome = await coverage(app).checkRow(rowA);

    // DEPOIS: the torrent is judged on the union {5, 8}; episode 8 is missing, so row A earns
    // the legible failure. But the torrent is NOT removed because row B (same season, same hash)
    // is still active and needs it. The verdict/reason is kept for Task 4; removal is skipped.
    expect(outcome).toEqual({ status: 'failed', reason: 'pack_missing_episode:8' });
    const after = await fake.client.state();
    expect(after.removed).toEqual([]);
    expect(after.torrents.map((t) => t.infoHash)).toContain(hash);
    expect(snapshot(torrentOf(after, hash))).toEqual(torrentBefore);
    await expect(app.db.queue.findById(rowA.id)).resolves.toMatchObject({ state: 'published' });
    await expect(app.db.queue.findById(rowB.id)).resolves.toMatchObject({ state: 'published' });
    expect(await blocklistRows(app)).toEqual([]);
  });
});
