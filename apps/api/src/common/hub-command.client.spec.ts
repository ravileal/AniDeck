import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import { HubCommandClient, toHubCommandResult } from './hub-command.client.js';
import { HubCommandError } from './hub-command.port.js';

/**
 * T28.3 — the `/run` adapter. The hub's snake_case envelope becomes the camelCase port, a non-2xx
 * is a typed failure carrying the reason, and a 200 that is not the documented envelope is refused
 * instead of being defaulted into a probe answer.
 */

const config = { hubUrl: 'http://hub:8095/' } as unknown as AppConfig;

const envelope = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  ok: true,
  command: 'torrent-health',
  exit_code: 0,
  timed_out: false,
  ms: 812,
  stdout: '{"verdict":"no_peers"}',
  stderr: '',
  result: { verdict: 'no_peers' },
  ...overrides,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('HubCommandClient.run', () => {
  it('posts the frozen /run body and maps the answer', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(envelope()), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new HubCommandClient(config);

    const result = await client.run({
      command: 'torrent-health',
      event: { info_hash: 'abc', download_id: 'download-1' },
      timeoutMs: 20_000,
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://hub:8095/run');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      command: 'torrent-health',
      event: { info_hash: 'abc', download_id: 'download-1' },
      timeout_ms: 20_000,
    });
    expect(result).toEqual({
      ok: true,
      exitCode: 0,
      timedOut: false,
      ms: 812,
      stdout: '{"verdict":"no_peers"}',
      result: { verdict: 'no_peers' },
    });
  });

  it('throws a typed error carrying the status and the hub reason on a non-2xx', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(JSON.stringify({ error: 'command not found' }), { status: 404 }),
      ),
    );
    const client = new HubCommandClient(config);

    await expect(
      client.run({ command: 'nope', event: {}, timeoutMs: 1_000 }),
    ).rejects.toMatchObject({
      name: 'HubCommandError',
      status: 404,
      reason: 'command not found',
    });
  });

  it('throws a typed error when the hub is unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    const client = new HubCommandClient(config);

    await expect(
      client.run({ command: 'torrent-health', event: {}, timeoutMs: 1_000 }),
    ).rejects.toBeInstanceOf(HubCommandError);
  });

  it('refuses a 200 whose body is not the documented envelope', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
    );
    const client = new HubCommandClient(config);

    await expect(
      client.run({ command: 'torrent-health', event: {}, timeoutMs: 1_000 }),
    ).rejects.toThrow(/exit_code/);
  });
});

describe('toHubCommandResult', () => {
  it('keeps a killed command null and its timed-out flag', () => {
    expect(
      toHubCommandResult(envelope({ ok: false, exit_code: null, timed_out: true })),
    ).toMatchObject({ ok: false, exitCode: null, timedOut: true });
  });

  it('accepts a missing result as null', () => {
    const body = envelope();
    delete body.result;
    expect(toHubCommandResult(body).result).toBeNull();
  });

  it('refuses a non-object body', () => {
    expect(() => toHubCommandResult([])).toThrow(HubCommandError);
    expect(() => toHubCommandResult(null)).toThrow(HubCommandError);
  });
});
