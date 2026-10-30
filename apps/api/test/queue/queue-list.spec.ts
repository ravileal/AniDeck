import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { QueueState } from '../../src/db/types.js';
import type { QueueTestApp } from './helpers.js';
import { createQueueTestApp, seedQueueItem } from './helpers.js';

/**
 * `GET /api/v1/queue` and `GET /api/v1/queue/:id` (task T4.3): the state filter, the
 * `X-Total-Count` header, the transition history and the 404/400 paths.
 */

interface TransitionBody {
  from: QueueState | null;
  to: QueueState;
  eventId: number | null;
  at: string;
}

interface QueueBody {
  id: string;
  seriesId: number;
  releaseId: number | null;
  season: number;
  episodes: number[];
  state: QueueState;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  transitions?: TransitionBody[];
}

const openApps: QueueTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (options: Parameters<typeof createQueueTestApp>[0] = {}) => {
  const app = await createQueueTestApp(options);
  openApps.push(app);
  return app;
};

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('GET /api/v1/queue', () => {
  it('lists every item with X-Total-Count and the QueueItemDTO shape', async () => {
    const { app, db } = await boot();
    const queued = await seedQueueItem(db, { state: 'queued' });
    const published = await seedQueueItem(db, { state: 'published' });
    const failed = await seedQueueItem(db, { state: 'failed' });

    const response = await request(app.getHttpServer()).get('/api/v1/queue').expect(200);
    const body = response.body as QueueBody[];

    expect(response.headers['x-total-count']).toBe('3');
    expect(body.map((item) => item.id).sort()).toEqual(
      [queued.item.id, published.item.id, failed.item.id].sort(),
    );

    const first = body.find((item) => item.id === queued.item.id);
    expect(first).toMatchObject({
      seriesId: queued.series.id,
      releaseId: queued.release.id,
      season: 1,
      episodes: [1],
      state: 'queued',
      attempts: 0,
      lastError: null,
    });
    expect(first?.createdAt).toMatch(ISO_RE);
    expect(first?.updatedAt).toMatch(ISO_RE);
    // The magnet/infohash columns are internal: the contract does not expose them.
    expect(Object.keys(first ?? {})).not.toContain('infoHash');
    expect(Object.keys(first ?? {})).not.toContain('magnet');
    // The list is the plain array form; `transitions` belongs to the detail endpoint.
    expect(first?.transitions).toBeUndefined();
  });

  it('filters by ?state= and reports the filtered count', async () => {
    const { app, db } = await boot();
    await seedQueueItem(db, { state: 'queued' });
    const published = await seedQueueItem(db, { state: 'published' });
    await seedQueueItem(db, { state: 'failed' });

    const response = await request(app.getHttpServer())
      .get('/api/v1/queue')
      .query({ state: 'published' })
      .expect(200);
    const body = response.body as QueueBody[];

    expect(response.headers['x-total-count']).toBe('1');
    expect(body).toHaveLength(1);
    expect(body[0]?.id).toBe(published.item.id);
    expect(body[0]?.state).toBe('published');
  });

  it('answers 200 with an empty array and count 0 when nothing matches', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer())
      .get('/api/v1/queue')
      .query({ state: 'imported' })
      .expect(200);

    expect(response.body).toEqual([]);
    expect(response.headers['x-total-count']).toBe('0');
  });

  it('rejects an unknown state with 400 instead of silently returning everything', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer())
      .get('/api/v1/queue')
      .query({ state: 'downloaded' })
      .expect(400);

    expect(String(response.body.message)).toContain('state must be one of');
  });
});

describe('GET /api/v1/queue/:id', () => {
  it('returns the item with its transition history, newest row last', async () => {
    const { app, db } = await boot();
    const { item } = await seedQueueItem(db, { state: 'downloading' });

    const response = await request(app.getHttpServer()).get(`/api/v1/queue/${item.id}`).expect(200);
    const body = response.body as QueueBody;

    expect(body).toMatchObject({ id: item.id, state: 'downloading', attempts: 0 });
    expect(body.transitions).toEqual([
      { from: null, to: 'queued', eventId: null, at: expect.stringMatching(ISO_RE) },
      { from: 'queued', to: 'published', eventId: null, at: expect.stringMatching(ISO_RE) },
      { from: 'published', to: 'downloading', eventId: null, at: expect.stringMatching(ISO_RE) },
    ]);
    await expect(db.queue.listTransitions(item.id)).resolves.toEqual(body.transitions);
  });

  it('answers 404 not_found for an unknown id', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer())
      .get('/api/v1/queue/00000000-0000-4000-8000-000000000000')
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });
});
