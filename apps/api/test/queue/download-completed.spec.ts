import { signPayload } from '@ravileal/event-hub';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { QueueState } from '../../src/db/types.js';
import type { QueueTestApp } from './helpers.js';
import { createQueueTestApp, seedQueueItem } from './helpers.js';
import { INFO_HASH } from './grab/helpers.js';

/**
 * `POST /api/v1/events/download.completed` (task T4.3): item resolution by `download_id` and by
 * `info_hash`, the importing → imported transition, repeat-delivery idempotency (port called
 * exactly once), unknown downloads answering 200, HMAC 401 and importer failures.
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
  lastError: string | null;
  transitions: TransitionBody[];
}

const SECRET = 'sandbox-secret';
const EVENT_ID = 9001;

const openApps: QueueTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (options: Parameters<typeof createQueueTestApp>[0] = {}) => {
  const app = await createQueueTestApp(options);
  openApps.push(app);
  return app;
};

const completionBody = (
  downloadId: string | undefined,
  overrides: Record<string, unknown> = {},
) => ({
  event: 'torrent-done',
  hash: INFO_HASH.toUpperCase(),
  name: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [ABCD1234]',
  dir: '/downloads/anime/[SubsPlease] Yagate Kimi ni Naru - 01',
  ...(downloadId === undefined ? {} : { download_id: downloadId }),
  ...overrides,
});

interface PostOptions {
  raw?: string;
  signature?: string;
  eventId?: string;
}

/** Sends the exact raw JSON string so the HMAC signature covers the bytes on the wire. */
const postCompletion = (
  app: QueueTestApp['app'],
  body: Record<string, unknown>,
  options: PostOptions = {},
) => {
  const raw = options.raw ?? JSON.stringify(body);
  const requestBuilder = request(app.getHttpServer())
    .post('/api/v1/events/download.completed')
    .set('X-Event-Hub-Event', options.eventId ?? String(EVENT_ID))
    .type('json');
  if (options.signature !== undefined) {
    requestBuilder.set('X-Event-Hub-Signature', options.signature);
  }
  return requestBuilder.send(raw);
};

describe('POST /api/v1/events/download.completed — importer', () => {
  it.each(['published', 'downloading'] as const)(
    'imports a %s item through importing and returns 200 {ok,imported:true}',
    async (state) => {
      const { app, db, importer, publisher } = await boot();
      const { item } = await seedQueueItem(db, { state });
      const payload = completionBody(item.id);

      const response = await postCompletion(app, payload).expect(200);

      expect(response.body).toEqual({ ok: true, imported: true });
      expect(importer.calls).toHaveLength(1);
      expect(importer.calls[0]?.item).toMatchObject({ id: item.id, state: 'importing' });
      expect(importer.calls[0]?.payload).toEqual(payload);

      const detail = await request(app.getHttpServer()).get(`/api/v1/queue/${item.id}`).expect(200);
      const body = detail.body as QueueBody;
      expect(body).toMatchObject({ state: 'imported', lastError: null });
      expect(body.transitions.slice(-2)).toEqual([
        { from: state, to: 'importing', eventId: null, at: expect.any(String) },
        { from: 'importing', to: 'imported', eventId: null, at: expect.any(String) },
      ]);

      // The subscriber imports; it never publishes anything itself.
      expect(publisher.calls).toHaveLength(0);
    },
  );

  it('is idempotent on a repeated delivery: 200 already_imported, port called exactly once', async () => {
    const { app, db, importer } = await boot();
    const { item } = await seedQueueItem(db, { state: 'published' });
    const payload = completionBody(item.id);

    await postCompletion(app, payload).expect(200);
    const before = await db.queue.listTransitions(item.id);

    const second = await postCompletion(app, payload).expect(200);

    expect(second.body).toEqual({ ok: true, imported: true, reason: 'already_imported' });
    expect(importer.calls).toHaveLength(1);
    await expect(db.queue.findById(item.id)).resolves.toMatchObject({ state: 'imported' });
    await expect(db.queue.listTransitions(item.id)).resolves.toEqual(before);
  });

  it('resolves the item by info_hash when the payload has no download_id', async () => {
    const { app, db, importer } = await boot();
    const { item } = await seedQueueItem(db, { state: 'downloading' });

    const response = await postCompletion(app, completionBody(undefined)).expect(200);

    expect(response.body).toEqual({ ok: true, imported: true });
    expect(importer.calls).toHaveLength(1);
    await expect(db.queue.findById(item.id)).resolves.toMatchObject({ state: 'imported' });
  });

  it('answers 200 unknown_download for a torrent that is not ours (never 4xx)', async () => {
    const { app, importer } = await boot();

    const response = await postCompletion(
      app,
      completionBody('00000000-0000-4000-8000-000000000000'),
    ).expect(200);

    expect(response.body).toEqual({
      ok: true,
      imported: false,
      reason: 'unknown_download',
    });
    expect(importer.calls).toHaveLength(0);
  });

  it('answers 200 unknown_download for an unknown infohash without a download_id', async () => {
    const { app, importer } = await boot();

    const response = await postCompletion(
      app,
      completionBody(undefined, { hash: 'f'.repeat(40) }),
    ).expect(200);

    expect(response.body).toEqual({
      ok: true,
      imported: false,
      reason: 'unknown_download',
    });
    expect(importer.calls).toHaveLength(0);
  });

  it('answers 200 not_eligible without calling the importer for a failed/queued item', async () => {
    const { app, db, importer } = await boot();
    const failed = await seedQueueItem(db, { state: 'failed' });
    const queued = await seedQueueItem(db, { state: 'queued' });

    const first = await postCompletion(app, completionBody(failed.item.id)).expect(200);
    const second = await postCompletion(app, completionBody(queued.item.id)).expect(200);

    expect(first.body).toEqual({ ok: true, imported: false, reason: 'not_eligible' });
    expect(second.body).toEqual({ ok: true, imported: false, reason: 'not_eligible' });
    expect(importer.calls).toHaveLength(0);
    await expect(db.queue.findById(failed.item.id)).resolves.toMatchObject({ state: 'failed' });
  });

  it('answers 200 not_eligible and never imports a cancelled item', async () => {
    const { app, db, importer } = await boot();
    const { item } = await seedQueueItem(db, { state: 'cancelled' });

    const response = await postCompletion(app, completionBody(item.id)).expect(200);

    expect(response.body).toEqual({ ok: true, imported: false, reason: 'not_eligible' });
    expect(importer.calls).toHaveLength(0);
    await expect(db.queue.findById(item.id)).resolves.toMatchObject({ state: 'cancelled' });
    await expect(db.queue.listTransitions(item.id)).resolves.toHaveLength(2);
  });

  it('defers importing → downloading when the importer cannot find the payload yet', async () => {
    const { app, db, importer } = await boot();
    const { item } = await seedQueueItem(db, { state: 'downloading' });
    importer.failure = new Error('download_dir_missing');

    const response = await postCompletion(app, completionBody(item.id)).expect(200);

    expect(response.body).toEqual({ ok: true, imported: false, reason: 'download_dir_missing' });
    expect(importer.calls).toHaveLength(1);
    await expect(db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'downloading',
      lastError: 'download_dir_missing',
    });
    const transitions = await db.queue.listTransitions(item.id);
    expect(transitions.at(-2)).toMatchObject({ from: 'downloading', to: 'importing' });
    expect(transitions.at(-1)).toMatchObject({ from: 'importing', to: 'downloading' });
  });

  it('moves importing → failed with import_failed when the importer reports no import', async () => {
    const { app, db, importer } = await boot();
    const { item } = await seedQueueItem(db, { state: 'published' });
    importer.result = { imported: false, files: [] };

    const response = await postCompletion(app, completionBody(item.id)).expect(200);

    expect(response.body).toEqual({ ok: true, imported: false, reason: 'import_failed' });
    await expect(db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'import_failed',
    });
  });
});

describe('POST /api/v1/events/download.completed — HMAC', () => {
  it('accepts a delivery signed over the exact raw body', async () => {
    const { app, db, importer } = await boot({ env: { HUB_SUBSCRIBER_SECRET: SECRET } });
    const { item } = await seedQueueItem(db, { state: 'published' });
    const payload = completionBody(item.id);
    const raw = JSON.stringify(payload);

    const response = await postCompletion(app, payload, {
      raw,
      signature: signPayload(SECRET, raw),
    }).expect(200);

    expect(response.body).toEqual({ ok: true, imported: true });
    expect(importer.calls).toHaveLength(1);
  });

  it('rejects a tampered body with 401 and imports nothing', async () => {
    const { app, db, importer } = await boot({ env: { HUB_SUBSCRIBER_SECRET: SECRET } });
    const { item } = await seedQueueItem(db, { state: 'published' });
    const signed = completionBody(item.id);
    const tampered = completionBody('00000000-0000-4000-8000-000000000000');

    const response = await postCompletion(app, tampered, {
      raw: JSON.stringify(tampered),
      signature: signPayload(SECRET, JSON.stringify(signed)),
    }).expect(401);

    expect(response.body).toMatchObject({ statusCode: 401 });
    expect(importer.calls).toHaveLength(0);
    await expect(db.queue.findById(item.id)).resolves.toMatchObject({ state: 'published' });
  });

  it('rejects a delivery without a signature with 401 while a secret is configured', async () => {
    const { app, db, importer } = await boot({ env: { HUB_SUBSCRIBER_SECRET: SECRET } });
    const { item } = await seedQueueItem(db, { state: 'published' });

    await postCompletion(app, completionBody(item.id)).expect(401);

    expect(importer.calls).toHaveLength(0);
    await expect(db.queue.findById(item.id)).resolves.toMatchObject({ state: 'published' });
  });
});
