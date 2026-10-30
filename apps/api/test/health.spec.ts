import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { DATABASE_CONTEXT } from '../src/db/nest.providers.js';
import type { DatabaseContext } from '../src/db/index.js';
import { HUB_PROBE_TIMEOUT_MS } from '../src/health.controller.js';
import { createTestApp, missingWebDist } from './helpers.js';

/**
 * `GET /health` against real sockets: a stub hub that answers, a stub hub that accepts the
 * connection and never replies (the case the 3 s budget exists for), and a database that fails.
 */

const openApps: INestApplication[] = [];
const openServers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(
    openServers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

/** Starts a hub stub; `hang: true` keeps the socket open and never answers. */
const startHubStub = async (mode: 'healthy' | 'hang'): Promise<string> => {
  const server = createServer((_request, response) => {
    if (mode === 'hang') return;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'ok' }));
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
};

describe('GET /health', () => {
  it('reports db and hub as ok', async () => {
    const hubUrl = await startHubStub('healthy');
    const { app } = await createTestApp({ env: { HUB_URL: hubUrl, WEB_DIST: missingWebDist() } });
    openApps.push(app);

    const response = await request(app.getHttpServer()).get('/health').expect(200);

    expect(response.body).toMatchObject({ status: 'ok', db: 'ok', hub: 'ok' });
    expect(response.body.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(Object.keys(response.body).sort()).toEqual(['db', 'hub', 'status', 'version']);
  });

  it('answers in under 3 s while the hub hangs, reporting hub down', async () => {
    const hubUrl = await startHubStub('hang');
    const { app } = await createTestApp({ env: { HUB_URL: hubUrl, WEB_DIST: missingWebDist() } });
    openApps.push(app);

    const startedAt = Date.now();
    const response = await request(app.getHttpServer()).get('/health').expect(200);
    const elapsedMs = Date.now() - startedAt;

    expect(response.body).toMatchObject({ status: 'ok', db: 'ok', hub: 'down' });
    expect(elapsedMs).toBeLessThan(3000);
    // The probe must give up on its own, well before the route budget.
    expect(elapsedMs).toBeGreaterThanOrEqual(HUB_PROBE_TIMEOUT_MS - 100);
  });

  it('reports hub down when nothing listens on HUB_URL', async () => {
    const { app } = await createTestApp({
      env: { HUB_URL: 'http://127.0.0.1:1', WEB_DIST: missingWebDist() },
    });
    openApps.push(app);

    const response = await request(app.getHttpServer()).get('/health').expect(200);

    expect(response.body).toMatchObject({ status: 'ok', db: 'ok', hub: 'down' });
  });

  it('reports db down (still 200) when the query fails', async () => {
    const { app } = await createTestApp({ env: { WEB_DIST: missingWebDist() } });
    openApps.push(app);

    await app.get<DatabaseContext>(DATABASE_CONTEXT).close();

    const response = await request(app.getHttpServer()).get('/health').expect(200);

    expect(response.body).toMatchObject({ status: 'ok', db: 'down' });
  });

  it('creates the SQLite file at DB_PATH when the api boots on an empty database', async () => {
    const dbPath = join(
      tmpdir(),
      `anime-tracker-health-${process.pid}-${Date.now()}`,
      'anime-tracker.db',
    );
    expect(existsSync(dbPath)).toBe(false);

    const { app } = await createTestApp({
      dbPath,
      env: { WEB_DIST: missingWebDist(), HUB_URL: 'http://127.0.0.1:1' },
    });
    openApps.push(app);

    await request(app.getHttpServer()).get('/health').expect(200);
    expect(existsSync(dbPath)).toBe(true);
  });
});
