import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { createTestApp, missingWebDist } from './helpers.js';

/**
 * Spec 56 API contract, over real HTTP sockets: the api proxy (`createTestApp` → real AppModule)
 * talks to a fake hub server, so headers, query forcing, error sanitization, export and SSE
 * forwarding/cleanup are all measured on the wire.
 */

type HubHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => void;

interface Hub {
  url: string;
  requests: Array<{ method: string; url: string; headers: IncomingMessage['headers'] }>;
  setHandler(next: HubHandler): void;
  waitFor(predicate: () => boolean, timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
}

const startFakeHub = async (initial?: HubHandler): Promise<Hub> => {
  let handler: HubHandler =
    initial ??
    ((_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
    });
  const requests: Hub['requests'] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://hub.local');
    requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
    handler(req, res, url);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    setHandler(next): void {
      handler = next;
    },
    async waitFor(predicate, timeoutMs = 3000): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error('condition was not met in time');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    close(): Promise<void> {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const PAGE = {
  logs: [
    {
      id: 9,
      ts: '2026-12-18T17:00:00.000Z',
      received_at: '2026-12-18T17:00:01.000Z',
      service: 'anideck',
      module: 'downloader',
      level: 'info',
      message: 'episodio importado',
      trace_id: null,
      container: null,
      attrs: { outcome: 'success' },
    },
  ],
  next_cursor: '9',
  total: 1842,
  order: 'asc',
  modules: ['downloader', 'system'],
};

const openApps: INestApplication[] = [];
const hubs: Hub[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(hubs.splice(0).map((hub) => hub.close()));
});

const boot = async (
  env: Record<string, string | undefined>,
): Promise<{ app: INestApplication; hub: Hub }> => {
  const hub = await startFakeHub();
  hubs.push(hub);
  const { app } = await createTestApp({
    env: { HUB_URL: hub.url, WEB_DIST: missingWebDist(), ...env },
  });
  openApps.push(app);
  return { app, hub };
};

const SVC = { HUB_LOGS_TOKEN: 'scoped-secret-token' } as const;

const pathOf = (call: Hub['requests'][number]): string =>
  new URL(call.url, 'http://hub.local').pathname;

const logsCalls = (hub: Hub): Hub['requests'] =>
  hub.requests.filter((call) => pathOf(call).startsWith('/logs') || pathOf(call) === '/health');

describe('GET /api/v1/logs', () => {
  it('without HUB_LOGS_TOKEN answers 503 logs_unavailable and never calls the hub', async () => {
    const { app, hub } = await boot({});

    for (const path of ['/api/v1/logs', '/api/v1/logs/export', '/api/v1/logs/status']) {
      const response = await request(app.getHttpServer()).get(path).expect(503);
      expect(response.body).toMatchObject({
        error: 'logs_unavailable',
        message: expect.any(String),
      });
      expect(response.text).not.toContain(hub.url);
    }
    const stream = await request(app.getHttpServer()).get('/api/v1/logs/stream').expect(503);
    expect(stream.body.error).toBe('logs_unavailable');
    expect(logsCalls(hub)).toHaveLength(0);
  });

  it('forwards only allowed filters, forces service=anideck and sends x-log-token', async () => {
    const { app, hub } = await boot(SVC);
    hub.setHandler((_req, res) => json(res, 200, PAGE));

    const response = await request(app.getHttpServer())
      .get(
        '/api/v1/logs?service=other&level=warn&module=downloader&q=episodio&limit=25' +
          '&cursor=10&order=asc&since=2026-01-01T00:00:00Z&until=2026-01-02T00:00:00Z' +
          '&trace_id=t1&container=c1&evil=drop',
      )
      .expect(200);

    expect(response.body).toEqual(PAGE);
    const calls = logsCalls(hub);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    const upstream = new URL(call.url, 'http://hub.local');
    expect(upstream.pathname).toBe('/logs');
    expect(upstream.searchParams.getAll('service')).toEqual(['anideck']);
    expect(Object.fromEntries(upstream.searchParams)).toEqual({
      service: 'anideck',
      level: 'warn',
      module: 'downloader',
      q: 'episodio',
      limit: '25',
      cursor: '10',
      order: 'asc',
      since: '2026-01-01T00:00:00Z',
      until: '2026-01-02T00:00:00Z',
      trace_id: 't1',
      container: 'c1',
    });
    expect(call.headers['x-log-token']).toBe('scoped-secret-token');
  });

  it('maps upstream auth/validation/server errors to sanitized proxy errors', async () => {
    const { app, hub } = await boot(SVC);
    const rawSecret = 'raw-upstream-body-scoped-secret-token';

    hub.setHandler((_req, res) => json(res, 401, { error: 'unauthorized', detail: rawSecret }));
    const unauthorized = await request(app.getHttpServer()).get('/api/v1/logs').expect(502);
    expect(unauthorized.body).toEqual({ error: 'logs_upstream_auth' });

    hub.setHandler((_req, res) => json(res, 403, { error: 'forbidden_service' }));
    const forbidden = await request(app.getHttpServer()).get('/api/v1/logs').expect(502);
    expect(forbidden.body).toEqual({ error: 'logs_upstream_auth' });

    hub.setHandler((_req, res) => json(res, 400, { error: 'invalid_level', message: rawSecret }));
    const bad = await request(app.getHttpServer()).get('/api/v1/logs?level=nope').expect(400);
    expect(bad.body).toEqual({ error: 'invalid_level' });
    expect(bad.text).not.toContain(rawSecret);

    hub.setHandler((_req, res) => json(res, 400, { error: `leak ${rawSecret}` }));
    const weirdBad = await request(app.getHttpServer()).get('/api/v1/logs').expect(400);
    expect(weirdBad.body).toEqual({ error: 'invalid_request' });

    hub.setHandler((_req, res) => json(res, 500, { error: 'boom', message: rawSecret }));
    const failed = await request(app.getHttpServer()).get('/api/v1/logs').expect(502);
    expect(failed.body).toEqual({ error: 'logs_upstream_error' });

    for (const response of [unauthorized, forbidden, bad, weirdBad, failed]) {
      expect(response.text).not.toContain('scoped-secret-token');
      expect(response.text).not.toContain(hub.url);
      expect(response.text).not.toContain(rawSecret);
    }
  });

  it('maps a transport failure to 503 logs_unavailable without echoing the URL', async () => {
    const hub = await startFakeHub();
    hubs.push(hub);
    const deadUrl = hub.url;
    await hub.close();
    hubs.splice(hubs.indexOf(hub), 1);

    const { app } = await createTestApp({
      env: { HUB_URL: deadUrl, HUB_LOGS_TOKEN: 'token', WEB_DIST: missingWebDist() },
    });
    openApps.push(app);

    const response = await request(app.getHttpServer()).get('/api/v1/logs').expect(503);
    expect(response.body).toEqual({ error: 'logs_unavailable' });
    expect(response.text).not.toContain(deadUrl);
    expect(response.text).not.toContain('token');
  });
});

describe('GET /api/v1/logs/export', () => {
  it('answers the hub text with attachment headers, cache-control no-store and forced scope', async () => {
    const { app, hub } = await boot(SVC);
    hub.setHandler((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('[2026-12-18T17:00:00.000Z] [DOWNLOADER] INFO baixou\n');
    });

    const response = await request(app.getHttpServer())
      .get('/api/v1/logs/export?service=other&level=info&module=downloader')
      .expect(200);

    expect(response.headers['content-type']).toContain('text/plain; charset=utf-8');
    expect(response.headers['content-disposition']).toBe('attachment; filename="anideck-logs.log"');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.text).toBe('[2026-12-18T17:00:00.000Z] [DOWNLOADER] INFO baixou\n');

    const call = logsCalls(hub)[0]!;
    expect(call.method).toBe('GET');
    expect(new URL(call.url, 'http://hub.local').pathname).toBe('/logs/export');
    const params = new URL(call.url, 'http://hub.local').searchParams;
    expect(params.getAll('service')).toEqual(['anideck']);
    expect(params.get('level')).toBe('info');
    expect(params.get('module')).toBe('downloader');
    expect(logsCalls(hub)).toHaveLength(1);
  });
});

describe('GET /api/v1/logs/status', () => {
  it('measures hub up -> down -> up as 200 live boolean with uptime/version and checked_at', async () => {
    const { app, hub } = await boot(SVC);
    hub.setHandler((_req, res) => json(res, 200, { ok: true, version: '1.4.2', uptime_s: 15120 }));

    const before = await request(app.getHttpServer()).get('/api/v1/logs/status').expect(200);
    expect(before.body).toMatchObject({ live: true, uptime_s: 15120, version: '1.4.2' });
    expect(Number.isNaN(Date.parse(before.body.checked_at as string))).toBe(false);
    const health = logsCalls(hub).at(-1)!;
    expect(health.headers['x-log-token']).toBe('scoped-secret-token');
    expect(pathOf(health)).toBe('/health');

    hub.setHandler((_req, res) => json(res, 503, { ok: false }));
    const during = await request(app.getHttpServer()).get('/api/v1/logs/status').expect(200);
    expect(during.body).toMatchObject({ live: false, uptime_s: null, version: null });

    hub.setHandler((_req, res) => json(res, 200, { ok: true, version: '1.4.2', uptime_s: 15121 }));
    const after = await request(app.getHttpServer()).get('/api/v1/logs/status').expect(200);
    expect(after.body).toMatchObject({ live: true, uptime_s: 15121, version: '1.4.2' });
  });

  it('answers live:false within the short budget when the hub hangs', async () => {
    const { app, hub } = await boot(SVC);
    hub.setHandler(() => {
      // accept and never reply
    });

    const startedAt = Date.now();
    const response = await request(app.getHttpServer()).get('/api/v1/logs/status').expect(200);
    const elapsed = Date.now() - startedAt;

    expect(response.body).toMatchObject({ live: false, uptime_s: null, version: null });
    expect(elapsed).toBeGreaterThanOrEqual(1400);
    expect(elapsed).toBeLessThan(3000);
  });
});

describe('GET /api/v1/logs/stream', () => {
  const streamHub = (hub: Hub, onClose: () => void): void => {
    hub.setHandler((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.write('event: ready\ndata: {"cursor":7}\n\n');
      res.write('event: log\ndata: {"id":8,"message":"novo"}\n\n');
      res.on('close', onClose);
      req.on('close', onClose);
    });
  };

  it('proxies SSE headers/chunks with forced scope, after and Last-Event-ID', async () => {
    const { app, hub } = await boot(SVC);
    let closed = 0;
    streamHub(hub, () => {
      closed += 1;
    });

    await app.listen(0, '127.0.0.1');
    const controller = new AbortController();
    const response = await fetch(
      `http://127.0.0.1:${String((app.getHttpServer().address() as AddressInfo).port)}` +
        `/api/v1/logs/stream?service=other&level=error&after=7`,
      { headers: { 'Last-Event-ID': '7' }, signal: controller.signal },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('x-accel-buffering')).toBe('no');

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('event: log')) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    expect(text).toContain('event: ready');
    expect(text).toContain('data: {"cursor":7}');
    expect(text).toContain('event: log');
    expect(text).toContain('data: {"id":8,"message":"novo"}');

    const call = logsCalls(hub).find((entry) => pathOf(entry) === '/logs/stream')!;
    const params = new URL(call.url, 'http://hub.local').searchParams;
    expect(pathOf(call)).toBe('/logs/stream');
    expect(params.getAll('service')).toEqual(['anideck']);
    expect(params.get('level')).toBe('error');
    expect(params.get('after')).toBe('7');
    expect(call.headers['last-event-id']).toBe('7');
    expect(call.headers['x-log-token']).toBe('scoped-secret-token');

    // DEPOIS: closing the client aborts the upstream stream and finishes the response.
    controller.abort();
    await hub.waitFor(() => closed > 0, 3000);
    expect(closed).toBeGreaterThan(0);
  });

  it('turns upstream errors before headers into sanitized JSON', async () => {
    const { app, hub } = await boot(SVC);
    hub.setHandler((_req, res) => json(res, 401, { error: 'unauthorized', leak: 'nope' }));

    const response = await request(app.getHttpServer()).get('/api/v1/logs/stream').expect(502);
    expect(response.body).toEqual({ error: 'logs_upstream_auth' });
    expect(response.text).not.toContain('scoped-secret-token');

    hub.setHandler((_req, res) => json(res, 400, { error: 'invalid_time', message: 'secret' }));
    const bad = await request(app.getHttpServer())
      .get('/api/v1/logs/stream?since=nope')
      .expect(400);
    expect(bad.body).toEqual({ error: 'invalid_time' });
  });

  it('turns an unreachable hub into 503 JSON before opening the stream', async () => {
    const hub = await startFakeHub();
    hubs.push(hub);
    const deadUrl = hub.url;
    await hub.close();
    hubs.splice(hubs.indexOf(hub), 1);
    const { app } = await createTestApp({
      env: { HUB_URL: deadUrl, HUB_LOGS_TOKEN: 'token', WEB_DIST: missingWebDist() },
    });
    openApps.push(app);

    const response = await request(app.getHttpServer()).get('/api/v1/logs/stream').expect(503);
    expect(response.body).toEqual({ error: 'logs_unavailable' });
  });
});
