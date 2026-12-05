import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import {
  QUEUE_STREAM_HINT,
  QUEUE_STREAM_PING_MS,
  QueueStreamController,
} from './queue.stream.controller.js';
import type {
  ProgressEnvelopeDto,
  QueueSnapshotDto,
  QueueStreamFrame,
} from './queue.stream.service.js';
import type { QueueStreamService } from './queue.stream.service.js';

/**
 * The producer half of `contracts/http/sse-frames.v1.json` (T1.2): the exact bytes of every frame
 * family `GET /api/v1/queue/stream` writes, recorded from the real controller with a stubbed
 * upstream and a stubbed clock.
 *
 * The artifact is written by this spec, never by the consumer: `UPDATE_CONTRACT_FIXTURES=1` rewrites
 * it from the bytes the controller just produced, and a plain run deep-equals the recording against
 * the file. The web half (`apps/web/src/api/queueStream.contract.test.ts`) feeds the same bytes
 * through the browser parser, so renaming an event or a field fails on both sides instead of
 * blanking `/queue` with two green suites.
 */

const CONTRACT_PATH = new URL('../../../../contracts/http/sse-frames.v1.json', import.meta.url);

interface ContractFrame {
  /** `null` for the `: ping` keep-alive: a comment line has no event name and no data. */
  event: string | null;
  data: string | null;
  /** The bytes exactly as the controller wrote them, separators included. */
  raw: string;
}

interface ContractFile {
  version: number;
  endpoint: string;
  frames: ContractFrame[];
}

/**
 * Inputs the recorded bytes are a function of. They live here, not in the fixture: if the test read
 * its upstream from the artifact, a renamed field would travel through the controller unchanged and
 * the comparison would agree with itself.
 */
const CONTRACT_SNAPSHOT: ProgressEnvelopeDto = {
  topic: 'download.progress',
  seq: 41,
  receivedAt: '2026-11-04T12:00:00.000Z',
  payload: {
    source: 'transmission',
    sampledAt: '2026-11-04T12:00:00.000Z',
    count: 1,
    torrents: [
      {
        infoHash: 'abcdef0123456789abcdef0123456789abcdef01',
        name: '[Erai-raws] Yagate Kimi ni Naru - 01-02 [1080p]',
        percent: 42.7,
        rateDownload: 1_250_000,
        rateUpload: 34_000,
        etaSeconds: 3600,
        status: 4,
        leftBytes: 861_000_000,
        totalBytes: 1_500_000_000,
        downloadedBytes: 639_000_000,
        downloadDir: '/downloads/anime',
        error: 0,
        errorString: '',
      },
    ],
  },
};

const CONTRACT_PROGRESS: ProgressEnvelopeDto = {
  ...CONTRACT_SNAPSHOT,
  seq: 42,
  receivedAt: '2026-11-04T12:00:05.000Z',
  payload: {
    ...CONTRACT_SNAPSHOT.payload,
    sampledAt: '2026-11-04T12:00:05.000Z',
    torrents: [{ ...CONTRACT_SNAPSHOT.payload.torrents[0]!, percent: 45.2 }],
  },
};

const CONTRACT_ITEM: QueueItemDto = {
  id: '11111111-2222-3333-4444-555555555555',
  seriesId: 7,
  releaseId: 21,
  season: 1,
  episodes: [1, 2],
  state: 'downloading',
  phase: 'downloading',
  prepareError: null,
  attempts: 0,
  lastError: null,
  removedEpisodes: [],
  downloadRemovedAt: null,
  pausedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  chainId: '11111111-2222-3333-4444-555555555555',
  swap: null,
  createdAt: '2026-11-04T11:59:00.000Z',
  updatedAt: '2026-11-04T12:00:04.000Z',
  series: { id: 7, title: 'Yagate Kimi ni Naru' },
  source: {
    indexer: 'nyaa',
    title: '[Erai-raws] Yagate Kimi ni Naru - 01-02 [1080p]',
    pageUrl: 'https://nyaa.si/view/21',
    infoHash: 'abcdef0123456789abcdef0123456789abcdef01',
    size: 1_500_000_000,
    category: 'Anime',
  },
  timeline: [
    { state: 'queued', at: '2026-11-04T11:59:00.000Z' },
    { state: 'downloading', at: '2026-11-04T11:59:30.000Z' },
  ],
  files: [],
  translation: null,
};

const CONTRACT_QUEUE: QueueSnapshotDto = {
  revision: 7,
  generatedAt: '2026-11-04T12:00:05.000Z',
  count: 1,
  items: [CONTRACT_ITEM],
};

const readContract = (): ContractFile =>
  JSON.parse(readFileSync(CONTRACT_PATH, 'utf8')) as ContractFile;

const writeContract = (file: ContractFile): void => {
  mkdirSync(dirname(fileURLToPath(CONTRACT_PATH)), { recursive: true });
  writeFileSync(CONTRACT_PATH, `${JSON.stringify(file, null, 2)}\n`);
};

/** One written chunk back into `event`/`data`/`raw`; a comment keeps the two fields `null`. */
const splitFrame = (raw: string): ContractFrame => {
  if (raw.startsWith(':')) return { event: null, data: null, raw };
  const [event = '', data = ''] = raw.split('\n');
  return { event: event.slice('event: '.length), data: data.slice('data: '.length), raw };
};

interface StubResponse {
  chunks: string[];
  headers: Map<string, string>;
  readonly ended: boolean;
  setHeader(name: string, value: string): void;
  flushHeaders(): void;
  write(chunk: string): boolean;
  end(): void;
}

const stubResponse = (): StubResponse => {
  const chunks: string[] = [];
  const headers = new Map<string, string>();
  let ended = false;
  return {
    chunks,
    headers,
    get ended(): boolean {
      return ended;
    },
    setHeader: (name: string, value: string): void => {
      headers.set(name.toLowerCase(), value);
    },
    flushHeaders: (): void => {},
    write: (chunk: string): boolean => {
      chunks.push(chunk);
      return true;
    },
    end: (): void => {
      ended = true;
    },
  };
};

const stubRequest = (): { request: Request; close: () => void } => {
  const listeners = new Set<() => void>();
  const request = {
    on: (name: string, listener: () => void): void => {
      if (name === 'close') listeners.add(listener);
    },
  } as unknown as Request;
  return { request, close: () => listeners.forEach((listener) => listener()) };
};

/** The controller's whole upstream surface: last sample, one rows read, one sink. */
class ContractUpstream {
  private sink: ((frame: QueueStreamFrame) => void) | null = null;
  unsubscribeCalls = 0;

  constructor(
    private readonly snapshot: ProgressEnvelopeDto,
    private readonly rows: QueueSnapshotDto,
  ) {}

  lastSnapshot(): ProgressEnvelopeDto {
    return this.snapshot;
  }

  async currentQueue(): Promise<QueueSnapshotDto> {
    return this.rows;
  }

  subscribe(sink: (frame: QueueStreamFrame) => void): () => void {
    this.sink = sink;
    return () => {
      this.unsubscribeCalls += 1;
      if (this.sink === sink) this.sink = null;
    };
  }

  broadcast(frame: QueueStreamFrame): void {
    this.sink?.(frame);
  }

  get connected(): boolean {
    return this.sink !== null;
  }
}

interface ContractSession {
  upstream: ContractUpstream;
  response: StubResponse;
  close: () => void;
}

/** One connection, in the order a viewer produces it: connect, relay frames, the 15 s ping. */
const runSession = async (): Promise<ContractSession> => {
  const upstream = new ContractUpstream(CONTRACT_SNAPSHOT, CONTRACT_QUEUE);
  const controller = new QueueStreamController(upstream as unknown as QueueStreamService);
  const response = stubResponse();
  const { request, close } = stubRequest();

  await controller.open(request, response as unknown as Response);

  upstream.broadcast({ event: 'progress', envelope: CONTRACT_PROGRESS });
  upstream.broadcast({ event: 'lag', skipped: 3 });
  upstream.broadcast({ event: 'hub', state: 'reconnecting', attempts: 2 });
  vi.advanceTimersByTime(QUEUE_STREAM_PING_MS);

  return { upstream, response, close };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('contracts/http/sse-frames.v1.json', () => {
  it('records every frame family byte for byte, in the order the controller writes them', async () => {
    vi.useFakeTimers();

    const { upstream, response, close } = await runSession();
    const frames = response.chunks.map(splitFrame);

    if (process.env.UPDATE_CONTRACT_FIXTURES === '1') {
      writeContract({ version: 1, endpoint: 'GET /api/v1/queue/stream', frames });
    }

    expect(frames).toEqual(readContract().frames);
    expect(frames.map((frame) => frame.event)).toEqual([
      'ready',
      'snapshot',
      'queue',
      'progress',
      'lag',
      'hub',
      null,
    ]);

    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(response.headers.get('x-accel-buffering')).toBe('no');

    close();
    expect(response.ended).toBe(true);
    expect(upstream.unsubscribeCalls).toBe(1);
    expect(upstream.connected).toBe(false);
  });

  it('hints what the screen is actually getting', () => {
    const ready = readContract().frames.find((frame) => frame.event === 'ready');
    expect(JSON.parse(ready?.data ?? '{}')).toEqual({
      subscription: ['download.progress'],
      hint: QUEUE_STREAM_HINT,
    });
  });
});
