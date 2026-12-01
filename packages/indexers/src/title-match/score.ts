/**
 * The comparison tiers, in the order the table documents them: exact 1.0, prefix 0.9, a one-word
 * alias only at the whole title, the head or after a native-script name, tokens-in-order 0.75,
 * pattern 0.7, substring 0.6 (multi-token literals only, T18.1). Nothing here normalises anything
 * of its own: it consumes the normalised title and the alias list.
 */

import { normalizeTitle } from './normalize.js';
import { isTitlePattern, matchesTitlePattern } from './pattern.js';
import { containsTokenSequence, remainderQualifiesAlias } from './remainder.js';
import { NON_LATIN_SCRIPT_RE } from './vocabulary.js';

/** A pattern term keeps its escape hatch: a fuzzy match was asked for, and it prices 0.7. */
function scorePatternAlias(normalizedTitle: string, trimmed: string): number {
  return matchesTitlePattern(normalizedTitle, trimmed) ? 0.7 : 0;
}

/**
 * The alias opens the title: what follows must only qualify it (T15.1). A head match that turns
 * into another show (`… - Marumaru no Mahou (Mini Anime) - 01`) is **not** this series at all, so
 * it scores 0 and never falls through to the weaker token/substring scores. `null` means the alias
 * does not open the title at all.
 */
function scoreHeadAlias(
  normalizedAlias: string,
  aliasTokens: readonly string[],
  titleTokens: readonly string[],
  aliases: readonly string[],
): number | null {
  if (titleTokens.slice(0, aliasTokens.length).join(' ') !== normalizedAlias) return null;
  const remainder = titleTokens.slice(aliasTokens.length);
  return remainderQualifiesAlias(remainder, aliases) ? 0.9 : 0;
}

/**
 * A one-word alias is an ordinary word far more often than a name (T18.1). Once it is not the
 * whole title or the head, it may still be the romaji name after the native one (`犬夜叉 Inuyasha`)
 * — and only then. A Latin word in front (`S-Rank Monster`, `Tatami … FMA`) is another show.
 */
function scoreNativePrefixAlias(titleTokens: readonly string[], aliasToken: string): number {
  const position = titleTokens.indexOf(aliasToken);
  const nativePrefix =
    position > 0 &&
    titleTokens.slice(0, position).every((token) => NON_LATIN_SCRIPT_RE.test(token));
  return nativePrefix ? 0.75 : 0;
}

/**
 * Score one alias against the already-normalised release title, using the documented table.
 *
 * A literal that normalises to **one token** is usually an ordinary word, so a partial or mid-title
 * match names another show far more often than it names this one. Measured on the sandbox database
 * (main `dad68c3`), 1407 stored rows carry `title_match:<alias>`, and 299 of them owe the match to a
 * one-token literal matched below the head; 275 of those are `accepted` today. `MONSTER` alone holds
 * 277 such rows (270 accepted) because `monster` sits inside `Monsters`, `Monster Eater` and
 * `Monogatari … & Monster Season`; the real `Monster (2004) 01 ~ 74` upload scores only 0.75 below
 * the head of a Latin word. So a one-token literal is read in exactly three positions (T18.1):
 *
 * - the whole title is that token → 1.0;
 * - the token opens the title and the T15.1 remainder qualifies → 0.9 (0 when it names another show);
 * - the token occurs later, after a native-script name of the same show (`犬夜叉 Inuyasha`) → 0.75.
 *
 * Nothing else: the 0.6 substring branch (`monster` in `monsters`, `fma` in `fmab`) and the 0.75
 * whole-token branch after a Latin word (`S-Rank Monster`, `Tatami … FMA`) are unreachable for a
 * one-token literal. A multi-token literal keeps the whole table, and a pattern keeps its escape
 * hatch: `monster*` (at the head) or `/monster/` (anywhere) says a fuzzy match is wanted and still
 * prices 0.7.
 */

function scoreAlias(
  normalizedTitle: string,
  titleTokens: readonly string[],
  alias: string,
  aliases: readonly string[],
): number {
  const trimmed = alias.trim();
  if (trimmed === '') return 0;

  if (isTitlePattern(trimmed)) return scorePatternAlias(normalizedTitle, trimmed);

  const normalizedAlias = normalizeTitle(trimmed);
  if (normalizedAlias === '') return 0;
  if (normalizedTitle === normalizedAlias) return 1;

  const aliasTokens = normalizedAlias.split(' ').filter((token) => token !== '');
  const head = scoreHeadAlias(normalizedAlias, aliasTokens, titleTokens, aliases);
  if (head !== null) return head;

  if (aliasTokens.length === 1) return scoreNativePrefixAlias(titleTokens, aliasTokens[0]!);

  if (containsTokenSequence(titleTokens, aliasTokens)) return 0.75;
  if (normalizedTitle.includes(normalizedAlias)) return 0.6;
  return 0;
}

/**
 * Best alias for a release title: exact 1.0, prefix 0.9, tokens-in-order 0.75, pattern 0.7,
 * substring 0.6 (the last only for a multi-token literal, T18.1), otherwise 0 (`matchedAlias` is then
 * `null`). Ties keep the first alias.
 *
 * A title that lists several names separated by `|` (`Frieren: Beyond Journey's End … |
 * Sousou no Frieren | Frieren at the Funeral`) is scored segment by segment, capped at the prefix
 * score: the whole title names more than the alias, so it is never an exact match (T15.1).
 *
 * @throws {InvalidTitlePatternError} when an alias is a `/body/flags` regex that does not compile.
 */
export function titleMatchScore(
  releaseTitle: string,
  aliases: readonly string[],
): { matchedAlias: string | null; score: number } {
  const normalizedTitle = normalizeTitle(releaseTitle);
  const titleTokens = normalizedTitle === '' ? [] : normalizedTitle.split(' ');

  let matchedAlias: string | null = null;
  let score = 0;
  const consider = (candidate: number, alias: string): void => {
    if (candidate > score) {
      score = candidate;
      matchedAlias = alias.trim();
    }
  };

  for (const alias of aliases) {
    consider(scoreAlias(normalizedTitle, titleTokens, alias, aliases), alias);
  }

  // `A | B | C`: every segment is a name of the same upload, so each one is scored on its own.
  const segments = releaseTitle
    .split(/\s*[|｜]\s*/)
    .map(normalizeTitle)
    .filter((segment) => segment !== '');
  if (segments.length > 1) {
    for (const segment of segments) {
      const segmentTokens = segment.split(' ');
      for (const alias of aliases) {
        consider(Math.min(scoreAlias(segment, segmentTokens, alias, aliases), 0.9), alias);
      }
    }
  }

  return { matchedAlias: score === 0 ? null : matchedAlias, score };
}

/**
 * `true` when `title` names the series at all — the identity gate the read path shares with the
 * scorer (T19.1).
 *
 * `scoreRelease` already rejects a release whose title scores zero on every alias with
 * `title_mismatch`, but only at scoring time: a row archived before that gate existed keeps the
 * verdict it earned, so the database can hold rows that name another show and still be served.
 * This predicate is that same rule, exposed so the list, the coverage summary and the scoring
 * previews can refuse those rows without re-scoring them — a re-score also drops preference
 * rejections, and a camrip or a wrong season is not an identity problem.
 *
 * No aliases is no gate, exactly like `scoreRelease`: a profile without aliases (pre-T9.2) scores
 * nothing against the title, so it cannot state that a release belongs to another series.
 */
export function namesSeries(title: string, aliases: readonly string[]): boolean {
  if (aliases.length === 0) return true;
  return titleMatchScore(title, aliases).score > 0;
}
