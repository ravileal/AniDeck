import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { EVENT_PUBLISHER } from '@ravileal/anideck-event-hub';
import type {
  AppTopic,
  EventPublisherPort,
  PublishOptions,
  PublishResult,
} from '@ravileal/anideck-event-hub';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { createValidationPipe } from '../../src/common/validation.js';
import { loadConfig } from '../../src/config/config.js';
import type { AppConfig } from '../../src/config/config.js';
import { APP_CONFIG } from '../../src/config/config.module.js';
import { DATABASE_CONTEXT } from '../../src/db/nest.providers.js';
import type { DatabaseContext } from '../../src/db/index.js';
import { missingWebDist } from '../helpers.js';
import { createTempDatabase } from '../db/helpers.js';
import { seedRelease } from './grab/helpers.js';

/**
 * Spec 59 — durable outbox for `download.queued` (Task 1 core, cases 1–5):
 * atomic enqueue, fast path, automatic backoff retry, lost ack/duplicate replay, boot recovery
 * and exhaustion+retry rearm, always with the same idempotency key and never a duplicate row.
 */

interface PublishedCall {
  topic: AppTopic;
  payload: Record<string, unknown>;
  options: PublishOptions;
}

type PublishOutcome = PublishResult | Error;

class ScriptedPublisher implements EventPublisherPort {
  readonly calls: PublishedCall[] = [];
  private results: PublishOutcome[] = [];
  defaultResult: PublishOutcome = { eventId: 100, status: 202 };
  private nextEventId = 100;

  queue(...results: PublishOutcome[]): this {
    this.results.push(...results);
    return this;
  }

  down(): this {
    this.defaultResult = { eventId: null, status: 0 };
    return this;
  }

  async publish<T>(topic: AppTopic, payload: T, options: PublishOptions): Promise<PublishResult> {
    this.calls.push({
      topic,
      payload: payload as Record<string, unknown>,
      options: { ...options },
    });
    const outcome = this.results.shift() ?? this.defaultResult;
    if (outcome instanceof Error) throw outcome;
    if (outcome === this.defaultResult && outcome.status === 202 && outcome.eventId === 100) {
      return { eventId: this.nextEventId++, status: 202 };
    }
    return { ...outcome };
  }
}

interface BootedApp {
  app: NestExpressApplication;
  config: AppConfig;
  db: DatabaseContext;
  publisher: ScriptedPublisher;
  close(): Promise<void>;
}

interface BootOptions {
  dbPath?: string;
  publisher?: ScriptedPublisher;
  env?: Record<string, string | undefined>;
}

const tempDirs: string[] = [];
const openApps: BootedApp[] = [];

const makeTempDb = (): { dir: string; dbPath: string } => {
  const dir = mkdtempSync(join(tmpdir(), 'anideck-outbox-'));
  tempDirs.push(dir);
  return { dir, dbPath: join(dir, 'test.db') };
};

const bootApp = async (options: BootOptions = {}): Promise<BootedApp> => {
  const dbPath = options.dbPath ?? ':memory:';
  process.env.DB_PATH = dbPath;
  const config = loadConfig({
    DB_PATH: dbPath,
    LIBRARY_PATH: '/library',
    WEB_DIST: missingWebDist(),
    HUB_URL: 'http://127.0.0.1:8095',
    TORRENT_WATCHDOG: '0',
    ...options.env,
  });
  const publisher = options.publisher ?? new ScriptedPublisher();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(EVENT_PUBLISHER)
    .useValue(publisher)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  app.useGlobalPipes(createValidationPipe());
  await app.init();
  const booted: BootedApp = {
    app,
    config,
    db: app.get<DatabaseContext>(DATABASE_CONTEXT),
    publisher,
    async close(): Promise<void> {
      await app.close();
    },
  };
  openApps.push(booted);
  return booted;
};

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const postGrab = (app: NestExpressApplication, releaseId: number) =>
  request(app.getHttpServer()).post('/api/v1/queue').send({ releaseId });

const retry = (app: NestExpressApplication, id: string) =>
  request(app.getHttpServer()).post(`/api/v1/queue/${id}/retry`);

interface OutboxRow {
  id: string;
  queue_item_id: string;
  topic: string;
  idempotency_key: string;
  payload: string;
  state: string;
  origin: string;
  attempts: number;
  last_status: number | null;
  last_error: string | null;
  next_attempt_at: string;
  hub_event_id: number | null;
  created_at: string;
  updated_at: string;
  delivered_at: string | null;
}

const outboxRows = (db: DatabaseContext): Promise<OutboxRow[]> =>
  db.knex<OutboxRow>('queue_outbox').select('*').orderBy('created_at', 'asc');

const waitFor = async (check: () => Promise<boolean>, timeoutMs = 4_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(10);
  }
  throw new Error(`condition not reached within ${timeoutMs} ms`);
};

describe('spec 59 — durable outbox (cases 1–5)', () => {
  it('case 1: hub down on grab leaves row+outbox pending atomically, attempts=1 and future retry', async () => {
    const { app, db, publisher } = await bootApp({
      publisher: new ScriptedPublisher().down(),
      env: { OUTBOX_RETRY_BASE_MS: '60000', OUTBOX_RETRY_MAX_MS: '60000' },
    });
    const { series, release } = await seedRelease(db);

    const response = await postGrab(app, release.id).expect(202);
    const body = response.body as {
      id: string;
      state: string;
      lastError: string | null;
      transitions: { to: string }[];
    };

    expect(body).toMatchObject({ state: 'queued', lastError: 'hub_unavailable' });
    expect(body.transitions.some((transition) => transition.to === 'published')).toBe(false);
    expect(publisher.calls.map((call) => call.topic)).toEqual(['download.queued']);
    expect(publisher.calls[0]?.options).toEqual({ idempotencyKey: body.id });

    const rows = await outboxRows(db);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    if (row === undefined) throw new Error('missing outbox row');
    expect(row).toMatchObject({
      queue_item_id: body.id,
      topic: 'download.queued',
      idempotency_key: body.id,
      state: 'pending',
      origin: 'grab',
      attempts: 1,
      last_status: 0,
      last_error: 'hub_unavailable',
      hub_event_id: null,
      delivered_at: null,
    });
    expect(Date.parse(row.next_attempt_at)).toBeGreaterThan(Date.parse(row.updated_at));
    expect(JSON.parse(row.payload)).toEqual({
      download_id: body.id,
      title: release.title,
      magnet: `magnet:?xt=urn:btih:${release.infoHash}`,
      torrent_url: null,
      info_hash: release.infoHash,
      series_id: series.id,
      series_title: series.titleRomaji,
      dir: '/library/Yagate Kimi ni Naru',
      season: 1,
      episodes: [1],
      active_episodes: [1],
      narrow_to_episodes: false,
      indexer: 'nyaa',
      size: release.size,
      quality: '1080p',
    });

    await expect(db.queue.findById(body.id)).resolves.toMatchObject({
      state: 'queued',
      lastError: 'hub_unavailable',
    });
    await expect(db.queue.count()).resolves.toBe(1);
    await expect(db.knex('queue_outbox').count({ total: '*' })).resolves.toEqual([{ total: 1 }]);
  });

  it('case 2: timer retry publishes with the same key and applies published+audit+grabbed on success', async () => {
    const publisher = new ScriptedPublisher().queue({ eventId: null, status: 0 });
    const { app, db } = await bootApp({
      publisher,
      env: { OUTBOX_RETRY_BASE_MS: '20', OUTBOX_RETRY_MAX_MS: '1000' },
    });
    const { series, release } = await seedRelease(db);

    const first = await postGrab(app, release.id).expect(202);
    const body = first.body as { id: string };
    expect(publisher.calls).toHaveLength(1);
    const failedRows = await outboxRows(db);
    expect(failedRows[0]).toMatchObject({ state: 'pending', attempts: 1 });
    expect(Date.parse(failedRows[0]?.next_attempt_at ?? '')).toBeGreaterThan(
      Date.parse(failedRows[0]?.updated_at ?? ''),
    );

    await waitFor(async () => {
      const [row] = await outboxRows(db);
      const item = await db.queue.findById(body.id);
      return row?.state === 'delivered' && item?.state === 'published';
    });

    expect(publisher.calls.map((call) => call.topic)).toEqual([
      'download.queued',
      'download.queued',
      'episode.grabbed',
    ]);
    expect(publisher.calls.map((call) => call.options.idempotencyKey)).toEqual([
      body.id,
      body.id,
      `${body.id}:grabbed`,
    ]);
    expect(publisher.calls[1]?.payload).toEqual(publisher.calls[0]?.payload);

    const [row] = await outboxRows(db);
    expect(row).toMatchObject({
      state: 'delivered',
      attempts: 1,
      hub_event_id: 100,
      last_error: null,
    });
    expect(row?.delivered_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const item = await db.queue.findById(body.id);
    expect(item).toMatchObject({ state: 'published', lastError: null });
    const transitions = await db.queue.listTransitions(body.id);
    expect(
      transitions.map((transition) => [transition.from, transition.to, transition.eventId]),
    ).toEqual([
      [null, 'queued', null],
      ['queued', 'queued', null],
      ['queued', 'published', 100],
      ['published', 'published', 101],
    ]);
    await expect(db.queue.count()).resolves.toBe(1);
    await expect(outboxRows(db)).resolves.toHaveLength(1);
    expect(publisher.calls[0]?.payload).toMatchObject({ series_id: series.id, episodes: [1] });
  });

  it('case 3: lost ack and duplicate 200 keep pending until a numeric eventId and reuse the same key', async () => {
    const publisher = new ScriptedPublisher().queue(
      new Error('connection reset after hub accepted'),
      { eventId: null, status: 200 },
      {
        eventId: 777,
        status: 200,
      },
    );
    const { app, db } = await bootApp({
      publisher,
      env: { OUTBOX_RETRY_BASE_MS: '15', OUTBOX_RETRY_MAX_MS: '1000' },
    });
    const { release } = await seedRelease(db);

    const first = await postGrab(app, release.id).expect(202);
    const body = first.body as { id: string };

    // First failure: pending, never delivered prematurely.
    const afterFirst = await outboxRows(db);
    expect(afterFirst[0]).toMatchObject({
      state: 'pending',
      attempts: 1,
      hub_event_id: null,
      delivered_at: null,
    });
    await expect(db.queue.findById(body.id)).resolves.toMatchObject({ state: 'queued' });

    // Second attempt: duplicate status 200 with no eventId is still not a delivery.
    await waitFor(async () => (await outboxRows(db))[0]?.attempts === 2);
    const afterSecond = await outboxRows(db);
    expect(afterSecond[0]).toMatchObject({
      state: 'pending',
      attempts: 2,
      last_status: 200,
      hub_event_id: null,
      delivered_at: null,
    });
    expect(await db.queue.findById(body.id)).toMatchObject({ state: 'queued' });
    expect(publisher.calls.filter((call) => call.topic === 'episode.grabbed')).toHaveLength(0);

    // Third attempt: duplicate 200 carrying the accepted eventId completes delivery.
    await waitFor(async () => (await outboxRows(db))[0]?.state === 'delivered');
    const [row] = await outboxRows(db);
    expect(row).toMatchObject({ state: 'delivered', attempts: 2, hub_event_id: 777 });
    const queuedCalls = publisher.calls.filter((call) => call.topic === 'download.queued');
    expect(queuedCalls).toHaveLength(3);
    expect(queuedCalls.every((call) => call.options.idempotencyKey === body.id)).toBe(true);
    expect(queuedCalls[0]?.payload).toEqual(queuedCalls[2]?.payload);
    await expect(db.queue.count()).resolves.toBe(1);
    await expect(outboxRows(db)).resolves.toHaveLength(1);
  });

  it('case 4: pending survives restart, boot drains due rows without request, and crash replay reuses key', async () => {
    const { dbPath } = makeTempDb();
    const down = new ScriptedPublisher().down();
    const first = await bootApp({
      dbPath,
      publisher: down,
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    const { release } = await seedRelease(first.db);
    const grabbed = await postGrab(first.app, release.id).expect(202);
    const body = grabbed.body as { id: string };
    expect((await outboxRows(first.db))[0]).toMatchObject({ state: 'pending', attempts: 1 });

    // Future retry survives restart as pending and is not published early.
    await first.close();
    const restart = await bootApp({
      dbPath,
      publisher: new ScriptedPublisher(),
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    await delay(80);
    expect(restart.publisher.calls).toHaveLength(0);
    const survived = await outboxRows(restart.db);
    expect(survived).toHaveLength(1);
    expect(survived[0]).toMatchObject({
      queue_item_id: body.id,
      idempotency_key: body.id,
      state: 'pending',
      attempts: 1,
    });
    await expect(restart.db.queue.findById(body.id)).resolves.toMatchObject({ state: 'queued' });

    // Crash after the hub accepted but before the ack was persisted: due row is replayed on boot.
    await restart.db
      .knex('queue_outbox')
      .where('queue_item_id', body.id)
      .update({ next_attempt_at: '2020-01-01T00:00:00.000Z' });
    await restart.close();

    const recoveredPublisher = new ScriptedPublisher().queue({
      eventId: 900,
      status: 200,
    });
    const recovered = await bootApp({
      dbPath,
      publisher: recoveredPublisher,
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    await waitFor(async () => (await outboxRows(recovered.db))[0]?.state === 'delivered');
    expect(recoveredPublisher.calls.map((call) => call.topic)).toEqual([
      'download.queued',
      'episode.grabbed',
    ]);
    expect(recoveredPublisher.calls[0]?.options).toEqual({ idempotencyKey: body.id });
    expect(recoveredPublisher.calls.every((call) => call.payload.download_id === body.id)).toBe(
      true,
    );
    const recoveredRows = await outboxRows(recovered.db);
    expect(recoveredRows).toHaveLength(1);
    expect(recoveredRows[0]).toMatchObject({
      state: 'delivered',
      hub_event_id: 900,
      idempotency_key: body.id,
      origin: 'grab',
    });
    await expect(recovered.db.queue.findById(body.id)).resolves.toMatchObject({
      state: 'published',
    });
    await expect(recovered.db.queue.count()).resolves.toBe(1);
  });

  it('case 5: exhaustion fails row with hub_unavailable, stops retrying and retry rearms same key', async () => {
    const publisher = new ScriptedPublisher().down();
    const { app, db } = await bootApp({
      publisher,
      env: {
        OUTBOX_MAX_ATTEMPTS: '2',
        OUTBOX_RETRY_BASE_MS: '15',
        OUTBOX_RETRY_MAX_MS: '1000',
      },
    });
    const { release } = await seedRelease(db);

    const grabbed = await postGrab(app, release.id).expect(202);
    const body = grabbed.body as { id: string };
    await waitFor(async () => {
      const [row] = await outboxRows(db);
      const item = await db.queue.findById(body.id);
      return row?.state === 'failed' && item?.state === 'failed';
    });

    const [failedRow] = await outboxRows(db);
    expect(failedRow).toMatchObject({
      queue_item_id: body.id,
      idempotency_key: body.id,
      state: 'failed',
      origin: 'grab',
      attempts: 2,
      last_status: 0,
      hub_event_id: null,
      delivered_at: null,
    });
    expect(failedRow?.last_error).toBeTruthy();
    const failedItem = await db.queue.findById(body.id);
    expect(failedItem).toMatchObject({ state: 'failed', lastError: 'hub_unavailable' });
    const failedTransitions = await db.queue.listTransitions(body.id);
    expect(failedTransitions.at(-1)).toMatchObject({
      from: 'queued',
      to: 'failed',
      eventId: null,
    });
    const callsAtExhaustion = publisher.calls.length;
    expect(callsAtExhaustion).toBe(2);
    await delay(90);
    expect(publisher.calls).toHaveLength(callsAtExhaustion);
    await expect(outboxRows(db)).resolves.toHaveLength(1);

    publisher.defaultResult = { eventId: 800, status: 202 };
    const retried = await retry(app, body.id).expect(202);
    expect(retried.body).toMatchObject({
      id: body.id,
      state: 'queued',
      attempts: 1,
      lastError: null,
    });
    const [rearmed] = await outboxRows(db);
    expect(rearmed).toMatchObject({
      id: failedRow?.id,
      queue_item_id: body.id,
      idempotency_key: body.id,
      state: 'delivered',
      origin: 'retry',
      attempts: 0,
      hub_event_id: 800,
      last_error: null,
    });
    expect(rearmed?.delivered_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const queuedCalls = publisher.calls.filter((call) => call.topic === 'download.queued');
    expect(queuedCalls).toHaveLength(3);
    expect(queuedCalls.every((call) => call.options.idempotencyKey === body.id)).toBe(true);
    expect(publisher.calls.some((call) => call.topic === 'episode.grabbed')).toBe(false);
    await expect(db.queue.count()).resolves.toBe(1);
    await expect(outboxRows(db)).resolves.toHaveLength(1);
  });

  it('case 5b: permanent 4xx fails immediately with a named cause and never retries', async () => {
    const publisher = new ScriptedPublisher();
    publisher.defaultResult = { eventId: null, status: 400 };
    const { app, db } = await bootApp({
      publisher,
      env: {
        OUTBOX_MAX_ATTEMPTS: '5',
        OUTBOX_RETRY_BASE_MS: '15',
        OUTBOX_RETRY_MAX_MS: '1000',
      },
    });
    const { release } = await seedRelease(db);

    const grabbed = await postGrab(app, release.id).expect(202);
    const body = grabbed.body as { id: string };
    await waitFor(async () => (await outboxRows(db))[0]?.state === 'failed');

    const [row] = await outboxRows(db);
    expect(row).toMatchObject({
      state: 'failed',
      attempts: 1,
      last_status: 400,
    });
    expect(row?.last_error).toBeTruthy();
    expect(row?.last_error).not.toBe('hub_unavailable');
    const item = await db.queue.findById(body.id);
    expect(item).toMatchObject({ state: 'failed' });
    expect(item?.lastError).toBe(row?.last_error);
    await delay(90);
    expect(publisher.calls).toHaveLength(1);
  });

  it('atomic enqueue rolls the queue row and transition back when the outbox write cannot be built', async () => {
    const temp = await createTempDatabase();
    try {
      const series = await temp.context.series.create({
        anilistId: 424242,
        titleRomaji: 'Atomic Rollback',
        format: 'TV',
        rootFolder: '/library/Atomic Rollback',
        episodesTotal: 1,
      });
      await expect(
        temp.context.outbox.enqueueWithQueueItem(
          { id: 'atomic-1', seriesId: series.id, releaseId: null, season: 1, episodes: [1] },
          () => {
            throw new Error('payload builder failed');
          },
          {
            outboxId: 'outbox-atomic-1',
            origin: 'grab',
            at: '2026-12-19T03:00:00.000Z',
          },
        ),
      ).rejects.toThrow('payload builder failed');

      await expect(temp.context.queue.findById('atomic-1')).resolves.toBeNull();
      await expect(
        temp.context.knex('queue_item_transitions').where('queue_item_id', 'atomic-1'),
      ).resolves.toEqual([]);
      await expect(temp.context.knex('queue_outbox').select('*')).resolves.toEqual([]);
    } finally {
      await temp.cleanup();
    }
  });

  it('config: outbox knobs defaults/overrides and invalid values fail the boot naming the variable', () => {
    const defaults = loadConfig({});
    expect(defaults).toMatchObject({
      outboxRetryBaseMs: 5_000,
      outboxRetryMaxMs: 3_600_000,
      outboxMaxAttempts: 20,
    });
    expect(
      loadConfig({
        OUTBOX_RETRY_BASE_MS: '250',
        OUTBOX_RETRY_MAX_MS: '9000',
        OUTBOX_MAX_ATTEMPTS: '3',
      }),
    ).toMatchObject({
      outboxRetryBaseMs: 250,
      outboxRetryMaxMs: 9000,
      outboxMaxAttempts: 3,
    });
    for (const [key, value] of [
      ['OUTBOX_RETRY_BASE_MS', '0'],
      ['OUTBOX_RETRY_MAX_MS', 'nope'],
      ['OUTBOX_MAX_ATTEMPTS', '0'],
    ] as const) {
      expect(() => loadConfig({ [key]: value })).toThrow(new RegExp(key));
    }
  });
});
