import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { DeliveryVerifier } from '@ravileal/anime-tracker-event-hub';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TorrentWatchdogService } from './torrent-watchdog.service.js';
import type { WatchdogTick } from './torrent-watchdog.service.js';
import { TorrentWatchdogSubscriber } from './torrent-watchdog.subscriber.js';

/**
 * T28.5 — the hub tick reaches the watchdog through the same signed-webhook contract as every other
 * subscriber, and the delivery answer carries the pass counters (the hub dashboard reads them).
 * A skipped pass still answers 200: a retried tick must not become a second probe of the same row.
 */

const TICK: WatchdogTick = { ok: true, skipped: false, inFlight: 2, probed: 2, swaps: 0 };

let app: INestApplication;
let watchdog: { tick: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  watchdog = { tick: vi.fn(async () => ({ ...TICK })) };
  const moduleRef = await Test.createTestingModule({
    controllers: [TorrentWatchdogSubscriber],
    providers: [
      { provide: DeliveryVerifier, useValue: { enabled: false, verify: () => true } },
      { provide: TorrentWatchdogService, useValue: watchdog },
    ],
  }).compile();
  app = moduleRef.createNestApplication();
  await app.init();
});

afterEach(async () => {
  await app.close();
});

const deliver = () =>
  request(app.getHttpServer())
    .post('/api/v1/events/torrent.watchdog.tick')
    .set('X-Event-Hub-Event', '77')
    .send({ reason: 'schedule' });

describe('POST /api/v1/events/torrent.watchdog.tick (T28.5)', () => {
  it('runs a pass and answers its counters', async () => {
    const response = await deliver();

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject(TICK);
    expect(watchdog.tick).toHaveBeenCalledTimes(1);
  });

  it('answers skipped without failing the delivery', async () => {
    watchdog.tick.mockResolvedValue({ ...TICK, skipped: true, probed: 0 });

    const response = await deliver();

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ skipped: true, probed: 0 });
  });

  it('rejects a delivery with no hub event header', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/events/torrent.watchdog.tick')
      .send({ reason: 'schedule' });

    expect(response.status).toBe(400);
    expect(watchdog.tick).not.toHaveBeenCalled();
  });
});
