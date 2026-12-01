/**
 * Candidate scoring tiers for the AniList search route (T42, T48).
 *
 * Kept apart from `search-rank.ts` so the query tokenisation and the page/local merge stay a small
 * file while this module owns the one rule both of them share: how a candidate's four title fields
 * and synonyms price against the typed query. Pure by design — no clock, no IO.
 */
import { normalizeTitle, titleMatchScore } from '@ravileal/anime-tracker-indexers';
import type { AnimeMetadata } from './types.js';

/** Where a candidate stands against the query; the integer part of `matchScore`. */
export type SearchMatchTier = 'exact' | 'prefix' | 'wordPrefix' | 'tokens' | 'partial';

/** The four searchable title fields plus the synonyms. */
export interface TitleSource {
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  synonyms: readonly string[];
}

/**
 * Shortest typed prefix that counts as evidence of a title.
 *
 * One character opens most of the library (`a` → *Attack on Titan*, *Ano Hana*, …), so a
 * single-letter query keeps the pre-prefix behaviour (whole words only) and never floods the answer
 * with every title that happens to start with that letter.
 */
export const MIN_PREFIX_LENGTH = 2;

/** The four title fields plus the synonyms, in the order the user reads them. */
export function titleAliases(media: TitleSource): string[] {
  const values = [media.titleRomaji, media.titleEnglish, media.titleNative, ...media.synonyms];
  const aliases: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim() ?? '';
    const duplicate = aliases.some((alias) => alias.toLowerCase() === trimmed.toLowerCase());
    if (trimmed === '' || duplicate) continue;
    aliases.push(trimmed);
  }
  return aliases;
}

export interface TitleProfile {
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

export function titleProfile(media: TitleSource): TitleProfile {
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
export function wordOpenedBy(words: readonly string[], token: string): string | null {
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
  media: TitleSource,
  tokens: readonly string[],
  normalizedQuery: string,
): SearchMatchTier | null {
  if (tokens.length === 0) return null;
  return tierForProfile(titleProfile(media), tokens, normalizedQuery);
}

/** {@link matchTier} on an already-built profile, so `scoreCandidate` builds it once. */
export function tierForProfile(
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
export function prefixCoverage(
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
export function titleMatch(media: AnimeMetadata, query: string): number {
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
