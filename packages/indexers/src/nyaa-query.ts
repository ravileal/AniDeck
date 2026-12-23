/**
 * What one Nyaa search asks for: the search URLs, the per-category terms and their bounds.
 *
 * Kept apart from the adapter for two reasons: the URL shapes carry measurements (the RSS endpoint
 * ignores `p`/`s`/`o`, so a narrower term is the only way to reach older rows) and the arithmetic
 * around them — how many requests, how many browse pages — is testable without a fetch.
 */
export const NYAA_BASE_URL = 'https://nyaa.si/';
/** Plan §6 default: Non-English-translated (PT-BR lives here) then English-translated. */
export const NYAA_DEFAULT_CATEGORIES: readonly string[] = ['1_3', '1_2'];

/**
 * Ceiling on the browse pass: two seeder-ordered pages per category. Every row that outranks the
 * stored leader sits on page 1 (measured 31 Oct 2026); page 2 is kept only for terms whose first
 * page is all noise, and paging further buys rows below the stored leader.
 */
export const NYAA_BROWSE_PAGE_LIMIT = 2;

/** What one search asks for, resolved once and then replayed per category. */
export interface SearchPlan {
  readonly title: string;
  readonly terms: readonly string[];
  readonly browsePages: number;
}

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

import { buildFranchiseSeasonSearchTerms } from './nyaa-season-terms.js';

/**
 * The queries one search issues per category: the alias itself, then the season-qualified alias
 * when the caller knows the season, then the multi-sub term. Three requests per category at most —
 * one extra pass for the season and one for multi-sub — so a caller with four aliases still spends
 * three requests per category, not twelve (T15.1).
 *
 * Additionally, for known franchises, adds UNIQUE season subtitle terms (e.g., "Alicization" for SAO S3,
 * "1-291" for DBZ) to reach packs the standard season term misses.
 */
export function searchTerms(title: string, season: number | undefined): string[] {
  const terms = [title];
  if (season !== undefined && Number.isInteger(season) && season > 0) {
    const seasonTerm = buildNyaaSeasonSearchTerm(title, season);
    if (seasonTerm !== title) terms.push(seasonTerm);
  }
  // Add franchise-specific unique season subtitles (e.g., "Alicization", "1-291")
  if (season !== undefined && Number.isInteger(season) && season > 0) {
    const franchiseTerms = buildFranchiseSeasonSearchTerms(title, season);
    for (const term of franchiseTerms) {
      if (!terms.includes(term)) terms.push(term);
    }
  }
  terms.push(buildNyaaMultiSubSearchTerm(title));
  return terms;
}

/** `undefined`/`0`/garbage → no pass; anything larger is capped at `NYAA_BROWSE_PAGE_LIMIT`. */
export function clampBrowsePages(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return 0;
  const pages = Math.floor(requested);
  if (pages <= 0) return 0;
  return Math.min(pages, NYAA_BROWSE_PAGE_LIMIT);
}

/** Trimmed, de-duplicated categories; an empty list falls back to the plan §6 default order. */
export function normaliseCategories(categories: readonly string[]): string[] {
  const unique: string[] = [];
  for (const raw of categories) {
    const category = raw.trim();
    if (category === '' || unique.includes(category)) continue;
    unique.push(category);
  }
  return unique.length === 0 ? [...NYAA_DEFAULT_CATEGORIES] : unique;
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
export function compareBySeedersDescending(left: RawReleaseLike, right: RawReleaseLike): number {
  if (left.seeders === null && right.seeders === null) return 0;
  if (left.seeders === null) return 1;
  if (right.seeders === null) return -1;
  return right.seeders - left.seeders;
}

/** The one field the ordering reads, so this module need not import the port. */
interface RawReleaseLike {
  readonly seeders: number | null;
}
