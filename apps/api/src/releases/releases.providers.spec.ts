import { describe, expect, it } from 'vitest';
import { IndexerUnavailableError, NYAA_BROWSE_PAGE_LIMIT } from '@ravileal/anideck-indexers';
import type { IndexerAdapter, RawRelease, TitleQuery } from '@ravileal/anideck-indexers';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import {
  MAX_ALIAS_QUERIES,
  createReleaseSearchPort,
  releaseSearchProvider,
} from './releases.providers.js';

/**
 * Unit coverage for the real search port (task T9.1 step 4, alias merge in T17.1): every alias is
 * asked per indexer, the answers become one de-duplicated list, adapter failures are reported
 * instead of thrown, and identical concurrent searches share one flight. No network: every adapter
 * here is a recording stub.
 */

const rawRelease = (title: string, overrides: Partial<RawRelease> = {}): RawRelease => ({
  indexer: 'nyaa',
  title,
  guid: `guid:${title}`,
  link: `https://example.test/${encodeURIComponent(title)}`,
  torrentUrl: null,
  infoHash: null,
  size: 1,
  seeders: 0,
  leechers: 0,
  category: null,
  trusted: false,
  publishedAt: null,
  raw: {},
  ...overrides,
});

const adapter = (search: (query: TitleQuery) => Promise<RawRelease[]>): IndexerAdapter => ({
  id: 'nyaa',
  displayName: 'Nyaa',
  search,
});

describe('releaseSearchProvider', () => {
  const factory = (
    releaseSearchProvider as {
      useFactory: (config: AppConfig) => ReturnType<typeof createReleaseSearchPort>;
    }
  ).useFactory;

  it('builds the search port over exactly the indexers from ANIME_INDEXERS', async () => {
    const port = factory(loadConfig({ ANIME_INDEXERS: 'tokyotosho' }));

    // Empty aliases short-circuit every adapter before any fetch, so the outcomes name the
    // adapters the factory built without touching the network.
    const outcomes = await port.search({ aliases: [] });

    expect(outcomes.map((outcome) => outcome.indexer)).toEqual(['tokyotosho']);
    expect(outcomes.map((outcome) => outcome.indexer)).not.toContain('nyaa');
  });

  it('builds the search port over every implemented indexer by default', async () => {
    const port = factory(loadConfig({}));

    const outcomes = await port.search({ aliases: [] });

    expect(outcomes.map((outcome) => outcome.indexer)).toEqual(['nyaa', 'tokyotosho']);
  });
});

describe('createReleaseSearchPort', () => {
  it('asks every alias and merges the answers in alias order', async () => {
    const queries: string[] = [];
    const port = createReleaseSearchPort([
      adapter(async (query) => {
        queries.push(query.title);
        return query.title === 'Romaji'
          ? [rawRelease('Romaji - 01')]
          : [rawRelease('English - 01')];
      }),
    ]);

    const outcomes = await port.search({ aliases: ['Romaji', 'English'], episode: 1 });

    expect(queries).toEqual(['Romaji', 'English']);
    expect(outcomes).toEqual([
      {
        indexer: 'nyaa',
        releases: [rawRelease('Romaji - 01'), rawRelease('English - 01')],
        error: null,
      },
    ]);
  });

  it('orders the merged answer by seeders descending across aliases, null last', async () => {
    const port = createReleaseSearchPort([
      adapter(async (query) =>
        query.title === 'Romaji'
          ? [
              rawRelease('Romaji - 01', { seeders: 5 }),
              rawRelease('Romaji - 02', { seeders: null }),
              rawRelease('Romaji - 03', { seeders: 40 }),
            ]
          : [
              rawRelease('English - 01', { seeders: 12 }),
              rawRelease('English - 02', { seeders: 40 }),
            ],
      ),
    ]);

    const [outcome] = await port.search({ aliases: ['Romaji', 'English'] });

    // Strongest first regardless of the alias that answered; the 40-seeder tie keeps the merge
    // order (Romaji before English), and the row without a seeder count lands last.
    expect(outcome?.releases.map((release) => release.title)).toEqual([
      'Romaji - 03',
      'English - 02',
      'English - 01',
      'Romaji - 01',
      'Romaji - 02',
    ]);
  });

  it('still answers with the next alias when a feed answers empty', async () => {
    const queries: string[] = [];
    const port = createReleaseSearchPort([
      adapter(async (query) => {
        queries.push(query.title);
        return query.title === 'Second Alias' ? [rawRelease('Second Alias - 01')] : [];
      }),
    ]);

    const outcomes = await port.search({ aliases: ['First', 'Second Alias'], episode: 1 });

    expect(queries).toEqual(['First', 'Second Alias']);
    expect(outcomes).toEqual([
      { indexer: 'nyaa', releases: [rawRelease('Second Alias - 01')], error: null },
    ]);
  });

  it('keeps one row when the same release appears under two aliases by infoHash', async () => {
    const port = createReleaseSearchPort([
      adapter(async (query) =>
        query.title === 'Romaji'
          ? [rawRelease('Romaji - 01', { guid: 'guid:romaji', infoHash: 'ABCDEF0123' })]
          : [rawRelease('English - 01', { guid: 'guid:english', infoHash: 'abcdef0123' })],
      ),
    ]);

    const [outcome] = await port.search({ aliases: ['Romaji', 'English'] });

    expect(outcome?.releases).toEqual([
      rawRelease('Romaji - 01', { guid: 'guid:romaji', infoHash: 'ABCDEF0123' }),
    ]);
  });

  it('keeps one row when the same release appears under two aliases by guid', async () => {
    const port = createReleaseSearchPort([
      adapter(async (query) =>
        query.title === 'Romaji'
          ? [rawRelease('Romaji - 01', { guid: 'guid:shared' })]
          : [rawRelease('English - 01', { guid: 'guid:shared', infoHash: 'feed-only-once' })],
      ),
    ]);

    const [outcome] = await port.search({ aliases: ['Romaji', 'English'] });

    expect(outcome?.releases).toEqual([rawRelease('Romaji - 01', { guid: 'guid:shared' })]);
  });

  it('keeps the surviving aliases when one alias fails', async () => {
    const outage = new IndexerUnavailableError('nyaa timed out', { indexer: 'nyaa' });
    const port = createReleaseSearchPort([
      adapter(async (query) => {
        if (query.title === 'Romaji') throw outage;
        return [rawRelease('English - 01')];
      }),
    ]);

    const outcomes = await port.search({ aliases: ['Romaji', 'English'] });

    expect(outcomes).toEqual([
      { indexer: 'nyaa', releases: [rawRelease('English - 01')], error: null },
    ]);
  });

  it('reports the first error when every alias fails', async () => {
    const first = new IndexerUnavailableError('first alias died', { indexer: 'nyaa' });
    const second = new IndexerUnavailableError('second alias died', { indexer: 'nyaa' });
    const port = createReleaseSearchPort([
      adapter(async (query) => {
        throw query.title === 'Romaji' ? first : second;
      }),
    ]);

    const outcomes = await port.search({ aliases: ['Romaji', 'English'] });

    expect(outcomes).toEqual([{ indexer: 'nyaa', releases: [], error: first }]);
  });

  it('answers no rows and no error when every alias answers empty', async () => {
    const port = createReleaseSearchPort([adapter(async () => [])]);

    const outcomes = await port.search({ aliases: ['Romaji', 'English'] });

    expect(outcomes).toEqual([{ indexer: 'nyaa', releases: [], error: null }]);
  });

  it('never issues more than MAX_ALIAS_QUERIES searches per indexer', async () => {
    const queries: string[] = [];
    const port = createReleaseSearchPort([
      adapter(async (query) => {
        queries.push(query.title);
        return [];
      }),
    ]);

    const outcomes = await port.search({ aliases: ['A', 'B', 'C', 'D'], season: 1 });

    expect(queries).toHaveLength(MAX_ALIAS_QUERIES);
    expect(queries).toEqual(['A', 'B', 'C']);
    expect(outcomes).toEqual([{ indexer: 'nyaa', releases: [], error: null }]);
  });

  it('stops at MAX_ALIAS_QUERIES aliases when the extra ones would answer too', async () => {
    const queries: string[] = [];
    const port = createReleaseSearchPort([
      adapter(async (query) => {
        queries.push(query.title);
        return [rawRelease(`${query.title} - 01`)];
      }),
    ]);

    const [outcome] = await port.search({ aliases: ['A', 'B', 'C', 'D'] });

    expect(queries).toEqual(['A', 'B', 'C']);
    expect(outcome?.releases).toEqual([
      rawRelease('A - 01'),
      rawRelease('B - 01'),
      rawRelease('C - 01'),
    ]);
  });

  it('buys the browse pass for the primary alias only', async () => {
    const queries: TitleQuery[] = [];
    const port = createReleaseSearchPort([
      adapter(async (query) => {
        queries.push(query);
        return [];
      }),
    ]);

    await port.search({ aliases: ['Primary', 'English', 'Synonym'], season: 1 });

    expect(queries.map((query) => query.title)).toEqual(['Primary', 'English', 'Synonym']);
    expect(queries[0]?.browsePages).toBe(NYAA_BROWSE_PAGE_LIMIT);
    expect(queries[1]?.browsePages).toBeUndefined();
    expect(queries[2]?.browsePages).toBeUndefined();
  });

  it('turns a throwing adapter into an error outcome without losing the other indexer', async () => {
    const outage = new IndexerUnavailableError('nyaa timed out', { indexer: 'nyaa' });
    const port = createReleaseSearchPort([
      adapter(() => Promise.reject(outage)),
      {
        id: 'tokyotosho',
        displayName: 'TokyoTosho',
        search: async () => [rawRelease('Survivor - 01')],
      },
    ]);

    const outcomes = await port.search({ aliases: ['Yagate Kimi ni Naru'] });

    expect(outcomes[0]).toEqual({ indexer: 'nyaa', releases: [], error: outage });
    expect(outcomes[1]).toEqual({
      indexer: 'tokyotosho',
      releases: [rawRelease('Survivor - 01')],
      error: null,
    });
  });

  it('coalesces identical concurrent searches into one upstream flight', async () => {
    let calls = 0;
    let resolve: ((releases: RawRelease[]) => void) | undefined;
    const port = createReleaseSearchPort([
      adapter(
        () =>
          new Promise<RawRelease[]>((settle) => {
            calls += 1;
            resolve = settle;
          }),
      ),
    ]);

    const first = port.search({ aliases: ['Yagate Kimi ni Naru'], episode: 1 });
    const second = port.search({ aliases: ['Yagate Kimi ni Naru'], episode: 1 });

    expect(calls).toBe(1);
    resolve?.([rawRelease('Yagate Kimi ni Naru - 01')]);

    const [firstOutcome, secondOutcome] = await Promise.all([first, second]);
    expect(firstOutcome).toEqual(secondOutcome);
    expect(calls).toBe(1);
  });
});
