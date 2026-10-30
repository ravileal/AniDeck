/**
 * Nyaa adapter — `https://nyaa.si/?page=rss`.
 *
 * Feed shape (verified against the committed captures in `fixtures/rss/`): RSS 2.0 with the
 * `nyaa:` namespace carrying `infoHash` (40 hex), `seeders`, `leechers`, `downloads`, `categoryId`,
 * `category`, `size` (`"2.7 GiB"`), `trusted` (`Yes`/`No`) and `remake`. `<link>` is the
 * `.torrent` download URL, `<guid>` the `/view/<id>` page.
 *
 * Category handling — measured 30/10/2026, deviates from plan §6:
 *   `?c=1_2,1_3` → HTTP 400 ("The browser (or proxy) sent a request that this server could not
 *   understand"), and `?c=1_2&c=1_3` is accepted but silently ignores the second value (identical
 *   body to `c=1_2` alone, byte for byte). Nyaa's RSS endpoint therefore takes exactly one
 *   category, so `search()` issues one request per category and merges the results, de-duplicating
 *   by guid (first category wins, feed order preserved). With no categories it defaults to
 *   `1_3` then `1_2` (plan §6: PT-BR releases land in Non-English-translated, F2).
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
  normaliseInfoHash,
  nonEmpty,
  parseFeed,
  parseFeedDate,
  parseHumanSize,
  toIntOrNull,
} from './xml.js';

export const NYAA_BASE_URL = 'https://nyaa.si/';
/** Plan §6 default: Non-English-translated (PT-BR lives here) then English-translated. */
export const NYAA_DEFAULT_CATEGORIES: readonly string[] = ['1_3', '1_2'];

export function buildNyaaSearchUrl(title: string, category: string): string {
  return `${NYAA_BASE_URL}?page=rss&c=${encodeURIComponent(category)}&f=0&term=${encodeURIComponent(title)}`;
}

export class NyaaIndexer implements IndexerAdapter {
  readonly id = 'nyaa' as const;
  readonly displayName = 'Nyaa';

  constructor(private readonly options: IndexerAdapterOptions = {}) {}

  async search(query: TitleQuery): Promise<RawRelease[]> {
    const title = query.title.trim();
    if (title === '') {
      this.options.logger?.debug('nyaa: empty title, nothing to search');
      return [];
    }

    const categories = normaliseCategories(query.categories);
    const releases: RawRelease[] = [];
    const seen = new Set<string>();

    for (const category of categories) {
      const url = buildNyaaSearchUrl(title, category);
      const body = await fetchText(url, this.options);
      const feed = this.readFeed(body, url);

      if (feed.entries.length === 0) {
        this.options.logger?.debug('nyaa: feed returned 0 items', { url, category });
        continue;
      }

      for (const entry of feed.entries) {
        const release = toRawRelease(entry);
        if (release === null || seen.has(release.guid)) continue;
        seen.add(release.guid);
        releases.push(release);
      }
    }

    return releases;
  }

  private readFeed(body: string, url: string): Feed {
    try {
      return parseFeed(body);
    } catch (error) {
      throw new IndexerUnavailableError(
        `nyaa: unparseable RSS from ${url}: ${error instanceof Error ? error.message : String(error)}`,
        { indexer: this.id, url, cause: error instanceof MalformedXmlError ? error : undefined },
      );
    }
  }
}

function normaliseCategories(categories: readonly string[]): string[] {
  const unique: string[] = [];
  for (const raw of categories) {
    const category = raw.trim();
    if (category === '' || unique.includes(category)) continue;
    unique.push(category);
  }
  return unique.length === 0 ? [...NYAA_DEFAULT_CATEGORIES] : unique;
}

function toRawRelease(entry: FeedEntry): RawRelease | null {
  const title = entry.title.trim();
  if (title === '') return null;

  return {
    indexer: 'nyaa',
    title,
    guid: entry.guid,
    link: entry.link,
    torrentUrl: entry.link === '' ? null : entry.link,
    infoHash: normaliseInfoHash(entry.fields['nyaa:infoHash']),
    size: parseHumanSize(entry.fields['nyaa:size'] ?? ''),
    seeders: toIntOrNull(entry.fields['nyaa:seeders']),
    leechers: toIntOrNull(entry.fields['nyaa:leechers']),
    category: nonEmpty(entry.category),
    trusted: (entry.fields['nyaa:trusted'] ?? '').trim().toLowerCase() === 'yes',
    publishedAt: parseFeedDate(entry.pubDate),
    raw: entry.fields,
  };
}
