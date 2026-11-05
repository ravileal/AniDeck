import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDownloadProgress } from './useDownloadProgress';
import type { ProgressEnvelopeDTO, TorrentProgressDTO } from '../api/types';

/**
 * T24.1 acceptance for the hook the queue page calls once: it starts in `connecting`, replaces
 * its state with the api's snapshot, follows `hub` frames, and closes the stream on unmount
 * without letting a late frame touch a dead component. The test owns `EventSource` because jsdom
 * ships none.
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

  emit(name: string, data: unknown): void {
    const event = { data: JSON.stringify(data) } as MessageEvent<string>;
    for (const listener of this.listeners.get(name) ?? []) listener(event as unknown as Event);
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

const onlySource = (): FakeEventSource => {
  const source = FakeEventSource.instances[0];
  if (source === undefined) throw new Error('the hook did not open an EventSource');
  return source;
};

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useDownloadProgress', () => {
  it('starts connecting with no numbers', () => {
    const { result } = renderHook(() => useDownloadProgress());

    expect(result.current.state).toBe('connecting');
    expect(result.current.sampledAt).toBeNull();
    expect(result.current.torrents.size).toBe(0);
    expect(onlySource().url).toBe('/api/v1/queue/stream');
  });

  it('follows hub frames and replaces the sample on snapshot/progress', () => {
    const { result } = renderHook(() => useDownloadProgress());
    const source = onlySource();

    act(() => source.emit('hub', { state: 'live', attempts: 0 }));
    expect(result.current.state).toBe('live');

    act(() => source.emit('snapshot', envelope(1, [torrent({ percent: 10 })])));
    expect(result.current.sampledAt).toBe('2026-11-04T12:00:00.000Z');
    expect(result.current.torrents.get('0123456789abcdef0123456789abcdef01234567')?.percent).toBe(
      10,
    );

    act(() =>
      source.emit('progress', envelope(2, [torrent({ percent: 80 })], '2026-11-04T12:00:15.000Z')),
    );
    expect(result.current.sampledAt).toBe('2026-11-04T12:00:15.000Z');
    expect(result.current.torrents.get('0123456789abcdef0123456789abcdef01234567')?.percent).toBe(
      80,
    );

    act(() => source.emit('hub', { state: 'reconnecting', attempts: 1 }));
    expect(result.current.state).toBe('down');
  });

  it('closes the stream on unmount and ignores a frame that arrives afterwards', () => {
    const { result, unmount } = renderHook(() => useDownloadProgress());
    const source = onlySource();

    act(() => source.emit('progress', envelope(3, [torrent({ percent: 55 })])));
    expect(result.current.torrents.size).toBe(1);

    unmount();
    expect(source.closed).toBe(true);

    expect(() => source.emit('progress', envelope(4, [torrent({ percent: 99 })]))).not.toThrow();
    expect(result.current.torrents.size).toBe(1);
  });
});
