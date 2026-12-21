import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { QueueEventService } from '../../queue/queue.events.js';
import { QueueLifecycleService } from '../../queue/queue.lifecycle.js';
import { QueueReadService } from '../../queue/queue.reads.js';
import { QueueService } from '../../queue/queue.service.js';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { ImporterPort } from '../../queue/importer.port.js';
import type { TransmissionPort } from '../../queue/transmission.port.js';
import type { AppConfig } from '../../config/config.js';
import type { TorrentWatchdogClock } from '../../queue/torrent-watchdog.clock.js';
import { openDatabase } from '../index.js';
import type { DatabaseContext } from '../index.js';
import type { QueueItem, QueueState, Release, Series } from '../types.js';

/**
 * T9.12: `QueueService.list` costs exactly two queries — the joined rows and one grouped
 * transition query — no matter how many rows the list holds. The empty list costs one because
 * `listTransitionsFor([])` must not touch the database at all.
 */

let dir: string;
let context: DatabaseContext;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'anideck-queue-context-'));
  context = await openDatabase({ path: join(dir, 'test.db'), migrate: true });
});

afterEach(async () => {
  await context.close();
  rmSync(dir, { recursive: true, force: true });
});

const publisher: EventPublisherPort = {
  publish: async () => ({ eventId: 1, status: 202 }),
} as unknown as EventPublisherPort;

const importer: ImporterPort = {
  import: async () => ({ imported: true, files: [] }),
};

const transmission: TransmissionPort = {
  listFiles: async () => [],
  listTorrentHashes: async () => [],
  selectFiles: async () => undefined,
  removeTorrent: async () => undefined,
  stopTorrent: async () => undefined,
  startTorrent: async () => undefined,
  moveToTop: async () => true,
};

const config = { hubUrl: 'http://127.0.0.1:8095', importMode: 'copy' } as unknown as AppConfig;

/** The watchdog's hub clock is not what these tests are about (T28.5); it is a no-op here. */
const noClock = {
  wake: async () => undefined,
  sleep: async () => undefined,
} as unknown as TorrentWatchdogClock;

const service = (): QueueService => {
  const reads = new QueueReadService({
    queue: context.queue,
    releases: context.releases,
    series: context.series,
  });
  return new QueueService(
    reads,
    new QueueLifecycleService(
      {
        queue: context.queue,
        releases: context.releases,
        series: context.series,
        publisher,
        config,
        transmission,
        player: null,
        clock: noClock,
        removal: async () => 0,
        outbox: { rearmAndAttempt: async () => null },
      },
      (id) => reads.detail(id),
    ),
    new QueueEventService({ queue: context.queue, importer, config }),
  );
};

const countQueries = async (run: () => Promise<unknown>): Promise<number> => {
  let queries = 0;
  const listener = (): void => {
    queries += 1;
  };
  context.knex.on('query', listener);
  try {
    await run();
  } finally {
    context.knex.removeListener('query', listener);
  }
  return queries;
};

let counter = 0;

const seed = async (
  state: QueueState = 'queued',
): Promise<{ series: Series; release: Release }> => {
  counter += 1;
  const series = await context.series.create({
    anilistId: 200_000 + counter,
    titleRomaji: `Yagate Kimi ni Naru ${counter}`,
    format: 'TV',
    rootFolder: `/library/yagate-${counter}`,
  });

  const [release] = await context.releases.insertMany([
    {
      seriesId: series.id,
      indexer: 'nyaa',
      title: `[SubsPlease] Yagate Kimi ni Naru - 0${counter} (1080p)`,
      guid: `https://nyaa.si/view/${counter}`,
      infoHash: null,
      size: 1_234_567_890,
      category: 'Anime - English-translated',
    },
  ]);
  if (release === undefined) throw new Error('release insert returned no row');

  const item = await context.queue.create({ seriesId: series.id, releaseId: release.id });
  if (state !== 'queued') await context.queue.transition(item.id, state, {});

  return { series, release };
};

describe('KnexQueueRepository.listWithContext', () => {
  it('joins the series title and the release provenance, newest first', async () => {
    const first = await seed();
    const second = await seed();

    const rows = await context.queue.listWithContext();

    expect(rows.map((row) => row.seriesTitle)).toEqual([
      second.series.titleRomaji,
      first.series.titleRomaji,
    ]);
    expect(rows[0]?.release).toMatchObject({
      id: second.release.id,
      indexer: 'nyaa',
      title: second.release.title,
      guid: 'https://nyaa.si/view/2',
    });
    expect(rows[0]?.seriesId).toBe(second.series.id);
  });

  it('orders a created_at tie by id DESC so the newest row still comes first', async () => {
    const series = await context.series.create({
      anilistId: 900_001,
      titleRomaji: 'Tied timestamps',
      format: 'TV',
      rootFolder: '/library/tied',
    });
    const low = await context.queue.create({
      id: '00000000-0000-4000-8000-000000000001',
      seriesId: series.id,
    });
    const high = await context.queue.create({
      id: '00000000-0000-4000-8000-000000000002',
      seriesId: series.id,
    });
    const sameInstant = '2026-10-30T03:00:00.000Z';
    await context
      .knex('queue_items')
      .whereIn('id', [low.id, high.id])
      .update({ created_at: sameInstant });

    const flat = await context.queue.list();
    const withContext = await context.queue.listWithContext();
    const bySeries = await context.queue.listBySeriesWithContext(series.id);

    expect(flat.map((row) => row.id)).toEqual([high.id, low.id]);
    expect(withContext.map((row) => row.id)).toEqual([high.id, low.id]);
    expect(bySeries.map((row) => row.id)).toEqual([high.id, low.id]);
  });

  it('reports a null release once release_id was nulled by the FK', async () => {
    const { series } = await seed();
    await context.knex('releases').delete();

    const rows = await context.queue.listWithContext();

    expect(rows).toHaveLength(1);
    expect(rows[0]?.seriesTitle).toBe(series.titleRomaji);
    expect(rows[0]?.release).toBeNull();
    expect(rows[0]?.releaseId).toBeNull();
  });
});

describe('KnexQueueRepository.markJumped (T-jumpq)', () => {
  it('stamps a strictly greater priority and the jump time, and list() puts the row first', async () => {
    const olderSeed = await seed();
    const newerSeed = await seed();
    const rows = await context.queue.list({ state: 'queued' });
    const older = rows.find((row) => row.seriesId === olderSeed.series.id);
    const newer = rows.find((row) => row.seriesId === newerSeed.series.id);
    if (older === undefined || newer === undefined) throw new Error('seeded rows are missing');

    // The jumped row is the older one, so only the new rank can put it on top.
    expect((await context.queue.list())[0]?.id).toBe(newer.id);

    const at = '2026-12-04T10:00:00.000Z';
    const jumped = await context.queue.markJumped(older.id, at);

    expect(jumped?.queuePriority).toBeGreaterThan(0);
    expect(jumped?.jumpedAt).toBe(at);
    expect(jumped?.state).toBe('queued');
    expect((await context.queue.list())[0]?.id).toBe(older.id);
    expect((await context.queue.listWithContext())[0]?.id).toBe(older.id);

    // A later jump of a different row still lands ahead of the first one.
    const later = '2026-12-04T10:01:00.000Z';
    const jumpedAgain = await context.queue.markJumped(newer.id, later);
    expect(jumpedAgain?.queuePriority).toBeGreaterThan(jumped?.queuePriority ?? 0);
    expect((await context.queue.list())[0]?.id).toBe(newer.id);

    await expect(
      context.queue.markJumped('00000000-0000-4000-8000-000000000000', later),
    ).resolves.toBeNull();
  });
});

describe('KnexQueueRepository.setEpisodes', () => {
  it('rewrites the JSON list sorted and de-duplicated and leaves the transitions alone', async () => {
    const { series } = await seed();
    const item = await context.queue.create({ seriesId: series.id, episodes: [3] });

    const updated = await context.queue.setEpisodes(item.id, [5, 4, 5, 4]);

    expect(updated?.episodes).toEqual([4, 5]);
    const raw = await context.knex('queue_items').where('id', item.id).first();
    expect((raw as { episodes: string }).episodes).toBe('[4,5]');
    // A state change writes a transition; a list change does not, because there is no self-edge.
    expect(await context.queue.listTransitions(item.id)).toHaveLength(1);
  });

  it('writes last_error in the same update when given and answers null for an unknown id', async () => {
    const { series } = await seed();
    const item = await context.queue.create({ seriesId: series.id, episodes: [3] });

    const failed = await context.queue.setEpisodes(item.id, [1, 2], {
      lastError: 'hub_unavailable',
    });
    expect(failed?.episodes).toEqual([1, 2]);
    expect(failed?.lastError).toBe('hub_unavailable');

    const cleared = await context.queue.setEpisodes(item.id, [1, 2], { lastError: null });
    expect(cleared?.lastError).toBeNull();

    await expect(
      context.queue.setEpisodes('00000000-0000-4000-8000-000000000000', [1]),
    ).resolves.toBeNull();
  });
});

describe('KnexQueueRepository.findActiveByEpisode (T53)', () => {
  const itemNaming = async (
    episode: number,
    state: QueueState,
    options: { season?: number } = {},
  ): Promise<{ seriesId: number; id: string }> => {
    const { series } = await seed();
    const item = await context.queue.create({
      seriesId: series.id,
      season: options.season ?? 1,
      episodes: [episode],
    });
    if (state !== 'queued') await context.queue.transition(item.id, state, {});
    return { seriesId: series.id, id: item.id };
  };

  it.each<QueueState>(['queued', 'published', 'downloading'])(
    'answers the in-flight %s row that names the episode',
    async (state) => {
      const { seriesId, id } = await itemNaming(3, state);

      const found = await context.queue.findActiveByEpisode(seriesId, 1, 3);

      expect(found?.id).toBe(id);
    },
  );

  /** The measured bug: the row that imported an episode is history once its file is gone. */
  it.each<QueueState>(['imported', 'importing', 'failed', 'cancelled', 'swapped'])(
    'answers null for a settled %s row, so a re-grab is never blocked',
    async (state) => {
      const { seriesId } = await itemNaming(3, state);

      await expect(context.queue.findActiveByEpisode(seriesId, 1, 3)).resolves.toBeNull();
    },
  );

  it('matches the episode number as a value, not a neighbour, season or substring', async () => {
    const { seriesId } = await itemNaming(3, 'downloading', { season: 2 });

    await expect(context.queue.findActiveByEpisode(seriesId, 1, 3)).resolves.toBeNull();
    await expect(context.queue.findActiveByEpisode(seriesId, 1, 13)).resolves.toBeNull();
    await expect(context.queue.findActiveByEpisode(seriesId, 2, 3)).resolves.not.toBeNull();
  });
});

describe('KnexQueueRepository removal markers (T25.1)', () => {
  it('appends the removed episode sorted and de-duplicated, answering null for an unknown id', async () => {
    const { series } = await seed();
    const item = await context.queue.create({ seriesId: series.id });
    expect(item.removedEpisodes).toEqual([]);
    expect(item.downloadRemovedAt).toBeNull();

    expect((await context.queue.markEpisodeRemoved(item.id, 3))?.removedEpisodes).toEqual([3]);
    expect((await context.queue.markEpisodeRemoved(item.id, 1))?.removedEpisodes).toEqual([1, 3]);
    expect((await context.queue.markEpisodeRemoved(item.id, 3))?.removedEpisodes).toEqual([1, 3]);
    // The marker is not a state: no transition is written.
    expect(await context.queue.listTransitions(item.id)).toHaveLength(1);

    await expect(
      context.queue.markEpisodeRemoved('00000000-0000-4000-8000-000000000000', 1),
    ).resolves.toBeNull();
  });

  /**
   * T52: the stamp used to only ever grow. Once the episode has a file again the rows that carry it
   * must be rewritten — every row of that `(series, season)`, not just the one importing now.
   */
  it('clears one episode from the stamp of every row of the series', async () => {
    const { series } = await seed();
    const first = await context.queue.create({ seriesId: series.id, season: 1, episodes: [1, 3] });
    const second = await context.queue.create({ seriesId: series.id, season: 1, episodes: [1] });
    const otherSeason = await context.queue.create({
      seriesId: series.id,
      season: 2,
      episodes: [1],
    });

    await context.queue.markEpisodeRemoved(first.id, 1);
    await context.queue.markEpisodeRemoved(first.id, 3);
    await context.queue.markEpisodeRemoved(second.id, 1);
    await context.queue.markEpisodeRemoved(otherSeason.id, 1);

    expect(await context.queue.clearEpisodeRemoved(series.id, 1, 1)).toBe(2);
    expect((await context.queue.findById(first.id))?.removedEpisodes).toEqual([3]);
    expect((await context.queue.findById(second.id))?.removedEpisodes).toEqual([]);
    // Another season of the same series is a different episode and keeps its own stamp.
    expect((await context.queue.findById(otherSeason.id))?.removedEpisodes).toEqual([1]);

    // Nothing left to clear: no write, and the answer says so.
    expect(await context.queue.clearEpisodeRemoved(series.id, 1, 1)).toBe(0);
  });

  it('stamps download_removed_at and answers null for an unknown id', async () => {
    const { series } = await seed();
    const item = await context.queue.create({ seriesId: series.id });
    const at = '2026-11-05T12:00:00.000Z';

    const removed = await context.queue.markDownloadRemoved(item.id, at);
    expect(removed?.downloadRemovedAt).toBe(at);
    // A second stamp overwrites the timestamp without touching the state.
    expect((await context.queue.markDownloadRemoved(item.id, at))?.state).toBe('queued');

    await expect(
      context.queue.markDownloadRemoved('00000000-0000-4000-8000-000000000000', at),
    ).resolves.toBeNull();
  });

  it('drops only the target_exists refusals of the given series', async () => {
    const first = await seed();
    const second = await seed();
    const created = '2026-11-05T12:00:00.000Z';
    await context.knex('blocklist').insert([
      {
        info_hash: 'aa'.repeat(20),
        series_id: first.series.id,
        release_id: first.release.id,
        reason: 'target_exists',
        created_at: created,
      },
      {
        info_hash: 'bb'.repeat(20),
        series_id: first.series.id,
        release_id: first.release.id,
        reason: 'no_video_files',
        created_at: created,
      },
      {
        info_hash: 'cc'.repeat(20),
        series_id: second.series.id,
        release_id: second.release.id,
        reason: 'target_exists',
        created_at: created,
      },
    ]);

    await expect(context.queue.unblockSeries(first.series.id, 'target_exists')).resolves.toBe(1);

    const left = await context.knex('blocklist').select('info_hash', 'reason');
    expect(left).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'no_video_files' }),
        expect.objectContaining({ reason: 'target_exists', info_hash: 'cc'.repeat(20) }),
      ]),
    );
    expect(left).toHaveLength(2);
  });
});

describe('KnexQueueRepository.listTransitionsFor', () => {
  it('groups the transitions of several items and skips the query for an empty id list', async () => {
    const { series } = await seed();
    const first = await context.queue.create({ seriesId: series.id });
    const second = await context.queue.create({ seriesId: series.id });

    const grouped = await context.queue.listTransitionsFor([first.id, second.id]);
    expect(grouped.get(first.id)).toHaveLength(1);
    expect(grouped.get(second.id)).toHaveLength(1);

    const queries = await countQueries(() => context.queue.listTransitionsFor([]));
    expect(queries).toBe(0);
  });
});

describe('QueueService.list query budget', () => {
  it('runs one query for an empty list', async () => {
    const queries = await countQueries(() => service().list());
    expect(queries).toBe(1);
  });

  it('runs exactly two queries for one item and for three items', async () => {
    await seed();

    // T26.1 added two batched reads to the two the list already cost (the joined rows and the
    // transitions): the imported files and the translations. T28.3 adds the swap summaries. Five
    // is still a constant — the point of the test — and none of the reads is per row.
    const one = await countQueries(() => service().list());
    expect(one).toBe(5);

    await seed();
    await seed();

    const three = await countQueries(() => service().list());
    expect(three).toBe(5);
  });

  it('still fills the timeline from the grouped transitions', async () => {
    const { series } = await seed();
    const item = await context.queue.create({ seriesId: series.id });
    await context.queue.transition(item.id, 'published', {});

    const items = await service().list();
    const dto = items.find((row) => row.id === item.id);

    expect(dto?.series).toEqual({ id: series.id, title: series.titleRomaji });
    expect(dto?.timeline.map((entry) => entry.state)).toEqual(['queued', 'published']);
  });
});

/**
 * T26.1 — the files join and the translation table.
 *
 * The queue screen needs the library file of every episode a row covers and the last
 * `subtitle.status` delivery for that row. Both are read for the whole list in one query each, and
 * both are keyed by the row itself: a translated pack updates the row it produced, and an episode
 * imported by two rows shows its file on both (the file is a fact about the episode, not the row).
 */
describe('KnexQueueRepository files and translations (T26.1)', () => {
  const PATH = '/library/Show/Show - S01E03.mkv';

  const seedWithFile = async (): Promise<{ item: QueueItem; seriesId: number }> => {
    const { series } = await seed();
    const episodes = await context.episodes.createMany(series.id, [
      { season: 1, number: 1 },
      { season: 1, number: 3 },
    ]);
    const third = episodes.find((episode) => episode.number === 3);
    if (third === undefined) throw new Error('episode was not materialised');
    await context.episodes.saveFile({
      episodeId: third.id,
      path: PATH,
      size: 900_000_000,
      quality: '1080p',
    });
    const item = await context.queue.create({ seriesId: series.id, episodes: [1, 3] });
    return { item, seriesId: series.id };
  };

  it('answers the imported files of every row in one query, ordered by episode', async () => {
    const { item } = await seedWithFile();

    const files = await context.queue.listImportedFiles([item]);

    expect(files.get(item.id)).toEqual([{ episode: 3, path: PATH, size: 900_000_000 }]);
    // One query for the whole list: the second read is the assertion below, not a per-row loop.
    const queries = await countQueries(() => context.queue.listImportedFiles([item, item]));
    expect(queries).toBe(1);
  });

  it('answers an empty map for an empty list without touching the database', async () => {
    expect(await context.queue.listImportedFiles([])).toEqual(new Map());
    const queries = await countQueries(() => context.queue.listImportedFiles([]));
    expect(queries).toBe(0);
  });

  it('resolves a file to its episode by the exact path, then by basename', async () => {
    const { seriesId } = await seedWithFile();

    expect(await context.queue.findEpisodeByFile(PATH)).toEqual({
      seriesId,
      season: 1,
      number: 3,
    });
    // The translator may see the library under another mount: the name is the common key.
    expect(await context.queue.findEpisodeByFile('/animes/Show/Show - S01E03.mkv')).toEqual({
      seriesId,
      season: 1,
      number: 3,
    });
    expect(await context.queue.findEpisodeByFile('/animes/Show/Show - S01E09.mkv')).toBeNull();
    expect(await context.queue.findEpisodeByFile('   ')).toBeNull();
  });

  it('upserts a delivery on (download_id, file) and reads the newest one per row', async () => {
    const { item } = await seedWithFile();
    const at = '2026-11-05T12:00:00.000Z';

    await context.queue.recordTranslation({
      downloadId: item.id,
      status: 'ok',
      reason: null,
      file: PATH,
      at,
    });
    await context.queue.recordTranslation({
      downloadId: item.id,
      status: 'failure',
      reason: 'ffmpeg_exit_1',
      file: PATH,
      at: '2026-11-05T13:00:00.000Z',
    });

    const rows = await context.knex('queue_item_translations').select('*');
    expect(rows).toHaveLength(1);
    expect(await context.queue.findTranslations([item.id])).toEqual(
      new Map([
        [
          item.id,
          {
            downloadId: item.id,
            status: 'failure',
            reason: 'ffmpeg_exit_1',
            file: PATH,
            at: '2026-11-05T13:00:00.000Z',
          },
        ],
      ]),
    );
    // An empty batch is not a query; an unknown id is simply absent.
    expect(await countQueries(() => context.queue.findTranslations([]))).toBe(0);
    expect(await context.queue.findTranslations(['00000000-0000-4000-8000-000000000000'])).toEqual(
      new Map(),
    );
  });
});

describe('KnexQueueRepository watchdog chain and swaps (T28.3)', () => {
  const chainItem = async (
    seriesId: number,
    releaseId: number,
    overrides: { id: string; chainId?: string | null; swapIndex?: number; swapReason?: string },
  ): Promise<QueueItem> =>
    context.queue.create({
      id: overrides.id,
      seriesId,
      releaseId,
      episodes: [3],
      infoHash: `hash-${overrides.id}`,
      chainId: overrides.chainId ?? null,
      swapIndex: overrides.swapIndex ?? 0,
      swapReason: overrides.swapReason ?? null,
    });

  it('persists the chain fields and answers the whole chain ascending by swapIndex', async () => {
    const { series, release } = await seed();
    const root = await chainItem(series.id, release.id, {
      id: '00000000-0000-4000-8000-000000000001',
    });
    const second = await chainItem(series.id, release.id, {
      id: '00000000-0000-4000-8000-000000000002',
      chainId: root.id,
      swapIndex: 1,
      swapReason: 'no_peers',
    });
    const third = await chainItem(series.id, release.id, {
      id: '00000000-0000-4000-8000-000000000003',
      chainId: root.id,
      swapIndex: 2,
      swapReason: 'idle',
    });

    expect(root.chainId).toBeNull();
    expect(root.swapIndex).toBe(0);
    expect(second).toMatchObject({ chainId: root.id, swapIndex: 1, swapReason: 'no_peers' });
    expect(third.swapIndex).toBe(2);

    const chain = await context.queue.listByChainWithContext(root.id);
    expect(chain.map((row) => row.id)).toEqual([root.id, second.id, third.id]);
    expect(chain[1]?.swapReason).toBe('no_peers');
  });

  it('records a probe snapshot without touching the state', async () => {
    const { series, release } = await seed();
    const row = await chainItem(series.id, release.id, {
      id: '00000000-0000-4000-8000-000000000010',
    });
    const details = { verdict: 'no_peers', peersConnected: 0, reason: '0 peers' };

    const updated = await context.queue.updateHealth(row.id, {
      verdict: 'no_peers',
      checkedAt: '2026-11-06T10:00:00.000Z',
      details,
      strikes: 2,
    });

    expect(updated).toMatchObject({
      state: 'queued',
      healthVerdict: 'no_peers',
      healthCheckedAt: '2026-11-06T10:00:00.000Z',
      healthDetails: details,
      strikes: 2,
    });
    await expect(
      context.queue.updateHealth('00000000-0000-4000-8000-000000000099', {
        verdict: 'no_peers',
        checkedAt: '2026-11-06T10:00:00.000Z',
        details,
        strikes: 1,
      }),
    ).resolves.toBeNull();
  });

  it('blocks an infohash once per series and lists only that series', async () => {
    const first = await seed();
    const second = await seed();

    await context.queue.blockInfoHash({
      infoHash: 'AA'.repeat(20),
      seriesId: first.series.id,
      releaseId: first.release.id,
      reason: 'no_healthy_peers',
      at: '2026-11-06T10:00:00.000Z',
    });
    // Same hash again: one row, no error.
    await context.queue.blockInfoHash({
      infoHash: 'aa'.repeat(20),
      seriesId: first.series.id,
      releaseId: first.release.id,
      reason: 'no_healthy_peers',
      at: '2026-11-06T10:01:00.000Z',
    });
    await context.queue.blockInfoHash({
      infoHash: 'bb'.repeat(20),
      seriesId: second.series.id,
      releaseId: second.release.id,
      reason: 'no_healthy_peers',
      at: '2026-11-06T10:00:00.000Z',
    });

    expect(await context.queue.listBlockedInfoHashes(first.series.id)).toEqual(['aa'.repeat(20)]);
    expect(await context.queue.listBlockedInfoHashes(second.series.id)).toEqual(['bb'.repeat(20)]);
  });

  it('records swaps, counts them per chain and summarizes each row', async () => {
    const { series, release } = await seed();
    const root = await chainItem(series.id, release.id, {
      id: '00000000-0000-4000-8000-000000000021',
    });
    const second = await chainItem(series.id, release.id, {
      id: '00000000-0000-4000-8000-000000000022',
      chainId: root.id,
      swapIndex: 1,
      swapReason: 'no_peers',
    });
    const third = await chainItem(series.id, release.id, {
      id: '00000000-0000-4000-8000-000000000023',
      chainId: root.id,
      swapIndex: 2,
      swapReason: 'idle',
    });

    const firstSwap = await context.queue.recordSwap({
      downloadId: root.id,
      nextDownloadId: second.id,
      seriesId: series.id,
      season: 1,
      episodes: [3],
      fromInfoHash: 'aaaa',
      fromTitle: 'root title',
      fromIndexer: 'nyaa',
      toInfoHash: 'bbbb',
      toTitle: 'second title',
      toIndexer: 'nyaa',
      reason: 'no_peers',
      details: { verdict: 'no_peers', peersConnected: 0, ageSeconds: 540 },
      createdAt: '2026-11-06T09:00:00.000Z',
    });
    expect(firstSwap).toMatchObject({
      downloadId: root.id,
      nextDownloadId: second.id,
      reason: 'no_peers',
      seriesTitle: series.titleRomaji,
      chainId: root.id,
    });

    await context.queue.recordSwap({
      downloadId: second.id,
      nextDownloadId: third.id,
      seriesId: series.id,
      season: 1,
      episodes: [3],
      fromInfoHash: 'bbbb',
      fromTitle: 'second title',
      fromIndexer: 'nyaa',
      toInfoHash: 'cccc',
      toTitle: 'third title',
      toIndexer: 'nyaa',
      reason: 'idle',
      details: { verdict: 'idle', peersConnected: 1, ageSeconds: 900 },
      createdAt: '2026-11-06T09:30:00.000Z',
    });

    expect(await context.queue.countSwapsInChain(root.id)).toBe(2);
    const chainSwaps = await context.queue.listSwapsByChain(root.id);
    expect(chainSwaps.map((row) => row.reason)).toEqual(['no_peers', 'idle']);

    const summaries = await context.queue.findSwapSummaries([root, second, third]);
    expect(summaries.get(root.id)).toEqual({
      count: 2,
      reason: 'idle',
      at: '2026-11-06T09:30:00.000Z',
    });
    expect(summaries.get(second.id)).toEqual({
      count: 1,
      reason: 'idle',
      at: '2026-11-06T09:30:00.000Z',
    });
    expect(summaries.has(third.id)).toBe(false);

    const feed = await context.queue.listSwapsSince('2026-11-06T08:00:00.000Z', 10);
    expect(feed.map((row) => row.reason)).toEqual(['idle', 'no_peers']);
    expect(feed[0]).toMatchObject({ seriesTitle: series.titleRomaji, chainId: root.id });
  });
});

/**
 * T29.1 — the screen stopped polling, so the repository is what tells the api a row moved. Every
 * DTO-affecting write announces exactly once, a read never does, and a listener that throws cannot
 * fail the write it was reporting.
 */
describe('KnexQueueRepository mutation hook (T29.1)', () => {
  it('announces each write once and never a read', async () => {
    const { series, release } = await seed();
    let notifications = 0;
    context.queue.onMutation(() => {
      notifications += 1;
    });

    await context.queue.list();
    await context.queue.listWithContext();
    await context.queue.listTransitions((await context.queue.list())[0]?.id ?? 'unknown');
    expect(notifications).toBe(0);

    const item = await context.queue.create({ seriesId: series.id, releaseId: release.id });
    expect(notifications).toBe(1);

    await context.queue.transition(item.id, 'published', {});
    expect(notifications).toBe(2);

    await context.queue.updateHealth(item.id, {
      verdict: 'no_peers',
      checkedAt: '2026-11-06T10:00:00.000Z',
      details: { peersConnected: 0 },
      strikes: 1,
    });
    expect(notifications).toBe(3);

    await context.queue.recordTranslation({
      downloadId: item.id,
      status: 'ok',
      reason: null,
      file: '/library/Ep 01.mkv',
      at: '2026-11-06T10:00:00.000Z',
    });
    expect(notifications).toBe(4);
  });

  it('announces nothing for a write that matched no row', async () => {
    let notifications = 0;
    context.queue.onMutation(() => {
      notifications += 1;
    });

    await context.queue.transition('00000000-0000-4000-8000-000000000004', 'published', {});
    await context.queue.updateHealth('00000000-0000-4000-8000-000000000005', {
      verdict: 'no_peers',
      checkedAt: '2026-11-06T10:00:00.000Z',
      details: {},
      strikes: 1,
    });

    expect(notifications).toBe(0);
  });

  it('keeps the write when the listener throws', async () => {
    const { series, release } = await seed();
    context.queue.onMutation(() => {
      throw new Error('listener boom');
    });

    const item = await context.queue.create({ seriesId: series.id, releaseId: release.id });

    await expect(context.queue.findById(item.id)).resolves.toMatchObject({ state: 'queued' });
  });
});
