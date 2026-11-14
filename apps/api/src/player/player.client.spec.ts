import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/config.js';
import { PlayerNotReadyError } from './player.port.js';
import { PLAYER_ADD_TIMEOUT_MS, PlayerClient } from './player.client.js';

/**
 * Adapter unit coverage for T37 F6 S3: the one writing call the api makes on the player.
 *
 * `POST /api/torrents` takes `{"magnet": …}` and nothing else, carries the same
 * `X-Player-Token` the readers use, and is bounded by a timeout shorter than the readers' — the
 * player blocks on metadata before answering an add. Every failure is a `false`, never an
 * exception: the watch route turns it into `mode:"none"` + `player_unavailable`, and an add that
 * never threw must never surface as a 5xx. `fetch` is a stub; no socket is opened.
 */

const MAGNET = 'magnet:?xt=urn:btih:abcdef0123456789abcdef0123456789abcdef01&dn=Show';

const client = (env: Record<string, string> = {}) =>
  new PlayerClient(
    loadConfig({
      PLAYER_ENABLED: '1',
      PLAYER_INTERNAL_URL: 'http://player.test:8498',
      PLAYER_TOKEN: 'tok',
      ...env,
    }),
  );

interface FakeResponseInit {
  status: number;
  body?: string;
}

const response = ({ status, body = '{}' }: FakeResponseInit): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  }) as unknown as Response;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PlayerClient.addTorrent', () => {
  it('posts the magnet as JSON to /api/torrents, with the player token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const accepted = await client().addTorrent(MAGNET);

    expect(accepted).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://player.test:8498/api/torrents');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ magnet: MAGNET });
    const headers = init.headers as Record<string, string>;
    expect(headers['x-player-token']).toBe('tok');
    expect(headers['content-type']).toBe('application/json');
  });

  it('omits the token header when the player runs without one', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await client({ PLAYER_TOKEN: '' }).addTorrent(MAGNET);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-player-token']).toBeUndefined();
  });

  it.each([
    ['a magnet it refuses', 400],
    ['an expired token', 401],
    ['a player that is failing', 502],
  ])('answers false for %s (%i), never throwing', async (_label, status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ status })));

    await expect(client().addTorrent(MAGNET)).resolves.toBe(false);
  });

  it('answers false when the player cannot be reached at all', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    await expect(client().addTorrent(MAGNET)).resolves.toBe(false);
  });

  it('bounds the call with the short add budget, not the reader timeout', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const timeout = vi.spyOn(AbortSignal, 'timeout');

    await client().addTorrent(MAGNET);

    expect(timeout).toHaveBeenCalledWith(PLAYER_ADD_TIMEOUT_MS);
    // Shorter than the 8 s a read may take: the player waits up to a minute for metadata and the
    // "Assistir" click cannot.
    expect(PLAYER_ADD_TIMEOUT_MS).toBeLessThan(8_000);
  });
});

describe('PlayerClient.subtitleInfo — the three documented verdicts', () => {
  it('maps 503 to PlayerNotReadyError, so a file still being fetched is not an outage', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ status: 503, body: '{}' })));

    await expect(client().subtitleInfo('abc', 2)).rejects.toBeInstanceOf(PlayerNotReadyError);
  });

  it('keeps 404 as PlayerUnknownTorrentError and 500 as unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ status: 404, body: '{}' })));
    await expect(client().subtitleInfo('abc', 2)).rejects.toMatchObject({
      name: 'PlayerUnknownTorrentError',
    });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ status: 500, body: '{}' })));
    await expect(client().subtitleInfo('abc', 2)).rejects.toMatchObject({
      name: 'PlayerUnreachableError',
    });
  });
});
