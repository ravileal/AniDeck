import { describe, expect, it } from 'vitest';
import { AniListClient } from './client.js';
import type { AniListFetchLike, AniListRequestInit, AniListResponseLike } from './client.js';
import { SEASONAL_CACHE_TTL_MS } from './client.js';

/**
 * T42 — the two behaviours the AniList client gained: it sends the *derived* phrase (the one
 * `search:` can answer) and it owns a six-hour seasonal cache. The request body is inspected
 * directly, because that is the contract between derivation and AniList.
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

describe('AniListClient.season — the seasonal discovery page (T42)', () => {
  it('asks AniList for the season, the year and the page size', async () => {
    const { client, calls } = harness([node(1, 'Seasonal Show')]);

    const results = await client.season('WINTER', 2026, 20);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.variables).toEqual({ season: 'WINTER', seasonYear: 2026, perPage: 20 });
    expect(calls[0]?.query).toContain('sort: [POPULARITY_DESC]');
    expect(results.map((entry) => entry.anilistId)).toEqual([1]);
  });

  it('keeps the page for six hours and asks again after that', async () => {
    let now = 1_000;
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
        text: async () => JSON.stringify(page([node(1, 'Seasonal Show')])),
      };
    };
    const client = new AniListClient({
      fetchImpl,
      minIntervalMs: 0,
      sleep: async () => undefined,
      now: () => now,
    });

    await client.season('SPRING', 2026);
    now += SEASONAL_CACHE_TTL_MS - 1;
    await client.season('SPRING', 2026);
    expect(calls).toHaveLength(1);

    now += 2;
    await client.season('SPRING', 2026);
    expect(calls).toHaveLength(2);
    expect(SEASONAL_CACHE_TTL_MS).toBe(6 * 60 * 60 * 1000);
  });

  it('clamps the page size to the route ceiling of 30 and never asks for zero', async () => {
    const { client, calls } = harness();

    await client.season('FALL', 2024, 99);
    await client.season('FALL', 2024, 0);

    expect(calls.map((call) => call.variables.perPage)).toEqual([30, 1]);
  });

  it('rejects an invalid year before spending a request', async () => {
    const { client, calls } = harness();
    await expect(client.season('FALL', 0)).rejects.toThrow(/invalid season year/u);
    expect(calls).toHaveLength(0);
  });
});
