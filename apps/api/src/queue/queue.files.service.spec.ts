import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type {
  AppTopic,
  EventPublisherPort,
  PublishOptions,
  PublishResult,
} from '@ravileal/anime-tracker-event-hub';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import { QueueFilesController } from './queue.files.controller.js';
import { QueueFilesService } from './queue.files.service.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TorrentFile, TransmissionPort } from './transmission.port.js';
import { TransmissionUnavailableError } from './transmission.client.js';

/**
 * T9.20 route acceptance: `GET/POST /api/v1/queue/:id/files` against the real controller and
 * service, with the queue repository, the Transmission port and the hub publisher replaced by
 * in-memory fakes. The api must never call `selectFiles` on the request path — the fake records
 * that and every selection test asserts it stayed empty.
 */

const QUEUE_ID = '11111111-2222-3333-4444-555555555555';
const INFO_HASH = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';

class FakeQueueRepository {
  constructor(private readonly item: { id: string; infoHash: string | null } | null) {}

  async findById(id: string): Promise<unknown> {
    return this.item !== null && this.item.id === id ? this.item : null;
  }
}

class FakeTransmission implements TransmissionPort {
  readonly selected: { infoHash: string; wanted: readonly number[] }[] = [];

  constructor(private readonly answer: TorrentFile[] | Error) {}

  async listFiles(): Promise<TorrentFile[]> {
    if (this.answer instanceof Error) throw this.answer;
    return this.answer;
  }

  /** The files route never asks which torrents exist; the port requires the method (T-orphan). */
  async listTorrentHashes(): Promise<string[]> {
    return [];
  }

  async removeTorrent(): Promise<void> {
    // The files route never removes a torrent; the fake only satisfies the port (T25.1).
  }

  async stopTorrent(): Promise<void> {
    // Pause/resume are T43; the files route never stops a torrent.
  }

  async startTorrent(): Promise<void> {
    // Pause/resume are T43; the files route never starts a torrent.
  }

  async moveToTop(): Promise<boolean> {
    // Jump is T-jumpq; the files route never moves a torrent.
    return true;
  }

  async selectFiles(infoHash: string, wanted: readonly number[]): Promise<void> {
    this.selected.push({ infoHash, wanted });
  }
}

interface PublishCall {
  topic: AppTopic;
  payload: unknown;
  options: PublishOptions;
}

class FakePublisher implements EventPublisherPort {
  readonly calls: PublishCall[] = [];

  constructor(private readonly answer: PublishResult | Error = { eventId: 42, status: 202 }) {}

  async publish<T>(topic: AppTopic, payload: T, options: PublishOptions): Promise<PublishResult> {
    this.calls.push({ topic, payload, options });
    if (this.answer instanceof Error) throw this.answer;
    return this.answer;
  }
}

const files = (): TorrentFile[] => [
  { index: 2, name: 'ep 03.mkv', size: 300, bytesCompleted: 0, wanted: true },
  { index: 0, name: 'ep 01.mkv', size: 100, bytesCompleted: 100, wanted: false },
  { index: 1, name: 'ep 02.mkv', size: 200, bytesCompleted: 0, wanted: true },
];

interface Harness {
  app: NestExpressApplication;
  transmission: FakeTransmission;
  publisher: FakePublisher;
}

const openApps: NestExpressApplication[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (
  options: {
    item?: { id: string; infoHash: string | null } | null;
    files?: TorrentFile[] | Error;
    publish?: PublishResult | Error;
  } = {},
): Promise<Harness> => {
  const queue = new FakeQueueRepository(
    options.item === undefined ? { id: QUEUE_ID, infoHash: INFO_HASH } : options.item,
  );
  const transmission = new FakeTransmission(options.files ?? files());
  const publisher = new FakePublisher(options.publish);

  const moduleRef = await Test.createTestingModule({
    controllers: [QueueFilesController],
    providers: [
      QueueFilesService,
      { provide: QUEUE_REPOSITORY, useValue: queue as unknown as QueueRepository },
      { provide: TRANSMISSION_PORT, useValue: transmission },
      { provide: EVENT_PUBLISHER, useValue: publisher },
    ],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  await app.init();
  openApps.push(app);
  return { app, transmission, publisher };
};

const getFiles = (app: NestExpressApplication) =>
  request(app.getHttpServer()).get(`/api/v1/queue/${QUEUE_ID}/files`);

const postFiles = (app: NestExpressApplication, wanted: unknown) =>
  request(app.getHttpServer()).post(`/api/v1/queue/${QUEUE_ID}/files`).send({ wanted });

describe('GET /api/v1/queue/:id/files', () => {
  it('returns the live file list, index ascending, with the wanted flags', async () => {
    const { app, transmission } = await boot();

    const response = await getFiles(app).expect(200);

    expect(response.body).toEqual([
      { index: 0, name: 'ep 01.mkv', size: 100, bytesCompleted: 100, wanted: false },
      { index: 1, name: 'ep 02.mkv', size: 200, bytesCompleted: 0, wanted: true },
      { index: 2, name: 'ep 03.mkv', size: 300, bytesCompleted: 0, wanted: true },
    ]);
    expect(transmission.selected).toEqual([]);
  });

  it('answers 404 not_found for an unknown queue id', async () => {
    const { app } = await boot({ item: null });

    const response = await getFiles(app).expect(404);
    expect(response.body).toMatchObject({ error: 'not_found' });
  });

  it('answers 409 info_hash_missing when the row has no infohash', async () => {
    const { app } = await boot({ item: { id: QUEUE_ID, infoHash: null } });

    const response = await getFiles(app).expect(409);
    expect(response.body).toMatchObject({ error: 'info_hash_missing' });
  });

  it('answers 409 torrent_not_live when Transmission does not have the torrent', async () => {
    const { app } = await boot({ files: [] });

    const response = await getFiles(app).expect(409);
    expect(response.body).toMatchObject({ error: 'torrent_not_live' });
  });

  it('answers 502 transmission_unavailable on an RPC failure', async () => {
    const { app } = await boot({ files: new TransmissionUnavailableError('down') });

    const response = await getFiles(app).expect(502);
    expect(response.body).toMatchObject({ error: 'transmission_unavailable' });
  });
});

describe('POST /api/v1/queue/:id/files', () => {
  it('publishes download.files-selected sorted/unique and never calls selectFiles', async () => {
    const { app, transmission, publisher } = await boot();

    const response = await postFiles(app, [2, 0, 2]).expect(202);

    expect(response.body).toEqual({ downloadId: QUEUE_ID, files: [0, 2] });
    expect(transmission.selected).toEqual([]);
    expect(publisher.calls).toHaveLength(1);
    expect(publisher.calls[0]).toMatchObject({
      topic: 'download.files-selected',
      payload: {
        download_id: QUEUE_ID,
        info_hash: INFO_HASH.toLowerCase(),
        files: [0, 2],
      },
      options: { idempotencyKey: `${QUEUE_ID}:files:0-2` },
    });
  });

  it('uses a different idempotency key for a different selection', async () => {
    const { app, publisher } = await boot();

    await postFiles(app, [0]).expect(202);
    await postFiles(app, [1]).expect(202);

    expect(publisher.calls.map((call) => call.options.idempotencyKey)).toEqual([
      `${QUEUE_ID}:files:0`,
      `${QUEUE_ID}:files:1`,
    ]);
  });

  it.each([
    ['an empty array', []],
    ['a negative index', [-1]],
    ['a non-integer index', [1.5]],
    ['a string index', ['0']],
    ['a missing body', undefined],
    ['an index the torrent does not have', [3]],
  ])('answers 400 for %s', async (_label, wanted) => {
    const { app, publisher } = await boot();

    const response =
      wanted === undefined
        ? await request(app.getHttpServer()).post(`/api/v1/queue/${QUEUE_ID}/files`).expect(400)
        : await postFiles(app, wanted).expect(400);

    expect(response.body).toMatchObject({
      message: 'wanted must be a non-empty array of file indices',
    });
    expect(publisher.calls).toEqual([]);
  });

  it('answers 404 for an unknown queue id', async () => {
    const { app } = await boot({ item: null });

    const response = await postFiles(app, [0]).expect(404);
    expect(response.body).toMatchObject({ error: 'not_found' });
  });

  it('answers 409 info_hash_missing before publishing', async () => {
    const { app, publisher } = await boot({ item: { id: QUEUE_ID, infoHash: '' } });

    const response = await postFiles(app, [0]).expect(409);
    expect(response.body).toMatchObject({ error: 'info_hash_missing' });
    expect(publisher.calls).toEqual([]);
  });

  it('answers 409 torrent_not_live when Transmission does not have the torrent', async () => {
    const { app } = await boot({ files: [] });

    const response = await postFiles(app, [0]).expect(409);
    expect(response.body).toMatchObject({ error: 'torrent_not_live' });
  });

  it('answers 502 transmission_unavailable on an RPC failure', async () => {
    const { app } = await boot({ files: new TransmissionUnavailableError('down') });

    const response = await postFiles(app, [0]).expect(502);
    expect(response.body).toMatchObject({ error: 'transmission_unavailable' });
  });

  it('answers 502 hub_unavailable when the publish produces no event id', async () => {
    const { app } = await boot({ publish: { eventId: null, status: 0 } });

    const response = await postFiles(app, [1]).expect(502);
    expect(response.body).toMatchObject({ error: 'hub_unavailable' });
  });

  it('answers 502 hub_unavailable when the publisher throws', async () => {
    const { app } = await boot({ publish: new Error('boom') });

    const response = await postFiles(app, [1]).expect(502);
    expect(response.body).toMatchObject({ error: 'hub_unavailable' });
  });
});
