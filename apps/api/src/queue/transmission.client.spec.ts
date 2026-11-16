import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/config.js';
import { TransmissionClient, TransmissionUnavailableError } from './transmission.client.js';

/**
 * Adapter unit coverage for T9.20: the 409 session-id handshake is performed once and cached, a
 * 409 without the header is a hard failure, and a non-`success` RPC result never reaches the
 * routes as data. `fetch` is a stub; no socket is opened.
 */

const RPC_URL = 'http://transmission.test/transmission/rpc';

const config = () => loadConfig({ TRANSMISSION_URL: RPC_URL });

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

const torrentGetBody = (overrides: Record<string, unknown> = {}) => ({
  result: 'success',
  arguments: {
    torrents: [
      {
        id: 7,
        name: 'Yagate Kimi ni Naru S01',
        files: [
          { name: 'Yagate Kimi ni Naru - 01.mkv', length: 1_000, bytesCompleted: 250 },
          { name: 'Yagate Kimi ni Naru - 02.mkv', length: 2_000, bytesCompleted: 0 },
        ],
        fileStats: [
          { wanted: true, priority: 0 },
          { wanted: false, priority: -1 },
        ],
        ...overrides,
      },
    ],
  },
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('TransmissionClient', () => {
  it('handshakes once, caches the session id and zips files with fileStats', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          status: 409,
          headers: { 'x-transmission-session-id': 'session-1' },
        }),
      )
      .mockResolvedValueOnce(response({ status: 200, body: torrentGetBody() }))
      .mockResolvedValueOnce(response({ status: 200, body: torrentGetBody() }));

    vi.stubGlobal('fetch', fetchMock);
    const client = new TransmissionClient(config());

    const files = await client.listFiles('ABCDEF0123456789');
    expect(files).toEqual([
      {
        index: 0,
        name: 'Yagate Kimi ni Naru - 01.mkv',
        size: 1_000,
        bytesCompleted: 250,
        wanted: true,
      },
      {
        index: 1,
        name: 'Yagate Kimi ni Naru - 02.mkv',
        size: 2_000,
        bytesCompleted: 0,
        wanted: false,
      },
    ]);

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
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          response({ status: 200, body: { result: 'success', arguments: { torrents: [] } } }),
        ),
    );

    await expect(new TransmissionClient(config()).listFiles('missing')).resolves.toEqual([]);
  });

  it('fails on a 409 without an X-Transmission-Session-Id header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ status: 409 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(new TransmissionClient(config()).listFiles('hash')).rejects.toBeInstanceOf(
      TransmissionUnavailableError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails when the RPC result is not success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        response({
          status: 200,
          body: { result: 'invalid argument', arguments: {} },
        }),
      ),
    );

    await expect(new TransmissionClient(config()).listFiles('hash')).rejects.toBeInstanceOf(
      TransmissionUnavailableError,
    );
  });

  it('sends torrent-stop and torrent-start for pause and resume (T43)', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async () =>
        response({ status: 200, body: { result: 'success', arguments: {} } }),
      );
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
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({ status: 200, body: torrentGetBody() }))
      .mockResolvedValueOnce(response({ status: 200, body: { result: 'success', arguments: {} } }));
    vi.stubGlobal('fetch', fetchMock);

    await new TransmissionClient(config()).selectFiles('hash', [1]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const setBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
      method: string;
      arguments: Record<string, unknown>;
    };
    expect(setBody.method).toBe('torrent-set');
    expect(setBody.arguments).toMatchObject({
      ids: ['hash'],
      'files-wanted': [1],
      'files-unwanted': [0],
      'priority-normal': [0, 1],
    });
  });
});
