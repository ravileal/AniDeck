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

/**
 * The second query of a season-aware search: the same title plus `S<season, two digits>`.
 *
 * Measured 2 Nov 2026: Nyaa's RSS answers the **newest 75** rows for a term and ignores `p`/`s`, so
 * `term=Sousou no Frieren&c=1_3` (717 results) never reaches the S01 packs published a year earlier.
 * `term=Sousou no Frieren S01&c=1_3` answers 75 items that include them — no paging, no scraping.
 * The season is zero-padded because `S1` matches 2 items while `S01` matches the packs (T15.1).
 */
export function buildNyaaSeasonSearchTerm(title: string, season: number): string {
  return `${title} S${String(season).padStart(2, '0')}`;
}

/**
 * The third query of a search: the same title plus `Multi`, the term that reaches multi-sub
 * releases the plain and season terms cannot see.
 *
 * Measured 31 Oct 2026: Nyaa's RSS answers only the newest 75 rows for a term and ignores `p`, `s`
 * and `o`, so anything published outside that window is only reachable through a narrower term.
 * Case: "[ZigZag] Monster (2004) S01E01 [1080p AO WEB-DL] [Doblaje Latino] [Multi-Sub]" (95 seeders)
 * is invisible to `term=Monster` and `term=Monster S01`, because both answer 75 Pokémon rows;
 * `term=Monster Multi` is the narrower query that finds it. Costs one more request per category.
 */
export function buildNyaaMultiSubSearchTerm(title: string): string {
  return `${title} Multi`;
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
    const terms = searchTerms(title, query.season);
    const releases: RawRelease[] = [];
    const seen = new Set<string>();

    for (const category of categories) {
      for (const term of terms) {
        const url = buildNyaaSearchUrl(term, category);
        const body = await fetchText(url, this.options);
        const feed = this.readFeed(body, url);

        if (feed.entries.length === 0) {
          this.options.logger?.debug('nyaa: feed returned 0 items', { url, category, term });
          continue;
        }

        for (const entry of feed.entries) {
          const release = toRawRelease(entry);
          if (release === null || seen.has(release.guid)) continue;
          seen.add(release.guid);
          releases.push(release);
        }
      }
    }

    return releases.sort(compareBySeedersDescending);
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

/**
 * The queries one search issues per category: the alias itself, then the season-qualified alias
 * when the caller knows the season, then the multi-sub term. Three requests per category at most —
 * one extra pass for the season and one for multi-sub — so a caller with four aliases still spends
 * three requests per category, not twelve (T15.1).
 */
function searchTerms(title: string, season: number | undefined): string[] {
  const terms = [title];
  if (season !== undefined && Number.isInteger(season) && season > 0) {
    const seasonTerm = buildNyaaSeasonSearchTerm(title, season);
    if (seasonTerm !== title) terms.push(seasonTerm);
  }
  terms.push(buildNyaaMultiSubSearchTerm(title));
  return terms;
}

/**
 * Strongest feed first: seeders descending, rows whose feed omits the count last.
 *
 * Measured 31 Oct 2026: Nyaa's RSS ignores `s` and `o` — `&s=seeders&o=desc` answers a
 * byte-identical, identically ordered body — so the feed can neither be paged nor sorted upstream
 * and the order has to be established locally. This is the order the screens use as their
 * tie-break, and the level-2 page-read walk consumes this list first: its page budget is finite, so
 * the strongest candidates must be the ones it can afford to read.
 *
 * `Array#sort` is stable, so equal seeder counts keep the collection order (feed order, then
 * category order).
 */
function compareBySeedersDescending(left: RawRelease, right: RawRelease): number {
  if (left.seeders === null && right.seeders === null) return 0;
  if (left.seeders === null) return 1;
  if (right.seeders === null) return -1;
  return right.seeders - left.seeders;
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
