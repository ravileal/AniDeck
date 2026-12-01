import type { AnimeMetadataDTO } from '../../../api/types';

/**
 * The search's own vocabulary: how much typing is a query, and how a suggestion is scored, ranked
 * and cached (T42, T48).
 *
 * All of it is pure — no React, no fetch — because these are the rules the dropdown is *ordered* by,
 * and an ordering rule that only exists inside a component cannot be pinned by a test.
 */

export const SEARCH_DEBOUNCE_MS = 400;

/** T42: below this many characters the input is not a query and never reaches the api. */
export const SUGGESTION_MIN_CHARS = 2;

/** Shorter than the result debounce: a suggestion is a hint, not the search the user committed. */
export const SUGGESTION_DEBOUNCE_MS = 250;

// -- the suggestion cache ---------------------------------------------------------------

/** Normalised cache key: NFKC, collapsed spaces, lowercase — the api's own normalisation. */
const suggestionKey = (query: string): string =>
  query.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();

const fold = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();

/** Every query token occurs in one of the entry's title fields or synonyms. */
const namesEveryToken = (anime: AnimeMetadataDTO, tokens: readonly string[]): boolean => {
  const haystack = fold(
    [anime.titleRomaji, anime.titleEnglish ?? '', anime.titleNative ?? '', ...anime.synonyms].join(
      ' ',
    ),
  );
  return tokens.every((token) => haystack.includes(token));
};

/** The title fields a partial match may look at, folded and without empty entries (T48). */
const searchableTitles = (anime: AnimeMetadataDTO): string[] =>
  [anime.titleRomaji, anime.titleEnglish ?? '', anime.titleNative ?? '', ...anime.synonyms]
    .map((value) => fold(value).replace(/\s+/gu, ' ').trim())
    .filter((value) => value !== '');

/** The words of a folded title, so `ble` can match the start of `bleach` (T48). */
const titleWords = (value: string): string[] =>
  value.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '');

/** How well one title answers the typed tokens: the dropdown's own scale, highest first. */
const scoreTitle = (title: string, term: string, tokens: readonly string[]): number => {
  const words = titleWords(title);
  if (title === term) return 10;
  if (title.startsWith(term)) return 9;
  if (tokens.every((token) => words.some((word) => word.startsWith(token)))) return 8;
  if (tokens.every((token) => title.includes(token))) return 6;
  if (tokens.some((token) => words.some((word) => word.startsWith(token)))) return 3;
  return 0;
};

/**
 * T48 — how well one entry answers a typed prefix, with **partial matches by word**.
 *
 * The T42 combobox only surfaced what AniList answered for the whole term, so `ble` felt dead
 * until the user typed `bleach`. The score below is the ordering the dropdown needs:
 *
 * - `10` the whole title *is* the term;
 * - `9` the title starts with the term (`ble` → `Bleach`, `naru` → `Naruto`);
 * - `8` every typed token starts a word (`naru` → `Yagate Kimi ni Naru`);
 * - `6` every token occurs somewhere in a title (a word in the middle);
 * - `3` at least one token starts a word, so a multi-word query keeps the entries it half knows;
 * - `0` no token matches any title field or synonym.
 *
 * Synonyms count: a show whose English title is missing still has to answer its romaji nickname.
 */
export function partialMatchScore(anime: AnimeMetadataDTO, query: string): number {
  const term = fold(query).replace(/\s+/gu, ' ').trim();
  if (term === '') return 0;
  const tokens = term.split(' ').filter((token) => token !== '');
  if (tokens.length === 0) return 0;

  let best = 0;
  for (const title of searchableTitles(anime)) {
    const score = scoreTitle(title, term, tokens);
    if (score > best) best = score;
  }
  return best;
}

/**
 * The dropdown's order (T48): partial matches first, by the score above, then the api's own
 * `matchScore`, then the order AniList answered. Entries that match no word at all are dropped —
 * an answer for `ble` that does not contain `ble` anywhere is noise, not a suggestion — unless
 * nothing matched, in which case the api's list is kept so the dropdown is never emptier than the
 * search it mirrors.
 */
type RankedEntry = AnimeMetadataDTO & { matchScore?: number };

export function rankSuggestions(anime: readonly RankedEntry[], query: string): RankedEntry[] {
  const scored = anime.map((entry, index) => ({
    entry,
    index,
    score: partialMatchScore(entry, query),
  }));
  const matched = scored.filter((item) => item.score > 0);
  return (matched.length > 0 ? matched : scored)
    .sort(
      (left, right) =>
        right.score - left.score ||
        (right.entry.matchScore ?? 0) - (left.entry.matchScore ?? 0) ||
        left.index - right.index,
    )
    .map((item) => item.entry);
}

/**
 * A previous answer that already covers the typed prefix.
 *
 * Exact key first; then any cached longer query that starts with this one, filtered to the entries
 * whose titles still name every typed token. Typing `yagate kimi` after `yagate kimi ni naru` was
 * answered therefore paints suggestions instantly, and the cache never shows an entry that stopped
 * matching the shorter text.
 */
export function suggestionFromCache(
  cache: ReadonlyMap<string, readonly AnimeMetadataDTO[]>,
  query: string,
): AnimeMetadataDTO[] | null {
  const key = suggestionKey(query);
  if (key === '') return null;
  const exact = cache.get(key);
  if (exact !== undefined) return [...exact];

  const tokens = key.split(' ').filter((token) => token !== '');
  for (const [cachedKey, results] of cache) {
    if (!cachedKey.startsWith(key)) continue;
    const filtered = results.filter((anime) => namesEveryToken(anime, tokens));
    // T48: a shorter prefix keeps the entries that still match, re-ordered for the shorter term
    // (the cached answer was ranked for the longer one).
    if (filtered.length > 0) return rankSuggestions(filtered, query);
  }
  return null;
}

/** The key a new answer is stored under, so the next keystroke can find it again. */
export const cacheKeyOf = suggestionKey;
