import { describe, expect, it } from 'vitest';

import { fakeFetch, fixedFetch, readFixture } from './helpers.js';

import { IndexerUnavailableError } from '../src/port.js';
import { TokyoToshoIndexer, buildTokyoToshoSearchUrl } from '../src/tokyotosho.js';
import { decodeBtih } from '../src/xml.js';

const TITLE = 'Yagate Kimi ni Naru';
const FEED = readFixture('tokyotosho-yagate-kimi-ni-naru.xml');

describe('TokyoToshoIndexer', () => {
  it('builds the documented RSS URL', () => {
    expect(buildTokyoToshoSearchUrl(TITLE)).toBe(
      'https://www.tokyotosho.info/rss.php?filter=1&terms=Yagate%20Kimi%20ni%20Naru',
    );
  });

  it('returns every real item with null hash and null torrent url', async () => {
    const { fetchImpl, calls } = fakeFetch([{ match: 'tokyotosho.info', body: FEED }]);
    const releases = await new TokyoToshoIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: [],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(buildTokyoToshoSearchUrl(TITLE));
    expect(releases).toHaveLength(12);
    expect(releases.every((release) => /^[0-9a-f]{40}$/.test(release.infoHash ?? ''))).toBe(true);
    expect(new Set(releases.map((release) => release.infoHash)).size).toBe(12);
    expect(releases.every((release) => release.torrentUrl === null)).toBe(true);
    expect(releases.every((release) => release.seeders === null)).toBe(true);
    expect(releases.every((release) => release.leechers === null)).toBe(true);

    const first = releases[0];
    expect(first).toMatchObject({
      indexer: 'tokyotosho',
      title: '[Asenshi+Honorifics] Yagate Kimi ni Naru - Volume 4 [BD 720p AAC] Patch.zip',
      guid: 'https://www.tokyotosho.info/details.php?id=1370193',
      link: 'https://nyaa.si/download/1178472.torrent',
      infoHash: 'a76e9227b424364e13c785fc8698b2fe4673edfd',
      size: 553_050,
      category: 'Anime',
      trusted: false,
    });
    expect(first?.publishedAt?.toISOString()).toBe('2019-09-22T22:26:04.000Z');
    expect(first?.raw['description']).toContain('Magnet Link');
  });

  /**
   * Field census of the capture.
   *
   * The feed states no seeders/leechers and no torrent URL (both `null` by contract), so the fields
   * that carry a decision are the guid, the decoded hash and the `Size:` line: a feed whose
   * description stops carrying them would still parse, and the row would reach the scorer with
   * `infohash=0 size=0`.
   */
  it('pins the guid, the decoded urn:btih and the Size line on every item', async () => {
    const { fetchImpl } = fixedFetch(FEED);
    const releases = await new TokyoToshoIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: [],
    });

    expect(releases).toHaveLength(12);
    for (const release of releases) {
      expect(release.guid).toMatch(/^https:\/\/www\.tokyotosho\.info\/details\.php\?id=\d+$/);
      expect(release.infoHash).toMatch(/^[0-9a-f]{40}$/);

      const description = release.raw['description'] ?? '';
      expect(description).toContain('Size:');
      // The feed's magnet carries a base32 `btih`; the hex the pipeline stores is its decode.
      const btih = /urn:btih:([A-Za-z0-9]{32,40})/.exec(description)?.[1];
      expect(btih).toHaveLength(32);
      expect(decodeBtih(btih ?? '')).toBe(release.infoHash);

      expect(release.size).toBeGreaterThan(0);
    }
  });

  it('reads every size from the description line', async () => {
    const { fetchImpl } = fixedFetch(FEED);
    const releases = await new TokyoToshoIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: [],
    });
    const sizes = releases.map((release) => release.size);
    expect(sizes.every((size) => size > 0)).toBe(true);
    expect(sizes).toContain(553_050);
  });

  it('keeps size 0 when the description has no usable Size line', async () => {
    const feed =
      '<rss version="2.0"><channel><title>t</title><item><category>Anime</category>' +
      '<title>No size here</title><link>https://example.test/x.torrent</link>' +
      '<guid>https://example.test/details.php?id=1</guid>' +
      '<pubDate>Sun, 22 Sep 2019 22:26:04 GMT</pubDate>' +
      '<description><![CDATA[<a href="x">Torrent Link</a><br />Size: N/A<br />]]></description>' +
      '</item></channel></rss>';
    const { fetchImpl } = fakeFetch([{ match: 'tokyotosho.info', body: feed }]);
    const releases = await new TokyoToshoIndexer({ fetchImpl }).search({
      title: TITLE,
      categories: [],
    });
    expect(releases).toHaveLength(1);
    expect(releases[0]?.size).toBe(0);
    expect(releases[0]?.infoHash).toBeNull();
  });

  it('accepts a real empty feed', async () => {
    const { fetchImpl } = fakeFetch([
      { match: 'tokyotosho.info', body: readFixture('nyaa-empty-search.xml') },
    ]);
    await expect(
      new TokyoToshoIndexer({ fetchImpl }).search({ title: 'zzqqxvjkw', categories: [] }),
    ).resolves.toEqual([]);
  });

  it('throws IndexerUnavailableError on malformed XML', async () => {
    const { fetchImpl } = fakeFetch([
      { match: 'tokyotosho.info', body: readFixture('nyaa-malformed-truncated.xml') },
    ]);
    await expect(
      new TokyoToshoIndexer({ fetchImpl }).search({ title: TITLE, categories: [] }),
    ).rejects.toBeInstanceOf(IndexerUnavailableError);
  });

  it('does not search for an empty title', async () => {
    const { fetchImpl, calls } = fakeFetch([]);
    await expect(
      new TokyoToshoIndexer({ fetchImpl }).search({ title: '', categories: [] }),
    ).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });
});
