import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { DeliveryVerifier } from '@ravileal/anideck-event-hub';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import { openDatabase } from '../db/index.js';
import type { DatabaseContext } from '../db/index.js';
import type { Series } from '../db/types.js';
import type { ImporterPort } from './importer.port.js';
import { QueueEventService } from './queue.events.js';
import { QueueLifecycleService } from './queue.lifecycle.js';
import { QueueReadService } from './queue.reads.js';
import { QueueService } from './queue.service.js';
import { SubtitleStatusController } from './subtitle-status.controller.js';
import type { TransmissionPort } from './transmission.port.js';

/**
 * T26.1 — the api's side of `subtitle.status`, end to end through the HTTP route.
 *
 * The translator publishes the file it worked on, never a download id, so the subscriber has to walk
 * back: library file → episode → the newest queue row covering it. These tests drive that whole
 * path against a real (temporary) database: a known file records the delivery, an unknown file still
 * answers 200 and records nothing (the hub retries any non-2xx forever), and a second delivery of the
 * same file rewrites the row instead of duplicating it.
 */

let context: DatabaseContext;
let app: INestApplication;

const LIBRARY_FILE = '/library/Show/Show - S01E01.mkv';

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

/** One tracked series with an imported episode and the queue row that produced the file. */
const seed = async (): Promise<{ series: Series; downloadId: string }> => {
  const series = await context.series.create({
    anilistId: 300_001,
    titleRomaji: 'Yagate Kimi ni Naru',
    format: 'TV',
    rootFolder: '/library/Show',
  });
  const episodes = await context.episodes.createMany(series.id, [
    { season: 1, number: 1 },
    { season: 1, number: 2 },
  ]);
  const first = episodes.find((episode) => episode.number === 1);
  if (first === undefined) throw new Error('episode was not materialised');

  const item = await context.queue.create({ seriesId: series.id, episodes: [1, 2] });
  await context.queue.transition(item.id, 'imported', {});
  await context.episodes.saveFile({
    episodeId: first.id,
    path: LIBRARY_FILE,
    size: 1_400_000_000,
    quality: '1080p',
  });

  return { series, downloadId: item.id };
};

const deliver = (payload: Record<string, unknown>) =>
  request(app.getHttpServer())
    .post('/api/v1/events/subtitle.status')
    .set('X-Event-Hub-Event', '42')
    .send(payload);

const recorded = async (): Promise<Record<string, unknown>[]> =>
  context.knex('queue_item_translations').select('*').orderBy('file', 'asc');

beforeEach(async () => {
  context = await openDatabase({ path: ':memory:', migrate: true });
  const reads = new QueueReadService({
    queue: context.queue,
    releases: context.releases,
    series: context.series,
  });
  const queue = new QueueService(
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
  const moduleRef = await Test.createTestingModule({
    controllers: [SubtitleStatusController],
    providers: [
      { provide: DeliveryVerifier, useValue: { enabled: false, verify: () => true } },
      { provide: QueueService, useValue: queue },
    ],
  }).compile();
  app = moduleRef.createNestApplication();
  await app.init();
});

afterEach(async () => {
  await app.close();
  await context.close();
});

describe('POST /api/v1/events/subtitle.status (T26.1)', () => {
  it('records the delivery of a file the tracker imported', async () => {
    const { downloadId } = await seed();

    const response = await deliver({ status: 'ok', file: LIBRARY_FILE, seconds: 12.3 });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, recorded: true });
    const rows = await recorded();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      download_id: downloadId,
      status: 'ok',
      reason: null,
      file: LIBRARY_FILE,
    });
    expect(String(rows[0]?.translated_at)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('accepts the path field and matches the file by basename', async () => {
    const { downloadId } = await seed();

    // The translator sees the library under another mount, so only the name matches.
    const response = await deliver({ status: 'skipped', path: '/animes/Show/Show - S01E01.mkv' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, recorded: true });
    const rows = await recorded();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ download_id: downloadId, status: 'skipped', reason: null });
  });

  it('answers 200 and records nothing for a file the tracker never imported', async () => {
    await seed();

    const response = await deliver({ status: 'ok', file: '/animes/Show/Show - S01E09.mkv' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, recorded: false });
    expect(await recorded()).toHaveLength(0);
  });

  it('answers 200 without recording when the delivery names no file at all', async () => {
    await seed();

    const response = await deliver({ status: 'failure', reason: 'no_subtitle_track' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, recorded: false });
    expect(await recorded()).toHaveLength(0);
  });

  it('updates the row on a re-delivery of the same file instead of inserting a second one', async () => {
    const { downloadId } = await seed();

    await deliver({ status: 'ok', file: LIBRARY_FILE, seconds: 12.3 });
    const response = await deliver({
      status: 'failure',
      file: LIBRARY_FILE,
      reason: 'ffmpeg_exit_1',
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, recorded: true });
    const rows = await recorded();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      download_id: downloadId,
      status: 'failure',
      reason: 'ffmpeg_exit_1',
      file: LIBRARY_FILE,
    });
  });

  it('rejects a delivery with no hub event header', async () => {
    await seed();

    const response = await request(app.getHttpServer())
      .post('/api/v1/events/subtitle.status')
      .send({ status: 'ok', file: LIBRARY_FILE });

    expect(response.status).toBe(400);
    expect(await recorded()).toHaveLength(0);
  });
});
