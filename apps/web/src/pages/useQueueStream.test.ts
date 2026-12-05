import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQueueStream } from './useQueueStream';
import { useQueueStreamConnection } from './queueStreamConnection';
import type { ProgressEnvelopeDTO, QueueItemDTO, TorrentProgressDTO } from '../api/types';

/**
 * T29.1 acceptance for the hook the queue page calls once: it starts empty, paints the rows from
 * the api's `queue` frame, keeps the higher revision when two frames cross, follows the numbers and
 * the hub state, reports the connection separately, and closes the stream on unmount without
 * letting a late frame touch a dead component. The test owns `EventSource` because jsdom has none.
 */

type Listener = (event: Event) => void;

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
    const current = this.listeners.get(name) ?? [];
    this.listeners.set(name, [...current, listener]);
  }

  close(): void {
    this.closed = true;
  }

  emit(name: string, data?: unknown): void {
    const event = { data: data === undefined ? undefined : JSON.stringify(data) };
    for (const listener of this.listeners.get(name) ?? []) {
      listener(event as unknown as Event);
    }
  }
}

const torrent = (overrides: Partial<TorrentProgressDTO> = {}): TorrentProgressDTO => ({
  infoHash: '0123456789abcdef0123456789abcdef01234567',
  name: 'Yagate Kimi ni Naru - 01.mkv',
  percent: 42.7,
  rateDownload: 1_250_000,
  rateUpload: 0,
  etaSeconds: 300,
  status: 4,
  leftBytes: 1,
  totalBytes: 2,
  downloadedBytes: 1,
  downloadDir: '/downloads/anime',
  error: 0,
  errorString: '',
  ...overrides,
});

const envelope = (
  seq: number,
  torrents: TorrentProgressDTO[],
  sampledAt = '2026-11-04T12:00:00.000Z',
): ProgressEnvelopeDTO => ({
  topic: 'download.progress',
  seq,
  receivedAt: sampledAt,
  payload: { source: 'transmission', sampledAt, count: torrents.length, torrents },
});

const rows = (revision: number, states: string[]): Record<string, unknown> => ({
  revision,
  generatedAt: '2026-11-04T12:00:00.000Z',
  count: states.length,
  items: states.map((state, index) => ({ id: `row-${index}`, state })),
});

const sources = (): FakeEventSource[] => FakeEventSource.instances;

const lastSource = (): FakeEventSource => {
  const source = sources()[sources().length - 1];
  if (source === undefined) throw new Error('the hook did not open an EventSource');
  return source;
};

const advance = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/** Advances the clock by `ms` and answers how many sources have been opened in total. */
const reopen = async (ms: number): Promise<number> => {
  await advance(ms);
  return sources().length;
};

const fail = (source: FakeEventSource): void => {
  act(() => source.emit('error'));
};

/**
 * One rung of the ladder: the source dies, nothing reopens before `waitMs`, and a new one opens
 * exactly on it. `connection` is only passed for the first rung, where the state is also asserted.
 */
const expectStep = async (
  waitMs: number,
  before: number,
  connection?: () => string,
): Promise<void> => {
  const source = lastSource();
  fail(source);
  if (connection !== undefined) expect(connection()).toBe('closed');
  expect(await reopen(waitMs - 1)).toBe(before);
  expect(await reopen(1)).toBe(before + 1);
};

/** Unmount drops the pending timer and closes the live source: the clock opens nothing more. */
const expectDroppedOnUnmount = async (
  source: FakeEventSource,
  unmount: () => void,
): Promise<void> => {
  fail(source);
  unmount();
  expect(source.closed).toBe(true);
  const opened = sources().length;
  await advance(10_000);
  expect(sources()).toHaveLength(opened);
};

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useQueueStream', () => {
  it('starts connecting with no rows and no numbers', () => {
    const { result } = renderHook(() => useQueueStream());

    expect(result.current.connection).toBe('connecting');
    expect(result.current.hub).toBe('connecting');
    expect(result.current.items).toBeNull();
    expect(result.current.revision).toBeNull();
    expect(result.current.sampledAt).toBeNull();
    expect(result.current.torrents.size).toBe(0);
    expect(lastSource().url).toBe('/api/v1/queue/stream');
  });

  it('paints the rows from a queue frame and keeps the higher revision', () => {
    const { result } = renderHook(() => useQueueStream());
    const source = lastSource();

    act(() => source.emit('ready', { subscription: ['download.progress'], hint: 'live' }));
    expect(result.current.connection).toBe('open');

    act(() => source.emit('queue', rows(2, ['queued', 'downloading'])));
    expect(result.current.items?.map((item) => item.state)).toEqual(['queued', 'downloading']);
    expect(result.current.revision).toBe(2);

    // A stale frame (an in-flight read that finished after a newer one) must not paint backwards.
    act(() => source.emit('queue', rows(1, ['queued'])));
    expect(result.current.items).toHaveLength(2);
    expect(result.current.revision).toBe(2);

    act(() => source.emit('queue', rows(3, ['imported'])));
    expect(result.current.items?.map((item) => item.state)).toEqual(['imported']);
    expect(result.current.revision).toBe(3);
  });

  it('follows the numbers and the hub state without touching the rows', () => {
    const { result } = renderHook(() => useQueueStream());
    const source = lastSource();

    act(() => source.emit('queue', rows(1, ['downloading'])));
    const before = result.current.items as QueueItemDTO[];

    act(() => source.emit('hub', { state: 'live', attempts: 0 }));
    expect(result.current.hub).toBe('live');

    act(() => source.emit('progress', envelope(2, [torrent({ percent: 80 })])));
    expect(result.current.torrents.get('0123456789abcdef0123456789abcdef01234567')?.percent).toBe(
      80,
    );
    expect(result.current.sampledAt).toBe('2026-11-04T12:00:00.000Z');
    expect(result.current.items).toBe(before);
  });

  it('reports a dropped connection apart from the hub and reopens on a new generation', () => {
    const { result, rerender } = renderHook(
      ({ generation }: { generation: number }) => useQueueStream(generation),
      { initialProps: { generation: 0 } },
    );
    const first = lastSource();

    act(() => first.emit('ready', {}));
    act(() => first.emit('queue', rows(1, ['queued'])));
    expect(result.current.connection).toBe('open');

    act(() => first.emit('error'));
    expect(result.current.connection).toBe('closed');
    // The rows stay: a dropped connection is a pause, not a reason to forget the queue.
    expect(result.current.items).toHaveLength(1);

    act(() => rerender({ generation: 1 }));
    expect(first.closed).toBe(true);
    expect(sources()).toHaveLength(2);
    expect(result.current.connection).toBe('connecting');
  });

  it('closes the stream on unmount and ignores a frame that arrives afterwards', () => {
    const { result, unmount } = renderHook(() => useQueueStream());
    const source = lastSource();

    act(() => source.emit('queue', rows(1, ['queued'])));
    expect(result.current.items).toHaveLength(1);

    unmount();
    expect(source.closed).toBe(true);

    expect(() => source.emit('queue', rows(2, ['imported']))).not.toThrow();
    expect(result.current.items).toHaveLength(1);
  });

  it('reopens the stream on the declared ladder when the caller asks for retries and resets it on ready', async () => {
    vi.useFakeTimers();
    // The hook compares the ladder by identity, as the module constant it ships with is stable:
    // hoisting it here keeps the inline object from re-subscribing on every render.
    const ladder = [1000, 2000, 5000] as const;
    const { result, unmount } = renderHook(() => useQueueStreamConnection(0, ladder));

    // The first rung is one second; the state reads `closed` while the wait runs.
    await expectStep(1000, 1, () => result.current.connection);
    // The second rung is two seconds.
    await expectStep(2000, 2);
    // The third rung is five seconds.
    await expectStep(5000, 3);
    // Past the end of the ladder the last value repeats: the next reopen still waits five seconds.
    await expectStep(5000, 4);

    // `ready` resets the ladder, so the next failure waits one second again, not five.
    const fifth = lastSource();
    act(() => fifth.emit('ready', {}));
    await expectStep(1000, 5);

    // On unmount the pending timer is dropped and the live source closed, so the clock cannot
    // open another one even once the whole ladder has passed.
    await expectDroppedOnUnmount(lastSource(), unmount);
  });
});
