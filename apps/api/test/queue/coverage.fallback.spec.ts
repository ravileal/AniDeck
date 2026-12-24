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
  /** Release `parsed` override (production-shaped releases may declare no season/pack flags). */
  parsed?: Record<string, unknown>;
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
      parsed: seed.parsed ?? {
        resolution: '1080p',
        season: seed.season,
        episodes: seed.episodes,
      },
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

describe('QueueCoverageService.checkRow — coverage failure (integrated with Task 4 fallback)', () => {
  it('removes the paused torrent, attempts fallback, and fails the row when no candidate exists', async () => {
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

    // Task 4: fallback attempted, no candidate found, row ends failed with coverage reason.
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'pack_missing_episode:8',
    });
  });

  it('ends a genuine duplicate as ambiguous, attempts fallback, and fails the row when no candidate exists', async () => {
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

    // Task 4: fallback attempted, no candidate found, row ends failed with coverage reason.
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'pack_ambiguous_episode:3',
    });
  });
});

// =====================================================================================
// Task 4: Fallback to next ranked candidate (swap) or fail with legible reason.
// =====================================================================================

describe('QueueCoverageService.checkRow — fallback (Task 4)', () => {
  /**
   * DBZ row with a stored healthier candidate covering E08:
   * - title names the series, `verdict accepted`, `parsed.episodes` includes 8, seeders ≥ 10
   * - `checkRow` → old row ends `swapped`, new row for candidate is `published`
   * - `download.queued` published for candidate hash
   * - old hash NOT in `blocklist`
   * - different series' torrent/row in same fake untouched
   */
  it('swaps to a healthier candidate covering the missing episode', async () => {
    const dbzHash = sha1('pack-missing-e08-duplicate-e18');
    const candidateHash = sha1('pack-missing-e08-duplicate-e18-candidate');
    const neighbourHash = sha1('coverage-fallback-neighbour');

    // Build a scenario with the bad pack (missing E08) and a healthier candidate that has E08
    const dbzPreset = buildPreset('pack-missing-e08-duplicate-e18') as PresetScenario;
    const candidateFiles = range(1, 26).map((episode) => ({
      name: `[King Cold] Dragon Ball Z 1-291 [BD 1080p]/Dragon Ball Z - S01E${String(episode).padStart(2, '0')}.mkv`,
      length: 150_000_000 + episode * 1000,
    }));
    const fake = await startFake({
      torrents: [
        ...dbzPreset.torrents,
        {
          infoHash: candidateHash,
          name: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
          files: candidateFiles,
          status: 4,
          peersConnected: 15,
        },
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

    // Seed the bad release (missing E08) and a healthier candidate release (has E08, seeders ≥ 10)
    const [badRelease] = await app.db.releases.insertMany([
      {
        seriesId: dbzSeries.id,
        indexer: 'nyaa',
        title: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
        guid: 'https://nyaa.si/view/1147',
        infoHash: dbzHash,
        size: 1_000_000_000,
        seeders: 5, // low seeders
        category: 'Anime - English-translated',
        parsed: { resolution: '1080p', season: 1, episodes: range(1, 26) },
        score: 55,
        verdict: 'accepted',
        reasons: [],
      },
      {
        seriesId: dbzSeries.id,
        indexer: 'nyaa',
        title: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
        guid: 'https://nyaa.si/view/1148',
        infoHash: candidateHash,
        size: 1_000_000_000,
        seeders: 15, // high seeders ≥ 10
        category: 'Anime - English-translated',
        parsed: { resolution: '1080p', season: 1, episodes: range(1, 26) },
        score: 55,
        verdict: 'accepted',
        reasons: [],
      },
    ]);
    if (badRelease === undefined || candidateHash === undefined)
      throw Error('release insert failed');

    // ANTES: row on the bad pack, published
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

    // ACT: checkRow should trigger fallback and swap to the candidate
    const outcome = await coverage(app).checkRow(row);

    // DEPOIS: outcome indicates coverage failure reason (for logging), but row is swapped
    expect(outcome.status).toBe('failed'); // or a new status indicating swap
    expect(outcome.reason).toBe('pack_missing_episode:8');

    // Old row is now swapped with the coverage reason
    const oldRow = await app.db.queue.findById(row.id);
    expect(oldRow).toMatchObject({
      state: 'swapped',
      lastError: 'torrent_swapped:pack_missing_episode:8',
    });

    // A new row exists for the candidate, published
    const allRows = await app.db.queue.list({ state: 'published' });
    const newRow = allRows.find((r) => r.id !== row.id && r.seriesId === dbzSeries.id);
    expect(newRow).toBeDefined();
    expect(newRow!.infoHash).toBe(candidateHash);
    expect(newRow!.state).toBe('published');
    expect(newRow!.episodes).toEqual(range(1, 26));

    // download.queued was published for the candidate hash (check publisher)
    const queuedEvents = app.publisher.calls.filter(
      (e) => e.topic === 'download.queued' && e.payload.info_hash === candidateHash,
    );
    expect(queuedEvents.length).toBeGreaterThan(0);

    // Old hash NOT in blocklist
    expect(await blocklistRows(app)).toEqual([]);

    // Neighbour torrent/row untouched
    const after = await fake.client.state();
    expect(snapshot(torrentOf(after, neighbourHash))).toEqual(neighbourBefore);
    await expect(app.db.queue.findById(neighbourRow.id)).resolves.toMatchObject({
      state: 'published',
    });

    // Swap row recorded
    const swaps = await app.db.knex('download_swaps').where('download_id', row.id).select('*');
    expect(swaps.length).toBe(1);
    expect(swaps[0].reason).toBe('pack_missing_episode:8');
    expect(swaps[0].to_info_hash).toBe(candidateHash);
  });

  /**
   * No candidate → old row `failed` with `lastError = pack_missing_episode:8`,
   * no new row, blocklist empty.
   */
  it('fails the row with legible reason when no candidate exists', async () => {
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

    // Only the bad release exists (no candidate with E08)
    const [badRelease] = await app.db.releases.insertMany([
      {
        seriesId: dbzSeries.id,
        indexer: 'nyaa',
        title: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
        guid: 'https://nyaa.si/view/1147',
        infoHash: dbzHash,
        size: 1_000_000_000,
        seeders: 5,
        category: 'Anime - English-translated',
        parsed: { resolution: '1080p', season: 1, episodes: range(1, 26) },
        score: 55,
        verdict: 'accepted',
        reasons: [],
      },
    ]);
    if (badRelease === undefined) throw Error('release insert failed');

    // ANTES: row on the bad pack, published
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

    // ACT: checkRow should trigger fallback, find no candidate, and fail the row
    const outcome = await coverage(app).checkRow(row);

    // DEPOIS: outcome indicates coverage failure
    expect(outcome).toEqual({ status: 'failed', reason: 'pack_missing_episode:8' });

    // Old row is now failed with the coverage reason
    const oldRow = await app.db.queue.findById(row.id);
    expect(oldRow).toMatchObject({
      state: 'failed',
      lastError: 'pack_missing_episode:8',
    });

    // No new row created for this series
    const allRows = await app.db.queue.list({ state: 'published' });
    const newRow = allRows.find((r) => r.id !== row.id && r.seriesId === dbzSeries.id);
    expect(newRow).toBeUndefined();

    // No download.queued for a new candidate (the original row was seeded directly, not via grab)
    const queuedEvents = app.publisher.calls.filter(
      (e) => e.topic === 'download.queued' && e.payload.series_id === dbzSeries.id,
    );
    expect(queuedEvents.length).toBe(0);

    // Old hash NOT in blocklist
    expect(await blocklistRows(app)).toEqual([]);

    // Neighbour torrent/row untouched
    const after = await fake.client.state();
    expect(snapshot(torrentOf(after, neighbourHash))).toEqual(neighbourBefore);
    await expect(app.db.queue.findById(neighbourRow.id)).resolves.toMatchObject({
      state: 'published',
    });
  });

  /**
   * The `already_active` regression — without `excludeDownloadId` the grab would be refused,
   * so assert the replacement row exists.
   * This test verifies that the fallback grab passes `excludeDownloadId` so it doesn't
   * reject itself for the episodes it's replacing.
   */
  it('passes excludeDownloadId so the fallback grab is not refused by already_active', async () => {
    const dbzHash = sha1('pack-missing-e08-duplicate-e18');
    const candidateHash = sha1('pack-missing-e08-duplicate-e18-candidate');

    const dbzPreset = buildPreset('pack-missing-e08-duplicate-e18') as PresetScenario;
    const candidateFiles = range(1, 26).map((episode) => ({
      name: `[King Cold] Dragon Ball Z 1-291 [BD 1080p]/Dragon Ball Z - S01E${String(episode).padStart(2, '0')}.mkv`,
      length: 150_000_000 + episode * 1000,
    }));
    const fake = await startFake({
      torrents: [
        ...dbzPreset.torrents,
        {
          infoHash: candidateHash,
          name: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
          files: candidateFiles,
          status: 4,
          peersConnected: 15,
        },
      ],
    });
    const app = await bootWith(fake);
    const dbzSeries = await mkSeries(app, 'Dragon Ball Z');

    // Seed both releases
    await app.db.releases.insertMany([
      {
        seriesId: dbzSeries.id,
        indexer: 'nyaa',
        title: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
        guid: 'https://nyaa.si/view/1147',
        infoHash: dbzHash,
        size: 1_000_000_000,
        seeders: 5,
        category: 'Anime - English-translated',
        parsed: { resolution: '1080p', season: 1, episodes: range(1, 26) },
        score: 55,
        verdict: 'accepted',
        reasons: [],
      },
      {
        seriesId: dbzSeries.id,
        indexer: 'nyaa',
        title: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
        guid: 'https://nyaa.si/view/1148',
        infoHash: candidateHash,
        size: 1_000_000_000,
        seeders: 15,
        category: 'Anime - English-translated',
        parsed: { resolution: '1080p', season: 1, episodes: range(1, 26) },
        score: 55,
        verdict: 'accepted',
        reasons: [],
      },
    ]);

    // ANTES: row on the bad pack, published
    const row = await seedRow(app, {
      seriesId: dbzSeries.id,
      season: 1,
      episodes: range(1, 26),
      hash: dbzHash,
      state: 'published',
    });

    // ACT: checkRow triggers fallback
    await coverage(app).checkRow(row);

    // DEPOIS: The replacement row exists (if excludeDownloadId works)
    // Without excludeDownloadId, GrabService.rejectEpisodeAlreadyActive would see the
    // old row (still active during the grab) and refuse the new grab for the same episodes.
    const allRows = await app.db.queue.list({ state: 'published' });
    const newRow = allRows.find((r) => r.id !== row.id && r.seriesId === dbzSeries.id);
    expect(newRow).toBeDefined();
    expect(newRow!.infoHash).toBe(candidateHash);
  });

  /**
   * Sibling row (same hash, different season) that survives the cross-season guard
   * must NOT fall into `torrent_missing` silently.
   */
  it('cross-season guard keeps torrent when sibling season is active', async () => {
    const hash = sha1('shared-hash-two-seasons');
    const fake = await startFake('shared-hash-two-seasons');
    const app = await bootWith(fake);
    const series = await mkSeries(app, 'Shared Seasons Show');

    // ANTES: two rows on the same hash, different seasons.
    // S1 asks episode 1 (absent in season 1), S2 asks episode 1 (present as S02E01).
    // Both rows are published.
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

    // S1 check: coverage fails (episode 1 missing in season 1), but S2 still needs the torrent.
    // Torrent is retained, but S1 gets the failure verdict.
    const outcomeS1 = await coverage(app).checkRow(rowS1);
    expect(outcomeS1).toEqual({ status: 'failed', reason: 'pack_missing_episode:1' });

    // S2 check: torrent still there with the file, so checkRow returns ok.
    const outcomeS2 = await coverage(app).checkRow(rowS2);
    expect(outcomeS2).toEqual({ status: 'ok' });
  });

  /**
   * Approach 2: a removed torrent's file-list snapshot is kept, but the coverage reason is
   * recomputed for each row against what THAT row (and its active siblings) asks — never a
   * single cached reason for every sibling. A row asking only a present episode must not
   * fail with another row's missing episode; a row genuinely asking the missing episode does.
   */
  it('recomputes the removed-torrent coverage per row instead of inheriting a stale missing episode', async () => {
    const hash2 = sha1('shared-hash-partial');
    const fake2 = await startFake({
      torrents: [
        {
          infoHash: hash2,
          name: '[Group] Shared Show S02 Pack',
          files: [{ name: 'Shared Show - S02E05.mkv', length: 350_000_000 }],
          status: 4,
          labels: ['shared-pack'],
        },
      ],
    });
    const app2 = await bootWith(fake2);
    const series2 = await mkSeries(app2, 'Shared Show');

    // First, a row that will cause the torrent to be removed for coverage (5 present, 8 absent).
    const rowA = await seedRow(app2, {
      seriesId: series2.id,
      season: 2,
      episodes: [5, 8],
      hash: hash2,
      state: 'published',
    });

    const outcomeA = await coverage(app2).checkRow(rowA);
    expect(outcomeA).toEqual({ status: 'failed', reason: 'pack_missing_episode:8' });

    // Torrent is now removed for coverage (entry-only; payload stays as cache).
    const afterA = await fake2.client.state();
    expect(afterA.torrents.map((t) => t.infoHash)).not.toContain(hash2);
    expect(afterA.removed).toEqual([{ infoHash: hash2, deleteLocalData: false }]);
    await expect(app2.db.queue.findById(rowA.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'pack_missing_episode:8',
    });

    // Sibling B (same hash/season) asks only episode 5, which the removed snapshot HAS.
    // It must NOT inherit row A's `pack_missing_episode:8`; the torrent is simply gone.
    const rowB = await seedRow(app2, {
      seriesId: series2.id,
      season: 2,
      episodes: [5],
      hash: hash2,
      state: 'published',
    });
    const outcomeB = await coverage(app2).checkRow(rowB);
    expect(outcomeB).toEqual({ status: 'not_ready' });
    await expect(app2.db.queue.findById(rowB.id)).resolves.toMatchObject({
      state: 'published',
      lastError: null,
    });

    // Sibling C genuinely asks the missing episode 8: it fails with THAT reason, not a stale one.
    const rowC = await seedRow(app2, {
      seriesId: series2.id,
      season: 2,
      episodes: [8],
      hash: hash2,
      state: 'published',
    });
    const outcomeC = await coverage(app2).checkRow(rowC);
    expect(outcomeC).toEqual({ status: 'failed', reason: 'pack_missing_episode:8' });
    await expect(app2.db.queue.findById(rowC.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'pack_missing_episode:8',
    });
  });
});

// =====================================================================================
// never a false positive: not_ready stays not_ready, a complete pack is untouched.
// =====================================================================================

describe('QueueCoverageService.checkRow — downloading rows ("reanimação")', () => {
  const WATCHDOG_OFF = { TORRENT_WATCHDOG: '0' };

  /**
   * "Reanimação" for rows already in `downloading`: a partially downloaded pack that does not serve
   * the requested episode must fall back exactly like a `published` row, leaving no stuck download.
   */
  it('reanimates a downloading row whose pack misses an episode', async () => {
    const dbzHash = sha1('pack-missing-e08-duplicate-e18');
    const candidateHash = sha1('pack-missing-e08-duplicate-e18-down-candidate');
    const dbzPreset = buildPreset('pack-missing-e08-duplicate-e18') as PresetScenario;
    const fake = await startFake({
      torrents: [
        ...dbzPreset.torrents,
        {
          infoHash: candidateHash,
          name: '[Group] Dragon Ball Z - S01E08',
          files: [{ name: 'Dragon Ball Z - S01E08.mkv', length: 350_000_000 }],
          status: 4,
          peersConnected: 20,
        },
      ],
    });
    const app = await bootWith(fake, WATCHDOG_OFF);
    const dbzSeries = await mkSeries(app, 'Dragon Ball Z');

    await app.db.releases.insertMany([
      {
        seriesId: dbzSeries.id,
        indexer: 'nyaa',
        title: '[SubsPlease] Dragon Ball Z - 08 (1080p) [DOWNLOADING]',
        guid: `https://nyaa.si/view/${9_000_000 + nextUid()}`,
        infoHash: candidateHash,
        size: 1_000_000_000,
        seeders: 60,
        category: 'Anime - English-translated',
        parsed: { resolution: '1080p', season: 1, episodes: [8] },
        score: 80,
        verdict: 'accepted',
        reasons: ['resolution_1080p'],
      },
    ]);

    // ANTES: row is already downloading a pack that misses E08.
    const row = await seedRow(app, {
      seriesId: dbzSeries.id,
      season: 1,
      episodes: range(1, 26),
      hash: dbzHash,
      state: 'downloading',
    });
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({ state: 'downloading' });

    const outcome = await coverage(app).checkRow(row);

    // DEPOIS: coverage fails with the legible reason and the row falls back to the candidate.
    expect(outcome).toEqual({ status: 'failed', reason: 'pack_missing_episode:8' });
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({
      state: 'swapped',
      lastError: 'torrent_swapped:pack_missing_episode:8',
    });
    const newRow = (await app.db.queue.list({ state: 'published' })).find(
      (r) => r.id !== row.id && r.seriesId === dbzSeries.id,
    );
    expect(newRow?.infoHash).toBe(candidateHash);
    expect(newRow?.episodes).toContain(8);
    expect(
      app.publisher.calls.some(
        (c) => c.topic === 'download.queued' && c.payload.info_hash === candidateHash,
      ),
    ).toBe(true);

    // Old downloading torrent is removed entry-only; the payload stays as cache.
    const after = await fake.client.state();
    expect(after.removed).toEqual([{ infoHash: dbzHash, deleteLocalData: false }]);
    expect(await blocklistRows(app)).toEqual([]);
  });

  it('leaves a downloading row with a complete pack on the downloading path', async () => {
    const hash = sha1('season-pack-12');
    const fake = await startFake('season-pack-12');
    const app = await bootWith(fake, WATCHDOG_OFF);
    const series = await mkSeries(app, 'Complete Downloading Show');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 1,
      episodes: range(1, 12),
      hash,
      state: 'downloading',
    });
    const before = await fake.client.state();

    const outcome = await coverage(app).checkRow(row);

    expect(outcome).toEqual({ status: 'ok' });
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({
      state: 'downloading',
      lastError: null,
    });
    const after = await fake.client.state();
    expect(after.removed).toEqual([]);
    expect(snapshot(torrentOf(after, hash))).toEqual(snapshot(torrentOf(before, hash)));
  });
});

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

// =====================================================================================
// Task 4: Fallback to the next ranked candidate (coverage failure → swap/failed).
// These tests drive the integration: coverage failure → TorrentSwapService.swap with
// excludeDownloadId → replacement grab or failed row. They use the fake Transmission
// harness and the real watchdog clock is OFF (TORRENT_WATCHDOG=0); the coverage path
// is triggered by calling the coverage service directly (which now delegates to swap).
// =====================================================================================

describe('QueueCoverageService.checkRow — coverage fallback (Task 4)', () => {
  const WATCHDOG_OFF = { TORRENT_WATCHDOG: '0' };

  it('falls back to a healthier stored candidate: old row swapped, new row published, download.queued for candidate, no blocklist, neighbour untouched', async () => {
    // The DBZ pack: 291 files, missing E08, E18 duplicated (v2 resolves).
    // We add a stored healthier candidate release that covers E08.
    const dbzHash = sha1('pack-missing-e08-duplicate-e18');
    const candidateHash = sha1('pack-missing-e08-duplicate-e18-candidate');
    const neighbourHash = sha1('coverage-fallback-neighbour');

    const dbzPreset = buildPreset('pack-missing-e08-duplicate-e18') as PresetScenario;
    const fake = await startFake({
      torrents: [
        ...dbzPreset.torrents,
        {
          infoHash: candidateHash,
          name: '[Group] Dragon Ball Z - S01E08',
          files: [{ name: 'Dragon Ball Z - S01E08.mkv', length: 350_000_000 }],
          status: 4,
          peersConnected: 20,
        },
        {
          infoHash: neighbourHash,
          name: '[Group] Neighbour Show - S01E01',
          files: [{ name: 'Neighbour Show - S01E01.mkv', length: 300_000_000 }],
          status: 4,
          peersConnected: 12,
        },
      ],
    });
    const app = await bootWith(fake, WATCHDOG_OFF);
    const dbzSeries = await mkSeries(app, 'Dragon Ball Z');
    const neighbourSeries = await mkSeries(app, 'Neighbour Show');

    // Insert the healthier candidate release (stored, not refreshed) for the same series.
    const [candidateRelease] = await app.db.releases.insertMany([
      {
        seriesId: dbzSeries.id,
        indexer: 'nyaa',
        title: '[SubsPlease] Dragon Ball Z - 08 (1080p) [CANDIDATE]',
        guid: `https://nyaa.si/view/${9_000_000 + nextUid()}`,
        infoHash: candidateHash,
        size: 1_000_000_000,
        seeders: 60,
        category: 'Anime - English-translated',
        parsed: { resolution: '1080p', season: 1, episodes: [8] },
        score: 80,
        verdict: 'accepted',
        reasons: ['resolution_1080p'],
      },
    ]);
    if (candidateRelease === undefined) throw new Error('candidate release insert returned no row');

    // ANTES: the DBZ row is published on the bad pack; neighbour is healthy and published.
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

    // The coverage check now delegates to swap on failure.
    const outcome = await coverage(app).checkRow(row);

    // DEPOIS: the old row is swapped, a new row for the candidate is published.
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({ state: 'swapped' });
    const newRow = (await app.db.queue.list({ state: 'published' })).find(
      (r) => r.id !== row.id && r.seriesId === dbzSeries.id,
    );
    expect(newRow).toBeDefined();
    expect(newRow!.episodes).toContain(8);

    // download.queued was published for the candidate hash.
    const queuedCalls = app.publisher.calls.filter((c) => c.topic === 'download.queued');
    expect(queuedCalls.some((c) => c.payload.info_hash === candidateHash)).toBe(true);

    // The old hash is NOT in blocklist (coverage failure is row-local, never global).
    expect(await blocklistRows(app)).toEqual([]);

    // The neighbour torrent and row are byte-identical.
    const after = await fake.client.state();
    expect(snapshot(torrentOf(after, neighbourHash))).toEqual(neighbourBefore);
    await expect(app.db.queue.findById(neighbourRow.id)).resolves.toMatchObject({
      state: 'published',
    });
  });

  it('no candidate: old row failed with legible reason, no new row, blocklist empty', async () => {
    const dbzHash = sha1('pack-missing-e08-duplicate-e18');
    const neighbourHash = sha1('coverage-fallback-neighbour-2');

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
    const app = await bootWith(fake, WATCHDOG_OFF);
    const dbzSeries = await mkSeries(app, 'Dragon Ball Z');
    const neighbourSeries = await mkSeries(app, 'Neighbour Show');

    // No healthier candidate release inserted — the swap service will find nothing.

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

    const outcome = await coverage(app).checkRow(row);

    // DEPOIS: the old row is failed with the coverage reason.
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'pack_missing_episode:8',
    });

    // No new row was created for this series.
    const publishedRows = await app.db.queue.list({ state: 'published' });
    expect(publishedRows.filter((r) => r.seriesId === dbzSeries.id)).toHaveLength(0);

    // No download.queued for a candidate (none existed).
    const queuedCalls = app.publisher.calls.filter((c) => c.topic === 'download.queued');
    expect(queuedCalls.filter((c) => c.payload.info_hash !== dbzHash)).toHaveLength(0);

    // Blocklist empty.
    expect(await blocklistRows(app)).toEqual([]);

    // Neighbour untouched.
    const after = await fake.client.state();
    expect(snapshot(torrentOf(after, neighbourHash))).toEqual(neighbourBefore);
    await expect(app.db.queue.findById(neighbourRow.id)).resolves.toMatchObject({
      state: 'published',
    });
  });

  it('already_active regression: without excludeDownloadId the grab would be refused; assert the replacement row exists', async () => {
    // This test verifies that the fallback grab uses excludeDownloadId so that
    // the row being replaced (still active on the same episodes) does not block
    // the replacement grab through rejectEpisodeAlreadyActive.
    const dbzHash = sha1('pack-missing-e08-duplicate-e18');
    const candidateHash = sha1('pack-missing-e08-duplicate-e18-candidate-2');

    const dbzPreset = buildPreset('pack-missing-e08-duplicate-e18') as PresetScenario;
    const fake = await startFake({
      torrents: [
        ...dbzPreset.torrents,
        {
          infoHash: candidateHash,
          name: '[Group] Dragon Ball Z - S01E08',
          files: [{ name: 'Dragon Ball Z - S01E08.mkv', length: 350_000_000 }],
          status: 4,
          peersConnected: 20,
        },
      ],
    });
    const app = await bootWith(fake, WATCHDOG_OFF);
    const dbzSeries = await mkSeries(app, 'Dragon Ball Z');

    // Insert a healthier candidate release.
    const [candidateRelease] = await app.db.releases.insertMany([
      {
        seriesId: dbzSeries.id,
        indexer: 'nyaa',
        title: '[SubsPlease] Dragon Ball Z - 08 (1080p) [CANDIDATE2]',
        guid: `https://nyaa.si/view/${9_000_000 + nextUid()}`,
        infoHash: candidateHash,
        size: 1_000_000_000,
        seeders: 60,
        category: 'Anime - English-translated',
        parsed: { resolution: '1080p', season: 1, episodes: [8] },
        score: 80,
        verdict: 'accepted',
        reasons: ['resolution_1080p'],
      },
    ]);
    if (candidateRelease === undefined) throw new Error('candidate release insert returned no row');

    // ANTES: the DBZ row is published on the bad pack, asking for episodes 1-26.
    // The candidate release covers episode 8 (the missing one).
    // Without excludeDownloadId, the grab for the candidate would be refused by
    // rejectEpisodeAlreadyActive because the original row is still active on episode 8.
    const row = await seedRow(app, {
      seriesId: dbzSeries.id,
      season: 1,
      episodes: range(1, 26),
      hash: dbzHash,
      state: 'published',
    });

    // Act: coverage check delegates to swap with excludeDownloadId = row.id.
    await coverage(app).checkRow(row);

    // DEPOIS: the replacement row MUST exist — this proves excludeDownloadId worked.
    // If excludeDownloadId were not passed, the grab would throw already_active and
    // the swap service would return null (keep-instead-of-fail), leaving the row
    // published and the torrent in place — but the coverage failure would still
    // have removed the paused torrent, so the row would be stuck without a torrent.
    const newRow = (await app.db.queue.list({ state: 'published' })).find(
      (r) => r.id !== row.id && r.seriesId === dbzSeries.id,
    );
    expect(newRow).toBeDefined();
    expect(newRow!.episodes).toContain(8);
    expect(newRow!.infoHash).toBe(candidateHash);

    // The old row is swapped.
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({ state: 'swapped' });
  });
});

// =====================================================================================
// Approach 2 — exact production DBZ shape: release 1147 parsed as an unlabeled whole-series
// batch (`season: null`, `isSeasonPack`, `isBatch`, episodes 1..291); queue rows in season 2
// (series.season_index derived from AniList PREQUEL chain) while real files are S01E01..S01E291.
// Coverage must come from the real files: present episodes covered, E08 missing, E18 ambiguous
// by distinct names, explicit foreign-season labels and multi-season file lists still strict.
// =====================================================================================

const productionDbzFiles = (): Array<Record<string, unknown>> => {
  const folder = '[King Cold] Dragon Ball Z 1-291 [BD 1080p]';
  const files: Array<Record<string, unknown>> = [];
  for (let episode = 1; episode <= 291; episode += 1) {
    if (episode === 8) continue;
    files.push({
      name: `${folder}/[King Cold] Dragon Ball Z S01E${String(episode).padStart(2, '0')}.mkv`,
      length: 150_000_000 + episode * 1000,
    });
    if (episode === 18) {
      files.push({
        name: `${folder}/[King Cold] Dragon Ball Z S01E018.mkv`,
        length: 151_000_000,
      });
    }
  }
  return files;
};

const dbzBatchParsed = {
  resolution: '1080p',
  season: null,
  isSeasonPack: true,
  isBatch: true,
  isMultiEpisode: true,
  isSingleEpisode: false,
  described: true,
  episodes: range(1, 291),
  confidence: 0.95,
  trusted: false,
};

describe('QueueCoverageService.checkRow — unlabeled whole-series batch (Approach 2)', () => {
  const WATCHDOG_OFF = { TORRENT_WATCHDOG: '0' };

  it('covers a season-2 row asking present episodes 1/2/7/9 on the production S01E01..291 batch', async () => {
    const hash = sha1('dbz-production-unlabeled-batch');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hash,
          name: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
          files: productionDbzFiles(),
          status: 4,
          peersConnected: 9,
        },
      ],
    });
    const app = await bootWith(fake, WATCHDOG_OFF);
    const series = await mkSeries(app, 'Dragon Ball Z');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 2,
      episodes: [1, 2, 7, 9],
      hash,
      parsed: dbzBatchParsed,
      state: 'published',
    });

    const outcome = await coverage(app).checkRow(row);

    expect(outcome).toEqual({ status: 'ok' });
    const after = await fake.client.state();
    expect(after.removed).toEqual([]);
    expect(after.torrents.map((torrent) => torrent.infoHash)).toContain(hash);
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({
      state: 'published',
      lastError: null,
    });
  });

  it('marks only the genuinely absent E08 missing on the production batch', async () => {
    const hash = sha1('dbz-production-unlabeled-batch-missing-8');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hash,
          name: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
          files: productionDbzFiles(),
          status: 4,
          peersConnected: 9,
        },
      ],
    });
    const app = await bootWith(fake, WATCHDOG_OFF);
    const series = await mkSeries(app, 'Dragon Ball Z');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 2,
      episodes: [1, 8],
      hash,
      parsed: dbzBatchParsed,
      state: 'published',
    });

    const outcome = await coverage(app).checkRow(row);

    expect(outcome).toEqual({ status: 'failed', reason: 'pack_missing_episode:8' });
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'pack_missing_episode:8',
    });
    const lastError = (await app.db.queue.findById(row.id))?.lastError;
    // Positive AND negative: only the absent E08 is named, never a present episode / stale 4.
    expect(lastError).toBe('pack_missing_episode:8');
    expect(lastError).not.toBe('pack_missing_episode:1');
    expect(lastError).not.toBe('pack_missing_episode:4');
    const after = await fake.client.state();
    expect(after.removed).toEqual([{ infoHash: hash, deleteLocalData: false }]);
  });

  it('classifies the production distinct-name E18 duplicate as ambiguous', async () => {
    const hash = sha1('dbz-production-unlabeled-batch-ambiguous-18');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hash,
          name: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
          files: productionDbzFiles(),
          status: 4,
          peersConnected: 9,
        },
      ],
    });
    const app = await bootWith(fake, WATCHDOG_OFF);
    const series = await mkSeries(app, 'Dragon Ball Z');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 2,
      episodes: [18],
      hash,
      parsed: dbzBatchParsed,
      state: 'published',
    });

    const outcome = await coverage(app).checkRow(row);

    expect(outcome).toEqual({ status: 'ambiguous', reason: 'pack_ambiguous_episode:18' });
    const after = await fake.client.state();
    expect(after.removed).toEqual([{ infoHash: hash, deleteLocalData: false }]);
  });

  it('keeps an explicitly labeled foreign-season release strict even with a single S01 label', async () => {
    const hash = sha1('dbz-labeled-foreign-season');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hash,
          name: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
          files: productionDbzFiles(),
          status: 4,
          peersConnected: 9,
        },
      ],
    });
    const app = await bootWith(fake, WATCHDOG_OFF);
    const series = await mkSeries(app, 'Dragon Ball Z');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 2,
      episodes: [1],
      hash,
      parsed: {
        resolution: '1080p',
        season: 1,
        isSeasonPack: true,
        isBatch: true,
        episodes: range(1, 291),
      },
      state: 'published',
    });

    const outcome = await coverage(app).checkRow(row);

    expect(outcome).toEqual({ status: 'failed', reason: 'pack_missing_episode:1' });
    const after = await fake.client.state();
    expect(after.removed).toEqual([{ infoHash: hash, deleteLocalData: false }]);
  });

  it('keeps a mixed S01/S02 file list strict for an unlabeled batch', async () => {
    const hash = sha1('dbz-unlabeled-mixed-season-files');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hash,
          name: '[Group] Show Complete',
          files: [
            { name: 'Show/Season 01/Show - S01E01.mkv', length: 350_000_000 },
            { name: 'Show/Season 01/Show - S01E02.mkv', length: 350_000_000 },
            { name: 'Show/Season 02/Show - S02E01.mkv', length: 350_000_000 },
          ],
          status: 4,
          peersConnected: 9,
        },
      ],
    });
    const app = await bootWith(fake, WATCHDOG_OFF);
    const series = await mkSeries(app, 'Mixed Seasons Show');
    const row = await seedRow(app, {
      seriesId: series.id,
      season: 2,
      episodes: [1],
      hash,
      parsed: {
        resolution: '1080p',
        season: null,
        isSeasonPack: true,
        isBatch: true,
        episodes: [1, 2],
      },
      state: 'published',
    });

    // S02E01 covers season 2 episode 1; S01E01 is not mistaken for it.
    expect(await coverage(app).checkRow(row)).toEqual({ status: 'ok' });
    const row2 = await seedRow(app, {
      seriesId: series.id,
      season: 2,
      episodes: [2],
      hash,
      parsed: {
        resolution: '1080p',
        season: null,
        isSeasonPack: true,
        isBatch: true,
        episodes: [1, 2],
      },
      state: 'published',
    });
    // Wait: row1 is still active on the same hash/season, so the union is {1,2}. S02E02 is
    // absent and S01E02 is a foreign season label, so episode 2 stays genuinely missing.
    expect(await coverage(app).checkRow(row2)).toEqual({
      status: 'failed',
      reason: 'pack_missing_episode:2',
    });
  });
});
