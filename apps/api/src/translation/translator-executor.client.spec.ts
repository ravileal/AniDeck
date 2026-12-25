import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import {
  TranslatorExecutorClient,
  TranslatorUnavailableError,
} from './translator-executor.client.js';

/**
 * Task 4: the executor HTTP client. Wake and submit status mapping, health never throwing, and the
 * shared callback token never leaving the process in a URL, body or header.
 */

const SHARED_TOKEN = 'shared-callback-secret';

const config = {
  hubUrl: 'http://hub:8095',
  translatorUrl: 'http://translator:8080',
  translationEphemeralName: 'translator',
  translationJobToken: SHARED_TOKEN,
} as unknown as AppConfig;

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let client: TranslatorExecutorClient;

beforeEach(() => {
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  client = new TranslatorExecutorClient(config);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const assertNoTokenLeaked = (): void => {
  const calls = JSON.stringify(fetchMock.mock.calls);
  expect(calls).not.toContain(SHARED_TOKEN);
};

describe('TranslatorExecutorClient.wake', () => {
  it('maps 200 to woken with a POST to the hub ephemeral gate', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));

    await expect(client.wake()).resolves.toBe('woken');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://hub:8095/ephemeral/services/translator/wake');
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    assertNoTokenLeaked();
  });

  it('maps 404 to not_managed so a hub without ephemerals goes straight to submit', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }));

    await expect(client.wake()).resolves.toBe('not_managed');
    assertNoTokenLeaked();
  });

  it('throws TranslatorUnavailableError on any other status without leaking the token', async () => {
    fetchMock.mockResolvedValue(new Response('bad gateway', { status: 502 }));

    await expect(client.wake()).rejects.toBeInstanceOf(TranslatorUnavailableError);
    assertNoTokenLeaked();
  });

  it('wraps network errors as TranslatorUnavailableError', async () => {
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));

    await expect(client.wake()).rejects.toThrow(TranslatorUnavailableError);
    assertNoTokenLeaked();
  });
});

describe('TranslatorExecutorClient.submit', () => {
  const job = {
    jobId: 'job-1',
    leaseToken: 'lease-token-1',
    path: '/animes/Show/ep01.mkv',
    fingerprint: '1234:1700000000000000000',
  };

  it('posts the job to /jobs and maps 202 to accepted, without a shared token header', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 202 }));

    await expect(client.submit(job)).resolves.toBe('accepted');

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://translator:8080/jobs');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('x-translation-token')).toBeNull();
    expect(JSON.parse(String(init?.body))).toEqual({
      job_id: 'job-1',
      lease_token: 'lease-token-1',
      path: '/animes/Show/ep01.mkv',
      fingerprint: '1234:1700000000000000000',
    });
    assertNoTokenLeaked();
  });

  it('maps 409 to busy', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 409 }));

    await expect(client.submit(job)).resolves.toBe('busy');
    assertNoTokenLeaked();
  });

  it('throws on 500 and on network failures', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await expect(client.submit(job)).rejects.toBeInstanceOf(TranslatorUnavailableError);

    fetchMock.mockRejectedValueOnce(new Error('timeout'));
    await expect(client.submit(job)).rejects.toBeInstanceOf(TranslatorUnavailableError);
    assertNoTokenLeaked();
  });
});

describe('TranslatorExecutorClient.health', () => {
  it('returns true only for 200 with status ok', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(client.health()).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://translator:8080/health');
    expect(init?.method).toBe('GET');

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: 'starting' }), { status: 200 }),
    );
    await expect(client.health()).resolves.toBe(false);

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(client.health()).resolves.toBe(false);
  });

  it('returns false on timeout or network error and never throws', async () => {
    fetchMock.mockRejectedValue(new Error('The operation was aborted due to timeout'));

    await expect(client.health()).resolves.toBe(false);
    assertNoTokenLeaked();
  });
});

describe('TranslatorExecutorClient.cues', () => {
  it('forwards the body to /cues and returns status and parsed body intact', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: 'too_large' }), {
        status: 413,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const result = await client.cues({ cues: [{ text: 'hello' }] }, 5_000);

    expect(result).toEqual({ status: 413, body: { error: 'too_large' } });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://translator:8080/cues');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({ cues: [{ text: 'hello' }] });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    assertNoTokenLeaked();
  });

  it('returns non-JSON answers as text and an empty body as null', async () => {
    fetchMock.mockResolvedValueOnce(new Response('plain failure', { status: 502 }));
    await expect(client.cues({ cues: [] }, 5_000)).resolves.toEqual({
      status: 502,
      body: 'plain failure',
    });

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(client.cues({ cues: [] }, 5_000)).resolves.toEqual({
      status: 204,
      body: null,
    });
  });

  it('throws TranslatorUnavailableError on network errors or timeouts', async () => {
    fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    await expect(client.cues({ cues: [] }, 5_000)).rejects.toBeInstanceOf(
      TranslatorUnavailableError,
    );

    fetchMock.mockRejectedValueOnce(
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
    );
    await expect(client.cues({ cues: [] }, 5_000)).rejects.toThrow(TranslatorUnavailableError);
    assertNoTokenLeaked();
  });
});
