import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import { PlayerProxyMiddleware } from './player.proxy.js';

/**
 * The player proxy, measured against a real upstream server.
 *
 * The whole point of `/player` is that the segment, the playlist and the player's own JSON API
 * answer exactly as they would on the player's origin, from a browser that cannot resolve
 * `player.localhost`. So the test is a round trip, not a string: a local http server plays the
 * player, the middleware is mounted on a bare Express app, and both the path the upstream saw and
 * the bytes the client got are asserted.
 */

interface Echo {
  method: string;
  url: string;
  headers: Record<string, unknown>;
}

let upstream: Server;
let base: string;
const seen: Echo[] = [];

beforeAll(async () => {
  upstream = createServer((req, res) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
    if (req.url === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url?.startsWith('/hls/local/') === true) {
      res.writeHead(200, {
        'content-type': 'application/vnd.apple.mpegurl',
        'accept-ranges': 'bytes',
      });
      res.end('#EXTM3U\n');
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('nope');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    upstream.close((error) => (error === undefined ? resolve() : reject(error))),
  );
});

/** A bare app with only the middleware: the static ingress and the controllers are not the subject. */
const appOn = (config: { publicUrl: string; internalUrl: string }): express.Express => {
  const app = express();
  const middleware = new PlayerProxyMiddleware(
    loadConfig({
      PLAYER_ENABLED: '1',
      PLAYER_TOKEN: 'tok',
      PLAYER_URL: config.publicUrl,
      PLAYER_INTERNAL_URL: config.internalUrl,
    }),
  );
  app.use(middleware.use.bind(middleware));
  app.use((_req, res) => res.status(418).json({ error: 'not_proxied' }));
  return app;
};

describe('PlayerProxyMiddleware — what `/player` really serves', () => {
  it('forwards the playlist to the internal player and answers its body', async () => {
    const app = appOn({ publicUrl: 'http://player.localhost', internalUrl: base });

    const answer = await request(app).get('/player/hls/local/cmVm/master.m3u8?token=tok');

    expect(answer.status).toBe(200);
    expect(answer.headers['content-type']).toBe('application/vnd.apple.mpegurl');
    expect(answer.text).toBe('#EXTM3U\n');
    expect(seen.at(-1)).toMatchObject({
      method: 'GET',
      url: '/hls/local/cmVm/master.m3u8?token=tok',
    });
  });

  it('keeps the credential and the player token header the library sends', async () => {
    const app = appOn({ publicUrl: 'http://player.localhost', internalUrl: base });

    await request(app).get('/player/api/torrents').set('X-Player-Token', 'tok');

    const echo = seen.at(-1);
    expect(echo?.url).toBe('/api/torrents');
    expect(echo?.headers['x-player-token']).toBe('tok');
  });

  it('leaves every other path alone', async () => {
    const app = appOn({ publicUrl: 'http://player.localhost', internalUrl: base });

    const answer = await request(app).get('/api/v1/series/5');

    expect(answer.status).toBe(418);
    expect(answer.body).toEqual({ error: 'not_proxied' });
  });

  it('is inert when the public base is a real player domain', async () => {
    const app = appOn({ publicUrl: 'https://player.example', internalUrl: base });

    const answer = await request(app).get('/player/hls/local/x/master.m3u8');

    expect(answer.status).toBe(418);
  });

  it('answers 502 player_unreachable when the player is down, instead of hanging', async () => {
    // Port 9 is the discard port: nothing listens there, so the connection is refused at once.
    const app = appOn({ publicUrl: 'http://player.localhost', internalUrl: 'http://127.0.0.1:9' });

    const answer = await request(app).get('/player/api/health');

    expect(answer.status).toBe(502);
    expect(answer.body).toEqual({ error: 'player_unreachable' });
  });
});
