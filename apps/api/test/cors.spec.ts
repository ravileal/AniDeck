import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { CORS_ALLOWED_HEADERS, CORS_METHODS, corsOptions } from '../src/common/cors.js';
import { ConfigError, loadConfig } from '../src/config/config.js';
import { TranslatorExecutorClient } from '../src/translation/translator-executor.client.js';
import { createTestApp, missingWebDist, startStubHub } from './helpers.js';

/**
 * The player→api CORS fix, asserted at both ends of the wire.
 *
 * The bug this file pins down: the player page loads from `http://192.168.1.12:8498` and reports
 * progress with `POST /api/v1/episodes/:id/progress`, `Content-Type: application/json` and
 * `X-Player-Token`. Both the content type and the custom header force a preflight, and the api used
 * to answer `OPTIONS` with a 404 — the browser then discarded the `POST`, so no position was ever
 * stored and the 15 % rule could never fire.
 *
 * Three shapes are covered: the env parsing (`CORS_ORIGINS`), the options object the middleware
 * receives, and real requests through the real `AppModule` (the harness calls the same
 * `enableCors` as `main.ts`). Same-origin traffic and the SSE feed are checked for regressions.
 */

const PLAYER_ORIGIN = 'http://192.168.1.12:8498';
const OTHER_ORIGIN = 'http://192.168.1.99:8498';
const PLAYER_TOKEN = 'player-token-32';
const PROGRESS_PATH = '/api/v1/episodes/424242/progress';

const openApps: INestApplication[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (
  env: Record<string, string | undefined> = {},
  overrides: ReadonlyArray<{ provide: unknown; useValue: unknown }> = [],
) => {
  const { app, config } = await createTestApp({
    env: {
      WEB_DIST: missingWebDist(),
      HUB_URL: 'http://127.0.0.1:8095',
      PLAYER_TOKEN,
      ...env,
    },
    overrides,
  });
  openApps.push(app);
  return { app, config, server: app.getHttpServer() };
};

/** A browser preflight, with exactly the two headers the player's POST makes non-simple. */
const preflight = (server: Server, origin: string, path = PROGRESS_PATH) =>
  request(server)
    .options(path)
    .set('Origin', origin)
    .set('Access-Control-Request-Method', 'POST')
    .set('Access-Control-Request-Headers', 'content-type,x-player-token');

describe('CORS_ORIGINS (config)', () => {
  it('defaults to "any origin" with an empty, frozen list', () => {
    const config = loadConfig({});

    expect(config.corsOrigins).toEqual([]);
    expect(Object.isFrozen(config.corsOrigins)).toBe(true);
    // Same meaning for an unset variable and an explicitly empty one (compose `${VAR:-}`).
    expect(loadConfig({ CORS_ORIGINS: '' }).corsOrigins).toEqual([]);
    expect(loadConfig({ CORS_ORIGINS: '   ' }).corsOrigins).toEqual([]);
  });

  it('reads "*" as "any origin" instead of a literal header value', () => {
    expect(loadConfig({ CORS_ORIGINS: '*' }).corsOrigins).toEqual([]);
  });

  it('normalizes, de-duplicates and trims the list', () => {
    const config = loadConfig({
      CORS_ORIGINS: ` ${PLAYER_ORIGIN}/ , http://Player.Test:8498, http://player.test:8498 , ,${OTHER_ORIGIN}`,
    });

    // Trailing slash dropped, host lowercased, duplicate collapsed, blank chunk ignored.
    expect(config.corsOrigins).toEqual([PLAYER_ORIGIN, 'http://player.test:8498', OTHER_ORIGIN]);
    expect(Object.isFrozen(config.corsOrigins)).toBe(true);
  });

  it('fails the boot for an entry that is not an origin', () => {
    const boom = (): unknown =>
      loadConfig({ CORS_ORIGINS: '192.168.1.12:8498,http://a:1/path,ftp://b:2' });

    expect(boom).toThrow(ConfigError);
    try {
      boom();
    } catch (error) {
      const failure = error as ConfigError;
      // Every bad entry is reported at once, the way the rest of the config reports problems.
      expect(failure.problems.filter((one) => one.includes('CORS_ORIGINS'))).toHaveLength(3);
    }
  });
});

describe('corsOptions', () => {
  it('echoes any origin by default and advertises the player headers and methods', () => {
    const options = corsOptions(loadConfig({}));

    expect(options.origin).toBe(true);
    expect(options.credentials).toBe(false);
    expect(options.preflightContinue).toBe(false);
    expect(options.optionsSuccessStatus).toBe(204);
    expect(options.methods).toEqual([...CORS_METHODS]);
    expect(options.methods).toEqual(
      expect.arrayContaining(['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS']),
    );
    expect(options.allowedHeaders).toEqual([...CORS_ALLOWED_HEADERS]);
    expect((options.allowedHeaders as string[]).map((one) => one.toLowerCase())).toEqual(
      expect.arrayContaining(['content-type', 'x-player-token']),
    );
  });

  it('narrows to the configured origins when CORS_ORIGINS is set', () => {
    const options = corsOptions(loadConfig({ CORS_ORIGINS: `${PLAYER_ORIGIN},${OTHER_ORIGIN}` }));

    expect(options.origin).toEqual([PLAYER_ORIGIN, OTHER_ORIGIN]);
  });
});

describe('preflight OPTIONS (the actual bug)', () => {
  it('answers 204 for the player origin with the echoed origin, POST and x-player-token', async () => {
    const { server } = await boot();

    const response = await preflight(server, PLAYER_ORIGIN).expect(204);

    expect(response.headers['access-control-allow-origin']).toBe(PLAYER_ORIGIN);
    expect(response.headers['access-control-allow-methods']).toContain('POST');
    expect(response.headers['access-control-allow-methods']).toContain('OPTIONS');
    expect(response.headers['access-control-allow-headers'].toLowerCase()).toContain(
      'x-player-token',
    );
    expect(response.headers['access-control-allow-headers'].toLowerCase()).toContain(
      'content-type',
    );
    expect(response.headers.vary).toContain('Origin');
    // No cookies anywhere in the api, so the browser is never told to send credentials.
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('works with a configured allowlist that contains the origin', async () => {
    const { server } = await boot({ CORS_ORIGINS: PLAYER_ORIGIN });

    const response = await preflight(server, PLAYER_ORIGIN).expect(204);

    expect(response.headers['access-control-allow-origin']).toBe(PLAYER_ORIGIN);
    expect(response.headers['access-control-allow-headers'].toLowerCase()).toContain(
      'x-player-token',
    );
  });

  it('answers 204 without an allow-origin header for an origin outside the allowlist', async () => {
    const { server } = await boot({ CORS_ORIGINS: PLAYER_ORIGIN });

    const response = await preflight(server, OTHER_ORIGIN).expect(204);

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('no longer 404s the preflight on the queue SSE route', async () => {
    const { server } = await boot();

    const response = await preflight(server, PLAYER_ORIGIN, '/api/v1/queue/stream').expect(204);

    expect(response.headers['access-control-allow-origin']).toBe(PLAYER_ORIGIN);
  });
});

describe('the POST that follows the preflight', () => {
  it('reaches the progress controller instead of dying in the CORS layer', async () => {
    const { server } = await boot();

    // No token: the gate answers 401 `unauthorized` — proof the route ran (a missing route would be
    // Nest's `Cannot POST …`), and proof the Origin never enters the decision.
    const response = await request(server)
      .post(PROGRESS_PATH)
      .set('Origin', PLAYER_ORIGIN)
      .send({ positionSeconds: 30, durationSeconds: 1440 })
      .expect(401);

    expect(response.body).toEqual({ error: 'unauthorized' });
    expect(response.headers['access-control-allow-origin']).toBe(PLAYER_ORIGIN);
  });

  it('answers the documented 404 for an unknown episode, still with the CORS headers', async () => {
    const { server } = await boot();

    const response = await request(server)
      .post(PROGRESS_PATH)
      .set('Origin', PLAYER_ORIGIN)
      .set('X-Player-Token', PLAYER_TOKEN)
      .send({ positionSeconds: 30, durationSeconds: 1440 })
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
    expect(response.headers['access-control-allow-origin']).toBe(PLAYER_ORIGIN);
  });
});

describe('nothing regresses for same-origin traffic or the SSE feed', () => {
  it('a same-origin request (no Origin header) keeps its plain answer and gains no CORS headers', async () => {
    const hub = await startStubHub();
    try {
      const { server } = await boot({ HUB_URL: hub.url });

      const response = await request(server).get('/health').expect(200);

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.body).toMatchObject({ status: 'ok' });
    } finally {
      await hub.close();
    }
  });

  it('a cross-origin GET is served, not blocked: CORS is a browser gate, not authorization', async () => {
    const hub = await startStubHub();
    try {
      const { server } = await boot({ CORS_ORIGINS: PLAYER_ORIGIN, HUB_URL: hub.url });

      const response = await request(server).get('/health').set('Origin', OTHER_ORIGIN).expect(200);

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await hub.close();
    }
  });

  it('the SSE route keeps its own headers and gains the origin echo', async () => {
    const { server } = await boot();

    // Read only the first frame, then hang up: the stream never ends on its own.
    const response = await request(server)
      .get('/api/v1/queue/stream')
      .set('Origin', PLAYER_ORIGIN)
      .buffer(false)
      .parse((res, done) => {
        let text = '';
        res.on('data', (chunk: Buffer) => {
          text += chunk.toString('utf8');
          if (text.includes('event: ready')) {
            // `parse` hands back superagent's Response; the socket lives on the real message.
            (res as unknown as { destroy(): void }).destroy();
            done(null, text);
          }
        });
        res.on('end', () => done(null, text));
        res.on('error', done);
      });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.headers['cache-control']).toContain('no-cache');
    expect(response.headers['access-control-allow-origin']).toBe(PLAYER_ORIGIN);
  });
});

const CUES_PATH = '/api/v1/translator/cues';
const CUES_BODY = {
  cues: [{ id: 'c1', start: 0, end: 2, text: 'ola' }],
};

const assertTranslatorCuesCors = (headers: Record<string, unknown>): void => {
  expect(headers['access-control-allow-origin']).toBe('*');
  expect(headers['access-control-allow-headers']).toBe('Content-Type');
  expect(headers['access-control-allow-methods']).toBe('POST, OPTIONS');
  expect(headers['access-control-allow-credentials']).toBeUndefined();
  expect(headers['access-control-max-age']).toBeUndefined();
  expect(String(headers.vary ?? '')).not.toContain('Origin');
};

const bootTranslatorCues = (env: Record<string, string | undefined> = {}) =>
  boot(env, [
    {
      provide: TranslatorExecutorClient,
      useValue: {
        wake: async () => 'woken',
        cues: async () => ({ status: 200, body: { ...CUES_BODY, model: 'argos' } }),
      },
    },
  ]);

describe('translator live cues CORS contract through production wiring', () => {
  it('OPTIONS with Origin answers 204 with exact translator headers despite CORS_ORIGINS', async () => {
    const { server } = await bootTranslatorCues({ CORS_ORIGINS: OTHER_ORIGIN });

    const response = await request(server)
      .options(CUES_PATH)
      .set('Origin', PLAYER_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type')
      .expect(204);

    assertTranslatorCuesCors(response.headers);
    expect(response.headers['access-control-allow-origin']).not.toBe(PLAYER_ORIGIN);
  });

  it('OPTIONS without Origin answers 204 with the same exact translator headers', async () => {
    const { server } = await bootTranslatorCues({ CORS_ORIGINS: PLAYER_ORIGIN });

    const response = await request(server).options(CUES_PATH).expect(204);

    assertTranslatorCuesCors(response.headers);
  });

  it('POST with Origin keeps the exact translator headers and is not overwritten by global CORS', async () => {
    const { server } = await bootTranslatorCues({ CORS_ORIGINS: OTHER_ORIGIN });

    const response = await request(server)
      .post(CUES_PATH)
      .set('Origin', PLAYER_ORIGIN)
      .send(CUES_BODY)
      .expect(200);

    expect(response.body).toEqual({ ...CUES_BODY, model: 'argos' });
    assertTranslatorCuesCors(response.headers);
    expect(response.headers['access-control-allow-origin']).not.toBe(PLAYER_ORIGIN);
  });

  it('POST without Origin keeps the exact translator headers', async () => {
    const { server } = await bootTranslatorCues({ CORS_ORIGINS: OTHER_ORIGIN });

    const response = await request(server).post(CUES_PATH).send(CUES_BODY).expect(200);

    assertTranslatorCuesCors(response.headers);
  });

  it('leaves sibling paths under the global CORS policy', async () => {
    const { server } = await bootTranslatorCues({ CORS_ORIGINS: PLAYER_ORIGIN });

    const response = await request(server)
      .options(`${CUES_PATH}/sibling`)
      .set('Origin', PLAYER_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .expect(204);

    expect(response.headers['access-control-allow-origin']).toBe(PLAYER_ORIGIN);
    expect(response.headers['access-control-allow-methods']).toContain('GET');
    expect(response.headers['access-control-allow-headers'].toLowerCase()).toContain(
      'x-player-token',
    );
    expect(response.headers.vary).toContain('Origin');
  });
});
