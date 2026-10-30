import 'reflect-metadata';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config/config.js';
import { HealthController, probeHub } from './health.controller.js';
import type { DatabaseContext } from './db/index.js';

/**
 * Unit coverage for the health route internals. The HTTP-level behaviour (200, timing budget) lives
 * in `test/health.spec.ts`; here the controller is assembled from fakes so the composition of the
 * two probes is asserted without a database or a running hub.
 */

const fakeDatabase = (ping: () => Promise<boolean>): DatabaseContext =>
  ({ ping }) as unknown as DatabaseContext;

describe('HealthController', () => {
  it('combines probe results into the contract shape', async () => {
    const config = loadConfig({ HUB_URL: 'http://127.0.0.1:1' });
    const controller = new HealthController(
      fakeDatabase(async () => true),
      config,
    );

    const response = await controller.check();

    expect(response).toEqual({
      status: 'ok',
      db: 'ok',
      hub: 'down',
      version: config.version,
    });
  });

  it('reports db down instead of throwing when the probe rejects', async () => {
    const config = loadConfig({ HUB_URL: 'http://127.0.0.1:1' });
    const controller = new HealthController(
      fakeDatabase(() => Promise.reject(new Error('database is locked'))),
      config,
    );

    await expect(controller.check()).resolves.toMatchObject({ status: 'ok', db: 'down' });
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
