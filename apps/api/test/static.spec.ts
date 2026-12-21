import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { createTestApp, makeWebDist, missingWebDist, startStubHub } from './helpers.js';
import type { StubHub } from './helpers.js';

/**
 * Single-ingress behaviour (docs/contracts.md `GET /`): the web bundle is served at `/`, SPA routes
 * fall back to `index.html`, real asset 404s stay 404, `/api/*` never returns HTML, and a missing
 * build degrades to `{"error":"web_build_missing"}` without taking the rest of the api down.
 */

const openApps: INestApplication[] = [];
const openHubs: StubHub[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(openHubs.splice(0).map((hub) => hub.close()));
});

describe('static ingress with a built bundle', () => {
  const boot = async (): Promise<INestApplication> => {
    const hub = await startStubHub();
    openHubs.push(hub);
    const { app } = await createTestApp({
      env: { WEB_DIST: makeWebDist(), HUB_URL: hub.url },
    });
    openApps.push(app);
    return app;
  };

  it('serves index.html at / with an html content type', async () => {
    const app = await boot();

    const response = await request(app.getHttpServer()).get('/').expect(200);

    expect(response.headers['content-type']).toContain('text/html');
    expect(response.text).toContain('<div id="root"></div>');
  });

  it('answers the curl -I case (HEAD /) with 200 and text/html', async () => {
    const app = await boot();

    const response = await request(app.getHttpServer()).head('/').expect(200);

    expect(response.headers['content-type']).toContain('text/html');
  });

  it('falls back to index.html for SPA routes', async () => {
    const app = await boot();

    const response = await request(app.getHttpServer()).get('/library/42/episodes').expect(200);

    expect(response.headers['content-type']).toContain('text/html');
    expect(response.text).toContain('<div id="root"></div>');
  });

  it('serves hashed assets and keeps a 404 for a missing file with an extension', async () => {
    const app = await boot();
    const server = app.getHttpServer();

    const asset = await request(server).get('/assets/index-abc123.js').expect(200);
    expect(asset.text).toContain('console.log("bundle");');

    const missing = await request(server).get('/assets/missing.js').expect(404);
    expect(missing.text).not.toContain('<div id="root"></div>');
  });

  it('never answers /api/* with the SPA document', async () => {
    const app = await boot();

    const response = await request(app.getHttpServer()).get('/api/v1/does-not-exist').expect(404);

    expect(response.text).not.toContain('<div id="root"></div>');
  });

  it('keeps /health and /config working (unprefixed, outside the SPA fallback)', async () => {
    const app = await boot();
    const server = app.getHttpServer();

    await request(server).get('/health').expect(200);
    const config = await request(server).get('/config').expect(200);
    expect(config.body.libraryPath).toBeTruthy();
  });
});

describe('static ingress without a build', () => {
  const boot = async (): Promise<INestApplication> => {
    const hub = await startStubHub();
    openHubs.push(hub);
    const { app } = await createTestApp({
      env: { WEB_DIST: missingWebDist(), HUB_URL: hub.url },
    });
    openApps.push(app);
    return app;
  };

  it('answers 404 {"error":"web_build_missing"} at / and for SPA routes', async () => {
    const app = await boot();
    const server = app.getHttpServer();

    const root = await request(server).get('/').expect(404);
    expect(root.body).toEqual({ error: 'web_build_missing' });

    const spa = await request(server).get('/library').expect(404);
    expect(spa.body).toEqual({ error: 'web_build_missing' });
  });

  it('leaves the api fully functional', async () => {
    const app = await boot();
    const server = app.getHttpServer();

    const health = await request(server).get('/health').expect(200);
    expect(health.body).toMatchObject({ status: 'ok', db: 'ok', hub: 'ok' });

    const config = await request(server).get('/config').expect(200);
    expect(config.body.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
