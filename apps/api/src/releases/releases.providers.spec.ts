import { describe, expect, it } from 'vitest';
import { IndexerUnavailableError } from '@ravileal/anime-tracker-indexers';
import type { IndexerAdapter, RawRelease, TitleQuery } from '@ravileal/anime-tracker-indexers';
import { MAX_ALIAS_QUERIES, createReleaseSearchPort } from './releases.providers.js';

/**
 * Unit coverage for the real search port (task T9.1 step 4): alias retries per indexer, adapter
 * failures reported instead of thrown, and the single-flight dedupe of identical concurrent
 * searches. No network: every adapter here is a recording stub.
 */

const rawRelease = (title: string): RawRelease => ({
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
});

const adapter = (search: (query: TitleQuery) => Promise<RawRelease[]>): IndexerAdapter => ({
  id: 'nyaa',
  displayName: 'Nyaa',
  search,
});

describe('createReleaseSearchPort', () => {
  it('retries with the next alias when a feed answers empty and stops at the first hit', async () => {
    const queries: string[] = [];
    const port = createReleaseSearchPort([
      adapter(async (query) => {
        queries.push(query.title);
        return query.title === 'Second Alias' ? [rawRelease('Second Alias - 01')] : [];
      }),
    ]);

    const outcomes = await port.search({ aliases: ['First', 'Second Alias', 'Third'], episode: 1 });

    expect(queries).toEqual(['First', 'Second Alias']);
    expect(outcomes).toEqual([
      {
        indexer: 'nyaa',
        releases: [rawRelease('Second Alias - 01')],
        error: null,
      },
    ]);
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
