import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeTransmissionServer } from './fake-transmission.js';
import type { FakeTransmissionServer } from './fake-transmission.js';
import { createQueueTestApp, QueueTestApp } from './helpers.js';
import { TRANSMISSION_PORT, TORRENT_HEALTH_PORT } from '../../src/queue/transmission.port.js';
import type { TorrentHealthPort, TorrentHealth } from '../../src/queue/torrent-health.port.js';
import { QueueCoverageService } from '../../src/queue/coverage.service.js';
import { TorrentWatchdogService } from '../../src/queue/torrent-watchdog.service.js';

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

const realTransmission = (app: QueueTestApp) => app.app.get(TRANSMISSION_PORT) as any;

const torrentOf = (state: any, hash: string) => {
  const torrent = state.torrents.find((item: any) => item.infoHash === hash);
  if (torrent === undefined) throw new Error(`torrent ${hash} not found in fake state`);
  return torrent;
};

const quietHealthyHealth = {
  verdict: 'healthy',
  found: true,
  peersConnected: 10,
  status: 4,
  statusName: 'downloading',
  percent: 0,
  rateDownload: 0,
  idleSeconds: 10,
  ageSeconds: 10,
  trackers: [],
  reason: 'probe',
};

const healthPortReturning = (verdicts: Record<string, any>) => ({
  probe: async (hashes: string[]) => ({
    checkedAt: new Date().toISOString(),
    byHash: new Map(hashes.map((hash) => [hash, verdicts[hash] || quietHealthyHealth])),
  }),
});

describe('REPRO: DBZ E08 Watchdog Coverage Failure', () => {
  it('watchdog runs coverage check, detects missing E08, marks row failed', async () => {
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

    // Health probe returns healthy (not no_peers) so watchdog doesn't swap on health
    const health = healthPortReturning({ [hash]: quietHealthyHealth });
    const watchdog = app.app.get(TorrentWatchdogService);
    (watchdog as any).health = health;

    // Run watchdog once - it should run coverage check and fail the row
    await watchdog.runOnce(new Date());

    // Row should be failed with coverage reason
    const failedRow = await app.db.queue.findById(item.id);
    expect(failedRow?.state).toBe('failed');
    expect(failedRow?.lastError).toContain('pack_missing_episode:8');

    // Torrent should be removed entry-only
    const afterFake = await fake.client.state();
    expect(afterFake.torrents.map((t: any) => t.infoHash)).not.toContain(hash);
    expect(afterFake.removed).toEqual([{ infoHash: hash, deleteLocalData: false }]);
  }, 60000);

  it('watchdog reanimates a downloading row whose pack misses E08', async () => {
    const fake = await startFakeTransmissionServer({ scenario: 'pack-missing-e08-duplicate-e18' });
    const app = await bootWith(fake, WATCHDOG_ENV);

    const hash = '2b841902298e6f8ca42e06537c5a0216936c7fd4';
    const series = await app.db.series.create({
      anilistId: 999998,
      titleRomaji: 'Dragon Ball Z Downloading',
      format: 'TV',
      rootFolder: '/library/Dragon Ball Z Downloading',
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
    const created = await app.db.queue.create({
      seriesId: series.id,
      releaseId: release.id,
      season: 1,
      episodes: Array.from({ length: 26 }, (_, i) => i + 1),
      magnet: `magnet:?xt=urn:btih:${hash}`,
      torrentUrl: null,
      infoHash: hash,
    });
    const published = await app.db.queue.transition(created.id, 'published', { lastError: null });
    if (published === null) throw new Error('queue item disappeared while seeding');
    const downloading = await app.db.queue.transition(published.id, 'downloading', {});
    if (downloading === null) throw new Error('queue item disappeared while downloading');

    const health = healthPortReturning({
      [hash]: {
        ...quietHealthyHealth,
        statusName: 'downloading',
        percent: 12,
        rateDownload: 100,
      },
    });
    const watchdog = app.app.get(TorrentWatchdogService);
    (watchdog as any).health = health;

    await watchdog.runOnce(new Date());

    // Coverage preempts health even for rows already downloading.
    const failedRow = await app.db.queue.findById(downloading.id);
    expect(failedRow?.state).toBe('failed');
    expect(failedRow?.lastError).toContain('pack_missing_episode:8');

    const afterFake = await fake.client.state();
    expect(afterFake.torrents.map((t: any) => t.infoHash)).not.toContain(hash);
    expect(afterFake.removed).toEqual([{ infoHash: hash, deleteLocalData: false }]);
  }, 60000);
});
