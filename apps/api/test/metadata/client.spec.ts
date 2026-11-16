/**
 * AniList client behaviour, entirely offline: every response is a recorded fixture
 * (`fixtures/anilist/`) replayed through a fake `fetch`, and time is a fake clock.
 *
 * The cache proof the task asks for is the "same query twice → one HTTP request" test below; it
 * asserts on the stub's call counter, not on the client's own statistics.
 */
import { describe, expect, it } from 'vitest';

import {
  ANILIST_ENDPOINT,
  AniListRequestError,
  AniListResponseError,
  AniListUnavailableError,
  DEFAULT_CACHE_TTL_MS,
} from '../../src/metadata/index.js';
import {
  operationOf,
  readFixture,
  variablesOf,
  makeHarness,
  json,
  type ProgrammedResponse,
} from './helpers.js';

const YAGATE_SEARCH = 'search-yagate-kimi-ni-naru.json';
const YAGATE_BY_ID = 'media-101573.json';
const ANILIST_ID = 101573;

const yagateSearch = (): ProgrammedResponse => ({
  body: readFixture(YAGATE_SEARCH),
  headers: { 'x-ratelimit-limit': '30', 'x-ratelimit-remaining': '29' },
});

const yagateById = (): ProgrammedResponse => ({ body: readFixture(YAGATE_BY_ID) });

describe('AniListClient.search', () => {
  it('parses the recorded Yagate Kimi ni Naru search fixture', async () => {
    const { client, http } = makeHarness(() => yagateSearch());

    const results = await client.search('Yagate Kimi ni Naru');

    expect(http.calls).toHaveLength(1);
    expect(results).toHaveLength(1);
    const [entry] = results;
    expect(entry).toMatchObject({
      anilistId: ANILIST_ID,
      malId: 37786,
      titleRomaji: 'Yagate Kimi ni Naru',
      titleEnglish: 'Bloom Into You',
      titleNative: 'やがて君になる',
      format: 'TV',
      year: 2018,
      episodesTotal: 13,
      status: 'FINISHED',
    });
    expect(entry?.synonyms).toEqual(['YagaKimi', 'สุดท้ายก็คือเธอ']);
    expect(entry?.coverImage).toContain('anilistcdn');
  });

  it('sends one POST to graphql.anilist.co with the JSON content type and the search variables', async () => {
    const { client, http } = makeHarness(() => yagateSearch());

    await client.search('Yagate Kimi ni Naru', 7);

    const [call] = http.calls;
    expect(call?.url).toBe(ANILIST_ENDPOINT);
    expect(call?.init.method).toBe('POST');
    expect(call?.init.headers['content-type']).toBe('application/json');
    expect(call?.init.headers['user-agent']).toMatch(/^anime-tracker\//);
    expect(operationOf(call!)).toBe('SearchAnime');
    // T42: the client sends the derivable title window (three tokens), not the raw text.
    expect(variablesOf(call!)).toEqual({ search: 'yagate kimi ni', perPage: 7 });
  });

  it('answers an empty page as [] without throwing', async () => {
    const { client, http } = makeHarness(() => ({
      body: readFixture('search-empty.json'),
    }));

    await expect(client.search('zzqqxvjkw')).resolves.toEqual([]);
    expect(http.calls).toHaveLength(1);
  });

  it('answers a blank query as [] and never calls AniList', async () => {
    const { client, http } = makeHarness(() => yagateSearch());

    await expect(client.search('   ')).resolves.toEqual([]);
    expect(http.calls).toHaveLength(0);
  });

  it('clamps the limit into the 1..50 range AniList accepts', async () => {
    const { client, http } = makeHarness(() => yagateSearch());

    await client.search('a', 999);
    await client.search('b', 0);

    expect(variablesOf(http.calls[0]!).perPage).toBe(50);
    expect(variablesOf(http.calls[1]!).perPage).toBe(1);
  });

  it('keeps the whole Mushoku Tensei page, in AniList order', async () => {
    const { client } = makeHarness(() => ({ body: readFixture('search-mushoku-tensei.json') }));

    const results = await client.search('Mushoku Tensei');

    expect(results).toHaveLength(5);
    expect(results.map((entry) => entry.anilistId)).toEqual([
      108465, 146065, 178789, 127720, 166873,
    ]);
    expect(results[0]?.episodesTotal).toBe(11);
    expect(results[2]?.year).toBe(2026);
  });
});

describe('AniListClient cache', () => {
  it('issues exactly one HTTP request for two consecutive identical searches', async () => {
    const { client, http, clock } = makeHarness(() => yagateSearch());

    const first = await client.search('Yagate Kimi ni Naru');
    const second = await client.search('Yagate Kimi ni Naru');

    expect(http.calls).toHaveLength(1);
    expect(second).toEqual(first);
    expect(client.cacheStats).toMatchObject({ hits: 1, misses: 1, size: 1 });
    expect(client.stats.requests).toBe(1);
    // Cached answers skip the pacer entirely.
    expect(clock.sleeps).toEqual([]);
  });

  it('shares the entry between case and whitespace variants of the same query', async () => {
    const { client, http } = makeHarness(() => yagateSearch());

    await client.search('Yagate Kimi ni Naru');
    await client.search('  yagate   KIMI ni naru  ');

    expect(http.calls).toHaveLength(1);
  });

  it('does not share entries between different perPage limits', async () => {
    const { client, http } = makeHarness(() => yagateSearch());

    await client.search('Yagate Kimi ni Naru', 5);
    await client.search('Yagate Kimi ni Naru', 10);

    expect(http.calls).toHaveLength(2);
  });

  it('re-fetches once the 30-minute TTL has passed', async () => {
    const { client, http, clock } = makeHarness(() => yagateSearch());

    await client.search('Yagate Kimi ni Naru');
    clock.advance(DEFAULT_CACHE_TTL_MS - 1);
    await client.search('Yagate Kimi ni Naru');
    expect(http.calls).toHaveLength(1);

    clock.advance(1);
    await client.search('Yagate Kimi ni Naru');
    expect(http.calls).toHaveLength(2);
    expect(client.cacheStats.misses).toBe(2);
  });

  it('caches the null answer for an unknown id', async () => {
    const { client, http } = makeHarness(() => ({ body: readFixture('media-not-found.json') }));

    await expect(client.getById(999_999)).resolves.toBeNull();
    await expect(client.getById(999_999)).resolves.toBeNull();

    expect(http.calls).toHaveLength(1);
  });

  it('does not cache a failed request', async () => {
    let calls = 0;
    const { client } = makeHarness(() => {
      calls += 1;
      return calls === 1 ? { status: 503, body: 'upstream down' } : yagateSearch();
    });

    await expect(client.search('Yagate Kimi ni Naru')).rejects.toBeInstanceOf(
      AniListUnavailableError,
    );
    await expect(client.search('Yagate Kimi ni Naru')).resolves.toHaveLength(1);
    expect(calls).toBe(2);
  });

  it('single-flights two concurrent identical searches', async () => {
    const { client, http } = makeHarness(() => yagateSearch());

    const [left, right] = await Promise.all([
      client.search('Yagate Kimi ni Naru'),
      client.search('Yagate Kimi ni Naru'),
    ]);

    expect(http.calls).toHaveLength(1);
    expect(left).toEqual(right);
  });
});

describe('AniListClient.getById', () => {
  it('parses the recorded by-id fixture', async () => {
    const { client, http } = makeHarness(() => yagateById());

    const entry = await client.getById(ANILIST_ID);

    expect(operationOf(http.calls[0]!)).toBe('AnimeById');
    expect(variablesOf(http.calls[0]!)).toEqual({ id: ANILIST_ID });
    expect(entry).toMatchObject({
      anilistId: ANILIST_ID,
      titleRomaji: 'Yagate Kimi ni Naru',
      episodesTotal: 13,
      format: 'TV',
    });
  });

  it('rejects a non-positive or fractional id before touching the network', async () => {
    const { client, http } = makeHarness(() => yagateById());

    await expect(client.getById(0)).rejects.toBeInstanceOf(AniListRequestError);
    await expect(client.getById(1.5)).rejects.toBeInstanceOf(AniListRequestError);
    expect(http.calls).toHaveLength(0);
  });
});

describe('AniListClient error mapping', () => {
  it('maps a 5xx to AniListUnavailableError', async () => {
    const { client } = makeHarness(() => ({ status: 502, body: '<html>bad gateway</html>' }));

    const failure = await client.getById(ANILIST_ID).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AniListUnavailableError);
    expect(failure).toMatchObject({ kind: 'unavailable', status: 502 });
  });

  it('maps a network error to AniListUnavailableError', async () => {
    const { client } = makeHarness(() => ({ error: new TypeError('fetch failed') }));

    const failure = await client.search('Yagate Kimi ni Naru').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AniListUnavailableError);
    expect((failure as Error).message).toContain('fetch failed');
  });

  it('maps a timeout to AniListUnavailableError after the configured 10 s default', async () => {
    const { client } = makeHarness(
      (call) =>
        new Promise<ProgrammedResponse>((_resolve, reject) => {
          call.init.signal.addEventListener('abort', () => {
            reject(new DOMException('This operation was aborted', 'AbortError'));
          });
        }),
      { timeoutMs: 10 },
    );

    const failure = await client.getById(ANILIST_ID).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AniListUnavailableError);
    expect((failure as Error).message).toContain('timed out after 10 ms');
  });

  it('maps a GraphQL validation error to AniListRequestError with the server message', async () => {
    const { client } = makeHarness(() => ({
      status: 400,
      body: readFixture('graphql-error.json'),
    }));

    const failure = await client.search('Yagate Kimi ni Naru').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AniListRequestError);
    expect((failure as Error).message).toContain('Validation error');
    expect(failure).toMatchObject({ kind: 'request', status: 400 });
  });

  it('maps a non-JSON 200 body to AniListResponseError', async () => {
    const { client } = makeHarness(() => ({ status: 200, body: '<html>oops</html>' }));

    await expect(client.search('Yagate Kimi ni Naru')).rejects.toBeInstanceOf(AniListResponseError);
  });

  it('maps a 404 for an unknown id to AniListRequestError', async () => {
    const { client } = makeHarness(() => ({ status: 404, body: '{"error":"Not Found"}' }));

    const failure = await client.getById(424242).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AniListRequestError);
    expect(failure).toMatchObject({ status: 404 });
  });
});

describe('AniListClient rate limiting', () => {
  it('spaces two uncached requests 700 ms apart instead of firing them together', async () => {
    const { client, clock } = makeHarness(() => yagateById());

    await client.getById(ANILIST_ID);
    await client.getById(ANILIST_ID + 1);

    expect(clock.sleeps).toEqual([700]);
  });

  it('retries once after Retry-After on 429 and then succeeds', async () => {
    let calls = 0;
    const { client, http, clock } = makeHarness(() => {
      calls += 1;
      return calls === 1
        ? { status: 429, body: '', headers: { 'retry-after': '1' } }
        : yagateSearch();
    });

    const results = await client.search('Yagate Kimi ni Naru');

    expect(results).toHaveLength(1);
    expect(http.calls).toHaveLength(2);
    expect(clock.sleeps).toContain(1000);
    expect(client.stats.retries).toBe(1);
  });

  it('caps a large Retry-After at 5 s', async () => {
    let calls = 0;
    const { client, clock } = makeHarness(() => {
      calls += 1;
      return calls === 1
        ? { status: 429, body: '', headers: { 'retry-after': '120' } }
        : yagateSearch();
    });

    await client.search('Yagate Kimi ni Naru');

    expect(clock.sleeps).toContain(5000);
  });

  it('falls back to 1 s when Retry-After is absent', async () => {
    let calls = 0;
    const { client, clock } = makeHarness(() => {
      calls += 1;
      return calls === 1 ? { status: 429, body: '' } : yagateSearch();
    });

    await client.search('Yagate Kimi ni Naru');

    expect(clock.sleeps).toContain(1000);
  });

  it('throws AniListUnavailableError when the single retry is also 429', async () => {
    const { client, http, clock } = makeHarness(() => ({
      status: 429,
      body: '',
      headers: { 'retry-after': '2' },
    }));

    const failure = await client.search('Yagate Kimi ni Naru').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AniListUnavailableError);
    expect(failure).toMatchObject({ status: 429, retryAfterMs: 2000 });
    expect(http.calls).toHaveLength(2);
    expect(clock.sleeps).toEqual([2000]);
    expect(client.stats.requests).toBe(2);
    expect(client.stats.retries).toBe(1);
  });

  it('waits for X-RateLimit-Reset when the previous answer spent the budget', async () => {
    const { client, clock } = makeHarness(() => ({
      ...yagateById(),
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1002' },
    }));

    // Fake clock starts at 1_000_000 ms = unix second 1000.
    await client.getById(ANILIST_ID);
    const spentAt = clock.ms;
    await client.getById(ANILIST_ID + 1);

    // 700 ms of pacer + 1300 ms of budget = the full 2 s reset window.
    expect(clock.ms - spentAt).toBe(2000);
    expect(clock.sleeps).toEqual([700, 1300]);
    expect(client.stats.requests).toBe(2);
  });

  it('does not stall when the reset header refers to the past', async () => {
    const { client, clock } = makeHarness(() => ({
      ...yagateById(),
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '900' },
    }));

    await client.getById(ANILIST_ID);
    await client.getById(ANILIST_ID + 1);

    expect(clock.sleeps).toEqual([700]);
  });
});
