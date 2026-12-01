import { describe, expect, it } from 'vitest';

import { fakeFetch, fixedFetch, readFixture } from './helpers.js';

import {
  NYAA_BROWSE_PAGE_LIMIT,
  NYAA_DEFAULT_CATEGORIES,
  NyaaIndexer,
  buildNyaaMultiSubSearchTerm,
  buildNyaaSearchUrl,
  buildNyaaSeasonSearchTerm,
} from '../src/nyaa.js';
import { buildNyaaBrowseUrl } from '../src/nyaa-browse.js';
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

/** A minimal feed in Nyaa's shape, for the cases the captured fixtures cannot carry (T15.1). */
function rssFeed(
  items: { id: number; title: string; category?: string; seeders?: number | null }[],
): string {
  const entries = items
    .map((item) => {
      const seeders =
        item.seeders === null ? '' : `<nyaa:seeders>${item.seeders ?? 12}</nyaa:seeders>`;
      return `<item>
      <title>${item.title}</title>
      <link>https://nyaa.si/download/${item.id}.torrent</link>
      <guid isPermaLink="true">https://nyaa.si/view/${item.id}</guid>
      <pubDate>Sat, 01 Nov 2025 12:00:00 -0000</pubDate>
      ${seeders}
      <nyaa:leechers>1</nyaa:leechers>
      <nyaa:downloads>5</nyaa:downloads>
      <nyaa:infoHash>${'a'.repeat(40)}</nyaa:infoHash>
      <nyaa:categoryId>1_3</nyaa:categoryId>
      <nyaa:category>${item.category ?? 'Anime - Non-English-translated'}</nyaa:category>
      <nyaa:size>11.4 GiB</nyaa:size>
      <nyaa:trusted>No</nyaa:trusted>
      <nyaa:remake>0</nyaa:remake>
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:nyaa="https://nyaa.si/xmlns/nyaa">
  <channel>
    <title>Nyaa - Search results</title>
    <link>https://nyaa.si/</link>
    <description>Anime</description>
    ${entries}
  </channel>
</rss>`;
}

const FRIEREN_ALIAS = 'Sousou no Frieren';
const FRIEREN_RECENT = rssFeed([
  { id: 252, title: '[Group] Sousou no Frieren S02 (01-28) [1080p][PT-BR]' },
  {
    id: 2149491,
    title: '[Xspitfire911] Sousou No Frieren S01 + S02 BDRIP 1080p X265 10bit VOSTFR',
  },
]);
/** What the season-qualified term answers: the two S01 PT-BR packs the alias query never reaches. */
const FRIEREN_S01 = rssFeed([
  {
    id: 1934035,
    title: '[WF] Sousou no Frieren (S01) [BD 1080p x265 OPUS][DUAL][PT-BR JAP]',
  },
  {
    id: 1802798,
    title:
      '[WF] Sousou no Frieren (Frieren: Beyond Journey\u2019s End) S01 [1080p WEB CR x264 AAC][DUAL] [JAP PT-BR]',
  },
  { id: 252, title: '[Group] Sousou no Frieren S02 (01-28) [1080p][PT-BR]' },
]);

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
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe(buildNyaaSearchUrl(TITLE, '1_2'));

    const first = releases.find((release) => release.guid === 'https://nyaa.si/view/1998395');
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

  it('issues one request per term and category and merges without duplicates', async () => {
    const { fetchImpl, calls } = fakeFetch(nyaaRoutes());
    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: ['1_3', '1_2'],
    });

    expect(calls).toHaveLength(4);
    expect(releases).toHaveLength(24);
    expect(new Set(releases.map((release) => release.guid)).size).toBe(24);
    // The answer is ordered by seeders, not by the category that happened to answer first.
    expect(releases[0]?.guid).toBe('https://nyaa.si/view/1538485');
    expect(releases.map((release) => release.seeders ?? -1)).toEqual(
      [...releases.map((release) => release.seeders ?? -1)].sort((left, right) => right - left),
    );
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
      buildNyaaSearchUrl(buildNyaaMultiSubSearchTerm(TITLE), '1_3'),
      buildNyaaSearchUrl(TITLE, '1_2'),
      buildNyaaSearchUrl(buildNyaaMultiSubSearchTerm(TITLE), '1_2'),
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
    // Seeders descending, the row without a seeder count last.
    expect(releases.map((release) => release.seeders)).toEqual([30, 28, null]);
    expect(releases.map((release) => release.leechers)).toEqual([null, 1, 2]);
    expect(releases[2]?.infoHash).toMatch(/^[0-9a-f]{40}$/);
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
    const mapped = releases.find((release) => release.guid === 'https://nyaa.si/view/1998395');
    expect(mapped?.trusted).toBe(false);
    expect(mapped?.raw['nyaa:trusted']).toBe('No');
  });
});

describe('NyaaIndexer — the season term (T15.1)', () => {
  it('builds the zero-padded season term', () => {
    expect(buildNyaaSeasonSearchTerm('Sousou no Frieren', 1)).toBe('Sousou no Frieren S01');
    expect(buildNyaaSeasonSearchTerm('Sousou no Frieren', 12)).toBe('Sousou no Frieren S12');
  });

  it('queries the alias and the season term, and reaches the older PT-BR packs', async () => {
    const { fetchImpl, calls } = fakeFetch([
      { match: 'term=Sousou%20no%20Frieren%20S01', body: FRIEREN_S01 },
      { match: 'term=Sousou%20no%20Frieren', body: FRIEREN_RECENT },
    ]);

    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: FRIEREN_ALIAS,
      categories: ['1_3'],
      season: 1,
    });

    expect(calls.map((call) => call.url)).toEqual([
      buildNyaaSearchUrl(FRIEREN_ALIAS, '1_3'),
      buildNyaaSearchUrl('Sousou no Frieren S01', '1_3'),
      buildNyaaSearchUrl('Sousou no Frieren Multi', '1_3'),
    ]);
    const guids = releases.map((release) => release.guid);
    expect(guids).toContain('https://nyaa.si/view/1934035');
    expect(guids).toContain('https://nyaa.si/view/1802798');
    // 2 recent + 2 season-only rows; `/view/252` came back twice and is kept once.
    expect(releases).toHaveLength(4);
  });

  it('skips the season term when the caller does not know the season, but still asks for multi-sub', async () => {
    const { fetchImpl, calls } = fakeFetch([{ match: 'term=', body: FRIEREN_RECENT }]);
    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: FRIEREN_ALIAS,
      categories: ['1_3'],
    });

    expect(calls.map((call) => call.url)).toEqual([
      buildNyaaSearchUrl(FRIEREN_ALIAS, '1_3'),
      buildNyaaSearchUrl('Sousou no Frieren Multi', '1_3'),
    ]);
    expect(releases.map((release) => release.guid)).not.toContain('https://nyaa.si/view/1934035');
  });

  it('de-duplicates by guid with the alias pass winning, and stays within three passes per category', async () => {
    const { fetchImpl, calls } = fixedFetch(FRIEREN_S01);
    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: FRIEREN_ALIAS,
      categories: ['1_3', '1_2'],
      season: 1,
    });

    expect(calls).toHaveLength(6);
    expect(releases).toHaveLength(3);
  });

  it('surfaces a failing season request as IndexerUnavailableError, like the alias pass', async () => {
    const { fetchImpl } = fakeFetch([
      { match: 'term=Sousou%20no%20Frieren%20S01', status: 503 },
      { match: 'term=Sousou%20no%20Frieren', body: FRIEREN_RECENT },
    ]);

    await expect(
      new NyaaIndexer({ fetchImpl }).search({
        title: FRIEREN_ALIAS,
        categories: ['1_3'],
        season: 1,
      }),
    ).rejects.toBeInstanceOf(IndexerUnavailableError);
  });
});

describe('NyaaIndexer — the multi-sub term', () => {
  it('builds the title plus Multi', () => {
    expect(buildNyaaMultiSubSearchTerm('Monster')).toBe('Monster Multi');
    expect(buildNyaaMultiSubSearchTerm('Yagate Kimi ni Naru')).toBe('Yagate Kimi ni Naru Multi');
  });

  it('asks title, season and multi-sub in that order: three terms per category', async () => {
    const { fetchImpl, calls } = fakeFetch([{ match: 'term=', body: FRIEREN_RECENT }]);
    await new NyaaIndexer({ fetchImpl }).search({
      title: FRIEREN_ALIAS,
      categories: [],
      season: 1,
    });

    expect(calls).toHaveLength(6);
    expect(calls.map((call) => call.url)).toEqual([
      buildNyaaSearchUrl(FRIEREN_ALIAS, '1_3'),
      buildNyaaSearchUrl('Sousou no Frieren S01', '1_3'),
      buildNyaaSearchUrl('Sousou no Frieren Multi', '1_3'),
      buildNyaaSearchUrl(FRIEREN_ALIAS, '1_2'),
      buildNyaaSearchUrl('Sousou no Frieren S01', '1_2'),
      buildNyaaSearchUrl('Sousou no Frieren Multi', '1_2'),
    ]);
  });

  it('keeps the invalid-season behaviour: no season term, but multi-sub still asked', async () => {
    const { fetchImpl, calls } = fakeFetch([{ match: 'term=', body: FRIEREN_RECENT }]);
    await new NyaaIndexer({ fetchImpl }).search({
      title: FRIEREN_ALIAS,
      categories: ['1_3'],
      season: 0,
    });

    expect(calls.map((call) => call.url)).toEqual([
      buildNyaaSearchUrl(FRIEREN_ALIAS, '1_3'),
      buildNyaaSearchUrl('Sousou no Frieren Multi', '1_3'),
    ]);
  });
});

describe('NyaaIndexer — the answer order', () => {
  const ORDERED = rssFeed([
    { id: 10, title: 'weak', seeders: 5 },
    { id: 11, title: 'strong first', seeders: 50 },
    { id: 12, title: 'unknown seeders', seeders: null },
    { id: 13, title: 'strong second', seeders: 50 },
  ]);

  it('orders the answer by seeders descending, null last, ties stable', async () => {
    const { fetchImpl } = fixedFetch(ORDERED);
    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: ['1_3'],
    });

    expect(releases.map((release) => release.title)).toEqual([
      'strong first',
      'strong second',
      'weak',
      'unknown seeders',
    ]);
  });
});

/**
 * Field census of the two captured feeds.
 *
 * The adapter can stay green while the feed stops carrying a field: a namespace break — the
 * `nyaa:`-prefixed elements turning into bare ones, or the prefix renamed — leaves `title`, `guid`
 * and `link` intact, so the row still parses and the pipeline stores `infohash=0 seeders=0`. Every
 * item of both captures is therefore pinned on the fields that carry a decision, not just on the
 * one row each test happened to name.
 */
describe('NyaaIndexer — field census of both captures', () => {
  const CAPTURES = [
    ['1_2', FEED_1_2],
    ['1_3', FEED_1_3],
  ] as const;
  const MIN_PERCENT = 0.9;

  it.each(CAPTURES)('pins every load-bearing field on every %s item', async (_name, feed) => {
    const { fetchImpl } = fixedFetch(feed);
    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: ['1_2'],
    });

    expect(releases).toHaveLength(12);
    for (const release of releases) {
      expect(release.guid).toMatch(/^https:\/\/nyaa\.si\/view\/\d+$/);
      expect(release.link).toMatch(/\.torrent$/);
      expect(release.infoHash).toMatch(/^[0-9a-f]{40}$/);
      expect(release.size).toBeGreaterThan(0);
      expect(release.category).toBeTruthy();
    }
    const required = Math.ceil(releases.length * MIN_PERCENT);
    expect(releases.filter((release) => release.seeders !== null).length).toBeGreaterThanOrEqual(
      required,
    );
    expect(releases.filter((release) => release.leechers !== null).length).toBeGreaterThanOrEqual(
      required,
    );
    // A hash that repeats would make two releases dedupe to one on the way out.
    expect(new Set(releases.map((release) => release.infoHash)).size).toBe(releases.length);
  });
});

/** One browse `<tr>` in Nyaa's shape; the reader must ignore its comments anchor. */
function browseRow(id: number, title: string, seeders = 10): string {
  return `<tr class="default">
    <td><a href="/?c=1_2" title="Anime - English-translated"><img src="/static/img/icons/nyaa/1_2.png"></a></td>
    <td colspan="2">
      <a href="/view/${id}#comments" class="comments" title="1 comment">1</a>
      <a href="/view/${id}" title="${title}">${title}</a>
    </td>
    <td class="text-center">
      <a href="/download/${id}.torrent">download</a>
      <a href="magnet:?xt=urn:btih:${'a'.repeat(40)}">magnet</a>
    </td>
    <td class="text-center">1.0 GiB</td>
    <td class="text-center" data-timestamp="1700000000">2024-01-01 00:00</td>
    <td class="text-center">${seeders}</td>
    <td class="text-center">1</td>
    <td class="text-center">10</td>
  </tr>`;
}

function browsePage(rows: readonly string[]): string {
  return `<html><body><table class="table torrent-list"><tbody>
${rows.join('\n')}
  </tbody></table></body></html>`;
}

/** `count` browse rows whose ids start at `start`, so every guid is unique inside the page. */
function browseRows(start: number, count: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const id = start + index;
    return browseRow(id, `browse row ${id}`);
  });
}

describe('NyaaIndexer — the browse pass (T34.3)', () => {
  it('reads the seeder-ordered page after the three RSS terms and merges its new rows', async () => {
    const { fetchImpl, calls } = fakeFetch([
      { match: 'page=rss', body: FRIEREN_RECENT },
      {
        match: 's=seeders',
        body: browsePage([
          browseRow(252, 'already in the feed'),
          browseRow(9_999_999, 'only on the browse page', 142),
        ]),
      },
    ]);

    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: FRIEREN_ALIAS,
      categories: ['1_3'],
      season: 1,
      browsePages: 1,
    });

    expect(calls.map((call) => call.url)).toEqual([
      buildNyaaSearchUrl(FRIEREN_ALIAS, '1_3'),
      buildNyaaSearchUrl('Sousou no Frieren S01', '1_3'),
      buildNyaaSearchUrl('Sousou no Frieren Multi', '1_3'),
      buildNyaaBrowseUrl(FRIEREN_ALIAS, '1_3', 1),
    ]);
    // Two RSS rows plus the one browse-only guid; the browse copy of /view/252 did not duplicate.
    expect(releases).toHaveLength(3);
    expect(releases.map((release) => release.guid)).toContain('https://nyaa.si/view/9999999');
    expect(releases[0]?.title).toBe('only on the browse page');
  });

  it('clamps the pass to NYAA_BROWSE_PAGE_LIMIT pages per category', async () => {
    const { fetchImpl, calls } = fakeFetch([
      { match: 'page=rss', body: rssFeed([{ id: 1, title: 'rss row' }]) },
      { match: 'o=desc&p=1', body: browsePage(browseRows(1_000, 75)) },
      { match: 'o=desc&p=2', body: browsePage(browseRows(2_000, 75)) },
    ]);

    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: ['1_2'],
      browsePages: 10,
    });

    expect(NYAA_BROWSE_PAGE_LIMIT).toBe(2);
    expect(calls.filter((call) => call.url.includes('s=seeders')).map((call) => call.url)).toEqual([
      buildNyaaBrowseUrl(TITLE, '1_2', 1),
      buildNyaaBrowseUrl(TITLE, '1_2', 2),
    ]);
    expect(releases).toHaveLength(1 + 75 + 75);
  });

  it('stops the pass when a full page adds no new guid', async () => {
    const ids = Array.from({ length: 75 }, (_, index) => index + 1);
    const { fetchImpl, calls } = fakeFetch([
      { match: 'page=rss', body: rssFeed(ids.map((id) => ({ id, title: `row ${id}` }))) },
      { match: 's=seeders', body: browsePage(ids.map((id) => browseRow(id, `row ${id}`))) },
    ]);

    const releases = await new NyaaIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: ['1_2'],
      browsePages: 2,
    });

    // Page 1 carried 75 rows but every guid was already in the RSS answer, so page 2 was not asked.
    expect(calls.filter((call) => call.url.includes('s=seeders'))).toHaveLength(1);
    expect(releases).toHaveLength(75);
  });

  it('keeps the RSS rows when the browse page fails, and logs it at debug', async () => {
    const debug: string[] = [];
    const { fetchImpl, calls } = fakeFetch([
      { match: 'page=rss', body: FRIEREN_RECENT },
      { match: 's=seeders', status: 500 },
    ]);

    const releases = await new NyaaIndexer({
      fetchImpl,
      logger: { debug: (message) => debug.push(message) },
    }).search({
      title: FRIEREN_ALIAS,
      categories: ['1_3'],
      browsePages: 2,
    });

    expect(releases.map((release) => release.guid)).toEqual([
      'https://nyaa.si/view/252',
      'https://nyaa.si/view/2149491',
    ]);
    // fetchText retries a 5xx once; the pass then swallows the failure.
    expect(calls.filter((call) => call.url.includes('s=seeders'))).toHaveLength(2);
    expect(debug.some((message) => message.includes('browse'))).toBe(true);
  });

  it('keeps the RSS-only request count when browsePages is omitted or zero', async () => {
    for (const browsePages of [undefined, 0]) {
      const { fetchImpl, calls } = fakeFetch([{ match: 'term=', body: FRIEREN_RECENT }]);
      await new NyaaIndexer({ fetchImpl }).search({
        title: FRIEREN_ALIAS,
        categories: ['1_3'],
        season: 1,
        ...(browsePages === undefined ? {} : { browsePages }),
      });

      expect(calls).toHaveLength(3);
      expect(calls.every((call) => call.url.includes('page=rss'))).toBe(true);
    }
  });
});
