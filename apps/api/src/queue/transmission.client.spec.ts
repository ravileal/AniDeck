import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/config.js';
import {
  TransmissionClient,
  TransmissionProtocolError,
  TransmissionUnavailableError,
} from './transmission.client.js';

/**
 * Adapter unit coverage for T9.20: the 409 session-id handshake is performed once and cached, a
 * 409 without the header is a hard failure, and a non-`success` RPC result never reaches the
 * routes as data. `fetch` is a stub; no socket is opened.
 *
 * Every answer below is a recording of the sandbox client (`test/fixtures/transmission/`, see the
 * README next to it), not a body written to match this adapter: a field renamed upstream has to
 * break these tests instead of turning `length` into `0` and every file into `wanted:false`. The
 * outgoing envelopes are still pinned verbatim, because they are what the client has to send.
 */

const RPC_URL = 'http://transmission.test/transmission/rpc';

const config = () => loadConfig({ TRANSMISSION_URL: RPC_URL });

const FIXTURE_DIR = new URL('../../test/fixtures/transmission/', import.meta.url);

interface RecordedAnswer {
  result: string;
  arguments: {
    torrents?: {
      id: number;
      name: string;
      files?: { name: string; length?: number; bytesCompleted?: number }[];
      fileStats?: { wanted: boolean; priority?: number }[];
    }[];
  };
}

/** A fresh parse per call, so a test may rename or truncate without touching the recording. */
const recorded = (name: string): RecordedAnswer =>
  JSON.parse(readFileSync(new URL(name, FIXTURE_DIR), 'utf8')) as RecordedAnswer;

interface FakeResponseInit {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

const response = ({ status, body, headers = {} }: FakeResponseInit): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
  }) as unknown as Response;

/**
 * Replays `answers` in order. A fetch beyond the recording answers `500`, so a client that talks
 * to the network more often than the test expects fails loudly instead of re-reading a body.
 */
const replay = (answers: FakeResponseInit[]) => {
  const fetchMock = vi.fn();
  answers.forEach((answer) => fetchMock.mockResolvedValueOnce(response(answer)));
  fetchMock.mockResolvedValue(response({ status: 500 }));
  return fetchMock;
};

/** The recorded pack: 31 files, one of them wanted, served in Transmission's own order. */
const PACK = '[Judas] Bleach 196-223 [BD 1080p][HEVC x265 10bit][Dual-Audio][Multi-Subs]';
const FILE_COUNT = 31;
const WANTED_INDEX = 4;
const ALL_INDICES = [...Array(FILE_COUNT).keys()];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('TransmissionClient', () => {
  it('replays the recorded answer, zipping files with fileStats', async () => {
    const fetchMock = replay([{ status: 200, body: recorded('torrent-get.json') }]);
    vi.stubGlobal('fetch', fetchMock);

    const files = await new TransmissionClient(config()).listFiles('ABCDEF0123456789');

    expect(files).toHaveLength(FILE_COUNT);
    expect(files[0]).toEqual({
      index: 0,
      name: `${PACK}/[Judas] Bleach - 202.mkv`,
      size: 368463974,
      bytesCompleted: 0,
      wanted: false,
    });
    expect(files[WANTED_INDEX]).toEqual({
      index: WANTED_INDEX,
      name: `${PACK}/[Judas] Bleach - 200.mkv`,
      size: 279186772,
      bytesCompleted: 279186772,
      wanted: true,
    });
    expect(files.map((file) => file.index)).toEqual(ALL_INDICES);
    expect(files.filter((file) => file.wanted)).toHaveLength(1);
    expect(files.some((file) => file.size === 0)).toBe(false);
  });

  it('handshakes once and caches the session id', async () => {
    const answer = recorded('torrent-get.json');
    const fetchMock = replay([
      { status: 409, headers: { 'x-transmission-session-id': 'session-1' } },
      { status: 200, body: answer },
      { status: 200, body: answer },
    ]);
    vi.stubGlobal('fetch', fetchMock);
    const client = new TransmissionClient(config());

    await client.listFiles('ABCDEF0123456789');
    await client.listFiles('ABCDEF0123456789');

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const firstCallHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    const retryHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string>;
    const secondCallHeaders = fetchMock.mock.calls[2]?.[1]?.headers as Record<string, string>;
    expect(firstCallHeaders['x-transmission-session-id']).toBeUndefined();
    expect(retryHeaders['x-transmission-session-id']).toBe('session-1');
    expect(secondCallHeaders['x-transmission-session-id']).toBe('session-1');
  });

  it('returns [] when Transmission does not have the torrent', async () => {
    vi.stubGlobal('fetch', replay([{ status: 200, body: recorded('torrent-get-missing.json') }]));

    await expect(new TransmissionClient(config()).listFiles('missing')).resolves.toEqual([]);
  });

  it('refuses an answer whose fileStats no longer line up with files', async () => {
    const truncated = recorded('torrent-get.json');
    const stats = truncated.arguments.torrents?.[0]?.fileStats ?? [];
    stats.length = 3;

    vi.stubGlobal('fetch', replay([{ status: 200, body: truncated }]));
    const client = new TransmissionClient(config());
    const error = await client.listFiles('ABCDEF0123456789').catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(TransmissionProtocolError);
    expect(String(error)).toContain('torrent-get');
    expect(String(error)).toContain('fileStats');
  });

  it('refuses an answer that renamed `length`, instead of reporting size 0', async () => {
    const renamed = recorded('torrent-get.json');
    const files = renamed.arguments.torrents?.[0]?.files ?? [];
    files.forEach((file) => {
      const legacy = file as { length?: number; bytes_?: number };
      legacy.bytes_ = legacy.length;
      delete legacy.length;
    });

    vi.stubGlobal('fetch', replay([{ status: 200, body: renamed }]));
    const client = new TransmissionClient(config());
    const error = await client.listFiles('hash').catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(TransmissionProtocolError);
    expect(error).toBeInstanceOf(TransmissionUnavailableError);
    expect(String(error)).toContain('torrent-get');
  });

  it('fails on a 409 without an X-Transmission-Session-Id header', async () => {
    const fetchMock = replay([{ status: 409 }]);
    vi.stubGlobal('fetch', fetchMock);

    await expect(new TransmissionClient(config()).listFiles('hash')).rejects.toBeInstanceOf(
      TransmissionUnavailableError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails when the RPC result is not success', async () => {
    vi.stubGlobal('fetch', replay([{ status: 200, body: recorded('torrent-get-error.json') }]));

    await expect(new TransmissionClient(config()).listFiles('hash')).rejects.toBeInstanceOf(
      TransmissionUnavailableError,
    );
  });

  it('sends torrent-stop and torrent-start for pause and resume (T43)', async () => {
    const fetchMock = replay([
      { status: 200, body: { result: 'success', arguments: {} } },
      { status: 200, body: { result: 'success', arguments: {} } },
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const client = new TransmissionClient(config());
    await client.stopTorrent('abcdef');
    await client.startTorrent('abcdef');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const stop = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      method: string;
      arguments: Record<string, unknown>;
    };
    const start = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
      method: string;
      arguments: Record<string, unknown>;
    };
    expect(stop).toEqual({ method: 'torrent-stop', arguments: { ids: ['abcdef'] } });
    expect(start).toEqual({ method: 'torrent-start', arguments: { ids: ['abcdef'] } });
  });

  it('answers false from moveToTop when the client does not hold the torrent', async () => {
    const fetchMock = replay([{ status: 200, body: recorded('torrent-get-missing.json') }]);
    vi.stubGlobal('fetch', fetchMock);

    await expect(new TransmissionClient(config()).moveToTop('missing')).resolves.toBe(false);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      method: 'torrent-get',
      arguments: { ids: ['missing'], fields: ['id'] },
    });
  });

  it('sends queue-move-top when the client holds the torrent (T-jumpq)', async () => {
    const fetchMock = replay([
      { status: 200, body: recorded('torrent-get.json') },
      { status: 200, body: { result: 'success', arguments: {} } },
    ]);
    vi.stubGlobal('fetch', fetchMock);

    await expect(new TransmissionClient(config()).moveToTop('hash')).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      method: 'torrent-get',
      arguments: { ids: ['hash'], fields: ['id'] },
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      method: 'queue-move-top',
      arguments: { ids: ['hash'] },
    });
  });

  it('surfaces a client that cannot answer a stop as transmission_unavailable (T43)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );

    await expect(new TransmissionClient(config()).stopTorrent('hash')).rejects.toBeInstanceOf(
      TransmissionUnavailableError,
    );
  });

  it('sends wanted/unwanted/normal index arrays in one torrent-set call', async () => {
    const fetchMock = replay([
      { status: 200, body: recorded('torrent-get.json') },
      { status: 200, body: { result: 'success', arguments: {} } },
    ]);
    vi.stubGlobal('fetch', fetchMock);

    await new TransmissionClient(config()).selectFiles('hash', [WANTED_INDEX]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const setBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
      method: string;
      arguments: Record<string, unknown>;
    };
    expect(setBody).toEqual({
      method: 'torrent-set',
      arguments: {
        ids: ['hash'],
        'files-wanted': [WANTED_INDEX],
        'files-unwanted': ALL_INDICES.filter((index) => index !== WANTED_INDEX),
        'priority-normal': ALL_INDICES,
      },
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      method: 'torrent-get',
      arguments: { ids: ['hash'], fields: ['id', 'name', 'files', 'fileStats'] },
    });
  });
});
