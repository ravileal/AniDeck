import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { DATABASE_CONTEXT } from '../src/db/nest.providers.js';
import type { DatabaseContext } from '../src/db/index.js';
import { HUB_PROBE_TIMEOUT_MS } from '../src/health.controller.js';
import { createTestApp, missingWebDist, startStubHub } from './helpers.js';
import type { StubHub } from './helpers.js';

/**
 * `GET /health` against real sockets: a stub hub that answers (healthy/unhealthy/hangs) and a
 * database that fails. Healthy is 200 with `status=ok`; any down dependency is 503 with
 * `status=unhealthy`, and the before/during/after spec proves recovery goes back to 200.
 */

const openApps: INestApplication[] = [];
const openHubs: StubHub[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(openHubs.splice(0).map((hub) => hub.close()));
});

const hubStub = async (): Promise<StubHub> => {
  const hub = await startStubHub();
  openHubs.push(hub);
  return hub;
};

describe('GET /health', () => {
  it('reports db, hub and normalized version as ok (200) in /health and /config', async () => {
    const hub = await hubStub();
    const { app } = await createTestApp({
      env: { HUB_URL: hub.url, APP_VERSION: 'v1.12.4', WEB_DIST: missingWebDist() },
    });
    openApps.push(app);

    const response = await request(app.getHttpServer()).get('/health').expect(200);

    expect(response.body).toEqual({
      status: 'ok',
      db: 'ok',
      hub: 'ok',
      version: '1.12.4',
    });
    expect(Object.keys(response.body).sort()).toEqual(['db', 'hub', 'status', 'version']);

    const config = await request(app.getHttpServer()).get('/config').expect(200);
    expect(config.body.version).toBe('1.12.4');
  });

  it('reports hub down as 503 unhealthy when the hub answers non-2xx', async () => {
    const hub = await hubStub();
    hub.setMode('unhealthy');
    const { app } = await createTestApp({
      env: { HUB_URL: hub.url, WEB_DIST: missingWebDist() },
    });
    openApps.push(app);

    const response = await request(app.getHttpServer()).get('/health').expect(503);

    expect(response.body).toMatchObject({ status: 'unhealthy', db: 'ok', hub: 'down' });
    expect(response.body.status).not.toBe('ok');
    expect(response.body.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('answers in under 3 s while the hub hangs, reporting 503 unhealthy and hub down', async () => {
    const hub = await hubStub();
    hub.setMode('hang');
    const { app } = await createTestApp({
      env: { HUB_URL: hub.url, WEB_DIST: missingWebDist() },
    });
    openApps.push(app);

    const startedAt = Date.now();
    const response = await request(app.getHttpServer()).get('/health').expect(503);
    const elapsedMs = Date.now() - startedAt;

    expect(response.body).toMatchObject({ status: 'unhealthy', db: 'ok', hub: 'down' });
    expect(response.body.status).not.toBe('ok');
    expect(elapsedMs).toBeLessThan(3000);
    // The probe must give up on its own, well before the route budget.
    expect(elapsedMs).toBeGreaterThanOrEqual(HUB_PROBE_TIMEOUT_MS - 100);
  });

  it('reports hub down as 503 unhealthy when nothing listens on HUB_URL', async () => {
    const { app } = await createTestApp({
      env: { HUB_URL: 'http://127.0.0.1:1', WEB_DIST: missingWebDist() },
    });
    openApps.push(app);

    const response = await request(app.getHttpServer()).get('/health').expect(503);

    expect(response.body).toMatchObject({ status: 'unhealthy', db: 'ok', hub: 'down' });
  });

  it('reports db down (503 unhealthy) when the query fails, still with hub ok', async () => {
    const hub = await hubStub();
    const { app } = await createTestApp({
      env: { HUB_URL: hub.url, WEB_DIST: missingWebDist() },
    });
    openApps.push(app);

    await app.get<DatabaseContext>(DATABASE_CONTEXT).close();

    const response = await request(app.getHttpServer()).get('/health').expect(503);

    expect(response.body).toMatchObject({ status: 'unhealthy', db: 'down', hub: 'ok' });
    expect(response.body.status).not.toBe('ok');
  });

  it('reports both db and hub down as 503 unhealthy', async () => {
    const hub = await hubStub();
    hub.setMode('unhealthy');
    const { app } = await createTestApp({
      env: { HUB_URL: hub.url, WEB_DIST: missingWebDist() },
    });
    openApps.push(app);

    await app.get<DatabaseContext>(DATABASE_CONTEXT).close();

    const response = await request(app.getHttpServer()).get('/health').expect(503);

    expect(response.body).toMatchObject({ status: 'unhealthy', db: 'down', hub: 'down' });
  });

  it('transitions before/during/after when the hub goes down and recovers', async () => {
    const hub = await hubStub();
    const { app } = await createTestApp({
      env: { HUB_URL: hub.url, WEB_DIST: missingWebDist() },
    });
    openApps.push(app);

    // BEFORE: healthy hub and database -> 200 ok, no unhealthy marker.
    const before = await request(app.getHttpServer()).get('/health').expect(200);
    expect(before.body).toMatchObject({ status: 'ok', db: 'ok', hub: 'ok' });
    expect(before.body.status).not.toBe('unhealthy');

    // DURING: hub down -> 503 unhealthy; 200/status ok must not appear.
    hub.setMode('unhealthy');
    const during = await request(app.getHttpServer()).get('/health').expect(503);
    expect(during.body).toMatchObject({ status: 'unhealthy', db: 'ok', hub: 'down' });
    expect(during.body.status).not.toBe('ok');
    expect(during.body.hub).not.toBe('ok');

    // AFTER: hub recovers -> 200 ok again; unhealthy marker disappears.
    hub.setMode('healthy');
    const after = await request(app.getHttpServer()).get('/health').expect(200);
    expect(after.body).toMatchObject({ status: 'ok', db: 'ok', hub: 'ok' });
    expect(after.body.status).not.toBe('unhealthy');
    expect(after.body.hub).not.toBe('down');
  });

  it('creates the SQLite file at DB_PATH when the api boots on an empty database', async () => {
    const hub = await hubStub();
    const dbPath = join(tmpdir(), `anideck-health-${process.pid}-${Date.now()}`, 'anideck.db');
    expect(existsSync(dbPath)).toBe(false);

    const { app } = await createTestApp({
      dbPath,
      env: { WEB_DIST: missingWebDist(), HUB_URL: hub.url },
    });
    openApps.push(app);

    await request(app.getHttpServer()).get('/health').expect(200);
    expect(existsSync(dbPath)).toBe(true);
  });
});
