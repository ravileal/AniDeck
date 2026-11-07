import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatBytes } from './releases';
import {
  QUEUE_PROGRESS_STALE_MS,
  openQueueStream,
  indexProgress,
  isStale,
  parseProgressEnvelope,
  parseQueueSnapshot,
  progressLabel,
} from './queueStream';
import type { ProgressEnvelopeDTO, QueueSnapshotDTO, TorrentProgressDTO } from './types';

/**
 * Acceptance for the browser side of the stream (T24.1 numbers, T29.1 rows): frames arrive in
 * order, a malformed frame is ignored instead of breaking the screen, `close()` stops every
 * handler, hub frames become the three states the row paints, the connection is reported apart from
 * the hub, and the pure helpers (row parsing, join, freshness, label) agree with the contract.
 * jsdom has no `EventSource`, so the test owns one.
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

describe('openQueueStream', () => {
  it('opens the contract URL and delivers snapshot before progress in frame order', () => {
    const seen: string[] = [];
    openQueueStream({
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
    openQueueStream({ onProgress });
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
    const close = openQueueStream({ onProgress, onState });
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
    openQueueStream({ onReady, onState: (state) => states.push(state) });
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
    openQueueStream({ onLag });
    const source = onlySource();

    source.emit('lag', { skipped: 3 });
    source.emitRaw('lag', 'not json');

    expect(onLag).toHaveBeenCalledTimes(1);
    expect(onLag).toHaveBeenCalledWith(3);
  });

  it('degrades to a closed stream when the environment has no EventSource', () => {
    vi.stubGlobal('EventSource', undefined);
    const onState = vi.fn();
    const onConnection = vi.fn();

    const close = openQueueStream({ onState, onConnection });
    close();

    expect(onState).toHaveBeenCalledWith('down');
    expect(onConnection).toHaveBeenCalledWith('closed');
  });

  it('delivers queue rows and reports the connection apart from the hub', () => {
    const rows: QueueSnapshotDTO[] = [];
    const connections: string[] = [];
    openQueueStream({
      onQueue: (snapshot) => rows.push(snapshot),
      onConnection: (state) => connections.push(state),
    });
    const source = onlySource();

    source.emit('ready', { subscription: ['download.progress'], hint: 'live rows and numbers' });
    source.emit('queue', {
      revision: 2,
      generatedAt: '2026-11-04T12:00:00.000Z',
      count: 1,
      items: [{ id: 'a', state: 'queued' }],
    });
    source.emitRaw('queue', '{not json');
    source.emit('queue', { revision: 3, count: 0, items: [] });
    source.emitRaw('error', undefined);

    expect(connections).toEqual(['open', 'closed']);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ revision: 2, count: 1, items: [{ id: 'a', state: 'queued' }] });
  });

  it('forwards every queue frame in arrival order and leaves the ordering to the caller', () => {
    // The wrapper is a pipe: two frames can cross around a connect, and choosing between them is
    // the hook's job (it owns the state). Here both arrive, in order, unchanged.
    const revisions: number[] = [];
    openQueueStream({ onQueue: (snapshot) => revisions.push(snapshot.revision) });
    const source = onlySource();
    const frame = (revision: number): Record<string, unknown> => ({
      revision,
      generatedAt: '2026-11-04T12:00:00.000Z',
      count: 0,
      items: [],
    });

    source.emit('queue', frame(4));
    source.emit('queue', frame(3));

    expect(revisions).toEqual([4, 3]);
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

describe('parseQueueSnapshot', () => {
  it('accepts the contract body and keeps the rows as they came', () => {
    const snapshot = parseQueueSnapshot(
      JSON.stringify({
        revision: 7,
        generatedAt: '2026-11-04T12:00:00.000Z',
        count: 2,
        items: [
          { id: '11111111-2222-3333-4444-555555555555', state: 'downloading', episodes: [1] },
          { id: '22222222-3333-4444-5555-666666666666', state: 'imported' },
        ],
      }),
    );

    expect(snapshot).toMatchObject({ revision: 7, count: 2 });
    expect(snapshot?.items.map((item) => item.state)).toEqual(['downloading', 'imported']);
  });

  it('drops the whole frame when the bookkeeping or one row is unusable', () => {
    const base = { generatedAt: '2026-11-04T12:00:00.000Z', count: 1 };

    expect(parseQueueSnapshot('{not json')).toBeNull();
    expect(parseQueueSnapshot('[]')).toBeNull();
    expect(parseQueueSnapshot(JSON.stringify({ ...base, items: [] }))).toBeNull();
    expect(
      parseQueueSnapshot(JSON.stringify({ ...base, revision: 1, items: [{ id: 'a' }] })),
    ).toBeNull();
    expect(
      parseQueueSnapshot(JSON.stringify({ ...base, revision: 1, items: [{ state: 'queued' }] })),
    ).toBeNull();
    // One bad row drops the list: a partial list would silently lose a download.
    expect(
      parseQueueSnapshot(
        JSON.stringify({ ...base, revision: 1, items: [{ id: 'a', state: 'queued' }, { id: '' }] }),
      ),
    ).toBeNull();
  });
});
