/**
 * Query tokenisation, candidate scoring and result ordering for the AniList search route (T42).
 *
 * Why this exists: AniList's `search:` argument matches one contiguous run of characters inside one
 * title field. A user who types the full name of a show in two languages — the measured
 * `yagate kimi ni naru bloom into you`, `shingeki no kyojin attack on titan` — sends a phrase that
 * exists in no single title and gets `[]` back. So the route does three things this module owns:
 *
 *   1. **tokenises** the query into its own words (`tokenizeQuery`), the same normalisation the
 *      release scorer uses, so punctuation and full-width text never split a title differently in
 *      two places;
 *   2. **derives** the phrase AniList can actually answer (`deriveAniListQuery`): the first title-like
 *      window of the query, which is what `search:` indexes;
 *   3. **scores and orders** every candidate — the AniList page plus the local fallback — against
 *      *all four* title fields plus the synonyms.
 *
 * Pure by design: no clock, no IO, no AniList knowledge beyond the field names. `client.ts` uses
 * (2) to build the request, the controller uses (1)+(3) to merge and sort, and `titleMatchScore`
 * stays the single scoring table the importer already trusts — this module only reads it, it never
 * changes a scoring rule.
 *
 * The per-candidate tier table lives in `search-rank.tiers.ts` and the stored-row mapping in
 * `search-rank.local.ts`; both are re-exported here so callers keep one import.
 */
import { normalizeTitle } from '@ravileal/anime-tracker-indexers';
import type { AnimeMetadata } from './types.js';
import { prefixCoverage, tierForProfile, titleMatch, titleProfile } from './search-rank.tiers.js';
import type { SearchMatchTier } from './search-rank.tiers.js';

export { MIN_PREFIX_LENGTH, matchTier, titleAliases } from './search-rank.tiers.js';
export type { SearchMatchTier, TitleSource } from './search-rank.tiers.js';
export { localSeriesToMetadata } from './search-rank.local.js';
export type { LocalTitleSource } from './search-rank.local.js';

/**
 * How many leading tokens become the phrase sent to AniList.
 *
 * Measured against the two failing queries of the spec: `yagate kimi ni naru bloom into you` →
 * `yagate kimi ni`, a substring of *Yagate Kimi ni Naru*; `shingeki no kyojin attack on titan` →
 * `shingeki no kyojin`, the romaji title itself. Three is the shortest window that keeps a
 * three-word show name whole, and the longest that still fits a two-name query before the second
 * name starts. One request, no speculative fan-out: the AniList queue is 700 ms per call.
 */
export const ANILIST_QUERY_TOKEN_WINDOW = 3;

const TIER_RANK: Readonly<Record<SearchMatchTier, number>> = {
  exact: 4,
  prefix: 3,
  wordPrefix: 2,
  tokens: 1,
  partial: 0,
};

/** A candidate plus the two numbers the route sorts on (never persisted). */
export interface RankedAnime {
  media: AnimeMetadata;
  /** `tierRank + titleScore`, so the range is 0.0–5.0 and the integer part is the tier. */
  matchScore: number;
  tier: SearchMatchTier;
  /**
   * How strongly the title itself matches the query (0–1): the best `titleMatchScore` of any title
   * field/synonym, or, for the prefix tiers, the share of the title the typed prefix explains.
   */
  titleScore: number;
}

/** Normalised, de-duplicated query tokens — `[]` for a blank or punctuation-only query. */
export function tokenizeQuery(query: string): string[] {
  const normalized = normalizeTitle(query);
  if (normalized === '') return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const token of normalized.split(' ')) {
    if (token === '' || seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
  }
  return tokens;
}

/**
 * The phrase AniList's `search:` can answer: the first {@link ANILIST_QUERY_TOKEN_WINDOW} tokens.
 *
 * A query that already fits the window is sent whole, so `yagate` still means `yagate`. Normalising
 * before sending is deliberate: AniList's search is case-insensitive and punctuation-insensitive,
 * and sending `Kaguya-sama` instead of `kaguya sama` would only invite a different fuzzy answer.
 */
export function deriveAniListQuery(query: string): string {
  const tokens = tokenizeQuery(query);
  return tokens.slice(0, ANILIST_QUERY_TOKEN_WINDOW).join(' ');
}

/**
 * Score one candidate. `null` when it is not a match at all.
 *
 * The integer part of `matchScore` is the tier (4 exact, 3 title prefix, 2 every typed word opens a
 * word, 1 every token a whole word, 0 some tokens) and the fraction is `titleMatchScore` on the four
 * fields + synonyms — or, for the two prefix tiers, how much of the title the typed prefix already
 * covers. So the live proof can print a single number whose order matches the documented rule:
 * exact > title prefix > word prefix > every token > some tokens.
 */
export function scoreCandidate(
  media: AnimeMetadata,
  query: string,
): { matchScore: number; tier: SearchMatchTier; titleScore: number } | null {
  const tokens = tokenizeQuery(query);
  const normalizedQuery = normalizeTitle(query);
  const profile = titleProfile(media);
  const tier = tierForProfile(profile, tokens, normalizedQuery);
  if (tier === null) return null;
  const prefixTier = tier === 'prefix' || tier === 'wordPrefix';
  const titleScore = Math.max(
    titleMatch(media, query),
    prefixTier ? prefixCoverage(profile, tokens, normalizedQuery) : 0,
  );
  // The fraction is capped below 1 so the integer part stays the tier: 4.x exact, 3.x title
  // prefix, 2.x word prefix, 1.x every token, 0.x some tokens. Two exact matches still separate on
  // their own title score.
  return { matchScore: TIER_RANK[tier] + Math.min(titleScore, 0.99), tier, titleScore };
}

/**
 * Merge the AniList page and the local fallback into one ranked list.
 *
 * The same AniList entry can arrive from both sources (a tracked series is in the database *and* in
 * AniList's answer). The first occurrence wins because AniList's page is already ordered by
 * relevance and popularity; a local duplicate only supplies synonyms the page may not have carried,
 * so it is kept when it scores higher and dropped otherwise. Candidates that match nothing are
 * dropped — the local `LIKE` already required every token, but the ranking has the last word.
 */
export function rankSearchResults(
  remote: readonly AnimeMetadata[],
  local: readonly AnimeMetadata[],
  query: string,
  limit: number,
): RankedAnime[] {
  interface Entry {
    ranked: RankedAnime;
    order: number;
  }

  const scored: Entry[] = [];
  const byAnilistId = new Map<number, number>();

  const consider = (media: AnimeMetadata, order: number): void => {
    const score = scoreCandidate(media, query);
    if (score === null) return;
    const existing = byAnilistId.get(media.anilistId);
    if (existing !== undefined) {
      if (score.matchScore > scored[existing]!.ranked.matchScore) {
        scored[existing] = { ranked: { media, ...score }, order };
      }
      return;
    }
    byAnilistId.set(media.anilistId, scored.length);
    scored.push({ ranked: { media, ...score }, order });
  };

  remote.forEach((media, index) => consider(media, index));
  local.forEach((media, index) => consider(media, remote.length + index));

  scored.sort(
    (left, right) =>
      right.ranked.matchScore - left.ranked.matchScore ||
      // AniList's own order is [SEARCH_MATCH, POPULARITY_DESC]; keeping it as the tiebreak means a
      // page that scored identically still reads the way AniList ranked it.
      left.order - right.order,
  );

  return scored.slice(0, Math.max(0, Math.trunc(limit))).map((entry) => entry.ranked);
}
