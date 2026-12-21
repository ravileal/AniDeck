import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/config.js';
import { LogsClient, LOGS_STATUS_TIMEOUT_MS } from './logs.client.js';
import { LogsError } from './logs.errors.js';

/** Unit coverage for transport/timeout mapping that does not need a listening socket. */
describe('LogsClient transport failures', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps a timeout on list/export/stream to 503 logs_unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new DOMException('timed out', 'TimeoutError'))),
    );
    const client = new LogsClient(loadConfig({ HUB_LOGS_TOKEN: 'tok' }));

    for (const call of [
      () => client.list({}),
      () => client.export({}),
      () => client.openStream({}, undefined, new AbortController().signal),
    ]) {
      const error = await call().catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(LogsError);
      expect((error as LogsError).status).toBe(503);
      expect((error as LogsError).body()).toEqual({ error: 'logs_unavailable' });
    }
  });

  it('keeps the status timeout short and reports a failed probe as live:false', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new DOMException('timed out', 'TimeoutError'))),
    );
    const client = new LogsClient(loadConfig({ HUB_LOGS_TOKEN: 'tok' }));

    await expect(client.status()).resolves.toMatchObject({ live: false, uptime_s: null });
    expect(LOGS_STATUS_TIMEOUT_MS).toBe(1500);
  });
});
