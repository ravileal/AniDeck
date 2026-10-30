import { describe, expect, it } from 'vitest';

import { fakeFetch, fixedFetch, readFixture } from './helpers.js';

import { NYAA_DEFAULT_CATEGORIES, NyaaIndexer, buildNyaaSearchUrl } from '../src/nyaa.js';
import { IndexerUnavailableError } from '../src/port.js';
import type { RawRelease } from '../src/port.js';

const TITLE = 'Yagate Kimi ni Naru';
const FEED_1_2 = readFixture('nyaa-1_2-yagate-kimi-ni-naru.xml');
const FEED_1_3 = readFixture('nyaa-1_3-yagate-kimi-ni-naru.xml');

function nyaaRoutes(): { match: string; body: string }[] {
  return [
    { match: 'c=1_2', body: FEED_1_2 },
    { match: 'c=1_3', body: FEED_1_3 },
  ];
}

describe('NyaaIndexer', () => {
  it('builds the documented RSS URL', () => {
    expect(buildNyaaSearchUrl(TITLE, '1_2')).toBe(
      'https://nyaa.si/?page=rss&c=1_2&f=0&term=Yagate%20Kimi%20ni%20Naru',
    );
  });

  it('searches one category and returns every real item', async () => {
    const { fetchImpl, calls } = fakeFetch([{ match: 'c=1_2', body: FEED_1_2 }]);
    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: ['1_2'],
    });

    expect(releases).toHaveLength(12);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(buildNyaaSearchUrl(TITLE, '1_2'));

    const first = releases[0];
    expect(first).toMatchObject({
      indexer: 'nyaa',
      title: '[SavI0r] Yagate Kimi ni Naru (Bloom Into You) v2 [BD][1080p][AV1][OPUS][Dual Audio]',
      guid: 'https://nyaa.si/view/1998395',
      link: 'https://nyaa.si/download/1998395.torrent',
      torrentUrl: 'https://nyaa.si/download/1998395.torrent',
      infoHash: '41b07537d65d727884d940efbe108f9873f286f3',
      size: 2_899_102_925,
      seeders: 28,
      leechers: 1,
      category: 'Anime - English-translated',
      trusted: false,
    });
    expect(first?.publishedAt?.toISOString()).toBe('2025-07-26T20:18:52.000Z');
    expect(first?.raw['nyaa:seeders']).toBe('28');
  });

  it('issues one request per category and merges without duplicates', async () => {
    const { fetchImpl, calls } = fakeFetch(nyaaRoutes());
    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: ['1_3', '1_2'],
    });

    expect(calls).toHaveLength(2);
    expect(releases).toHaveLength(24);
    expect(new Set(releases.map((release) => release.guid)).size).toBe(24);
    // Feed order is preserved: the 1_3 batch comes first because it was requested first.
    expect(releases[0]?.guid).toBe('https://nyaa.si/view/2024206');
  });

  it('de-duplicates items that appear in more than one category', async () => {
    const { fetchImpl } = fixedFetch(FEED_1_2);
    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: ['1_2', '1_3'],
    });
    expect(releases).toHaveLength(12);
  });

  it('defaults to category 1_3 then 1_2 (plan §6)', async () => {
    const { fetchImpl, calls } = fakeFetch(nyaaRoutes());
    await new NyaaIndexer({ fetchImpl }).search({ title: TITLE, categories: [] });
    expect(NYAA_DEFAULT_CATEGORIES).toEqual(['1_3', '1_2']);
    expect(calls.map((call) => call.url)).toEqual([
      buildNyaaSearchUrl(TITLE, '1_3'),
      buildNyaaSearchUrl(TITLE, '1_2'),
    ]);
  });

  it('accepts a real empty feed as an empty result', async () => {
    const { fetchImpl } = fakeFetch([
      { match: 'c=1_2', body: readFixture('nyaa-empty-search.xml') },
    ]);
    await expect(
      new NyaaIndexer({ fetchImpl }).search({ title: 'zzqqxvjkw', categories: ['1_2'] }),
    ).resolves.toEqual([]);
  });

  it('keeps missing seeders/leechers as null', async () => {
    const { fetchImpl } = fakeFetch([
      { match: 'c=1_2', body: readFixture('nyaa-missing-fields.xml') },
    ]);
    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: ['1_2'],
    });

    expect(releases).toHaveLength(3);
    expect(releases.map((release) => release.seeders)).toEqual([28, null, 30]);
    expect(releases.map((release) => release.leechers)).toEqual([1, 2, null]);
    expect(releases[1]?.infoHash).toMatch(/^[0-9a-f]{40}$/);
  });

  it('throws IndexerUnavailableError on malformed XML instead of returning []', async () => {
    const { fetchImpl } = fakeFetch([
      { match: 'c=1_2', body: readFixture('nyaa-malformed-truncated.xml') },
    ]);
    const promise = new NyaaIndexer({ fetchImpl }).search({ title: TITLE, categories: ['1_2'] });
    await expect(promise).rejects.toBeInstanceOf(IndexerUnavailableError);
    await expect(promise).rejects.toThrow(/unparseable RSS/);
  });

  it('throws IndexerUnavailableError on an HTML error page', async () => {
    const { fetchImpl } = fakeFetch([
      { match: 'c=1_2', body: '<!DOCTYPE HTML><title>400</title>' },
    ]);
    await expect(
      new NyaaIndexer({ fetchImpl }).search({ title: TITLE, categories: ['1_2'] }),
    ).rejects.toBeInstanceOf(IndexerUnavailableError);
  });

  it('surfaces HTTP failures as IndexerUnavailableError with the status', async () => {
    const { fetchImpl } = fakeFetch([{ match: 'c=1_2', status: 500 }]);
    await expect(
      new NyaaIndexer({ fetchImpl }).search({ title: TITLE, categories: ['1_2'] }),
    ).rejects.toMatchObject({
      name: 'IndexerUnavailableError',
      status: 500,
      url: expect.any(String),
    });
  });

  it('does not search for an empty title', async () => {
    const { fetchImpl, calls } = fakeFetch([]);
    await expect(
      new NyaaIndexer({ fetchImpl }).search({ title: '   ', categories: ['1_2'] }),
    ).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('maps the trusted flag from nyaa:trusted', async () => {
    const { fetchImpl } = fakeFetch([{ match: 'c=1_2', body: FEED_1_2 }]);
    const releases: RawRelease[] = await new NyaaIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: ['1_2'],
    });
    // The captured feed marks 9 of its 12 kept items `No` and 3 `Yes`.
    expect(releases.filter((release) => release.trusted)).toHaveLength(3);
    expect(releases[0]?.trusted).toBe(false);
    expect(releases[0]?.raw['nyaa:trusted']).toBe('No');
  });
});
