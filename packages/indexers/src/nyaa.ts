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
 *
 * T34.3 adds an optional browse pass: after the RSS terms of a category, the adapter may read the
 * seeder-ordered browse page (same term, ordered by seeders) so packs outside the newest-75 RSS
 * window reach the scorer. The pass is bounded and its failure never costs the RSS answer.
 */
import { fetchText } from './http.js';
import { NYAA_BROWSE_PAGE_SIZE, buildNyaaBrowseUrl, parseNyaaBrowsePage } from './nyaa-browse.js';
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

/**
 * Ceiling on the browse pass: two seeder-ordered pages per category. Every row that outranks the
 * stored leader sits on page 1 (measured 31 Oct 2026); page 2 is kept only for terms whose first
 * page is all noise, and paging further buys rows below the stored leader.
 */
export const NYAA_BROWSE_PAGE_LIMIT = 2;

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
    const browsePages = clampBrowsePages(query.browsePages);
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

      // The seeder-ordered browse page runs after this category's RSS terms (T34.3). RSS copies
      // are already in `seen`, so the feed wins a guid both catalogs carry.
      if (browsePages > 0) {
        await this.readBrowsePages(title, category, browsePages, releases, seen);
      }
    }

    return releases.sort(compareBySeedersDescending);
  }

  /**
   * Read pages `1..pages` of the seeder-ordered catalog for one category.
   *
   * A browse failure never costs the RSS answer: only `IndexerUnavailableError` is swallowed (at
   * debug) and the rows already collected survive. The pass stops early on a short page or a page
   * that adds no new guid, so a caller cannot spend more than the clamp.
   */
  private async readBrowsePages(
    title: string,
    category: string,
    pages: number,
    releases: RawRelease[],
    seen: Set<string>,
  ): Promise<void> {
    try {
      for (let page = 1; page <= pages; page += 1) {
        const url = buildNyaaBrowseUrl(title, category, page);
        const body = await fetchText(url, this.options);
        const rows = parseNyaaBrowsePage(body);

        let added = 0;
        for (const row of rows) {
          if (seen.has(row.guid)) continue;
          seen.add(row.guid);
          releases.push(row);
          added += 1;
        }

        if (rows.length < NYAA_BROWSE_PAGE_SIZE || added === 0) break;
      }
    } catch (error) {
      if (!(error instanceof IndexerUnavailableError)) throw error;
      this.options.logger?.debug('nyaa: browse page failed, keeping the RSS answer', {
        title,
        category,
        error: error.message,
      });
    }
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

/** `undefined`/`0`/garbage → no pass; anything larger is capped at `NYAA_BROWSE_PAGE_LIMIT`. */
function clampBrowsePages(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return 0;
  const pages = Math.floor(requested);
  if (pages <= 0) return 0;
  return Math.min(pages, NYAA_BROWSE_PAGE_LIMIT);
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
