import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { fakeFetch } from './helpers.js';

import { buildNyaaBrowseUrl, parseNyaaBrowsePage } from '../src/nyaa-browse.js';
import { NyaaIndexer } from '../src/nyaa.js';
import { IndexerUnavailableError } from '../src/port.js';

/**
 * The captured page under `fixtures/browse/` is a real `nyaa.si` answer (see its README): page 1 of
 * the seeder-ordered 1_2 search for `NANA`, truncated to its first three rows. The tests never touch
 * the network, so the reader is exercised against that capture plus derived rows for the edge cases
 * the live page does not carry (a missing title, a trusted row, an empty table).
 */
const CAPTURE = readFileSync(
  fileURLToPath(new URL('../../../fixtures/browse/nyaa-1_2-nana-seeders-p1.html', import.meta.url)),
  'utf8',
);

const HASH = '6c4410666161ea96c11dd354d04b645ff5d6b7aa';

interface DerivedRow {
  readonly id: number;
  readonly title: string;
  readonly category?: string;
  readonly categoryTitle?: string;
  readonly size?: string;
  readonly seeders?: number;
  readonly leechers?: number;
  readonly completed?: number;
  readonly timestamp?: number;
  readonly trusted?: boolean;
  readonly withTitle?: boolean;
}

/** One `<tr>` in Nyaa's browse shape, including the comments anchor the reader must ignore. */
function browseRow(row: DerivedRow): string {
  const {
    id,
    title,
    category = '1_2',
    categoryTitle = 'Anime - English-translated',
    size = '1.5 GiB',
    seeders = 10,
    leechers = 2,
    completed = 100,
    timestamp = 1_700_000_000,
    trusted = false,
    withTitle = true,
  } = row;
  const titleAttribute = withTitle
    ? ` title="${title.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`
    : '';

  return `<tr class="${trusted ? 'success' : 'default'}">
  <td>
    <a href="/?c=${category}" title="${categoryTitle}">
      <img src="/static/img/icons/nyaa/${category}.png" alt="${categoryTitle}" class="category-icon">
    </a>
  </td>
  <td colspan="2">
    <a href="/view/${id}#comments" class="comments" title="1 comment">
      <i class="fa fa-comments-o"></i>1</a>
    <a href="/view/${id}"${titleAttribute}>${title}</a>
  </td>
  <td class="text-center">
    <a href="/download/${id}.torrent"><i class="fa fa-fw fa-download"></i></a>
    <a href="magnet:?xt=urn:btih:${HASH}&amp;dn=x"><i class="fa fa-fw fa-magnet"></i></a>
  </td>
  <td class="text-center">${size}</td>
  <td class="text-center" data-timestamp="${timestamp}">2024-01-01 00:00</td>
  <td class="text-center">${seeders}</td>
  <td class="text-center">${leechers}</td>
  <td class="text-center">${completed}</td>
</tr>`;
}

function browsePage(rows: readonly string[]): string {
  return `<html><body><div class="table-responsive">
  <table class="table table-bordered table-hover table-striped torrent-list">
    <thead><tr><th>Category</th><th>Name</th></tr></thead>
    <tbody>
${rows.join('\n')}
    </tbody>
  </table>
</div></body></html>`;
}

describe('buildNyaaBrowseUrl', () => {
  it('builds the seeder-ordered, paged browse URL', () => {
    expect(buildNyaaBrowseUrl('NANA', '1_2', 1)).toBe(
      'https://nyaa.si/?f=0&c=1_2&q=NANA&s=seeders&o=desc&p=1',
    );
    expect(buildNyaaBrowseUrl('Yagate Kimi ni Naru', '1_3', 2)).toBe(
      'https://nyaa.si/?f=0&c=1_3&q=Yagate%20Kimi%20ni%20Naru&s=seeders&o=desc&p=2',
    );
  });

  it('encodes the title and the category', () => {
    expect(buildNyaaBrowseUrl('Nana & Co', '1_2', 1)).toBe(
      'https://nyaa.si/?f=0&c=1_2&q=Nana%20%26%20Co&s=seeders&o=desc&p=1',
    );
  });
});

describe('parseNyaaBrowsePage', () => {
  it('maps the captured page into the documented RawRelease fields', () => {
    const releases = parseNyaaBrowsePage(CAPTURE);

    expect(releases).toHaveLength(3);
    expect(releases[0]).toMatchObject({
      indexer: 'nyaa',
      title: '[EMBER] Nana (2006) (Season 1) [BDRip] [1080p Dual Audio HEVC 10 bits] (Batch)',
      guid: 'https://nyaa.si/view/1496204',
      link: 'https://nyaa.si/download/1496204.torrent',
      torrentUrl: 'https://nyaa.si/download/1496204.torrent',
      infoHash: HASH,
      size: 28_776_280_883,
      seeders: 142,
      leechers: 5,
      category: 'Anime - English-translated',
      trusted: false,
    });
    expect(releases[0]?.publishedAt?.toISOString()).toBe('2022-02-27T06:58:27.000Z');
    expect(releases[0]?.raw).toEqual({
      'nyaa:download': '/download/1496204.torrent',
      'nyaa:timestamp': '1645945107',
    });

    // Page order is preserved, and the row that names another show is not filtered here.
    expect(releases.map((release) => release.guid)).toEqual([
      'https://nyaa.si/view/1496204',
      'https://nyaa.si/view/1587115',
      'https://nyaa.si/view/2029187',
    ]);
    expect(releases[1]?.seeders).toBe(104);
    expect(releases[2]?.seeders).toBe(85);
  });

  it('reads the category from the category anchor, including the non-English label', () => {
    const [release] = parseNyaaBrowsePage(
      browsePage([
        browseRow({
          id: 7,
          title: 'Nana (2006) [CAT-ESP-JAP]',
          category: '1_3',
          categoryTitle: 'Anime - Non-English-translated',
        }),
      ]),
    );

    expect(release?.category).toBe('Anime - Non-English-translated');
  });

  it('marks a trusted row and keeps the comments anchor out of the title', () => {
    const [release] = parseNyaaBrowsePage(
      browsePage([browseRow({ id: 8, title: 'Trusted pack', trusted: true })]),
    );

    expect(release?.trusted).toBe(true);
    expect(release?.title).toBe('Trusted pack');
    expect(release?.seeders).toBe(10);
    expect(release?.leechers).toBe(2);
  });

  it('skips a row without a title instead of failing the page', () => {
    const releases = parseNyaaBrowsePage(
      browsePage([
        browseRow({ id: 9, title: 'kept' }),
        browseRow({ id: 10, title: 'no title attribute', withTitle: false }),
      ]),
    );

    expect(releases).toHaveLength(1);
    expect(releases[0]?.guid).toBe('https://nyaa.si/view/9');
  });

  it('answers [] for a torrent-list table with no rows', () => {
    expect(parseNyaaBrowsePage(browsePage([]))).toEqual([]);
  });

  it('raises IndexerUnavailableError when the page has no torrent-list table', () => {
    expect(() =>
      parseNyaaBrowsePage('<html><body><table class="other"><tbody></tbody></table></body></html>'),
    ).toThrow(IndexerUnavailableError);
    expect(() => parseNyaaBrowsePage('<!DOCTYPE HTML><title>400</title>')).toThrow(/torrent-list/);
  });
});

/**
 * Field census of the captured rows, in the capture's own seeder order.
 *
 * The page carries the same fields the RSS feed does, but only row 0 was ever asserted on more than
 * seeders: a row that lost its magnet, its date cell or its category still parsed, and the pass
 * contributed `infohash=null publishedAt=null` rows to a feed that looked healthy.
 */
const CAPTURED_ROWS = [
  {
    id: 1496204,
    seeders: 142,
    leechers: 5,
    size: 28_776_280_883,
    infoHash: '6c4410666161ea96c11dd354d04b645ff5d6b7aa',
    publishedAt: '2022-02-27T06:58:27.000Z',
    category: 'Anime - English-translated',
    trusted: false,
  },
  {
    id: 1587115,
    seeders: 104,
    leechers: 24,
    size: 45_741_401_702,
    infoHash: '947f8a109d73e1bfb49b9f9c7b6d916263b5773b',
    publishedAt: '2022-10-07T05:22:45.000Z',
    category: 'Anime - English-translated',
    trusted: false,
  },
  {
    id: 2029187,
    seeders: 85,
    leechers: 3,
    size: 5_905_580_032,
    infoHash: '0f78b05416391e48741bb5a16e062c9e7371032e',
    publishedAt: '2025-10-10T00:41:21.000Z',
    category: 'Anime - English-translated',
    trusted: false,
  },
] as const;

/**
 * One `<item>` in the shape the RSS endpoint answers with, for the ids given.
 *
 * Derived on purpose: the captured browse rows are older than the newest-75 window the RSS endpoint
 * returns, so no live feed carries those ids today. What the parity check needs is the *format* the
 * feed states for an id — `/view/<id>` — not a second live capture.
 */
function rssFeed(ids: readonly number[]): string {
  const items = ids
    .map(
      (id) => `<item>
      <title>browse row ${id}</title>
      <link>https://nyaa.si/download/${id}.torrent</link>
      <guid isPermaLink="true">https://nyaa.si/view/${id}</guid>
      <pubDate>Sat, 01 Nov 2025 12:00:00 -0000</pubDate>
      <nyaa:seeders>12</nyaa:seeders>
      <nyaa:leechers>1</nyaa:leechers>
      <nyaa:infoHash>${'a'.repeat(40)}</nyaa:infoHash>
      <nyaa:category>Anime - English-translated</nyaa:category>
      <nyaa:size>1.0 GiB</nyaa:size>
      <nyaa:trusted>No</nyaa:trusted>
    </item>`,
    )
    .join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:nyaa="https://nyaa.si/xmlns/nyaa"><channel><title>NANA</title>${items}</channel></rss>`;
}

describe('parseNyaaBrowsePage — field census of the capture', () => {
  const releases = parseNyaaBrowsePage(CAPTURE);

  it('pins every documented field on every captured row', () => {
    expect(releases).toHaveLength(CAPTURED_ROWS.length);

    CAPTURED_ROWS.forEach((row, index) => {
      const torrentUrl = `https://nyaa.si/download/${row.id}.torrent`;
      expect(releases[index]).toMatchObject({
        guid: `https://nyaa.si/view/${row.id}`,
        link: torrentUrl,
        torrentUrl,
        infoHash: row.infoHash,
        size: row.size,
        seeders: row.seeders,
        leechers: row.leechers,
        category: row.category,
        trusted: row.trusted,
      });
      expect(releases[index]?.publishedAt?.toISOString()).toBe(row.publishedAt);
    });
  });

  /**
   * Guid parity: the browse pass and the RSS pass must name the same release the same way, or the
   * collector's de-duplication silently keeps both copies of every row the page and the feed share.
   */
  it('synthesises the guid the RSS feed carries for the same id', async () => {
    const ids = CAPTURED_ROWS.map((row) => row.id);
    const { fetchImpl } = fakeFetch([{ match: 'page=rss', body: rssFeed(ids) }]);
    const fromRss = await new NyaaIndexer({ fetchImpl }).search({
      title: 'NANA',
      categories: ['1_2'],
    });

    expect(fromRss.map((release) => release.guid)).toEqual(releases.map((release) => release.guid));
  });
});

/**
 * Row-level tolerance on inline fragments: the captured page always carries the full row, so these
 * pin what a degenerate row degrades to instead of failing the whole page.
 */
describe('parseNyaaBrowsePage — row-level tolerance', () => {
  const TWO_STATS_ROW = `<tr class="default">
  <td><a href="/?c=1_2" title="Anime - English-translated">category</a></td>
  <td><a href="/view/11" title="Two stats">Two stats</a></td>
  <td class="text-center">2.0 GiB</td>
  <td class="text-center">7</td>
  <td class="text-center">3</td>
</tr>`;

  it('keeps the numbers of a row with only two numeric cells', () => {
    const [release] = parseNyaaBrowsePage(browsePage([TWO_STATS_ROW]));

    expect(release?.seeders).toBe(7);
    expect(release?.leechers).toBe(3);
    expect(release?.size).toBe(2_147_483_648);
  });

  it('answers null for the links and the date a degenerate row omits', () => {
    const [release] = parseNyaaBrowsePage(browsePage([TWO_STATS_ROW]));

    expect(release?.torrentUrl).toBeNull();
    expect(release?.infoHash).toBeNull();
    expect(release?.link).toBe('');
    expect(release?.publishedAt).toBeNull();
    expect(release?.raw).toEqual({ 'nyaa:download': '', 'nyaa:timestamp': '' });
    expect(release?.category).toBe('Anime - English-translated');
  });
});
