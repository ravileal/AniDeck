import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchWithTrace } from './trace-fetch.js';
import { traceMiddleware } from './trace.middleware.js';
import { runWithTraceparent } from '../trace/trace-context.js';
import { TransmissionRpc } from '../queue/transmission.rpc.js';
import { HubCommandClient } from './hub-command.client.js';
import { loadConfig } from '../config/config.js';

/**
 * Task 3 (tracker) — propagacao de traceparent inbound -> outbound.
 * O servidor fake faz o papel dos callees (hub/transmission): ele afirma o header
 * recebido. Sem traceparent na entrada, NADA e' inventado (sintese OFF).
 */

const TRACE = '00-' + 'a'.repeat(32) + '-' + 'b'.repeat(16) + '-01';

type Captured = { traceparent?: string; accept?: string };

function fakeDownstream(): Promise<{ url: string; seen: Captured[]; close: () => Promise<void> }> {
  const seen: Captured[] = [];
  const server: Server = createServer((req, res) => {
    seen.push({
      traceparent: req.headers.traceparent as string | undefined,
      accept: req.headers.accept as string | undefined,
    });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        seen,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

let open: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(open.map((f) => f.close()));
  open = [];
});

describe('trace propagation', () => {
  it('outbound fetch reenvia o traceparent do contexto e preserva headers', async () => {
    const down = await fakeDownstream();
    open.push(down);

    await runWithTraceparent(TRACE, async () => {
      await fetchWithTrace(`${down.url}/events`, {
        method: 'POST',
        headers: { accept: 'text/event-stream' },
      });
    });

    expect(down.seen[0]?.traceparent).toBe(TRACE);
    expect(down.seen[0]?.accept).toBe('text/event-stream');
  });

  it('sem traceparent no contexto, nenhum header e inventado', async () => {
    const down = await fakeDownstream();
    open.push(down);

    await fetchWithTrace(`${down.url}/events`, { method: 'POST' });

    expect(down.seen[0]?.traceparent).toBeUndefined();
  });

  it('TransmissionRpc real reenvia o traceparent do contexto', async () => {
    const seen: Array<string | undefined> = [];
    const server = createServer((req, res) => {
      seen.push(req.headers.traceparent as string | undefined);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ result: 'success', arguments: {} }));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    open.push({ close: () => new Promise<void>((done) => server.close(() => done())) });
    const { port } = server.address() as AddressInfo;
    const rpc = new TransmissionRpc(`http://127.0.0.1:${port}`);

    await runWithTraceparent(TRACE, () => rpc.call('session-get', {}));

    expect(seen[0]).toBe(TRACE);
  });

  it('HubCommandClient real reenvia o traceparent do contexto', async () => {
    const seen: Array<string | undefined> = [];
    const server = createServer((req, res) => {
      seen.push(req.headers.traceparent as string | undefined);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({ ok: true, exit_code: 0, timed_out: false, ms: 1, stdout: '', result: {} }),
      );
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    open.push({ close: () => new Promise<void>((done) => server.close(() => done())) });
    const { port } = server.address() as AddressInfo;
    const config = loadConfig({ HUB_URL: `http://127.0.0.1:${port}` });
    const client = new HubCommandClient(config);

    await runWithTraceparent(TRACE, () =>
      client.run({ command: 'torrent-health', event: {}, timeoutMs: 1000 }),
    );

    expect(seen[0]).toBe(TRACE);
  });

  it('middleware guarda o inbound e o outbound do handler carrega o mesmo valor', async () => {
    const down = await fakeDownstream();
    open.push(down);

    const app = express();
    app.use(traceMiddleware);
    app.get('/chain', async (_req, res) => {
      await fetchWithTrace(`${down.url}/ingest`, { method: 'POST' });
      res.json({ ok: true });
    });
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    open.push({ close: () => new Promise<void>((done) => server.close(() => done())) });
    const { port } = server.address() as AddressInfo;

    const response = await fetch(`http://127.0.0.1:${port}/chain`, {
      headers: { traceparent: TRACE },
    });
    expect(response.status).toBe(200);
    expect(down.seen[0]?.traceparent).toBe(TRACE);
  });
});
