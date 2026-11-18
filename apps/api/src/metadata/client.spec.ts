import { describe, expect, it } from 'vitest';
import { AniListClient, MAX_SEASONAL_LIMIT } from './client.js';
import type { AniListFetchLike, AniListRequestInit, AniListResponseLike } from './client.js';

/**
 * T42 — the behaviours the AniList client gained: it sends the *derived* phrase (the one `search:`
 * can answer) and it keeps a 30-minute search cache. The request body is inspected directly,
 * because that is the contract between derivation and AniList.
 *
 * T63 — the seasonal page gained a `$page` variable and lost the client-side cache: the cour is
 * cached per *window* (1 day / 15 min / 3 days) by `season-listing.ts`, on disk, so this client has
 * nothing to remember about it. What is asserted here is the request the client builds and the
 * `pageInfo` it reports back.
 */

interface GraphQLCall {
  query: string;
  variables: Record<string, unknown>;
}

const node = (id: number, romaji: string) => ({
  id,
  idMal: null,
  title: { romaji, english: null, native: null },
  synonyms: [],
  format: 'TV',
  seasonYear: 2018,
  episodes: 13,
  status: 'FINISHED',
  coverImage: { large: null },
  bannerImage: null,
  genres: [],
  studios: { edges: [] },
  averageScore: 80,
  description: null,
  airingSchedule: { nodes: [] },
  relations: { edges: [] },
});

const page = (media: unknown[]): unknown => ({
  data: {
    Page: {
      pageInfo: { total: media.length, currentPage: 1, lastPage: 1, hasNextPage: false },
      media,
    },
  },
});

interface Harness {
  client: AniListClient;
  calls: GraphQLCall[];
}

const harness = (media: unknown[] = [node(101_573, 'Yagate Kimi ni Naru')]): Harness => {
  const calls: GraphQLCall[] = [];
  const fetchImpl: AniListFetchLike = async (
    _url: string,
    init: AniListRequestInit,
  ): Promise<AniListResponseLike> => {
    calls.push(JSON.parse(init.body) as GraphQLCall);
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(page(media)),
    };
  };

  const client = new AniListClient({
    fetchImpl,
    minIntervalMs: 0,
    sleep: async () => undefined,
  });
  return { client, calls };
};

describe('AniListClient.search — tokenised derivation (T42)', () => {
  it('sends the derivable prefix, not the raw two-name query', async () => {
    const { client, calls } = harness();

    const results = await client.search('yagate kimi ni naru bloom into you', 10);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.variables).toEqual({ search: 'yagate kimi ni', perPage: 10 });
    expect(calls[0]?.query).toContain('search: $search');
    expect(results.map((entry) => entry.anilistId)).toEqual([101_573]);
  });

  it('answers a blank query without calling AniList', async () => {
    const { client, calls } = harness();

    expect(await client.search('   ')).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('serves two queries that derive to the same prefix from one call (prefix cache)', async () => {
    const { client, calls } = harness();

    await client.search('yagate kimi ni naru', 10);
    await client.search('yagate kimi ni naru bloom into you', 10);

    expect(calls).toHaveLength(1);
    expect(client.stats.cacheHits).toBe(1);
    expect(client.stats.requests).toBe(1);
  });
});

describe('AniListClient.seasonPage — one seasonal page (T42/T63)', () => {
  it('asks AniList for the season, the year, the page size and the page', async () => {
    const { client, calls } = harness([node(1, 'Seasonal Show')]);

    const result = await client.seasonPage('WINTER', 2026, { perPage: 50, page: 2 });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.variables).toEqual({
      season: 'WINTER',
      seasonYear: 2026,
      perPage: 50,
      page: 2,
    });
    expect(calls[0]?.query).toContain('sort: [POPULARITY_DESC]');
    expect(calls[0]?.query).toContain('$page: Int!');
    expect(result.entries.map((entry) => entry.anilistId)).toEqual([1]);
    expect(result.pageInfo).toEqual({
      page: 1,
      perPage: 50,
      total: 1,
      lastPage: 1,
      hasNextPage: false,
    });
  });

  it('reports hasNextPage, which is the only paging fact the route trusts', async () => {
    const calls: GraphQLCall[] = [];
    const body = {
      data: {
        Page: {
          // What AniList actually answers for a season: `total`/`lastPage` are bogus before the end.
          pageInfo: { total: 5000, currentPage: 1, lastPage: 100, hasNextPage: true },
          media: [node(1, 'Seasonal Show')],
        },
      },
    };
    const client = new AniListClient({
      minIntervalMs: 0,
      sleep: async () => undefined,
      fetchImpl: async (_url: string, init: AniListRequestInit) => {
        calls.push(JSON.parse(init.body) as GraphQLCall);
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => JSON.stringify(body),
        };
      },
    });

    const result = await client.seasonPage('FALL', 2026, { perPage: 50 });

    expect(calls[0]?.variables.page).toBe(1);
    expect(result.pageInfo.hasNextPage).toBe(true);
    expect(result.pageInfo.total).toBe(5000);
    expect(result.pageInfo.lastPage).toBe(100);
  });

  it('asks again on every call: the cache belongs to the window store, not to the client', async () => {
    const { client, calls } = harness([node(1, 'Seasonal Show')]);

    await client.seasonPage('SPRING', 2026, { perPage: 50 });
    await client.seasonPage('SPRING', 2026, { perPage: 50 });

    expect(calls).toHaveLength(2);
    expect(client.stats.cacheHits).toBe(0);
  });

  it('clamps the page size to AniList ceiling and never asks for page zero', async () => {
    const { client, calls } = harness();

    await client.seasonPage('FALL', 2024, { perPage: 99, page: 0 });
    await client.seasonPage('FALL', 2024, { perPage: 0, page: 3 });

    expect(calls.map((call) => call.variables.perPage)).toEqual([MAX_SEASONAL_LIMIT, 1]);
    expect(calls.map((call) => call.variables.page)).toEqual([1, 3]);
    // The ceiling is AniList's own `perPage` maximum, not the old route cap of 30.
    expect(MAX_SEASONAL_LIMIT).toBe(50);
  });

  it('keeps the entries-only helper on the same query', async () => {
    const { client, calls } = harness([node(7, 'Seasonal Show')]);

    const entries = await client.season('WINTER', 2026, 20);

    expect(entries.map((entry) => entry.anilistId)).toEqual([7]);
    expect(calls[0]?.variables).toMatchObject({ perPage: 20, page: 1 });
  });

  it('rejects an invalid year before spending a request', async () => {
    const { client, calls } = harness();
    await expect(client.seasonPage('FALL', 0)).rejects.toThrow(/invalid season year/u);
    await expect(client.season('FALL', 0)).rejects.toThrow(/invalid season year/u);
    expect(calls).toHaveLength(0);
  });
});
