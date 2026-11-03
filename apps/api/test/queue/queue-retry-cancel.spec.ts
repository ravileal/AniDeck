import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { QueueState } from '../../src/db/types.js';
import type { QueueTestApp } from './helpers.js';
import { createQueueTestApp, seedQueueItem } from './helpers.js';
import { INFO_HASH } from './grab/helpers.js';

/**
 * `POST /api/v1/queue/:id/retry` and `POST /api/v1/queue/:id/cancel` (task T4.3): the only legal
 * edges, the 409s from non-terminal/terminal states, the republished `download.queued` (same
 * `download_id` idempotency key) and the hub-outage path.
 */

interface TransitionBody {
  from: QueueState | null;
  to: QueueState;
  eventId: number | null;
  at: string;
}

interface QueueBody {
  id: string;
  state: QueueState;
  attempts: number;
  lastError: string | null;
  transitions: TransitionBody[];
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

describe('POST /api/v1/queue/:id/retry', () => {
  it('moves failed → queued, bumps attempts, clears lastError and republishes download.queued', async () => {
    const { app, db, publisher } = await boot();
    const { item, release, series } = await seedQueueItem(db, {
      state: 'failed',
      lastError: 'target_exists',
    });

    const response = await request(app.getHttpServer())
      .post(`/api/v1/queue/${item.id}/retry`)
      .expect(202);
    const body = response.body as QueueBody;

    expect(body).toMatchObject({
      id: item.id,
      state: 'queued',
      attempts: 1,
      lastError: null,
    });
    expect(body.transitions.slice(-2)).toEqual([
      { from: 'failed', to: 'queued', eventId: null, at: expect.stringMatching(ISO_RE) },
      { from: 'queued', to: 'queued', eventId: 100, at: expect.stringMatching(ISO_RE) },
    ]);
    // The whole history survives: the failure is still visible after the retry.
    expect(body.transitions[0]).toMatchObject({ from: null, to: 'queued', eventId: null });

    expect(publisher.topics()).toEqual(['download.queued']);
    const published = publisher.calls[0];
    expect(published?.options).toEqual({ idempotencyKey: item.id });
    expect(published?.payload).toMatchObject({
      download_id: item.id,
      title: release.title,
      series_id: series.id,
      series_title: series.titleRomaji,
      season: 1,
      episodes: [1],
      info_hash: INFO_HASH,
      quality: '1080p',
    });

    // The audit trail returned by the endpoint is the persisted one.
    await expect(db.queue.listTransitions(item.id)).resolves.toEqual(body.transitions);
  });

  it('answers 409 and publishes nothing from every non-failed state', async () => {
    const { app, db, publisher } = await boot();

    for (const state of [
      'queued',
      'published',
      'downloading',
      'importing',
      'imported',
      'cancelled',
    ] as const) {
      const { item } = await seedQueueItem(db, { state });
      const response = await request(app.getHttpServer())
        .post(`/api/v1/queue/${item.id}/retry`)
        .expect(409);

      expect(response.body).toEqual({ error: 'not_failed' });
      await expect(db.queue.findById(item.id)).resolves.toMatchObject({ state });
    }

    expect(publisher.calls).toHaveLength(0);
  });

  it('answers 409 on the second retry once the item is queued again', async () => {
    const { app, db, publisher } = await boot();
    const { item } = await seedQueueItem(db, { state: 'failed' });

    await request(app.getHttpServer()).post(`/api/v1/queue/${item.id}/retry`).expect(202);
    const second = await request(app.getHttpServer())
      .post(`/api/v1/queue/${item.id}/retry`)
      .expect(409);

    expect(second.body).toEqual({ error: 'not_failed' });
    expect(publisher.calls).toHaveLength(1);
    await expect(db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'queued',
      attempts: 1,
    });
  });

  it('keeps the row queued with lastError when the hub is down', async () => {
    const { app, db, publisher } = await boot();
    publisher.setDownAll();
    const { item } = await seedQueueItem(db, { state: 'failed' });

    const response = await request(app.getHttpServer())
      .post(`/api/v1/queue/${item.id}/retry`)
      .expect(202);
    const body = response.body as QueueBody;

    expect(body).toMatchObject({ state: 'queued', attempts: 1, lastError: 'hub_unavailable' });
    expect(body.transitions.at(-1)).toMatchObject({
      from: 'queued',
      to: 'queued',
      eventId: null,
    });
    expect(publisher.topics()).toEqual(['download.queued']);
  });

  it('answers 404 not_found for an unknown id', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer())
      .post('/api/v1/queue/00000000-0000-4000-8000-000000000000/retry')
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });
});

describe('POST /api/v1/queue/:id/cancel', () => {
  it.each(['queued', 'published', 'downloading'] as const)(
    'cancels a %s item to cancelled with lastError cancelled_by_user',
    async (state) => {
      const { app, db, publisher } = await boot();
      const { item } = await seedQueueItem(db, { state });

      const response = await request(app.getHttpServer())
        .post(`/api/v1/queue/${item.id}/cancel`)
        .expect(202);
      const body = response.body as QueueBody;

      expect(body).toMatchObject({ state: 'cancelled', lastError: 'cancelled_by_user' });
      expect(body.transitions.at(-1)).toMatchObject({
        from: state,
        to: 'cancelled',
        eventId: null,
      });
      // Cancelling is local: nothing is announced to the hub.
      expect(publisher.calls).toHaveLength(0);
      await expect(db.queue.findById(item.id)).resolves.toMatchObject({
        state: 'cancelled',
        lastError: 'cancelled_by_user',
      });
    },
  );

  it.each(['imported', 'failed', 'cancelled'] as const)(
    'answers 409 not_cancellable from the terminal %s state',
    async (state) => {
      const { app, db } = await boot();
      const { item } = await seedQueueItem(db, { state });

      const response = await request(app.getHttpServer())
        .post(`/api/v1/queue/${item.id}/cancel`)
        .expect(409);

      expect(response.body).toEqual({ error: 'not_cancellable' });
      await expect(db.queue.findById(item.id)).resolves.toMatchObject({ state });
    },
  );

  it('answers 409 not_cancellable while the importer is running', async () => {
    const { app, db } = await boot();
    const { item } = await seedQueueItem(db, { state: 'importing' });

    const response = await request(app.getHttpServer())
      .post(`/api/v1/queue/${item.id}/cancel`)
      .expect(409);

    expect(response.body).toEqual({ error: 'not_cancellable' });
  });

  it('answers 404 not_found for an unknown id', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer())
      .post('/api/v1/queue/00000000-0000-4000-8000-000000000000/cancel')
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });
});
