import { describe, expect, it, vi } from 'vitest';
import {
  HUB_LOG_MAX_MESSAGE_BYTES,
  HubLogEmitter,
  type HubLogFetch,
  type HubLogRecord,
} from './hub-log-emitter.js';

const capturedFetch = (): {
  calls: Array<{ url: string; init: RequestInit }>;
  fetchImpl: HubLogFetch;
} => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: HubLogFetch = (input, init = {}) => {
    calls.push({ url: String(input), init });
    return Promise.resolve(new Response(null, { status: 202 }));
  };
  return { calls, fetchImpl };
};

const bodyOf = (call: { init: RequestInit }): HubLogRecord[] =>
  JSON.parse(String(call.init.body)) as HubLogRecord[];

const waitForCalls = async (calls: readonly unknown[], timeoutMs = 500): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (calls.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

describe('HubLogEmitter', () => {
  it('batches structured service=anideck records to POST /logs with x-log-token', async () => {
    const { calls, fetchImpl } = capturedFetch();
    const emitter = new HubLogEmitter({
      hubUrl: 'http://hub.test/',
      token: 'secret-log-token',
      fetchImpl,
      now: () => new Date('2026-12-19T00:00:00.000Z'),
      flushIntervalMs: 60_000,
    });

    emitter.emit({
      module: 'downloader',
      level: 'info',
      message: 'queued download 1 for release 2',
    });
    emitter.emit({ module: 'importer', level: 'warn', message: 'segunda', attrs: { attempt: 2 } });
    expect(calls).toHaveLength(0);
    await emitter.flush();

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe('http://hub.test/logs');
    expect(call.init.method).toBe('POST');
    const headers = new Headers(call.init.headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('x-log-token')).toBe('secret-log-token');
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(bodyOf(call)).toEqual([
      {
        ts: '2026-12-19T00:00:00.000Z',
        service: 'anideck',
        module: 'downloader',
        level: 'info',
        message: 'queued download 1 for release 2',
      },
      {
        ts: '2026-12-19T00:00:00.000Z',
        service: 'anideck',
        module: 'importer',
        level: 'warn',
        message: 'segunda',
        attrs: { attempt: 2 },
      },
    ]);
    expect(String(call.init.body)).not.toContain('secret-log-token');
    expect(call.url).not.toContain('secret-log-token');
    expect(emitter.pendingCount).toBe(0);
  });

  it('bounds the queue, drops oldest records, truncates messages and scrubs the token', async () => {
    const { calls, fetchImpl } = capturedFetch();
    const emitter = new HubLogEmitter({
      hubUrl: 'http://hub.test',
      token: 'secret-log-token',
      fetchImpl,
      flushIntervalMs: 60_000,
      maxQueueSize: 2,
    });
    const huge = `prefix-${'x'.repeat(HUB_LOG_MAX_MESSAGE_BYTES + 100)}`;
    emitter.emit({ module: 'm', level: 'info', message: 'descartado 1' });
    emitter.emit({ module: 'm', level: 'info', message: 'descartado 2' });
    emitter.emit({
      module: 'downloader',
      level: 'error',
      message: `token=secret-log-token ${huge}`,
      attrs: { nested: { token: 'secret-log-token' } },
    });
    emitter.emit({ module: 'system', level: 'debug', message: 'ultimo' });
    expect(emitter.pendingCount).toBe(2);
    expect(emitter.droppedCount).toBe(2);

    await emitter.flush();
    const records = bodyOf(calls[0]!);
    expect(records[0]!.message.startsWith('token=[REDACTED] prefix-')).toBe(true);
    expect(records[1]!.message).toBe('ultimo');
    expect(records[0]!.attrs).toEqual({ nested: { token: '[REDACTED]' } });
    expect(Buffer.byteLength(records[0]!.message, 'utf8')).toBeLessThanOrEqual(
      HUB_LOG_MAX_MESSAGE_BYTES,
    );
    expect(String(calls[0]!.init.body)).not.toContain('secret-log-token');
  });

  it('splits the queue into batches and preserves record order', async () => {
    const { calls, fetchImpl } = capturedFetch();
    const emitter = new HubLogEmitter({
      hubUrl: 'http://hub.test',
      token: 'tok',
      fetchImpl,
      flushIntervalMs: 60_000,
      batchSize: 2,
    });
    for (let index = 1; index <= 5; index += 1) {
      emitter.emit({ module: 'm', level: 'info', message: `linha ${String(index)}` });
    }
    await emitter.flush();

    expect(calls).toHaveLength(3);
    expect(calls.map((call) => bodyOf(call).length)).toEqual([2, 2, 1]);
    const messages = calls.flatMap((call) => bodyOf(call).map((record) => record.message));
    expect(messages).toEqual(['linha 1', 'linha 2', 'linha 3', 'linha 4', 'linha 5']);
  });

  it('disables forwarding without fetch when the token is empty', async () => {
    const fetchImpl = vi.fn<HubLogFetch>();
    const emitter = new HubLogEmitter({ hubUrl: 'http://hub.test', token: '  ', fetchImpl });

    emitter.emit({ module: 'system', level: 'info', message: 'ignorado' });
    await emitter.flush();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(emitter.pendingCount).toBe(0);
  });

  it('sends on its own timer without an explicit flush', async () => {
    const { calls, fetchImpl } = capturedFetch();
    const emitter = new HubLogEmitter({
      hubUrl: 'http://hub.test',
      token: 'tok',
      fetchImpl,
      flushIntervalMs: 10,
    });
    emitter.emit({ module: 'system', level: 'info', message: 'timer' });
    await waitForCalls(calls);
    await emitter.flush();
    expect(calls).toHaveLength(1);
    expect(bodyOf(calls[0]!)[0]?.message).toBe('timer');
  });

  it('swallows transport errors, HTTP 500 and timeout without rejecting or throwing', async () => {
    const failing: HubLogFetch = () => Promise.reject(new Error('hub offline'));
    const offline = new HubLogEmitter({
      hubUrl: 'http://hub.test',
      token: 'tok',
      fetchImpl: failing,
    });
    offline.emit({ module: 'system', level: 'info', message: 'offline' });
    await expect(offline.flush()).resolves.toBeUndefined();

    const http500: HubLogFetch = () => Promise.resolve(new Response('erro', { status: 500 }));
    const errored = new HubLogEmitter({
      hubUrl: 'http://hub.test',
      token: 'tok',
      fetchImpl: http500,
    });
    errored.emit({ module: 'system', level: 'error', message: '500' });
    await expect(errored.flush()).resolves.toBeUndefined();

    const hanging: HubLogFetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('timed out')));
      });
    const slow = new HubLogEmitter({
      hubUrl: 'http://hub.test',
      token: 'tok',
      fetchImpl: hanging,
      timeoutMs: 15,
    });
    slow.emit({ module: 'system', level: 'warn', message: 'timeout' });
    const startedAt = Date.now();
    await expect(slow.flush()).resolves.toBeUndefined();
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });
});
