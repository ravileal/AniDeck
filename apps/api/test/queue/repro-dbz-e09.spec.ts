import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeTransmissionServer } from './fake-transmission.js';
import type { FakeTransmissionServer } from './fake-transmission.js';
import { createQueueTestApp, QueueTestApp } from './helpers.js';
import { TRANSMISSION_PORT } from '../../src/queue/transmission.port.js';
import { QueueCoverageService } from '../../src/queue/coverage.service.js';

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

describe('REPRO: DBZ E09 Coverage - Episode 9 Present', () => {
  it('coverage passes for episode 9 (present in torrent)', async () => {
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
      episodes: [9],
      magnet: `magnet:?xt=urn:btih:${hash}`,
      torrentUrl: null,
      infoHash: hash,
    });

    const updated = await app.db.queue.transition(item.id, 'published', { lastError: null });
    if (updated === null) throw new Error('queue item disappeared while seeding');
    item = updated;

    const coverage = app.app.get(QueueCoverageService);

    const beforeFake = await fake.client.state();
    const torrentBefore = torrentOf(await fake.client.state(), hash);

    console.log('=== TEST E09 START ===');
    console.log(`Row: ${item.id}, hash: ${hash}, episodes: ${item.episodes}`);
    console.log(
      `Torrent files: ${torrentBefore.files.length}, E09 present: ${torrentBefore.files.some((f: any) => f.name.includes('S01E09') || f.name.includes('E09'))}`,
    );

    // Episode 9 is present in the torrent, coverage should be OK
    const outcome = await coverage.checkRow(item);
    console.log('Coverage outcome:', JSON.stringify(outcome));
    expect(outcome.status).toBe('ok');
    expect(outcome.reason).toBeUndefined();
  }, 60000);
});
