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
 *
 * The orchestration is three named steps — one search builds a plan, one category runs that plan's
 * RSS terms and its browse pass, one term turns a feed into releases. `ReleaseCollector` owns the
 * guid de-duplication those steps share; the URLs and term arithmetic live in `nyaa-query`.
 */
import { fetchText } from './http.js';
import { NYAA_BROWSE_PAGE_SIZE, buildNyaaBrowseUrl, parseNyaaBrowsePage } from './nyaa-browse.js';
import type { SearchPlan } from './nyaa-query.js';
import {
  buildNyaaSearchUrl,
  clampBrowsePages,
  compareBySeedersDescending,
  normaliseCategories,
  searchTerms,
} from './nyaa-query.js';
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

export {
  NYAA_BASE_URL,
  NYAA_BROWSE_PAGE_LIMIT,
  NYAA_DEFAULT_CATEGORIES,
  buildNyaaMultiSubSearchTerm,
  buildNyaaSearchUrl,
  buildNyaaSeasonSearchTerm,
} from './nyaa-query.js';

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

    const plan: SearchPlan = {
      title,
      terms: searchTerms(title, query.season),
      browsePages: clampBrowsePages(query.browsePages),
    };
    const collected = new ReleaseCollector();
    for (const category of normaliseCategories(query.categories)) {
      await this.readCategory(category, plan, collected);
    }
    return collected.list().sort(compareBySeedersDescending);
  }

  /** One category: its RSS terms in order, then the seeder-ordered browse pass (T34.3). */
  private async readCategory(
    category: string,
    plan: SearchPlan,
    collected: ReleaseCollector,
  ): Promise<void> {
    for (const term of plan.terms) await this.readTerm(category, term, collected);
    // RSS copies are already collected, so the feed wins a guid both catalogs carry.
    if (plan.browsePages > 0) {
      await this.readBrowsePages(plan.title, category, plan.browsePages, collected);
    }
  }

  /** One RSS query: read the feed, then hand its releases to the collector in feed order. */
  private async readTerm(
    category: string,
    term: string,
    collected: ReleaseCollector,
  ): Promise<void> {
    const url = buildNyaaSearchUrl(term, category);
    const body = await fetchText(url, this.options);
    const feed = this.readFeed(body, url);

    if (feed.entries.length === 0) {
      this.options.logger?.debug('nyaa: feed returned 0 items', { url, category, term });
      return;
    }
    for (const entry of feed.entries) {
      const release = toRawRelease(entry);
      if (release !== null) collected.add(release);
    }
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
    collected: ReleaseCollector,
  ): Promise<void> {
    try {
      for (let page = 1; page <= pages; page += 1) {
        const url = buildNyaaBrowseUrl(title, category, page);
        const body = await fetchText(url, this.options);
        const rows = parseNyaaBrowsePage(body);

        const added = collected.addAll(rows);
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
 * Releases in first-seen order, one per guid.
 *
 * Both catalogs answer the same release under the same `/view/<id>` guid, so the collector is the
 * single place that decides a duplicate. The RSS pass runs first, which is what makes the feed win
 * a guid the browse page also carries.
 */
class ReleaseCollector {
  private readonly releases: RawRelease[] = [];
  private readonly seen = new Set<string>();

  /** Add `release` unless its guid is already present; answers whether it was new. */
  add(release: RawRelease): boolean {
    if (this.seen.has(release.guid)) return false;
    this.seen.add(release.guid);
    this.releases.push(release);
    return true;
  }

  /** Add every row, in order; answers how many were new. */
  addAll(rows: readonly RawRelease[]): number {
    let added = 0;
    for (const row of rows) {
      if (this.add(row)) added += 1;
    }
    return added;
  }

  list(): RawRelease[] {
    return [...this.releases];
  }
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
