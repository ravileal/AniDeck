import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import contractFile from '../../../../contracts/http/sse-frames.v1.json';
import { openQueueStream } from './queueStream';
import type { ProgressEnvelopeDTO, QueueSnapshotDTO } from './types';

/**
 * The consumer half of `contracts/http/sse-frames.v1.json` (T1.2), fed with the bytes the api
 * controller recorded (`apps/api/src/queue/queue.stream.contract.spec.ts`): each frame goes through
 * `openQueueStream` exactly as `EventSource` would deliver it, every field must survive the parser,
 * and the connect frames must arrive in the order the api writes them — `ready`, `snapshot`,
 * `queue`, the order `docs/contracts.md` §Queue live stream now spells out.
 *
 * The file is imported, never written here: a fixture written by the consumer proves nothing.
 */

interface ContractFrame {
  /** `null` for the `: ping` keep-alive: a comment line has no event name and no data. */
  event: string | null;
  data: string | null;
  raw: string;
}

interface ContractDocument {
  version: number;
  endpoint: string;
  frames: ContractFrame[];
}

const CONTRACT = contractFile as unknown as ContractDocument;

/** The frame body for `event`, exactly as the api wrote it. */
const body = (event: string): unknown => {
  const frame = CONTRACT.frames.find((entry) => entry.event === event);
  if (frame?.data == null) throw new Error(`the contract carries no ${event} frame`);
  return JSON.parse(frame.data);
};

type Listener = (event: Event) => void;

/** jsdom has no `EventSource`; this one replays the contract's bytes without touching the network. */
class FakeEventSource {
  static instances: FakeEventSource[] = [];

  readonly url: string;
  closed = false;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, listener: Listener): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }

  close(): void {
    this.closed = true;
  }

  emit(name: string, data: string): void {
    const message = { data } as MessageEvent<string>;
    for (const listener of this.listeners.get(name) ?? []) listener(message as unknown as Event);
  }
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('contracts/http/sse-frames.v1.json', () => {
  it('declares the connect order the api writes: ready, snapshot, queue', () => {
    expect(CONTRACT.endpoint).toBe('GET /api/v1/queue/stream');
    expect(CONTRACT.frames.map((frame) => frame.event)).toEqual([
      'ready',
      'snapshot',
      'queue',
      'progress',
      'lag',
      'hub',
      null,
    ]);
    expect(CONTRACT.frames.at(-1)?.raw).toBe(': ping\n\n');
  });

  it('delivers every frame in that order and keeps every field', () => {
    const seen: string[] = [];
    const rows: QueueSnapshotDTO[] = [];
    const samples: { kind: string; envelope: ProgressEnvelopeDTO }[] = [];
    const states: string[] = [];
    const skipped: number[] = [];

    openQueueStream({
      onReady: () => seen.push('ready'),
      onProgress: (envelope, kind) => {
        seen.push(kind);
        samples.push({ kind, envelope });
      },
      onQueue: (snapshot) => {
        seen.push('queue');
        rows.push(snapshot);
      },
      onState: (state) => states.push(state),
      onLag: (count) => skipped.push(count),
    });

    const source = FakeEventSource.instances[0];
    if (source === undefined) throw new Error('the stream did not open an EventSource');
    expect(source.url).toBe('/api/v1/queue/stream');

    for (const frame of CONTRACT.frames) {
      if (frame.event !== null && frame.data !== null) source.emit(frame.event, frame.data);
    }

    expect(seen).toEqual(['ready', 'snapshot', 'queue', 'progress']);
    // Deep equality against the recorded body: the parser may not drop, rename or default any field.
    expect(rows).toEqual([body('queue')]);
    expect(samples).toEqual([
      { kind: 'snapshot', envelope: body('snapshot') },
      { kind: 'progress', envelope: body('progress') },
    ]);
    expect(states).toEqual(['down']);
    expect(skipped).toEqual([3]);
  });
});
