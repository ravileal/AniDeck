import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterEach, describe, expect, it } from 'vitest';
import { QUEUE_HTTP_CONTROLLERS } from '../app.module.js';
import { createSseParser } from '../common/sse.js';
import type { SseFrame } from '../common/sse.js';
import { QueueChangeNotifier } from './queue.change.notifier.js';
import { QueueService } from './queue.service.js';
import { QUEUE_STREAM_HINT, QueueStreamController } from './queue.stream.controller.js';
import { QueueStreamService } from './queue.stream.service.js';
import type {
  ProgressEnvelopeDto,
  QueueSnapshotDto,
  QueueStreamFrame,
} from './queue.stream.service.js';

/**
 * T24.1 route coverage over a real HTTP socket (the Nest app listens on port 0 and the client uses
 * `fetch`): headers, `ready` then `snapshot`, one forwarded `progress` frame, and the unsubscribe
 * that a closed client triggers. A fake service replaces the hub so frames are deterministic.
 */

const envelope = (seq: number): ProgressEnvelopeDto => ({
  topic: 'download.progress',
  seq,
  receivedAt: '2026-11-04T00:00:00.000Z',
  payload: {
    source: 'transmission',
    sampledAt: '2026-11-04T00:00:00.000Z',
    count: 1,
    torrents: [
      {
        infoHash: 'abcdef0123456789abcdef0123456789abcdef01',
        name: 'fixture',
        percent: 42.7,
        rateDownload: 1_250_000,
        rateUpload: 34_000,
        etaSeconds: 3600,
        status: 4,
        leftBytes: 600,
        totalBytes: 1000,
        downloadedBytes: 400,
        downloadDir: '/downloads/anime',
        error: 0,
        errorString: '',
      },
    ],
  },
});

const queueSnapshot = (revision: number): QueueSnapshotDto => ({
  revision,
  generatedAt: '2026-11-04T00:00:00.000Z',
  count: 1,
  items: [
    {
      id: '11111111-2222-3333-4444-555555555555',
      state: 'downloading',
      series: { id: 7, title: 'Yagate Kimi ni Naru' },
    } as unknown as QueueSnapshotDto['items'][number],
  ],
});

class FakeQueueStream {
  private sink: ((frame: QueueStreamFrame) => void) | null = null;
  private snapshot: ProgressEnvelopeDto | null;
  private rows: QueueSnapshotDto | null;
  unsubscribeCalls = 0;
  queueReads = 0;

  constructor(snapshot: ProgressEnvelopeDto | null, rows: QueueSnapshotDto | null = null) {
    this.snapshot = snapshot;
    this.rows = rows;
  }

  lastSnapshot(): ProgressEnvelopeDto | null {
    return this.snapshot;
  }

  async currentQueue(): Promise<QueueSnapshotDto | null> {
    this.queueReads += 1;
    return this.rows;
  }

  subscribe(sink: (frame: QueueStreamFrame) => void): () => void {
    this.sink = sink;
    return () => {
      this.unsubscribeCalls += 1;
      if (this.sink === sink) this.sink = null;
    };
  }

  get connected(): boolean {
    return this.sink !== null;
  }

  broadcast(frame: QueueStreamFrame): void {
    this.sink?.(frame);
  }
}

interface StreamClient {
  response: Response;
  frames: SseFrame[];
  abort(): void;
  done: Promise<void>;
}

const openStream = async (url: string): Promise<StreamClient> => {
  const controller = new AbortController();
  const response = await fetch(url, { signal: controller.signal });
  const body = response.body;
  if (body === null) throw new Error('the SSE response has no body');

  const frames: SseFrame[] = [];
  const parser = createSseParser((frame) => frames.push(frame));
  const decoder = new TextDecoder();
  const reader = body.getReader();
  const done = (async () => {
    try {
      for (;;) {
        const { done: finished, value } = await reader.read();
        if (finished) return;
        parser.push(decoder.decode(value, { stream: true }));
      }
    } catch {
      // Aborting the fetch tears the reader down; the test only asserts what arrived before that.
    }
  })();

  return {
    response,
    frames,
    abort: () => controller.abort(),
    done,
  };
};

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (predicate: () => boolean, timeoutMs = 4000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition was not met in time');
    await delay(5);
  }
};

interface Harness {
  fake: FakeQueueStream;
  url: string;
}

const openApps: NestExpressApplication[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (
  snapshot: ProgressEnvelopeDto | null,
  rows: QueueSnapshotDto | null = null,
): Promise<Harness> => {
  const fake = new FakeQueueStream(snapshot, rows);
  const moduleRef = await Test.createTestingModule({
    controllers: [QueueStreamController],
    providers: [{ provide: QueueStreamService, useValue: fake as unknown as QueueStreamService }],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  await app.listen(0, '127.0.0.1');
  openApps.push(app);

  const address = app.getHttpServer().address() as AddressInfo;
  return { fake, url: `http://127.0.0.1:${address.port}/api/v1/queue/stream` };
};

/**
 * Boots the same controllers AppModule registers, in the same order (`QUEUE_HTTP_CONTROLLERS`).
 * Stubbing `QueueService` makes every id unknown, so a request that reaches `:id` can only 404.
 */
const bootQueueRoutes = async (): Promise<{
  fake: FakeQueueStream;
  origin: string;
  notified: () => number;
}> => {
  const fake = new FakeQueueStream(null);
  let notified = 0;
  const queueStub = {
    refreshProgress: async (): Promise<{ requested: true }> => ({ requested: true }),
    list: async (): Promise<never[]> => [],
    detail: async (): Promise<never> => {
      throw new NotFoundException({ error: 'not_found' });
    },
    retry: async (): Promise<never> => {
      throw new NotFoundException({ error: 'not_found' });
    },
    cancel: async (): Promise<never> => {
      throw new NotFoundException({ error: 'not_found' });
    },
  };

  const moduleRef = await Test.createTestingModule({
    controllers: [...QUEUE_HTTP_CONTROLLERS],
    providers: [
      { provide: QueueStreamService, useValue: fake as unknown as QueueStreamService },
      { provide: QueueService, useValue: queueStub as unknown as QueueService },
      {
        provide: QueueChangeNotifier,
        useValue: {
          notify: (): void => {
            notified += 1;
          },
        },
      },
    ],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  await app.listen(0, '127.0.0.1');
  openApps.push(app);

  const address = app.getHttpServer().address() as AddressInfo;
  return { fake, origin: `http://127.0.0.1:${address.port}`, notified: () => notified };
};

describe('GET /api/v1/queue/stream', () => {
  it('answers text/event-stream and writes ready before the replayed snapshot', async () => {
    const snapshot = envelope(41);
    const { fake, url } = await boot(snapshot);
    const client = await openStream(url);

    await waitFor(() => client.frames.some((frame) => frame.event === 'snapshot'));
    await waitFor(() => fake.connected);

    expect(client.response.status).toBe(200);
    expect(client.response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(client.response.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(client.response.headers.get('connection')).toBe('keep-alive');
    expect(client.response.headers.get('x-accel-buffering')).toBe('no');

    const ready = client.frames.find((frame) => frame.event === 'ready');
    expect(ready?.data).toBe(
      JSON.stringify({
        subscription: ['download.progress'],
        hint: QUEUE_STREAM_HINT,
      }),
    );

    const snapshotFrame = client.frames.find((frame) => frame.event === 'snapshot');
    expect(snapshotFrame).toBeDefined();
    expect(JSON.parse(snapshotFrame?.data ?? '')).toEqual(snapshot);
    expect(client.frames.indexOf(ready as SseFrame)).toBeLessThan(
      client.frames.indexOf(snapshotFrame as SseFrame),
    );

    client.abort();
    await client.done;
    await waitFor(() => fake.unsubscribeCalls === 1);
    expect(fake.connected).toBe(false);
  });

  it('writes the queue rows on connect, after ready, and reads them once', async () => {
    const rows = queueSnapshot(3);
    const { fake, url } = await boot(envelope(41), rows);
    const client = await openStream(url);

    await waitFor(() => client.frames.some((frame) => frame.event === 'queue'));

    const ready = client.frames.find((frame) => frame.event === 'ready');
    const queueFrame = client.frames.find((frame) => frame.event === 'queue');
    expect(JSON.parse(queueFrame?.data ?? '')).toEqual(rows);
    expect(client.frames.indexOf(ready as SseFrame)).toBeLessThan(
      client.frames.indexOf(queueFrame as SseFrame),
    );
    expect(fake.queueReads).toBe(1);
    // Subscribed before the rows were read, so a change during the read is not lost.
    expect(fake.connected).toBe(true);

    client.abort();
    await client.done;
    await waitFor(() => fake.unsubscribeCalls === 1);
  });

  it('writes no queue frame when the list cannot be built', async () => {
    const { fake, url } = await boot(envelope(41), null);
    const client = await openStream(url);

    await waitFor(() => client.frames.some((frame) => frame.event === 'snapshot'));
    await waitFor(() => fake.connected);
    await delay(100);

    expect(client.frames.some((frame) => frame.event === 'queue')).toBe(false);

    client.abort();
    await client.done;
    await waitFor(() => fake.unsubscribeCalls === 1);
  });

  it('forwards a queue service frame as one queue event', async () => {
    const { fake, url } = await boot(null, null);
    const client = await openStream(url);
    await waitFor(() => fake.connected);

    const updated = queueSnapshot(9);
    fake.broadcast({ event: 'queue', snapshot: updated });
    await waitFor(() => client.frames.some((frame) => frame.event === 'queue'));

    expect(JSON.parse(client.frames.find((frame) => frame.event === 'queue')?.data ?? '')).toEqual(
      updated,
    );

    client.abort();
    await client.done;
    await waitFor(() => fake.unsubscribeCalls === 1);
  });

  it('forwards one service frame as one progress event and unsubscribes exactly once on close', async () => {
    const { fake, url } = await boot(envelope(41));
    const client = await openStream(url);
    await waitFor(() => fake.connected);

    const progress = envelope(42);
    fake.broadcast({ event: 'progress', envelope: progress });
    await waitFor(() => client.frames.some((frame) => frame.event === 'progress'));

    const forwarded = client.frames.filter((frame) => frame.event === 'progress');
    expect(forwarded).toHaveLength(1);
    expect(JSON.parse(forwarded[0]?.data ?? '')).toEqual(progress);

    client.abort();
    await client.done;
    await waitFor(() => fake.unsubscribeCalls === 1);
    await delay(100);
    expect(fake.unsubscribeCalls).toBe(1);
  });

  it('writes lag and hub service frames with their declared payloads', async () => {
    const { fake, url } = await boot(null);
    const client = await openStream(url);
    await waitFor(() => fake.connected);

    fake.broadcast({ event: 'lag', skipped: 3 });
    fake.broadcast({ event: 'hub', state: 'reconnecting', attempts: 2 });
    await waitFor(
      () =>
        client.frames.some((frame) => frame.event === 'lag') &&
        client.frames.some((frame) => frame.event === 'hub'),
    );

    expect(JSON.parse(client.frames.find((frame) => frame.event === 'lag')?.data ?? '')).toEqual({
      skipped: 3,
    });
    expect(JSON.parse(client.frames.find((frame) => frame.event === 'hub')?.data ?? '')).toEqual({
      state: 'reconnecting',
      attempts: 2,
    });

    client.abort();
    await client.done;
    await waitFor(() => fake.unsubscribeCalls === 1);
  });
});

/**
 * Regression for the live 404: with only `QueueStreamController` mounted the route always worked,
 * so this spec boots BOTH controllers in AppModule's declared order. Registering `:id` first makes
 * `GET /api/v1/queue/stream` answer 404 (the queue service sees id="stream"), which is exactly what
 * the old controller array did.
 */
describe('queue route registration order', () => {
  it('serves GET /api/v1/queue/stream as text/event-stream before :id can capture it', async () => {
    const { origin } = await bootQueueRoutes();
    const client = await openStream(`${origin}/api/v1/queue/stream`);

    expect(client.response.status).toBe(200);
    expect(client.response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');

    client.abort();
    await client.done;
  });

  it('announces the rows after an on-demand progress tick (T29.1)', async () => {
    const { origin, notified } = await bootQueueRoutes();
    const response = await fetch(`${origin}/api/v1/queue/refresh`, { method: 'POST' });

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ requested: true });
    expect(notified()).toBe(1);
  });

  it('still answers GET /api/v1/queue/:id with 404 for an unknown id', async () => {
    const { origin } = await bootQueueRoutes();
    const response = await fetch(`${origin}/api/v1/queue/not-a-uuid`);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
  });
});
