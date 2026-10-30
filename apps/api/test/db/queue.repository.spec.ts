import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InvalidQueueStateError } from '../../src/db/index.js';
import { createTempDatabase } from './helpers.js';
import type { TempDatabase } from './helpers.js';
import type { QueueState, Series } from '../../src/db/index.js';

const bogusState = 'downloaded' as unknown as QueueState;

describe('KnexQueueRepository', () => {
  let temp: TempDatabase;
  let series: Series;

  beforeEach(async () => {
    temp = await createTempDatabase();
    series = await temp.context.series.create({
      anilistId: 104103,
      titleRomaji: 'Yagate Kimi ni Naru',
      format: 'TV',
      rootFolder: './data/animes/Yagate Kimi ni Naru',
    });
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  it('creates a queued item and records the creation transition', async () => {
    const created = await temp.context.queue.create({
      seriesId: series.id,
      season: 1,
      episodes: [1, 2],
      magnet: 'magnet:?xt=urn:btih:abc',
      infoHash: 'abc',
    });

    expect(created.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(created.state).toBe('queued');
    expect(created.episodes).toEqual([1, 2]);
    expect(created.attempts).toBe(0);
    expect(created.lastError).toBeNull();
    expect(created.releaseId).toBeNull();
    expect(created.torrentUrl).toBeNull();

    const transitions = await temp.context.queue.listTransitions(created.id);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]).toMatchObject({ from: null, to: 'queued', eventId: null });
  });

  it('honours an explicit id, attempt count and initial state', async () => {
    const created = await temp.context.queue.create({
      id: '11111111-1111-4111-8111-111111111111',
      seriesId: series.id,
      state: 'failed',
      attempts: 3,
      torrentUrl: 'https://example.test/a.torrent',
    });

    expect(created.id).toBe('11111111-1111-4111-8111-111111111111');
    expect(created.state).toBe('failed');
    expect(created.attempts).toBe(3);
    expect(created.torrentUrl).toBe('https://example.test/a.torrent');
    expect(created.episodes).toEqual([]);
    expect(created.season).toBe(1);
  });

  it('rejects an invalid state and persists nothing', async () => {
    await expect(
      temp.context.queue.create({ seriesId: series.id, state: bogusState }),
    ).rejects.toBeInstanceOf(InvalidQueueStateError);

    expect(await temp.context.queue.count()).toBe(0);
    const transitions: unknown = await temp.context.knex('queue_item_transitions').count({
      total: '*',
    });
    expect(transitions).toEqual([{ total: 0 }]);
  });

  it('records every transition with the hub event id that caused it', async () => {
    const created = await temp.context.queue.create({ seriesId: series.id, episodes: [3] });

    const published = await temp.context.queue.transition(created.id, 'published', {
      eventId: 41,
    });
    expect(published?.state).toBe('published');
    expect((published?.updatedAt ?? '') >= created.updatedAt).toBe(true);

    await temp.context.queue.transition(created.id, 'downloading', { eventId: 42 });
    await temp.context.queue.transition(created.id, 'importing', { eventId: 43 });
    const imported = await temp.context.queue.transition(created.id, 'imported', { eventId: 44 });

    expect(imported?.state).toBe('imported');
    const transitions = await temp.context.queue.listTransitions(created.id);
    expect(transitions.map((entry) => `${entry.from}->${entry.to}:${entry.eventId}`)).toEqual([
      'null->queued:null',
      'queued->published:41',
      'published->downloading:42',
      'downloading->importing:43',
      'importing->imported:44',
    ]);
  });

  it('stores the last error and bumps attempts on a retry', async () => {
    const created = await temp.context.queue.create({ seriesId: series.id });

    const failed = await temp.context.queue.transition(created.id, 'failed', {
      eventId: 50,
      lastError: 'target_exists',
    });
    expect(failed?.lastError).toBe('target_exists');
    expect(failed?.attempts).toBe(0);

    const retried = await temp.context.queue.transition(created.id, 'queued', {
      eventId: 51,
      lastError: null,
      bumpAttempts: true,
    });
    expect(retried?.state).toBe('queued');
    expect(retried?.attempts).toBe(1);
    expect(retried?.lastError).toBeNull();

    const kept = await temp.context.queue.transition(created.id, 'published', { eventId: 52 });
    expect(kept?.attempts).toBe(1);
    expect(kept?.lastError).toBeNull();
  });

  it('rejects an invalid target state without touching the row', async () => {
    const created = await temp.context.queue.create({ seriesId: series.id });

    await expect(
      temp.context.queue.transition(created.id, bogusState, { eventId: 1 }),
    ).rejects.toBeInstanceOf(InvalidQueueStateError);

    expect((await temp.context.queue.findById(created.id))?.state).toBe('queued');
    expect(await temp.context.queue.listTransitions(created.id)).toHaveLength(1);
  });

  it('returns null when transitioning an unknown id', async () => {
    expect(await temp.context.queue.transition('missing', 'published')).toBeNull();
  });

  it('finds the active item for a release and ignores terminal ones', async () => {
    const [release] = await temp.context.releases.insertMany([
      { seriesId: series.id, indexer: 'nyaa', title: 'x', guid: 'g1', size: 1 },
      { seriesId: series.id, indexer: 'nyaa', title: 'y', guid: 'g2', size: 1 },
    ]);
    const releaseId = release?.id ?? 0;

    const active = await temp.context.queue.create({ seriesId: series.id, releaseId });
    expect((await temp.context.queue.findActiveByRelease(releaseId))?.id).toBe(active.id);

    await temp.context.queue.transition(active.id, 'imported');
    expect(await temp.context.queue.findActiveByRelease(releaseId)).toBeNull();
  });

  it('lists items by state and returns detail with transitions', async () => {
    const first = await temp.context.queue.create({ seriesId: series.id });
    const second = await temp.context.queue.create({ seriesId: series.id });
    await temp.context.queue.transition(second.id, 'downloading', { eventId: 9 });

    expect(await temp.context.queue.list()).toHaveLength(2);
    expect((await temp.context.queue.list({ state: 'queued' })).map((item) => item.id)).toEqual([
      first.id,
    ]);
    expect(
      (await temp.context.queue.list({ state: 'downloading' })).map((item) => item.id),
    ).toEqual([second.id]);

    const detail = await temp.context.queue.findByIdWithTransitions(second.id);
    expect(detail?.transitions.map((entry) => entry.to)).toEqual(['queued', 'downloading']);
    expect(await temp.context.queue.findByIdWithTransitions('missing')).toBeNull();
    expect(await temp.context.queue.findById('missing')).toBeNull();
  });
});
