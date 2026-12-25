import { createServer } from 'node:http';
import type { AddressInfo, Server } from 'node:net';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import { PlayerProxyMiddleware } from './player.proxy.js';

/**
 * The production order: Nest's JSON parser (with the `rawBody` verify hook) runs before module
 * middleware and drains the stream, so the proxy must replay the bytes it captured. Without that,
 * `POST /player/api/local/hls/seek` reached the player empty and answered 400 while the client hung.
 */

let upstream: Server;
let base: string;
let received = '';

beforeAll(async () => {
  upstream = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      received = body;
      res.writeHead(body === '' ? 400 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: body !== '', received: body }));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    upstream.close((error) => (error === undefined ? resolve() : reject(error))),
  );
});

const parsedApp = (): express.Express => {
  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  const middleware = new PlayerProxyMiddleware(
    loadConfig({
      PLAYER_ENABLED: '1',
      PLAYER_TOKEN: 'tok',
      PLAYER_URL: 'http://player.localhost',
      PLAYER_INTERNAL_URL: base,
    }),
  );
  app.use(middleware.use.bind(middleware));
  return app;
};

describe('PlayerProxyMiddleware — request body', () => {
  it('forwards a JSON POST body after the app parser consumed the stream', async () => {
    const answer = await request(parsedApp())
      .post('/player/api/local/hls/seek?ref=abc&token=tok')
      .set('content-type', 'application/json')
      .send({ seconds: 123.5 })
      .timeout({ response: 1500 });

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ ok: true, received: JSON.stringify({ seconds: 123.5 }) });
    expect(received).toBe(JSON.stringify({ seconds: 123.5 }));
  });
});
