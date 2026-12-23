import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeTransmissionServer } from './fake-transmission.js';
import type { FakeTransmissionServer } from './fake-transmission.js';
import { createQueueTestApp, QueueTestApp } from './helpers.js';
import { TRANSMISSION_PORT } from '../../src/queue/transmission.port.js';
import { QueueCoverageService } from '../../src/queue/coverage.service.js';
import { TorrentSwapService } from '../../src/queue/torrent-swap.service.js';

const openApps: QueueTestApp[] = [];
const openServers: FakeTransmissionServer[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((a) => a.close()));
  await Promise.all(openServers.splice(0).map((s) => s.stop()));
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.stubEnv('TRANSMISSION_USER', '');
  vi.stubEnv('TRANSMISSION_PASS', '');
});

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

const torrentOf = (state: any, hash: string) => {
  const torrent = state.torrents.find((item: any) => item.infoHash === hash);
  if (torrent === undefined) throw new Error(`torrent ${hash} not found in fake state`);
  return torrent;
};

describe('REPRO: DBZ E08 Coverage Failure - No Candidate Exists', () => {
  it('coverage fails with pack_missing_episode:8, no candidate, row ends failed, torrent removed entry-only', async () => {
    // Setup: fake with DBZ preset (missing E08, duplicate E18)
    const fake = await startFakeTransmissionServer({ scenario: 'pack-missing-e08-duplicate-e18' });
    const app = await bootWith(fake, WATCHDOG_ENV);

    // The preset uses this seeded hash
    const hash = '2b841902298e6f8ca42e06537c5a0216936c7fd4';

    // Create series + release + queue row for E08 (season 1, episode 8)
    const series = await app.db.series.create({
      anilistId: 999999,
      titleRomaji: 'Dragon Ball Z',
      format: 'TV',
      rootFolder: '/library/Dragon Ball Z',
      episodesTotal: 291,
      monitored: true,
    });

    const [release] = await app.db.releases.insertMany([
      {
        seriesId: series.id,
        indexer: 'nyaa',
        title: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
        guid: 'https://nyaa.si/view/2186298',
        infoHash: hash,
        size: 37044092928,
        seeders: 11,
        category: 'Anime - English-translated',
        // Preset has season 1 episodes 1-291 (missing E08, E18 has v2)
        parsed: {
          resolution: '1080p',
          season: 1,
          episodes: Array.from({ length: 291 }, (_, i) => i + 1),
          subs: 'eng',
        },
        score: 53,
        verdict: 'accepted',
        reasons: ['resolution_1080p'],
      },
    ]);

    let item = await app.db.queue.create({
      seriesId: series.id,
      releaseId: release.id,
      season: 1,
      episodes: [8],
      magnet: `magnet:?xt=urn:btih:${hash}`,
      torrentUrl: null,
      infoHash: hash,
    });

    const updated = await app.db.queue.transition(item.id, 'published', { lastError: null });
    if (updated === null) throw new Error('queue item disappeared while seeding');
    item = updated;

    // NO candidate release added - this matches the DBZ hypothesis

    const coverage = app.app.get(QueueCoverageService);
    const publisher = app.publisher;

    // Check initial state
    const beforeFake = await fake.client.state();
    const torrentBefore = torrentOf(await fake.client.state(), hash);

    console.log('=== TEST START ===');
    console.log(`Row: ${item.id}, hash: ${hash}, episodes: ${item.episodes}`);
    console.log(
      `Torrent files: ${torrentBefore.files.length}, E08 present: ${torrentBefore.files.some((f: any) => f.name.includes('S01E08') || f.name.includes('E08'))}`,
    );

    // 1. Check coverage failure - should fail because no candidate exists
    const outcome = await coverage.checkRow(item);
    console.log('Coverage outcome:', JSON.stringify(outcome));
    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toContain('pack_missing_episode:8');

    // 2. Torrent should be removed entry-only (deleteLocalData: false) because no candidate
    const afterFake = await fake.client.state();
    expect(afterFake.removed).toEqual([{ infoHash: hash, deleteLocalData: false }]);
    expect(afterFake.torrents.map((t: any) => t.infoHash)).not.toContain(hash);

    // 3. Row should be transitioned to failed
    const failedRow = await app.db.queue.findById(item.id);
    expect(failedRow?.state).toBe('failed');
    expect(failedRow?.lastError).toContain('pack_missing_episode:8');

    // 4. No download.queued published (no candidate to grab)
    const queued = publisher.calls.filter((c: any) => c.topic === 'download.queued');
    expect(queued.length).toBe(0);

    // 5. No blocklist entry (coverage failure is row-local)
    const blocklist = await app.db.knex('blocklist').select('*');
    expect(blocklist).toEqual([]);
  }, 60000);
});

describe('REPRO: DBZ E08 Coverage Failure - With Valid Candidate', () => {
  it('coverage fails, fallback swap succeeds, new row created, original swapped', async () => {
    const fake = await startFakeTransmissionServer({ scenario: 'pack-missing-e08-duplicate-e18' });
    const app = await bootWith(fake, WATCHDOG_ENV);

    const hash = '2b841902298e6f8ca42e06537c5a0216936c7fd4';

    const series = await app.db.series.create({
      anilistId: 999999,
      titleRomaji: 'Dragon Ball Z',
      format: 'TV',
      rootFolder: '/library/Dragon Ball Z',
      episodesTotal: 291,
      monitored: true,
    });

    const [release] = await app.db.releases.insertMany([
      {
        seriesId: series.id,
        indexer: 'nyaa',
        title: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
        guid: 'https://nyaa.si/view/2186298',
        infoHash: hash,
        size: 37044092928,
        seeders: 11,
        category: 'Anime - English-translated',
        parsed: {
          resolution: '1080p',
          season: 1,
          episodes: Array.from({ length: 291 }, (_, i) => i + 1),
          subs: 'eng',
        },
        score: 53,
        verdict: 'accepted',
        reasons: ['resolution_1080p'],
      },
    ]);

    let item = await app.db.queue.create({
      seriesId: series.id,
      releaseId: release.id,
      season: 1,
      episodes: [8],
      magnet: `magnet:?xt=urn:btih:${hash}`,
      torrentUrl: null,
      infoHash: hash,
    });

    const updated = await app.db.queue.transition(item.id, 'published', { lastError: null });
    if (updated === null) throw new Error('queue item disappeared while seeding');
    item = updated;

    // Add a VALID candidate release that covers episode 8 (valid SHA1 hash)
    const candidateHash = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0';
    await fake.client.rpc('torrent-add', { filename: `magnet:?xt=urn:btih:${candidateHash}` });
    await fake.client.rpc('torrent-set', {
      ids: [candidateHash],
      'files-wanted': [0],
      'files-unwanted': [],
      'priority-normal': [0],
    });

    await app.db.releases.insertMany([
      {
        seriesId: series.id,
        indexer: 'nyaa',
        title: '[SubsPlease] Dragon Ball Z - 08 [1080p]',
        guid: 'https://nyaa.si/view/1170',
        infoHash: candidateHash,
        size: 350_000_000,
        seeders: 20,
        category: 'Anime - English-translated',
        // Same season as the row (season 1), covers episode 8
        parsed: { resolution: '1080p', season: 1, episodes: [8], subs: 'eng' },
        score: 70,
        verdict: 'accepted',
        reasons: ['resolution_1080p'],
      },
    ]);

    const coverage = app.app.get(QueueCoverageService);
    const publisher = app.publisher;

    // Check initial state
    const beforeFake = await fake.client.state();
    const torrentBefore = torrentOf(await fake.client.state(), hash);

    console.log('=== TEST START (with candidate) ===');
    console.log(`Row: ${item.id}, hash: ${hash}, episodes: ${item.episodes}`);
    console.log(
      `Torrent files: ${torrentBefore.files.length}, E08 present: ${torrentBefore.files.some((f: any) => f.name.includes('S01E08') || f.name.includes('E08'))}`,
    );

    // 1. Check coverage failure - should find candidate and swap
    const outcome = await coverage.checkRow(item);
    console.log('Coverage outcome:', JSON.stringify(outcome));
    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toContain('pack_missing_episode:8');

    // 2. Torrent removed by swap service (uses deleteLocalData: true currently)
    const afterFake = await fake.client.state();
    expect(afterFake.torrents.map((t: any) => t.infoHash)).not.toContain(hash);

    // 3. Original row should be swapped
    const oldRow = await app.db.queue.findById(item.id);
    expect(oldRow?.state).toBe('swapped');
    expect(oldRow?.lastError).toContain('torrent_swapped:pack_missing_episode:8');

    // 4. New row should exist for candidate
    const newRow = (await app.db.queue.list({ state: 'published' })).find(
      (r: any) => r.infoHash === candidateHash,
    );
    expect(newRow).toBeDefined();
    expect(newRow?.episodes).toContain(8);

    // 5. download.queued should have been published for candidate
    const queued = publisher.calls.filter((c: any) => c.topic === 'download.queued');
    expect(queued.length).toBeGreaterThanOrEqual(1);
    expect(queued[queued.length - 1]?.payload).toMatchObject({ info_hash: candidateHash });

    // 6. No blocklist entry
    const blocklist = await app.db.knex('blocklist').select('*');
    expect(blocklist).toEqual([]);
  }, 60000);
});
