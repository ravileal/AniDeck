import { describe, expect, it } from 'vitest';

import { fakeFetch, fixedFetch, readFixture } from './helpers.js';

import { DEFAULT_TIMEOUT_MS, INDEXER_USER_AGENT, fetchText } from '../src/http.js';
import { IndexerUnavailableError } from '../src/port.js';

describe('fetchText', () => {
  it('sends the contract user agent and returns the body', async () => {
    const { fetchImpl, calls } = fakeFetch([{ match: 'nyaa.si', body: '<rss/>' }]);
    await expect(fetchText('https://nyaa.si/?page=rss', { fetchImpl })).resolves.toBe('<rss/>');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers['user-agent']).toBe(INDEXER_USER_AGENT);
    expect(INDEXER_USER_AGENT).toBe('anime-tracker/0.1');
    expect(DEFAULT_TIMEOUT_MS).toBe(15_000);
  });

  it('retries once on 5xx and succeeds', async () => {
    let attempt = 0;
    const fetchImpl = async () => {
      attempt += 1;
      return {
        ok: attempt > 1,
        status: attempt > 1 ? 200 : 503,
        text: async () => '<rss/>',
      };
    };
    await expect(fetchText('https://nyaa.si/x', { fetchImpl })).resolves.toBe('<rss/>');
    expect(attempt).toBe(2);
  });

  it('gives up after one retry on repeated 5xx', async () => {
    let attempt = 0;
    const fetchImpl = async () => {
      attempt += 1;
      return { ok: false, status: 502, text: async () => '' };
    };
    await expect(fetchText('https://nyaa.si/x', { fetchImpl })).rejects.toBeInstanceOf(
      IndexerUnavailableError,
    );
    expect(attempt).toBe(2);
  });

  it('does not retry a 4xx', async () => {
    let attempt = 0;
    const fetchImpl = async () => {
      attempt += 1;
      return { ok: false, status: 400, text: async () => '' };
    };
    await expect(fetchText('https://nyaa.si/x', { fetchImpl })).rejects.toMatchObject({
      name: 'IndexerUnavailableError',
      status: 400,
      retryable: false,
    });
    expect(attempt).toBe(1);
  });

  it('wraps network errors as retryable IndexerUnavailableError', async () => {
    const { fetchImpl } = fakeFetch([]);
    await expect(fetchText('https://nyaa.si/x', { fetchImpl })).rejects.toBeInstanceOf(
      IndexerUnavailableError,
    );
  });

  it('aborts after the configured timeout and reports it', async () => {
    let attempts = 0;
    const fetchImpl = (_url: string, init: { signal: AbortSignal }) => {
      attempts += 1;
      return new Promise<never>((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    };
    await expect(fetchText('https://nyaa.si/x', { fetchImpl, timeoutMs: 10 })).rejects.toThrow(
      /timed out after 10 ms/,
    );
    expect(attempts).toBe(2);
  });

  it('parses the real capture it is handed', async () => {
    const { fetchImpl } = fixedFetch(readFixture('nyaa-1_2-yagate-kimi-ni-naru.xml'));
    await expect(fetchText('https://nyaa.si/x', { fetchImpl })).resolves.toContain(
      '<nyaa:infoHash>',
    );
  });
});
