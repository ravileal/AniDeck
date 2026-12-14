import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/config.js';
import { PlayerNotReadyError, playerFileVerdict } from './player.port.js';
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

const jsonResponse = ({ status, body = '{}' }: FakeResponseInit): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(body),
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

describe('PlayerClient.subtitleInfo — the chosen track fields (T41)', () => {
  it('reads tracks, default ordinal/index/lang and translate from the engine answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          status: 200,
          body: JSON.stringify({
            tracks: [
              { index: 1, lang: 'eng', title: 'English', text: true, default: true },
              { index: 2, lang: 'por', title: 'Português', text: true, default: false },
            ],
            ptbr: true,
            default: 0,
            default_index: 1,
            default_lang: 'eng',
            translate: false,
            source: 'embedded',
          }),
        }),
      ),
    );

    const info = await client().subtitleInfo('abc', 2);

    expect(info).toMatchObject({
      ptbr: true,
      defaultOrdinal: 0,
      defaultIndex: 1,
      defaultLang: 'eng',
      translate: false,
    });
    expect(info.tracks[1]).toMatchObject({ index: 2, lang: 'por', default: false });
  });
});

describe('PlayerClient.localSubtitleInfo — the library-file probe (T41)', () => {
  it('asks /api/local/subtitle-info with the base64url ref', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        status: 200,
        body: JSON.stringify({
          tracks: [{ index: 2, lang: 'por', title: 'Português', text: true, default: true }],
          ptbr: true,
          default: 0,
          default_index: 2,
          default_lang: 'por',
          source: 'embedded',
        }),
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const info = await client().localSubtitleInfo('L2FuaW1lcy9hIGJhci5ta3Y');

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://player.test:8498/api/local/subtitle-info?ref=L2FuaW1lcy9hIGJhci5ta3Y');
    expect(info).toMatchObject({ ptbr: true, defaultIndex: 2, defaultLang: 'por' });
  });

  it('maps 404 to an unknown pair and 503 to not-ready, like the torrent route', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ status: 404 })));
    await expect(client().localSubtitleInfo('ref')).rejects.toMatchObject({
      name: 'PlayerUnknownTorrentError',
    });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ status: 503 })));
    await expect(client().localSubtitleInfo('ref')).rejects.toMatchObject({
      name: 'PlayerNotReadyError',
    });
  });
});

/**
 * A 403 `outside_library` is the player refusing a path it validated against **its own** library
 * root — the usual cause is the api and the player mounting the library at different paths. It is a
 * refusal, not an outage: mapped to `PlayerUnreachableError` it reaches the screen as
 * `player_unreachable`/502 and hides the one fault the operator can actually fix.
 */
describe('PlayerClient — a refused file is not an outage (403/409)', () => {
  it('maps 403 outside_library to a refusal that keeps the player error and path', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          status: 403,
          body: JSON.stringify({ error: 'outside_library', path: '/animes/x.mkv' }),
        }),
      ),
    );

    const error: unknown = await client()
      .localSubtitleInfo('ref')
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );

    expect(playerFileVerdict(error)).toEqual({ ok: false, reason: 'player_refused' });
    expect(error).toMatchObject({
      name: 'PlayerRefusedError',
      reason: 'outside_library',
      path: '/animes/x.mkv',
    });
  });

  it('maps 409 the same way: a refusal with the code the player sent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          status: 409,
          body: JSON.stringify({ error: 'refused', path: '/animes/x.mkv' }),
        }),
      ),
    );

    const error: unknown = await client()
      .localSubtitleInfo('ref')
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );

    expect(playerFileVerdict(error)).toEqual({ ok: false, reason: 'player_refused' });
    expect(error).toMatchObject({ name: 'PlayerRefusedError', reason: 'refused' });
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

describe('PlayerClient.stopLibrarySession — the delete drops the player copy (T52)', () => {
  const REF = 'L2FuaW1lcy9hIGJhci5ta3Y';

  it('sends DELETE /api/local/session?ref=… with the player token, and confirms a 2xx', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ status: 204, body: '' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(client().stopLibrarySession(REF)).resolves.toBe(true);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://player.test:8498/api/local/session?ref=${REF}`);
    expect(init.method).toBe('DELETE');
    expect((init.headers as Record<string, string>)['x-player-token']).toBe('tok');
    // The stop cannot hold the delete open: its own, shorter budget is what bounds it.
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ['a player that does not know the route', 404],
    ['an expired token', 401],
    ['a player that is failing', 502],
  ])('answers false for %s (%i), never throwing', async (_label, status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ status })));

    await expect(client().stopLibrarySession(REF)).resolves.toBe(false);
  });

  it('answers false when the player cannot be reached at all', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')));

    await expect(client().stopLibrarySession(REF)).resolves.toBe(false);
  });
});

describe('PlayerClient.purgeTorrentIndex — the delete purges one torrent index (spec 49)', () => {
  it('sends DELETE /api/torrents/{hash}/{index}/purge with the player token, and confirms a 2xx', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ status: 204, body: '' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(client().purgeTorrentIndex('AbC123', 3)).resolves.toBe(true);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://player.test:8498/api/torrents/AbC123/3/purge');
    expect(init.method).toBe('DELETE');
    expect((init.headers as Record<string, string>)['x-player-token']).toBe('tok');
  });

  it.each([
    ['a player that does not know the route yet', 404],
    ['a player that is failing', 502],
  ])('answers false for %s (%i), never throwing', async (_label, status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ status })));

    await expect(client().purgeTorrentIndex('abc123', 0)).resolves.toBe(false);
  });

  it('answers false when the player cannot be reached at all', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')));

    await expect(client().purgeTorrentIndex('abc123', 0)).resolves.toBe(false);
  });
});
