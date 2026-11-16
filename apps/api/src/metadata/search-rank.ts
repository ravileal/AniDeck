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
 */
import { normalizeTitle, titleMatchScore } from '@ravileal/anime-tracker-indexers';
import type { AnimeMetadata } from './types.js';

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

/** Where a candidate stands against the query; the integer part of `matchScore`. */
export type SearchMatchTier = 'exact' | 'prefix' | 'tokens' | 'partial';

const TIER_RANK: Readonly<Record<SearchMatchTier, number>> = {
  exact: 3,
  prefix: 2,
  tokens: 1,
  partial: 0,
};

/** A candidate plus the two numbers the route sorts on (never persisted). */
export interface RankedAnime {
  media: AnimeMetadata;
  /** `tierRank + titleScore`, so the range is 0.0–4.0 and the integer part is the tier. */
  matchScore: number;
  tier: SearchMatchTier;
  /** The best `titleMatchScore` of any title field/synonym against the query (0–1). */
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

/** The four title fields plus the synonyms, in the order the user reads them. */
export function titleAliases(media: {
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  synonyms: readonly string[];
}): string[] {
  const aliases: string[] = [];
  const seen = new Set<string>();
  const push = (value: string | null | undefined): void => {
    const trimmed = value?.trim() ?? '';
    if (trimmed === '') return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    aliases.push(trimmed);
  };
  push(media.titleRomaji);
  push(media.titleEnglish);
  push(media.titleNative);
  for (const synonym of media.synonyms) push(synonym);
  return aliases;
}

interface TitleProfile {
  /** Normalised aliases, blanks dropped. */
  normalized: string[];
  /** Every token of every alias, for the token-coverage tiers. */
  tokens: Set<string>;
}

function titleProfile(media: {
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  synonyms: readonly string[];
}): TitleProfile {
  const normalized: string[] = [];
  const tokens = new Set<string>();
  for (const alias of titleAliases(media)) {
    const value = normalizeTitle(alias);
    if (value === '') continue;
    normalized.push(value);
    for (const token of value.split(' ')) tokens.add(token);
  }
  return { normalized, tokens };
}

/**
 * The tier of one candidate, or `null` when it shares not even one query token.
 *
 * `prefix` covers both directions on purpose: the user typed the start of a title (`yagate` against
 * *Yagate Kimi ni Naru*) and typed a whole title before the second name of the same show (`yagate
 * kimi ni naru` against `… bloom into you`). Both say "this is the show", which is why both price
 * as a prefix rather than as a loose token hit.
 */
export function matchTier(
  media: {
    titleRomaji: string;
    titleEnglish: string | null;
    titleNative: string | null;
    synonyms: readonly string[];
  },
  tokens: readonly string[],
  normalizedQuery: string,
): SearchMatchTier | null {
  if (tokens.length === 0) return null;
  const profile = titleProfile(media);

  if (profile.normalized.some((alias) => alias === normalizedQuery)) return 'exact';
  if (
    profile.normalized.some(
      (alias) => alias.startsWith(`${normalizedQuery} `) || normalizedQuery.startsWith(`${alias} `),
    )
  ) {
    return 'prefix';
  }

  const hits = tokens.filter((token) => profile.tokens.has(token)).length;
  if (hits === 0) return null;
  return hits === tokens.length ? 'tokens' : 'partial';
}

/** Best `titleMatchScore` over the candidate's title fields, read in both directions. */
function titleMatch(media: AnimeMetadata, query: string): number {
  const aliases = titleAliases(media);
  if (aliases.length === 0) return 0;
  try {
    // Direction 1: the candidate title is the "release title", the query is the alias. This is what
    // prices an exact title and a query that names several titles at once (exact 1, prefix 0.9).
    const forward = titleMatchScore(media.titleRomaji, [query]).score;
    // Direction 2: the query is the "release title", the whole title an alias. This is what prices a
    // token sequence and a substring (`kimi yagate` is 0 in both, so the coverage tiers cover it).
    const reverse = titleMatchScore(query, aliases).score;
    return Math.max(forward, reverse);
  } catch {
    // A user can type something shaped like `/regex/`; the scorer's escape hatch rejects a broken
    // pattern, and a search query must never turn that into a 500.
    return 0;
  }
}

/**
 * Score one candidate. `null` when it is not a match at all.
 *
 * The integer part of `matchScore` is the tier (3 exact, 2 prefix, 1 all tokens, 0 partial) and the
 * fraction is `titleMatchScore` on the four fields + synonyms, so the live proof can print a single
 * number whose order matches the documented rule: exact > prefix > every token > some tokens.
 */
export function scoreCandidate(
  media: AnimeMetadata,
  query: string,
): { matchScore: number; tier: SearchMatchTier; titleScore: number } | null {
  const tokens = tokenizeQuery(query);
  const normalizedQuery = normalizeTitle(query);
  const tier = matchTier(media, tokens, normalizedQuery);
  if (tier === null) return null;
  const titleScore = titleMatch(media, query);
  // The fraction is capped below 1 so the integer part stays the tier: 3.x exact, 2.x prefix,
  // 1.x every token, 0.x some tokens. Two exact matches still separate on their own title score.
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

/**
 * Structural view of a stored series — the four searchable title fields plus what the metadata DTO
 * needs. Typed here instead of importing `Series` so the ranking module stays above the persistence
 * layer (and the repository spec can feed it plain objects).
 */
export interface LocalTitleSource {
  anilistId: number;
  malId?: number | null;
  titleRomaji: string;
  titleEnglish?: string | null;
  titleNative?: string | null;
  synonyms?: readonly string[];
  format?: string | null;
  year?: number | null;
  episodesTotal?: number | null;
  coverImage?: string | null;
  bannerImage?: string | null;
  airingStatus?: string | null;
  genres?: readonly string[];
  studios?: readonly string[];
  averageScore?: number | null;
  description?: string | null;
}

/**
 * A stored series in the shape the search route answers — `AnimeMetadata`.
 *
 * A tracked row is a legitimate search answer: its synonyms are exactly the terms AniList's
 * `search:` sometimes does not index, and the preview screen already knows how to open it
 * ("Abrir na biblioteca"). Fields AniList would have sent but the tracker does not search on stay
 * empty (`airDates`, `relations`) instead of being invented.
 */
export function localSeriesToMetadata(series: LocalTitleSource): AnimeMetadata {
  return {
    anilistId: series.anilistId,
    malId: series.malId ?? null,
    titleRomaji: series.titleRomaji,
    titleEnglish: series.titleEnglish ?? null,
    titleNative: series.titleNative ?? null,
    synonyms: [...(series.synonyms ?? [])],
    format: series.format ?? null,
    year: series.year ?? null,
    episodesTotal: series.episodesTotal ?? null,
    status: series.airingStatus ?? null,
    coverImage: series.coverImage ?? null,
    bannerImage: series.bannerImage ?? null,
    genres: [...(series.genres ?? [])],
    studios: [...(series.studios ?? [])],
    averageScore: series.averageScore ?? null,
    description: series.description ?? null,
    airDates: {},
    relations: [],
  };
}
