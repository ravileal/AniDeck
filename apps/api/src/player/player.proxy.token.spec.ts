import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import { PlayerProxyMiddleware } from './player.proxy.js';

/**
 * Who authenticates each HLS request.
 *
 * The player builds `master.m3u8?token=…`, and every URI inside it is relative. hls.js resolves
 * `index.m3u8` against the master's URL, which **drops the query**, so the child arrived with no
 * credential at all: the player answered `401` and the video sat at `readyState: 0` for the whole
 * watchdog budget. These tests use a fake player with the player's real rule — the token must be
 * present on every media request, in the query or in `X-Player-Token` — and prove that the proxy
 * supplies it for the hops the browser sends bare.
 */

const TOKEN = 'tok';

interface Echo {
  method: string;
  url: string;
  headers: Record<string, unknown>;
}

const seen: Echo[] = [];
let upstream: Server;
let base = '';

/** The credential a request carries, query first, then the header — the player's own order. */
const tokenOf = (req: IncomingMessage): string => {
  const url = req.url ?? '';
  const queryAt = url.indexOf('?');
  const query = queryAt === -1 ? '' : url.slice(queryAt + 1);
  for (const pair of query.split('&')) {
    const [name, value] = pair.split('=');
    if (name === 'token' && value !== undefined && value !== '') return value;
  }
  const header = req.headers['x-player-token'];
  return typeof header === 'string' ? header : '';
};

/** The player's gate: no token is `401`; a segment asked with `Range` answers `206`. */
const answerMedia = (req: IncomingMessage, res: ServerResponse): void => {
  if (tokenOf(req) !== TOKEN) {
    res.writeHead(401, { 'content-type': 'text/plain' });
    res.end('unauthorized');
    return;
  }
  const range = req.headers.range;
  if (typeof range === 'string' && range !== '') {
    res.writeHead(206, {
      'content-type': 'video/mp2t',
      'content-range': 'bytes 0-1023/4096',
    });
    res.end('x'.repeat(1024));
    return;
  }
  res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
  res.end('#EXTM3U\n');
};

beforeAll(async () => {
  upstream = createServer((req, res) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
    if (req.url?.startsWith('/hls/local/') === true) {
      answerMedia(req, res);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('nope');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    upstream.close((error) => (error === undefined ? resolve() : reject(error))),
  );
});

/** The proxy alone: the static ingress is not the subject. */
const appOn = (token: string): express.Express => {
  const app = express();
  const middleware = new PlayerProxyMiddleware(
    loadConfig({
      PLAYER_ENABLED: '1',
      PLAYER_TOKEN: token,
      PLAYER_URL: 'http://player.localhost',
      PLAYER_INTERNAL_URL: base,
    }),
  );
  app.use(middleware.use.bind(middleware));
  app.use((_req, res) => res.status(418).json({ error: 'not_proxied' }));
  return app;
};

describe('PlayerProxyMiddleware — the player token on every hop', () => {
  it('refuses a bare child playlist when nothing injects the token (the bug itself)', async () => {
    // Straight to the player, the way hls.js asks for `index.m3u8` after resolving it against
    // `master.m3u8?tok…`: no query, no header, so nothing but the injection can save it.
    const bare = await request(base).get('/hls/local/cmVm/index.m3u8');

    expect(bare.status).toBe(401);
  });

  it('gives the configured token to a request that brought none', async () => {
    const answer = await request(appOn(TOKEN)).get('/player/hls/local/cmVm/index.m3u8');

    expect(answer.status).toBe(200);
    expect(answer.text).toBe('#EXTM3U\n');
    expect(seen.at(-1)?.url).toBe('/hls/local/cmVm/index.m3u8');
    expect(seen.at(-1)?.headers['x-player-token']).toBe(TOKEN);
  });

  it('keeps a token that came in the query and adds no header of its own', async () => {
    const answer = await request(appOn('configured')).get(
      '/player/hls/local/cmVm/master.m3u8?token=tok',
    );

    expect(answer.status).toBe(200);
    expect(seen.at(-1)?.url).toBe('/hls/local/cmVm/master.m3u8?token=tok');
    expect(seen.at(-1)?.headers['x-player-token']).toBeUndefined();
  });

  it('keeps an X-Player-Token the caller sent itself', async () => {
    const answer = await request(appOn('configured'))
      .get('/player/hls/local/cmVm/index.m3u8')
      .set('X-Player-Token', TOKEN);

    expect(answer.status).toBe(200);
    expect(seen.at(-1)?.headers['x-player-token']).toBe(TOKEN);
  });

  it('carries Range and the method through and answers the upstream status', async () => {
    const answer = await request(appOn(TOKEN))
      .get('/player/hls/local/cmVm/seg000.ts')
      .set('Range', 'bytes=0-1023');

    expect(answer.status).toBe(206);
    expect(answer.headers['content-range']).toBe('bytes 0-1023/4096');
    const echo = seen.at(-1);
    expect(echo?.method).toBe('GET');
    expect(echo?.headers['range']).toBe('bytes=0-1023');
    expect(echo?.headers['x-player-token']).toBe(TOKEN);
  });

  it('sends no token header when none is configured', async () => {
    await request(appOn('')).get('/player/hls/local/cmVm/index.m3u8');

    expect(seen.at(-1)?.headers['x-player-token']).toBeUndefined();
  });
});
