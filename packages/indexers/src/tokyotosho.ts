/**
 * TokyoTosho adapter — `https://www.tokyotosho.info/rss.php?filter=1&terms=<title>`.
 *
 * Feed shape (verified against the committed capture): flat RSS 2.0, one `<item>` per torrent with
 * `<category>` (`Anime`), `<title>`, `<link>` (a download URL — on today's feed a mix of
 * `nyaa.si/download/*.torrent` and `anidex.info/dl/*`), `<guid>` (the `details.php?id=` page),
 * `<pubDate>`, and a CDATA `<description>` holding HTML links plus `Size: 553.05KB<br />`.
 *
 * Deliberate gaps, per docs/contracts.md:
 *  - `infoHash` is decoded from the description's magnet (its `btih` is base32, `6MAYDJ7WO...`) to
 *    the 40-char hex the pipeline stores, precisely so `dedupeReleases` matches the Nyaa row for the
 *    same torrent. A magnet whose `btih` does not decode leaves `null`, and the row then dedupes on
 *    `guid`, as before.
 *  - `torrentUrl` is always `null` and `link` keeps the feed's own URL: the torrent URL is resolved
 *    lazily on grab (plan §6), which keeps search cheap and avoids trusting third-party download
 *    links that the feed mixes from several hosts.
 *  - `seeders`/`leechers` are `null` (the feed has no such elements) and `size` comes from the
 *    `Size:` line of the description, so it is `0` whenever that line is missing or says `N/A`.
 *
 * A feed with zero items is a legitimate answer (`[]`, logged at debug); an unparseable feed is not
 * and raises `IndexerUnavailableError`.
 */
import { fetchText } from './http.js';
import type { IndexerAdapter, IndexerAdapterOptions, RawRelease, TitleQuery } from './port.js';
import { IndexerUnavailableError } from './port.js';
import type { Feed, FeedEntry } from './xml.js';
import {
  MalformedXmlError,
  decodeBtih,
  nonEmpty,
  parseFeed,
  parseFeedDate,
  parseHumanSize,
} from './xml.js';

export const TOKYOTOSHO_BASE_URL = 'https://www.tokyotosho.info/rss.php';

export function buildTokyoToshoSearchUrl(title: string): string {
  return `${TOKYOTOSHO_BASE_URL}?filter=1&terms=${encodeURIComponent(title)}`;
}

export class TokyoToshoIndexer implements IndexerAdapter {
  readonly id = 'tokyotosho' as const;
  readonly displayName = 'TokyoTosho';

  constructor(private readonly options: IndexerAdapterOptions = {}) {}

  async search(query: TitleQuery): Promise<RawRelease[]> {
    const title = query.title.trim();
    if (title === '') {
      this.options.logger?.debug('tokyotosho: empty title, nothing to search');
      return [];
    }

    const url = buildTokyoToshoSearchUrl(title);
    const body = await fetchText(url, this.options);
    const feed = this.readFeed(body, url);

    if (feed.entries.length === 0) {
      this.options.logger?.debug('tokyotosho: feed returned 0 items', { url });
      return [];
    }

    const releases: RawRelease[] = [];
    const seen = new Set<string>();
    for (const entry of feed.entries) {
      const release = toRawRelease(entry);
      if (release === null || seen.has(release.guid)) continue;
      seen.add(release.guid);
      releases.push(release);
    }
    return releases;
  }

  private readFeed(body: string, url: string): Feed {
    try {
      return parseFeed(body);
    } catch (error) {
      throw new IndexerUnavailableError(
        `tokyotosho: unparseable RSS from ${url}: ${error instanceof Error ? error.message : String(error)}`,
        { indexer: this.id, url, cause: error instanceof MalformedXmlError ? error : undefined },
      );
    }
  }
}

function toRawRelease(entry: FeedEntry): RawRelease | null {
  const title = entry.title.trim();
  if (title === '') return null;

  return {
    indexer: 'tokyotosho',
    title,
    guid: entry.guid,
    link: entry.link,
    torrentUrl: null,
    infoHash: extractInfoHash(entry.fields['description'] ?? ''),
    size: extractSize(entry.fields['description'] ?? ''),
    seeders: null,
    leechers: null,
    category: nonEmpty(entry.category),
    trusted: false,
    publishedAt: parseFeedDate(entry.pubDate),
    raw: entry.fields,
  };
}

/** First `urn:btih:` value in the description (32–40 alphanumerics); later ones are tracker noise. */
function extractInfoHash(description: string): string | null {
  const match = /urn:btih:([A-Za-z0-9]{32,40})/.exec(description);
  return match === null ? null : decodeBtih(match[1]);
}

/** Pull `Size: 553.05KB<br />` out of the CDATA description. */
function extractSize(description: string): number {
  const marker = description.indexOf('Size:');
  if (marker === -1) return 0;
  const rest = description.slice(marker + 'Size:'.length);
  const stop = rest.indexOf('<');
  return parseHumanSize((stop === -1 ? rest : rest.slice(0, stop)).trim());
}
