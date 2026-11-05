import 'reflect-metadata';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import { QueueStreamService } from './queue.stream.service.js';
import type { ProgressEnvelopeDto, QueueStreamFrame } from './queue.stream.service.js';

/**
 * T24.1 service coverage against a real local HTTP hub: one fetch is shared by every viewer, the
 * last snapshot survives an empty viewer set, a bad sample never reaches a screen, a failure is
 * reported and retried, and the last unsubscribe actually aborts the upstream reader.
 */

interface FakeHub {
  readonly url: string;
  readonly requests: number;
  readonly closedResponses: number;
  readonly responses: ServerResponse[];
  send(text: string): void;
  close(): Promise<void>;
}

const createHub = async (options: { failFirst?: number } = {}): Promise<FakeHub> => {
  let requests = 0;
  let closedResponses = 0;
  const responses: ServerResponse[] = [];
  const server: Server = createServer((_request, response) => {
    requests += 1;
    if (requests <= (options.failFirst ?? 0)) {
      response.writeHead(503, { 'content-type': 'text/plain' });
      response.end('unavailable');
      return;
    }
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    response.write('event: ready\ndata: {}\n\n');
    responses.push(response);
    response.on('close', () => {
      closedResponses += 1;
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    get requests() {
      return requests;
    },
    get closedResponses() {
      return closedResponses;
    },
    responses,
    send(text: string) {
      for (const response of responses) response.write(text);
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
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

const ENVELOPE = {
  topic: 'download.progress',
  seq: 41,
  received_em: '2026-11-04T00:01:00.000Z',
  payload: {
    event: 'download.progress',
    source: 'transmission',
    sampled_at: '2026-11-04T00:01:00.000Z',
    count: 1,
    torrents: [
      {
        info_hash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
        name: 'fixture',
        percent: 42.7,
        rate_download: 1_250_000,
        rate_upload: 34_000,
        eta_seconds: 3600,
        status: 4,
        left_bytes: 600,
        total_bytes: 1000,
        downloaded_bytes: 400,
        download_dir: '/downloads/anime',
        error: 0,
        error_string: '',
      },
    ],
  },
};

const message = (envelope: unknown): string =>
  `event: message\nid: ${(envelope as { seq: number }).seq}\ndata: ${JSON.stringify(envelope)}\n\n`;

const isProgress = (
  frame: QueueStreamFrame,
): frame is Extract<QueueStreamFrame, { event: 'progress' }> => frame.event === 'progress';

const hubs: FakeHub[] = [];
const unsubscribers: (() => void)[] = [];

const track = (hub: FakeHub): FakeHub => {
  hubs.push(hub);
  return hub;
};

afterEach(async () => {
  for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
  for (const hub of hubs.splice(0)) await hub.close();
});

const createService = (hub: FakeHub): QueueStreamService =>
  new QueueStreamService(loadConfig({ HUB_URL: hub.url }));

describe('QueueStreamService', () => {
  it('opens one upstream fetch for every viewer and broadcasts the sample to both', async () => {
    const hub = track(await createHub());
    const service = createService(hub);
    const first: QueueStreamFrame[] = [];
    const second: QueueStreamFrame[] = [];

    unsubscribers.push(service.subscribe((frame) => first.push(frame)));
    unsubscribers.push(service.subscribe((frame) => second.push(frame)));

    await waitFor(() => hub.responses.length === 1);
    expect(hub.requests).toBe(1);
    await waitFor(() => first.some((frame) => frame.event === 'hub' && frame.state === 'live'));
    expect(first[0]).toEqual({ event: 'hub', state: 'live', attempts: 0 });

    hub.send(message(ENVELOPE));
    await waitFor(() => first.some(isProgress) && second.some(isProgress));

    expect(hub.requests).toBe(1);
    expect(first.filter(isProgress)).toHaveLength(1);
    expect(second.filter(isProgress)).toHaveLength(1);
    expect(first.find(isProgress)).toMatchObject({
      event: 'progress',
      envelope: { topic: 'download.progress', seq: 41, receivedAt: ENVELOPE.received_em },
    });
    expect(service.lastSnapshot()).toMatchObject({
      seq: 41,
      payload: {
        source: 'transmission',
        torrents: [{ infoHash: 'abcdef0123456789abcdef0123456789abcdef01' }],
      },
    });
  });

  it('keeps the last snapshot after the last unsubscribe and serves a later viewer', async () => {
    const hub = track(await createHub());
    const service = createService(hub);
    const unsubscribe = service.subscribe(() => undefined);
    unsubscribers.push(unsubscribe);

    await waitFor(() => hub.responses.length === 1);
    hub.send(message(ENVELOPE));
    await waitFor(() => service.lastSnapshot() !== null);

    unsubscribe();
    await waitFor(() => hub.closedResponses === 1);
    const snapshot: ProgressEnvelopeDto | null = service.lastSnapshot();
    expect(snapshot).toMatchObject({ seq: 41 });

    const frames: QueueStreamFrame[] = [];
    unsubscribers.push(service.subscribe((frame) => frames.push(frame)));

    await waitFor(() => hub.requests === 2 && hub.responses.length === 2);
    expect(service.lastSnapshot()).toBe(snapshot);
    await waitFor(() => frames.some((frame) => frame.event === 'hub' && frame.state === 'live'));
  });

  it('drops an unparseable frame and an invalid sample without losing the last good one', async () => {
    const hub = track(await createHub());
    const service = createService(hub);
    const frames: QueueStreamFrame[] = [];
    unsubscribers.push(service.subscribe((frame) => frames.push(frame)));

    await waitFor(() => hub.responses.length === 1);
    hub.send('event: message\nid: 1\ndata: not json\n\n');
    hub.send(
      message({
        topic: 'download.progress',
        seq: 7,
        received_em: '2026-11-04T00:02:00.000Z',
        payload: {
          event: 'download.progress',
          torrents: [{ name: 'no hash', percent: 10 }],
        },
      }),
    );
    await delay(100);

    expect(frames.filter(isProgress)).toHaveLength(0);
    expect(service.lastSnapshot()).toBeNull();

    hub.send(message(ENVELOPE));
    await waitFor(() => service.lastSnapshot() !== null);
    expect(frames.filter(isProgress)).toHaveLength(1);
  });

  it('reports hub reconnecting and retries after a transport error', async () => {
    const hub = track(await createHub({ failFirst: 1 }));
    const service = createService(hub);
    const frames: QueueStreamFrame[] = [];
    unsubscribers.push(service.subscribe((frame) => frames.push(frame)));

    await waitFor(() =>
      frames.some(
        (frame) => frame.event === 'hub' && frame.state === 'reconnecting' && frame.attempts === 1,
      ),
    );
    expect(hub.requests).toBe(1);

    await waitFor(() => hub.requests === 2, 5000);
    await waitFor(
      () => frames.some((frame) => frame.event === 'hub' && frame.state === 'live'),
      5000,
    );

    expect(
      frames.filter((frame) => frame.event === 'hub' && frame.state === 'reconnecting'),
    ).toHaveLength(1);
    expect(hub.responses).toHaveLength(1);
  });

  it('aborts the upstream reader when the last viewer leaves', async () => {
    const hub = track(await createHub());
    const service = createService(hub);
    const unsubscribe = service.subscribe(() => undefined);
    unsubscribers.push(unsubscribe);

    await waitFor(() => hub.responses.length === 1);

    unsubscribe();
    await waitFor(() => hub.closedResponses === 1);
    await delay(150);

    expect(hub.requests).toBe(1);
  });
});
