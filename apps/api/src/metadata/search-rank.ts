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
export type SearchMatchTier = 'exact' | 'prefix' | 'wordPrefix' | 'tokens' | 'partial';

const TIER_RANK: Readonly<Record<SearchMatchTier, number>> = {
  exact: 4,
  prefix: 3,
  wordPrefix: 2,
  tokens: 1,
  partial: 0,
};

/**
 * Shortest typed prefix that counts as evidence of a title.
 *
 * One character opens most of the library (`a` → *Attack on Titan*, *Ano Hana*, …), so a
 * single-letter query keeps the pre-prefix behaviour (whole words only) and never floods the answer
 * with every title that happens to start with that letter.
 */
export const MIN_PREFIX_LENGTH = 2;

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
  /**
   * The words of every alias, one list per normalised alias and in the same order, so a typed
   * prefix can be measured against the word it opens (`ble` → `bleach`).
   */
  words: string[][];
}

function titleProfile(media: {
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  synonyms: readonly string[];
}): TitleProfile {
  const normalized: string[] = [];
  const tokens = new Set<string>();
  const words: string[][] = [];
  for (const alias of titleAliases(media)) {
    const value = normalizeTitle(alias);
    if (value === '') continue;
    normalized.push(value);
    const aliasWords = value.split(' ');
    words.push(aliasWords);
    for (const token of aliasWords) tokens.add(token);
  }
  return { normalized, tokens, words };
}

/**
 * The word of one alias a query token opens, or `null`.
 *
 * A prefix shorter than {@link MIN_PREFIX_LENGTH} is not evidence, and a token that *is* the word
 * belongs to the whole-word tiers instead — this predicate is only about typing the start of a word.
 */
function wordOpenedBy(words: readonly string[], token: string): string | null {
  if (token.length < MIN_PREFIX_LENGTH) return null;
  return words.find((word) => word.startsWith(token)) ?? null;
}

/**
 * The tier of one candidate, or `null` when it shares not even one query token.
 *
 * `prefix` covers both directions on purpose: the user typed the start of a title (`yagate`,
 * `ble` → *Bleach*) and typed a whole title before the second name of the same show (`yagate
 * kimi ni naru` against `… bloom into you`). Both say "this is the show", which is why both price
 * above a word hit.
 *
 * `wordPrefix` is the tier T48 added to the dropdown on the web and this is the same rule on the
 * server: every typed word opens a word of a title field, but not all of them are whole words
 * (`naru` → *Naruto* is `prefix`; `one pie` → *One Piece* is `wordPrefix`). It is a tier **below**
 * `prefix` and `exact` — a typed fragment is weaker evidence than the whole word or a whole title —
 * and above `tokens`, a whole word the user did not type at the front (`naru` also matches
 * *Ane Naru Mono*, which is why `naru` must put *Naruto* first).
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
  return tierForProfile(titleProfile(media), tokens, normalizedQuery);
}

/** {@link matchTier} on an already-built profile, so `scoreCandidate` builds it once. */
function tierForProfile(
  profile: TitleProfile,
  tokens: readonly string[],
  normalizedQuery: string,
): SearchMatchTier | null {
  if (tokens.length === 0) return null;

  if (profile.normalized.some((alias) => alias === normalizedQuery)) return 'exact';
  if (
    normalizedQuery.length >= MIN_PREFIX_LENGTH &&
    profile.normalized.some(
      (alias) => alias.startsWith(normalizedQuery) || normalizedQuery.startsWith(`${alias} `),
    )
  ) {
    return 'prefix';
  }

  const hits = tokens.filter((token) => profile.tokens.has(token)).length;
  if (hits === tokens.length) return 'tokens';
  if (tokens.every((token) => profile.words.some((words) => wordOpenedBy(words, token) !== null))) {
    return 'wordPrefix';
  }
  return hits > 0 ? 'partial' : null;
}

/**
 * How much of the title the typed text already explains (0–1), the fraction the prefix tiers sort on.
 *
 * The tier alone cannot separate *Bleach* from *Bleach: Thousand-Year Blood War* for `ble`, and
 * `titleMatchScore` cannot price them either: a one-word literal below the head scores 0 by design
 * (T18.1). So the prefix tiers are separated by coverage instead — the share of that title the query
 * already spells, counting the words it opens when it does not open the title itself. `0` when
 * nothing prefix-like was typed, so a whole-word tier keeps whatever `titleMatchScore` gave it.
 */
function prefixCoverage(
  profile: TitleProfile,
  tokens: readonly string[],
  normalizedQuery: string,
): number {
  let best = 0;
  profile.normalized.forEach((alias, index) => {
    if (alias === normalizedQuery) return;
    const words = profile.words[index]!;
    let explained = alias.startsWith(normalizedQuery) ? normalizedQuery.length : 0;
    if (tokens.length > 0) {
      let opened = 0;
      let allOpened = true;
      for (const token of tokens) {
        if (wordOpenedBy(words, token) === null) {
          allOpened = false;
          break;
        }
        opened += token.length;
      }
      if (allOpened) explained = Math.max(explained, opened);
    }
    best = Math.max(best, explained / alias.length);
  });
  return best;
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
