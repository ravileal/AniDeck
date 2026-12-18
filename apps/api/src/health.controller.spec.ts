import 'reflect-metadata';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config/config.js';
import { HealthController, probeHub } from './health.controller.js';
import type { DatabaseContext } from './db/index.js';

/**
 * Unit coverage for the health route internals. The HTTP-level behaviour (200/503, timing budget,
 * transitions) lives in `test/health.spec.ts`; here the controller is assembled from fakes so the
 * composition of the two probes and the HTTP status decision are asserted without a database.
 */

const fakeDatabase = (ping: () => Promise<boolean>): DatabaseContext =>
  ({ ping }) as unknown as DatabaseContext;

const fakeResponse = (): { response: Response; status: ReturnType<typeof vi.fn> } => {
  const status = vi.fn();
  return { response: { status } as unknown as Response, status };
};

const startHealthyHub = async (): Promise<{ url: string; close: () => Promise<void> }> => {
  const server = createServer((request, response) => {
    response.writeHead(request.url === '/health' ? 200 : 404, {
      'content-type': 'application/json',
    });
    response.end(JSON.stringify({ status: 'ok' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

describe('HealthController', () => {
  it('answers ok/200 with the canonical version when db and hub are healthy', async () => {
    const hub = await startHealthyHub();
    try {
      const config = loadConfig({ HUB_URL: hub.url, APP_VERSION: 'v1.12.4' });
      const controller = new HealthController(
        fakeDatabase(async () => true),
        config,
      );
      const { response, status } = fakeResponse();

      await expect(controller.check(response)).resolves.toEqual({
        status: 'ok',
        db: 'ok',
        hub: 'ok',
        version: '1.12.4',
      });
      expect(status).toHaveBeenCalledWith(200);
    } finally {
      await hub.close();
    }
  });

  it('answers unhealthy/503 when the hub is down (never 200 with a broken dependency)', async () => {
    const config = loadConfig({ HUB_URL: 'http://127.0.0.1:1' });
    const controller = new HealthController(
      fakeDatabase(async () => true),
      config,
    );
    const { response, status } = fakeResponse();

    const answer = await controller.check(response);

    expect(answer).toMatchObject({ status: 'unhealthy', db: 'ok', hub: 'down' });
    expect(answer.status).not.toBe('ok');
    expect(status).toHaveBeenCalledWith(503);
  });

  it('reports db down as unhealthy/503 instead of throwing when the probe rejects', async () => {
    const hub = await startHealthyHub();
    try {
      const config = loadConfig({ HUB_URL: hub.url });
      const controller = new HealthController(
        fakeDatabase(() => Promise.reject(new Error('database is locked'))),
        config,
      );
      const { response, status } = fakeResponse();

      const answer = await controller.check(response);

      expect(answer).toMatchObject({ status: 'unhealthy', db: 'down', hub: 'ok' });
      expect(answer.status).not.toBe('ok');
      expect(status).toHaveBeenCalledWith(503);
    } finally {
      await hub.close();
    }
  });

  it('reports both dependencies down as unhealthy/503', async () => {
    const config = loadConfig({ HUB_URL: 'http://127.0.0.1:1' });
    const controller = new HealthController(
      fakeDatabase(async () => false),
      config,
    );
    const { response, status } = fakeResponse();

    const answer = await controller.check(response);

    expect(answer).toMatchObject({ status: 'unhealthy', db: 'down', hub: 'down' });
    expect(status).toHaveBeenCalledWith(503);
  });

  it('transitions db ok -> down -> ok across check calls (before/during/after)', async () => {
    const hub = await startHealthyHub();
    try {
      let dbHealthy = true;
      const config = loadConfig({ HUB_URL: hub.url });
      const controller = new HealthController(
        fakeDatabase(async () => dbHealthy),
        config,
      );

      const before = fakeResponse();
      await expect(controller.check(before.response)).resolves.toMatchObject({
        status: 'ok',
        db: 'ok',
      });
      expect(before.status).toHaveBeenCalledWith(200);

      dbHealthy = false;
      const during = fakeResponse();
      await expect(controller.check(during.response)).resolves.toMatchObject({
        status: 'unhealthy',
        db: 'down',
        hub: 'ok',
      });
      expect(during.status).toHaveBeenCalledWith(503);

      dbHealthy = true;
      const after = fakeResponse();
      await expect(controller.check(after.response)).resolves.toMatchObject({
        status: 'ok',
        db: 'ok',
        hub: 'ok',
      });
      expect(after.status).toHaveBeenCalledWith(200);
    } finally {
      await hub.close();
    }
  });
});

describe('probeHub', () => {
  it('treats a non-2xx answer as down', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(503);
      response.end('unavailable');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;

    try {
      await expect(probeHub(`http://127.0.0.1:${address.port}`)).resolves.toBe('down');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('gives up at the declared deadline when the hub never answers', async () => {
    const server = createServer(() => {
      // accepts the connection and never replies
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;

    try {
      const startedAt = Date.now();
      await expect(probeHub(`http://127.0.0.1:${address.port}`, 200)).resolves.toBe('down');
      expect(Date.now() - startedAt).toBeLessThan(1000);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('ignores a trailing slash on HUB_URL', async () => {
    const server = createServer((request, response) => {
      response.writeHead(request.url === '/health' ? 200 : 404);
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;

    try {
      await expect(probeHub(`http://127.0.0.1:${address.port}/`)).resolves.toBe('ok');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
