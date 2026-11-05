import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatBytes } from './releases';
import {
  QUEUE_PROGRESS_STALE_MS,
  openQueueProgressStream,
  indexProgress,
  isStale,
  parseProgressEnvelope,
  progressLabel,
} from './queueStream';
import type { ProgressEnvelopeDTO, TorrentProgressDTO } from './types';

/**
 * T24.1 acceptance for the browser side of the stream: frames arrive in order (snapshot before
 * progress), a malformed frame is ignored instead of breaking the screen, `close()` stops every
 * handler, hub frames become the three states the row paints, and the pure helpers (join,
 * freshness, label) agree with the contract. jsdom has no `EventSource`, so the test owns one.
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

  /** Dispatches a server-sent frame: `data` becomes the JSON body EventSource would carry. */
  emit(name: string, data: unknown): void {
    this.emitRaw(name, JSON.stringify(data));
  }

  emitRaw(name: string, data: string | undefined): void {
    const event = { data } as MessageEvent<string>;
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
  overrides: Partial<ProgressEnvelopeDTO['payload']> = {},
): ProgressEnvelopeDTO => ({
  topic: 'download.progress',
  seq,
  receivedAt: '2026-11-04T12:00:00.000Z',
  payload: {
    source: 'transmission',
    sampledAt: '2026-11-04T12:00:00.000Z',
    count: 1,
    torrents: [torrent()],
    ...overrides,
  },
});

const onlySource = (): FakeEventSource => {
  const source = FakeEventSource.instances[0];
  if (source === undefined) throw new Error('the stream did not open an EventSource');
  return source;
};

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('openQueueProgressStream', () => {
  it('opens the contract URL and delivers snapshot before progress in frame order', () => {
    const seen: string[] = [];
    openQueueProgressStream({
      onProgress: (body, kind) =>
        seen.push(`${kind}:${body.seq}:${body.payload.torrents[0]?.percent}`),
    });

    const source = onlySource();
    expect(source.url).toBe('/api/v1/queue/stream');

    source.emit('ready', { subscription: ['download.progress'], hint: 'live only' });
    source.emit('snapshot', envelope(41));
    source.emit('progress', envelope(42, { torrents: [torrent({ percent: 43.1 })] }));

    expect(seen).toEqual(['snapshot:41:42.7', 'progress:42:43.1']);
  });

  it('ignores malformed JSON and structurally invalid samples without stopping the stream', () => {
    const onProgress = vi.fn();
    openQueueProgressStream({ onProgress });
    const source = onlySource();

    source.emitRaw('snapshot', '{not json');
    source.emit('snapshot', { topic: 'download.progress', seq: 1 });
    source.emit('snapshot', envelope(2, { torrents: [] }));

    expect(onProgress).toHaveBeenCalledTimes(1);
    const [body, kind] = onProgress.mock.calls[0] ?? [];
    expect(kind).toBe('snapshot');
    expect((body as ProgressEnvelopeDTO).payload.torrents).toEqual([]);
  });

  it('stops calling handlers and closes the socket after close()', () => {
    const onProgress = vi.fn();
    const onState = vi.fn();
    const close = openQueueProgressStream({ onProgress, onState });
    const source = onlySource();

    source.emit('progress', envelope(7));
    expect(onProgress).toHaveBeenCalledTimes(1);

    close();
    close();
    expect(source.closed).toBe(true);

    source.emit('progress', envelope(8));
    source.emit('hub', { state: 'live', attempts: 0 });
    source.emitRaw('error', undefined);

    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onState).not.toHaveBeenCalled();
  });

  it('maps ready, hub frames and transport errors to the declared states', () => {
    const onReady = vi.fn();
    const states: string[] = [];
    openQueueProgressStream({ onReady, onState: (state) => states.push(state) });
    const source = onlySource();

    source.emit('ready', { subscription: ['download.progress'], hint: 'live only' });
    source.emit('hub', { state: 'live', attempts: 0 });
    source.emit('hub', { state: 'reconnecting', attempts: 2 });
    source.emit('hub', { state: 'down', attempts: 3 });
    source.emitRaw('error', undefined);

    expect(onReady).toHaveBeenCalledTimes(1);
    expect(states).toEqual(['live', 'down', 'down', 'down']);
  });

  it('reports the skipped count of a lag frame and drops a malformed one', () => {
    const onLag = vi.fn();
    openQueueProgressStream({ onLag });
    const source = onlySource();

    source.emit('lag', { skipped: 3 });
    source.emitRaw('lag', 'not json');

    expect(onLag).toHaveBeenCalledTimes(1);
    expect(onLag).toHaveBeenCalledWith(3);
  });

  it('degrades to a closed stream when the environment has no EventSource', () => {
    vi.stubGlobal('EventSource', undefined);
    const onState = vi.fn();

    const close = openQueueProgressStream({ onState });
    close();

    expect(onState).toHaveBeenCalledWith('down');
  });
});

describe('parseProgressEnvelope', () => {
  it('lowercases the infohash and keeps nullable ETA and numeric fields', () => {
    const body = parseProgressEnvelope(
      JSON.stringify({
        topic: 'download.progress',
        seq: 9,
        receivedAt: '2026-11-04T12:00:00.000Z',
        payload: {
          source: 'transmission',
          sampledAt: '2026-11-04T12:00:00.000Z',
          count: 1,
          torrents: [{ infoHash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01', percent: 10 }],
        },
      }),
    );

    expect(body).not.toBeNull();
    expect(body?.payload.torrents[0]).toEqual({
      infoHash: 'abcdef0123456789abcdef0123456789abcdef01',
      name: '',
      percent: 10,
      rateDownload: 0,
      rateUpload: 0,
      etaSeconds: null,
      status: 0,
      leftBytes: 0,
      totalBytes: 0,
      downloadedBytes: 0,
      downloadDir: '',
      error: 0,
      errorString: '',
    });
  });

  it('rejects an envelope whose payload is not a sample', () => {
    expect(parseProgressEnvelope('{}')).toBeNull();
    expect(parseProgressEnvelope('[1,2,3]')).toBeNull();
    expect(
      parseProgressEnvelope(
        JSON.stringify({
          topic: 'download.progress',
          seq: 1,
          receivedAt: '',
          payload: { source: 'transmission', sampledAt: '', count: 1, torrents: [{}] },
        }),
      ),
    ).toBeNull();
  });
});

describe('indexProgress', () => {
  it('keys by lowercase infohash so the row join cannot miss on case', () => {
    const samples = [
      torrent({ infoHash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01', percent: 10 }),
      torrent({ infoHash: '0123456789abcdef0123456789abcdef01234567', percent: 20 }),
    ];

    const index = indexProgress(samples);

    expect(index.size).toBe(2);
    expect(index.get('abcdef0123456789abcdef0123456789abcdef01')?.percent).toBe(10);
    expect(index.get('0123456789abcdef0123456789abcdef01234567')?.percent).toBe(20);
  });

  it('keeps the last sample when the same torrent appears twice', () => {
    const index = indexProgress([
      torrent({ percent: 10 }),
      torrent({ infoHash: '0123456789ABCDEF0123456789ABCDEF01234567', percent: 55 }),
    ]);

    expect(index.size).toBe(1);
    expect(index.get('0123456789abcdef0123456789abcdef01234567')?.percent).toBe(55);
  });
});

describe('isStale', () => {
  const now = Date.parse('2026-11-04T12:00:00.000Z');

  it('holds the 60 s boundary: exactly 60 s old is still fresh', () => {
    const sampledAt = new Date(now - QUEUE_PROGRESS_STALE_MS).toISOString();
    expect(isStale(sampledAt, now)).toBe(false);
  });

  it('is stale one millisecond past the boundary', () => {
    const sampledAt = new Date(now - QUEUE_PROGRESS_STALE_MS - 1).toISOString();
    expect(isStale(sampledAt, now)).toBe(true);
  });

  it('treats a missing, empty or unparsable timestamp as stale', () => {
    expect(isStale(null, now)).toBe(true);
    expect(isStale('', now)).toBe(true);
    expect(isStale('not-a-date', now)).toBe(true);
  });

  it('does not call a future sample stale', () => {
    expect(isStale(new Date(now + 5000).toISOString(), now)).toBe(false);
  });
});

describe('progressLabel', () => {
  it('uses a pt-BR decimal comma, formatBytes for the rate and the remaining time', () => {
    expect(progressLabel(torrent({ percent: 42.7, etaSeconds: 300 }))).toBe(
      `42,7% · ${formatBytes(1_250_000).replace('.', ',')}/s · faltam 5 min`,
    );
    expect(progressLabel(torrent())).toBe('42,7% · 1,2 MB/s · faltam 5 min');
  });

  it('prints an em dash when the sample carries no ETA', () => {
    expect(progressLabel(torrent({ etaSeconds: null }))).toBe('42,7% · 1,2 MB/s · —');
    expect(progressLabel(torrent({ etaSeconds: 0 }))).toBe('42,7% · 1,2 MB/s · —');
  });

  it('reads as seeding for status 5 and 6, without a rate or ETA', () => {
    expect(progressLabel(torrent({ status: 5, percent: 100, rateDownload: 0 }))).toBe(
      '100% · semeando',
    );
    expect(progressLabel(torrent({ status: 6, percent: 100 }))).toBe('100% · semeando');
  });

  it('formats seconds and hours without inventing precision', () => {
    expect(progressLabel(torrent({ percent: 100, etaSeconds: 42 }))).toContain('faltam 42 s');
    expect(progressLabel(torrent({ etaSeconds: 3599 }))).toContain('faltam 59 min');
    expect(progressLabel(torrent({ etaSeconds: 3600 }))).toContain('faltam 1 h');
    expect(progressLabel(torrent({ etaSeconds: 3900 }))).toContain('faltam 1 h 5 min');
    expect(progressLabel(torrent({ percent: 100 }))).toContain('100%');
  });
});
