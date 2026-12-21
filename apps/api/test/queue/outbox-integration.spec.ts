import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AppTopic, PublishOptions, PublishResult } from '@ravileal/anideck-event-hub';
import { EVENT_PUBLISHER } from '@ravileal/anideck-event-hub';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { createValidationPipe } from '../../src/common/validation.js';
import { loadConfig } from '../../src/config/config.js';
import type { AppConfig } from '../../src/config/config.js';
import { APP_CONFIG } from '../../src/config/config.module.js';
import { createDatabaseContext, createKnexClient, runMigrations } from '../../src/db/index.js';
import type { DatabaseContext } from '../../src/db/index.js';
import { DATABASE_CONTEXT } from '../../src/db/nest.providers.js';
import { OutboxService } from '../../src/queue/outbox.service.js';
import { reconcileMissingTorrents, TORRENT_MISSING } from '../../src/queue/queue.reconcile.js';
import type { TransmissionPort } from '../../src/queue/transmission.port.js';
import { missingWebDist } from '../helpers.js';
import { createTempDatabase } from '../db/helpers.js';
import { GrabPublisher, INFO_HASH, seedRelease } from './grab/helpers.js';
import { seedQueueItem } from './helpers.js';

/**
 * Spec 59 — Task 2 integration (cases 6–7): cancel/delete/reconcile/extend/watch reuse and
 * legacy `queued+hub_unavailable` reconciliation on boot. Every assertion is positive + negative:
 * what must exist and what must not exist on row, outbox and publisher.
 */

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

interface BootedApp {
  app: NestExpressApplication;
  config: AppConfig;
  db: DatabaseContext;
  publisher: GrabPublisher;
  close(): Promise<void>;
}

interface BootOptions {
  dbPath?: string;
  publisher?: GrabPublisher;
  env?: Record<string, string | undefined>;
}

const tempDirs: string[] = [];
const openApps: BootedApp[] = [];

const bootApp = async (options: BootOptions = {}): Promise<BootedApp> => {
  const dbPath =
    options.dbPath ?? join(mkdtempSync(join(tmpdir(), 'anideck-outbox-int-')), 'test.db');
  if (options.dbPath === undefined) tempDirs.push(dirname(dbPath));
  process.env.DB_PATH = dbPath;
  const config = loadConfig({
    DB_PATH: dbPath,
    LIBRARY_PATH: '/library',
    WEB_DIST: missingWebDist(),
    HUB_URL: 'http://127.0.0.1:8095',
    TORRENT_WATCHDOG: '0',
    LIBRARY_SCAN_ON_BOOT: '0',
    ...options.env,
  });
  const publisher = options.publisher ?? new GrabPublisher();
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

const outboxRows = (db: DatabaseContext): Promise<OutboxRow[]> =>
  db.knex<OutboxRow>('queue_outbox').select('*').orderBy('created_at', 'asc');

const postGrab = (app: NestExpressApplication, body: Record<string, unknown>) =>
  request(app.getHttpServer()).post('/api/v1/queue').send(body);

const waitFor = async (check: () => Promise<boolean>, timeoutMs = 4_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(10);
  }
  throw new Error(`condition not reached within ${timeoutMs} ms`);
};

const noTorrents = {
  listTorrentHashes: async () => [],
  listFiles: async () => [],
  removeTorrent: async () => undefined,
} as unknown as TransmissionPort;

describe('spec 59 — case 6: cancel/delete/reconcile/extend/watch', () => {
  it('cancel marks the pending outbox cancelled in the same answer and never publishes it later', async () => {
    const { app, db, publisher } = await bootApp({
      publisher: new GrabPublisher().setDownAll(),
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    const { release } = await seedRelease(db);

    const grabbed = await postGrab(app, { releaseId: release.id }).expect(202);
    const id = (grabbed.body as { id: string }).id;
    const [beforeCancel] = await outboxRows(db);
    expect(beforeCancel).toMatchObject({
      queue_item_id: id,
      idempotency_key: id,
      state: 'pending',
      attempts: 1,
    });
    expect(publisher.calls.filter((call) => call.topic === 'download.queued')).toHaveLength(1);

    const cancelled = await request(app.getHttpServer())
      .post(`/api/v1/queue/${id}/cancel`)
      .expect(202);
    expect(cancelled.body).toMatchObject({
      id,
      state: 'cancelled',
      lastError: 'cancelled_by_user',
    });

    const [afterCancel] = await outboxRows(db);
    expect(afterCancel).toMatchObject({ id: beforeCancel?.id, state: 'cancelled', attempts: 1 });
    expect(afterCancel?.delivered_at).toBeNull();
    expect(afterCancel?.hub_event_id).toBeNull();
    await expect(db.queue.findById(id)).resolves.toMatchObject({ state: 'cancelled' });

    // A worker attempt racing after the cancel re-reads the row and never publishes.
    const attempt = await app.get(OutboxService).attempt(id);
    expect(attempt).toMatchObject({ state: 'cancelled' });
    await delay(60);
    expect(publisher.calls.filter((call) => call.topic === 'download.queued')).toHaveLength(1);
    expect(publisher.calls.some((call) => call.topic === 'episode.grabbed')).toBe(false);
    expect(await outboxRows(db)).toHaveLength(1);
  });

  it('dismiss cascades the cancelled row and its outbox, leaving no orphan', async () => {
    const { app, db, publisher } = await bootApp({
      publisher: new GrabPublisher().setDownAll(),
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    const { release } = await seedRelease(db);
    const grabbed = await postGrab(app, { releaseId: release.id }).expect(202);
    const id = (grabbed.body as { id: string }).id;

    await request(app.getHttpServer()).post(`/api/v1/queue/${id}/cancel`).expect(202);
    expect(await outboxRows(db)).toHaveLength(1);

    await request(app.getHttpServer()).delete(`/api/v1/queue/${id}`).expect(204);
    await expect(db.queue.findById(id)).resolves.toBeNull();
    await expect(outboxRows(db)).resolves.toEqual([]);
    await expect(db.knex('queue_item_transitions').where('queue_item_id', id)).resolves.toEqual([]);
    expect(publisher.calls.filter((call) => call.topic === 'download.queued')).toHaveLength(1);
  });

  it('dismiss cascades a failed row whose outbox exhausted', async () => {
    const { app, db } = await bootApp({
      publisher: new GrabPublisher().setDownAll(),
      env: {
        OUTBOX_MAX_ATTEMPTS: '1',
        OUTBOX_RETRY_BASE_MS: '600000',
        OUTBOX_RETRY_MAX_MS: '600000',
      },
    });
    const { release } = await seedRelease(db);
    const grabbed = await postGrab(app, { releaseId: release.id }).expect(202);
    const id = (grabbed.body as { id: string }).id;
    await waitFor(async () => {
      const [row] = await outboxRows(db);
      const item = await db.queue.findById(id);
      return row?.state === 'failed' && item?.state === 'failed';
    });
    await expect(db.queue.findById(id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'hub_unavailable',
    });

    await request(app.getHttpServer()).delete(`/api/v1/queue/${id}`).expect(204);
    await expect(db.queue.findById(id)).resolves.toBeNull();
    await expect(outboxRows(db)).resolves.toEqual([]);
  });

  it('reconcile skips a pending outbox and still fails a queued row with none', async () => {
    const { db, config } = await bootApp({
      publisher: new GrabPublisher().setDownAll(),
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    const { release } = await seedRelease(db);
    // Seed with the real atomic enqueue so the pending row and its outbox are the boot product.
    const pending = await db.outbox.enqueueWithQueueItem(
      {
        id: 'pending-1',
        seriesId: release.seriesId,
        releaseId: release.id,
        season: 1,
        episodes: [1],
        magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
        infoHash: INFO_HASH,
      },
      (item) => ({ download_id: item.id, episodes: item.episodes }),
      { outboxId: 'outbox-pending-1', origin: 'grab', at: new Date().toISOString() },
    );
    const { item: legacy } = await seedQueueItem(db, { state: 'queued' });
    const now = new Date(Date.now() + 120_000);

    const first = await reconcileMissingTorrents(
      {
        queue: db.queue,
        transmission: noTorrents,
        config: { ...config, torrentReconcileMinAgeSeconds: 0 },
        outbox: db.outbox,
      },
      now,
    );
    expect(first).toEqual({ ok: true, checked: 2, failed: 1 });
    await expect(db.queue.findById(pending.item.id)).resolves.toMatchObject({
      state: 'queued',
      lastError: null,
    });
    await expect(db.queue.findById(legacy.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: TORRENT_MISSING,
    });
    await expect(db.outbox.findByQueueItemId(pending.item.id)).resolves.toMatchObject({
      state: 'pending',
    });

    // Negative: once the outbox is no longer pending the same row is judged like any orphan.
    await db.outbox.markCancelled('outbox-pending-1', new Date().toISOString());
    const second = await reconcileMissingTorrents(
      {
        queue: db.queue,
        transmission: noTorrents,
        config: { ...config, torrentReconcileMinAgeSeconds: 0 },
        outbox: db.outbox,
      },
      now,
    );
    expect(second).toEqual({ ok: true, checked: 1, failed: 1 });
    await expect(db.queue.findById(pending.item.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: TORRENT_MISSING,
    });
  });

  it('extend and watch reuse the pending row and refresh its frozen payload before delivery', async () => {
    const { app, db, publisher } = await bootApp({
      publisher: new GrabPublisher().setDownAll(),
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    const { series, release } = await seedRelease(db, {
      title: '[BD_SUBS] [BD][1080p][PT-BR] Yagate Kimi ni Naru - 01 ~ 13',
      parsed: {
        resolution: '1080p',
        season: 1,
        episodes: [1, 2, 3],
        subs: 'eng',
        isSeasonPack: true,
        isBatch: true,
      },
    });

    const first = await postGrab(app, { releaseId: release.id, episodes: [1] }).expect(202);
    const id = (first.body as { id: string }).id;
    const [initial] = await outboxRows(db);
    expect(JSON.parse(initial?.payload ?? '{}')).toMatchObject({
      download_id: id,
      episodes: [1],
      active_episodes: [1],
      narrow_to_episodes: true,
    });

    const extended = await postGrab(app, { releaseId: release.id, episodes: [2] }).expect(200);
    expect(extended.body).toMatchObject({ id, episodes: [1, 2], state: 'queued' });
    await expect(db.queue.count()).resolves.toBe(1);
    await expect(outboxRows(db)).resolves.toHaveLength(1);
    const [afterExtend] = await outboxRows(db);
    expect(afterExtend).toMatchObject({
      id: initial?.id,
      queue_item_id: id,
      idempotency_key: id,
      state: 'pending',
      attempts: 1,
    });
    expect(JSON.parse(afterExtend?.payload ?? '{}')).toMatchObject({
      download_id: id,
      episodes: [1, 2],
      active_episodes: [1, 2],
      narrow_to_episodes: true,
    });
    expect(publisher.calls.filter((call) => call.topic === 'download.queued')).toHaveLength(1);

    // A concurrent watch of the third episode joins the same live row instead of a second key.
    const watched = await request(app.getHttpServer())
      .post(`/api/v1/series/${series.id}/episodes/1/3/watch`)
      .expect(202);
    expect(watched.body).toMatchObject({ queueItemId: id, state: 'preparing' });
    await expect(db.queue.count()).resolves.toBe(1);
    await expect(outboxRows(db)).resolves.toHaveLength(1);
    const [afterWatch] = await outboxRows(db);
    expect(afterWatch).toMatchObject({ id: initial?.id, idempotency_key: id, state: 'pending' });
    expect(JSON.parse(afterWatch?.payload ?? '{}')).toMatchObject({
      download_id: id,
      episodes: [1, 2, 3],
      active_episodes: [1, 2, 3],
      narrow_to_episodes: true,
    });
    expect(publisher.calls.filter((call) => call.topic === 'download.queued')).toHaveLength(1);

    // Re-watching now resumes the same row (200), still one row/outbox/key.
    const resumed = await request(app.getHttpServer())
      .post(`/api/v1/series/${series.id}/episodes/1/3/watch`)
      .expect(200);
    expect(resumed.body).toMatchObject({ queueItemId: id });
    await expect(db.queue.count()).resolves.toBe(1);
    await expect(outboxRows(db)).resolves.toHaveLength(1);
    expect(publisher.calls.filter((call) => call.topic === 'download.queued')).toHaveLength(1);
  });
});

describe('spec 59 — case 7: legacy queued+hub_unavailable rows on boot', () => {
  it('reconstructs a pending outbox on boot, survives restart and delivers the same key', async () => {
    const temp = await createTempDatabase();
    tempDirs.push(temp.dir);
    const series = await temp.context.series.create({
      anilistId: 777_001,
      titleRomaji: 'Legacy Outbox',
      format: 'TV',
      rootFolder: '/library/Legacy Outbox',
      episodesTotal: 1,
      monitored: true,
    });
    const [release] = await temp.context.releases.insertMany([
      {
        seriesId: series.id,
        indexer: 'nyaa',
        title: '[Subs] Legacy Outbox - 01 (1080p)',
        guid: 'https://nyaa.si/view/legacy-1',
        infoHash: INFO_HASH,
        size: 1_234_567_890,
        seeders: 42,
        category: 'Anime - English-translated',
        parsed: { resolution: '1080p', season: 1, episodes: [1], subs: 'eng' },
        score: 55,
        verdict: 'accepted',
        reasons: ['resolution_1080p'],
      },
    ]);
    if (release === undefined) throw new Error('release insert returned no row');
    const item = await temp.context.queue.create({
      id: 'legacy-queued-1',
      seriesId: series.id,
      releaseId: release.id,
      season: 1,
      episodes: [1],
      magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
      infoHash: INFO_HASH,
    });
    await temp.context
      .knex('queue_items')
      .where('id', item.id)
      .update({ last_error: 'hub_unavailable', updated_at: '2026-12-01T00:00:00.000Z' });
    await expect(temp.context.knex('queue_outbox').select('*')).resolves.toEqual([]);
    await temp.context.close();

    const down = new GrabPublisher().setDownAll();
    const first = await bootApp({
      dbPath: temp.path,
      publisher: down,
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    const [pending] = await outboxRows(first.db);
    expect(pending).toMatchObject({
      queue_item_id: item.id,
      topic: 'download.queued',
      idempotency_key: item.id,
      state: 'pending',
      origin: 'grab',
      attempts: 1,
      last_status: 0,
      last_error: 'hub_unavailable',
      hub_event_id: null,
      delivered_at: null,
    });
    expect(JSON.parse(pending?.payload ?? '{}')).toMatchObject({
      download_id: item.id,
      title: release.title,
      magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
      torrent_url: null,
      info_hash: INFO_HASH,
      series_id: series.id,
      series_title: series.titleRomaji,
      season: 1,
      episodes: [1],
      active_episodes: [1],
      narrow_to_episodes: false,
      indexer: 'nyaa',
      size: release.size,
      quality: '1080p',
    });
    expect(down.calls.map((call) => call.topic)).toEqual(['download.queued']);
    expect(down.calls[0]?.options).toEqual({ idempotencyKey: item.id });
    await expect(first.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'queued',
      lastError: 'hub_unavailable',
    });
    await expect(outboxRows(first.db)).resolves.toHaveLength(1);
    await first.close();

    // Restart with the hub back: the persisted pending row survives and replays the same key.
    const reopen = createKnexClient(temp.path, { poolMax: 1 });
    await reopen('queue_outbox')
      .where('queue_item_id', item.id)
      .update({ next_attempt_at: '2020-01-01T00:00:00.000Z' });
    await reopen.destroy();

    const up = new GrabPublisher();
    const second = await bootApp({
      dbPath: temp.path,
      publisher: up,
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    await waitFor(async () => (await outboxRows(second.db))[0]?.state === 'delivered');
    expect(up.calls.map((call) => call.topic)).toEqual(['download.queued', 'episode.grabbed']);
    expect(up.calls[0]?.options).toEqual({ idempotencyKey: item.id });
    expect(up.calls[1]?.payload).toMatchObject({
      download_id: item.id,
      series_id: series.id,
      episodes: [1],
    });
    const [delivered] = await outboxRows(second.db);
    expect(delivered).toMatchObject({
      state: 'delivered',
      hub_event_id: 100,
      next_attempt_at: '2020-01-01T00:00:00.000Z',
      last_error: null,
    });
    expect(delivered?.delivered_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    await expect(second.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'published',
      lastError: null,
    });
    await expect(second.db.queue.count()).resolves.toBe(1);
    await expect(outboxRows(second.db)).resolves.toHaveLength(1);
  });

  it('fails an unrecoverable legacy row visibly on boot without publishing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'anideck-outbox-legacy-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'test.db');
    const knex = createKnexClient(dbPath, { poolMax: 1 });
    await runMigrations(knex);
    const context = createDatabaseContext(knex);
    const series = await context.series.create({
      anilistId: 777_002,
      titleRomaji: 'Broken Legacy',
      format: 'TV',
      rootFolder: '/library/Broken Legacy',
      episodesTotal: 1,
      monitored: true,
    });
    // No magnet, torrent_url nor infohash: the row cannot be turned into a usable download.queued.
    const broken = await context.queue.create({
      id: 'legacy-broken-1',
      seriesId: series.id,
      releaseId: null,
      season: 1,
      episodes: [1],
      magnet: null,
      torrentUrl: null,
      infoHash: null,
    });
    await knex('queue_items').where('id', broken.id).update({ last_error: 'hub_unavailable' });
    await context.close();

    const publisher = new GrabPublisher();
    const { app, db } = await bootApp({ dbPath, publisher });
    await expect(db.queue.findById(broken.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'hub_unavailable',
    });
    const detail = await request(app.getHttpServer()).get(`/api/v1/queue/${broken.id}`).expect(200);
    expect(detail.body).toMatchObject({
      id: broken.id,
      state: 'failed',
      lastError: 'hub_unavailable',
    });
    await expect(outboxRows(db)).resolves.toEqual([]);
    expect(publisher.calls).toHaveLength(0);
    const transitions = await db.queue.listTransitions(broken.id);
    expect(transitions.at(-1)).toMatchObject({
      from: 'queued',
      to: 'failed',
      eventId: null,
    });
  });
});

class HookedPublisher extends GrabPublisher {
  onPublished: ((topic: AppTopic, payload: unknown) => Promise<void>) | null = null;

  override async publish<T>(
    topic: AppTopic,
    payload: T,
    options: PublishOptions,
  ): Promise<PublishResult> {
    const result = await super.publish(topic, payload, options);
    await this.onPublished?.(topic, payload);
    return result;
  }
}

/** Seeds a `failed` row with an already exhausted `failed` outbox, as left by OUTBOX_MAX_ATTEMPTS. */
const seedFailedOutbox = async (
  db: DatabaseContext,
  id: string,
  outboxId: string,
): Promise<void> => {
  const { release } = await seedRelease(db);
  const { item } = await db.outbox.enqueueWithQueueItem(
    {
      id,
      seriesId: release.seriesId,
      releaseId: release.id,
      season: 1,
      episodes: [1],
      magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
      infoHash: INFO_HASH,
    },
    (queued) => ({ download_id: queued.id, episodes: queued.episodes }),
    { outboxId, origin: 'grab', at: '2026-12-19T03:00:00.000Z' },
  );
  await db.queue.transition(item.id, 'failed', { lastError: 'hub_unavailable' });
  await db.knex('queue_outbox').where('id', outboxId).update({
    state: 'failed',
    attempts: 1,
    last_status: 0,
    last_error: 'max_attempts_exhausted',
    updated_at: '2026-12-19T03:00:00.000Z',
  });
};

describe('spec 59 — review round 1 (I-1/I-2/M-3)', () => {
  it('I-1: cancel after the outbox ack abandons episode.grabbed and keeps the row cancelled', async () => {
    const { app, db, publisher } = await bootApp({
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    const { release } = await seedRelease(db);
    const originalAck = db.outbox.acknowledge.bind(db.outbox);
    const ackSpy = vi.spyOn(db.outbox, 'acknowledge').mockImplementation(async (input) => {
      const acknowledged = await originalAck(input);
      await db.queue.transition(input.queueItemId, 'cancelled', {
        lastError: 'cancelled_by_user',
      });
      return acknowledged;
    });

    const grabbed = await postGrab(app, { releaseId: release.id }).expect(202);
    const id = (grabbed.body as { id: string }).id;
    ackSpy.mockRestore();

    expect(publisher.calls.map((call) => call.topic)).toEqual(['download.queued']);
    const [outbox] = await outboxRows(db);
    expect(outbox).toMatchObject({
      state: 'delivered',
      hub_event_id: 100,
      delivered_at: expect.any(String),
    });
    await expect(db.queue.findById(id)).resolves.toMatchObject({
      state: 'cancelled',
      lastError: 'cancelled_by_user',
    });
    const transitions = await db.queue.listTransitions(id);
    expect(
      transitions.map((transition) => [transition.from, transition.to, transition.eventId]),
    ).toEqual([
      [null, 'queued', null],
      ['queued', 'published', 100],
      ['published', 'cancelled', null],
    ]);
  });

  it('I-1: cancel during episode.grabbed is never resurrected by the audit transition', async () => {
    const publisher = new HookedPublisher();
    const { app, db } = await bootApp({
      publisher,
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    const { release } = await seedRelease(db);
    publisher.onPublished = async (topic, payload) => {
      if (topic !== 'episode.grabbed') return;
      const { download_id: id } = payload as { download_id: string };
      await db.queue.transition(id, 'cancelled', { lastError: 'cancelled_by_user' });
    };

    const grabbed = await postGrab(app, { releaseId: release.id }).expect(202);
    const id = (grabbed.body as { id: string }).id;

    expect(publisher.calls.map((call) => call.topic)).toEqual([
      'download.queued',
      'episode.grabbed',
    ]);
    await expect(db.queue.findById(id)).resolves.toMatchObject({
      state: 'cancelled',
      lastError: 'cancelled_by_user',
    });
    const transitions = await db.queue.listTransitions(id);
    expect(
      transitions.map((transition) => [transition.from, transition.to, transition.eventId]),
    ).toEqual([
      [null, 'queued', null],
      ['queued', 'published', 100],
      ['published', 'cancelled', null],
    ]);
    const [outbox] = await outboxRows(db);
    expect(outbox).toMatchObject({ state: 'delivered', hub_event_id: 100 });
  });

  it('I-2: retry rolls failed→queued and the failed-outbox rearm back together on a write failure', async () => {
    const { app, db, publisher } = await bootApp({
      publisher: new GrabPublisher().setDownAll(),
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    const id = 'retry-atomic-1';
    await seedFailedOutbox(db, id, 'outbox-atomic-1');
    const beforeItem = await db.queue.findById(id);
    const [beforeOutbox] = await outboxRows(db);
    const beforeTransitions = await db.queue.listTransitions(id);
    await db.knex.raw(
      "CREATE TRIGGER outbox_retry_fail BEFORE UPDATE ON queue_outbox WHEN NEW.origin = 'retry' BEGIN SELECT RAISE(ABORT, 'injected outbox failure'); END",
    );

    await request(app.getHttpServer()).post(`/api/v1/queue/${id}/retry`).expect(500);

    await expect(db.queue.findById(id)).resolves.toMatchObject({
      state: 'failed',
      attempts: beforeItem?.attempts,
      lastError: beforeItem?.lastError,
    });
    await expect(db.queue.listTransitions(id)).resolves.toEqual(beforeTransitions);
    expect((await outboxRows(db))[0]).toMatchObject({
      id: beforeOutbox?.id,
      state: 'failed',
      origin: 'grab',
      attempts: beforeOutbox?.attempts,
      last_error: beforeOutbox?.last_error,
    });
    expect(publisher.calls).toHaveLength(0);

    await db.knex.raw('DROP TRIGGER outbox_retry_fail');
    const retried = await request(app.getHttpServer())
      .post(`/api/v1/queue/${id}/retry`)
      .expect(202);
    expect(retried.body).toMatchObject({
      id,
      state: 'queued',
      attempts: 1,
      lastError: 'hub_unavailable',
    });
    expect((await outboxRows(db))[0]).toMatchObject({
      id: beforeOutbox?.id,
      state: 'pending',
      origin: 'retry',
      attempts: 1,
      last_error: 'hub_unavailable',
    });
  });

  it('I-2: retry rolls failed→queued back when creating a missing outbox fails', async () => {
    const { app, db } = await bootApp({
      publisher: new GrabPublisher().setDownAll(),
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });
    const { release } = await seedRelease(db);
    const id = 'retry-atomic-missing';
    const item = await db.queue.create({
      id,
      seriesId: release.seriesId,
      releaseId: release.id,
      season: 1,
      episodes: [1],
      magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
      infoHash: INFO_HASH,
    });
    await db.queue.transition(item.id, 'failed', { lastError: 'target_exists' });
    const beforeTransitions = await db.queue.listTransitions(id);
    await db.knex.raw(
      "CREATE TRIGGER outbox_retry_insert_fail BEFORE INSERT ON queue_outbox WHEN NEW.origin = 'retry' BEGIN SELECT RAISE(ABORT, 'injected outbox insert failure'); END",
    );

    await request(app.getHttpServer()).post(`/api/v1/queue/${id}/retry`).expect(500);

    await expect(db.queue.findById(id)).resolves.toMatchObject({
      state: 'failed',
      attempts: item.attempts,
      lastError: 'target_exists',
    });
    await expect(db.queue.listTransitions(id)).resolves.toEqual(beforeTransitions);
    await expect(outboxRows(db)).resolves.toEqual([]);

    await db.knex.raw('DROP TRIGGER outbox_retry_insert_fail');
    await request(app.getHttpServer()).post(`/api/v1/queue/${id}/retry`).expect(202);
    await expect(db.queue.findById(id)).resolves.toMatchObject({
      state: 'queued',
      attempts: 1,
      lastError: 'hub_unavailable',
    });
    const [created] = await outboxRows(db);
    expect(created).toMatchObject({
      queue_item_id: id,
      idempotency_key: id,
      state: 'pending',
      origin: 'retry',
      attempts: 1,
      last_error: 'hub_unavailable',
    });
  });

  it('I-2: boot reconciles any queued row without pending/delivered/cancelled outbox', async () => {
    const temp = await createTempDatabase();
    tempDirs.push(temp.dir);
    const { series, release } = await seedRelease(temp.context);
    await temp.context.outbox.enqueueWithQueueItem(
      {
        id: 'reconcile-failed-outbox',
        seriesId: series.id,
        releaseId: release.id,
        season: 1,
        episodes: [1],
        magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
        infoHash: INFO_HASH,
      },
      (queued) => ({ download_id: queued.id, episodes: queued.episodes }),
      { outboxId: 'outbox-reconcile-failed', origin: 'grab', at: '2026-12-19T03:00:00.000Z' },
    );
    await temp.context.knex('queue_outbox').where('id', 'outbox-reconcile-failed').update({
      state: 'failed',
      attempts: 3,
      last_status: 0,
      last_error: 'max_attempts_exhausted',
    });
    await temp.context.queue.create({
      id: 'reconcile-no-outbox',
      seriesId: series.id,
      releaseId: release.id,
      season: 1,
      episodes: [1],
      magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
      infoHash: INFO_HASH,
    });
    await temp.context.queue.create({
      id: 'reconcile-broken',
      seriesId: series.id,
      releaseId: null,
      season: 1,
      episodes: [1],
      magnet: null,
      torrentUrl: null,
      infoHash: null,
    });
    await temp.context.close();

    const publisher = new GrabPublisher().setDownAll();
    const { db } = await bootApp({
      dbPath: temp.path,
      publisher,
      env: { OUTBOX_RETRY_BASE_MS: '600000', OUTBOX_RETRY_MAX_MS: '600000' },
    });

    const rows = await outboxRows(db);
    expect(rows).toHaveLength(2);
    const reused = rows.find((row) => row.queue_item_id === 'reconcile-failed-outbox');
    expect(reused).toMatchObject({
      id: 'outbox-reconcile-failed',
      state: 'pending',
      origin: 'grab',
      attempts: 1,
      last_error: 'hub_unavailable',
      hub_event_id: null,
    });
    const created = rows.find((row) => row.queue_item_id === 'reconcile-no-outbox');
    expect(created).toMatchObject({
      idempotency_key: 'reconcile-no-outbox',
      state: 'pending',
      origin: 'grab',
      attempts: 1,
      last_error: 'hub_unavailable',
    });
    await expect(db.queue.findById('reconcile-failed-outbox')).resolves.toMatchObject({
      state: 'queued',
      lastError: 'hub_unavailable',
    });
    await expect(db.queue.findById('reconcile-no-outbox')).resolves.toMatchObject({
      state: 'queued',
      lastError: 'hub_unavailable',
    });
    await expect(db.queue.findById('reconcile-broken')).resolves.toMatchObject({
      state: 'failed',
      lastError: 'hub_unavailable',
    });
    await expect(db.outbox.findByQueueItemId('reconcile-broken')).resolves.toBeNull();
    const brokenTransitions = await db.queue.listTransitions('reconcile-broken');
    expect(brokenTransitions.at(-1)).toMatchObject({
      from: 'queued',
      to: 'failed',
      eventId: null,
    });
    expect(publisher.calls.filter((call) => call.topic === 'download.queued')).toHaveLength(2);
    expect(publisher.calls.some((call) => call.topic === 'episode.grabbed')).toBe(false);
  });

  it('M-3: retry with the hub still down stays pending/origin=retry and delivers automatically later', async () => {
    const publisher = new GrabPublisher().setDownAll();
    const { app, db } = await bootApp({
      publisher,
      env: {
        OUTBOX_RETRY_BASE_MS: '25',
        OUTBOX_RETRY_MAX_MS: '1000',
        OUTBOX_MAX_ATTEMPTS: '5',
      },
    });
    const id = 'retry-auto-1';
    await seedFailedOutbox(db, id, 'outbox-retry-auto');

    const retried = await request(app.getHttpServer())
      .post(`/api/v1/queue/${id}/retry`)
      .expect(202);
    expect(retried.body).toMatchObject({
      id,
      state: 'queued',
      attempts: 1,
      lastError: 'hub_unavailable',
    });
    const [pending] = await outboxRows(db);
    expect(pending).toMatchObject({
      id: 'outbox-retry-auto',
      queue_item_id: id,
      idempotency_key: id,
      state: 'pending',
      origin: 'retry',
      attempts: 1,
      last_status: 0,
      last_error: 'hub_unavailable',
      hub_event_id: null,
      delivered_at: null,
    });
    expect(Date.parse(pending?.next_attempt_at ?? '')).toBeGreaterThan(
      Date.parse(pending?.updated_at ?? ''),
    );
    expect(publisher.calls.filter((call) => call.topic === 'download.queued')).toHaveLength(1);

    publisher.setUp();
    await waitFor(async () => {
      const [row] = await outboxRows(db);
      const item = await db.queue.findById(id);
      return row?.state === 'delivered' && item?.lastError === null;
    });

    const [delivered] = await outboxRows(db);
    expect(delivered).toMatchObject({
      id: 'outbox-retry-auto',
      queue_item_id: id,
      idempotency_key: id,
      state: 'delivered',
      origin: 'retry',
      attempts: 1,
      hub_event_id: 100,
      last_error: null,
    });
    expect(delivered?.delivered_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    await expect(db.queue.findById(id)).resolves.toMatchObject({
      state: 'queued',
      attempts: 1,
      lastError: null,
    });
    const queuedCalls = publisher.calls.filter((call) => call.topic === 'download.queued');
    expect(queuedCalls).toHaveLength(2);
    expect(queuedCalls.every((call) => call.options.idempotencyKey === id)).toBe(true);
    expect(publisher.calls.some((call) => call.topic === 'episode.grabbed')).toBe(false);
    const transitions = await db.queue.listTransitions(id);
    expect(
      transitions.map((transition) => [transition.from, transition.to, transition.eventId]),
    ).toEqual([
      [null, 'queued', null],
      ['queued', 'failed', null],
      ['failed', 'queued', null],
      ['queued', 'queued', null],
      ['queued', 'queued', 100],
    ]);
    await expect(db.queue.count()).resolves.toBe(1);
    await expect(outboxRows(db)).resolves.toHaveLength(1);
  });
});
