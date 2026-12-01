/**
 * Title matching for release scoring (T9.2). Pure predicates: no clock, no randomness, no IO.
 *
 * Feeds name one show in many ways — `[Group] Shingeki no Kyojin - 01 [1080p]`,
 * `Shingeki.no.Kyojin.S01E01.1080p`, `Attack on Titan - 01` — so nothing here compares raw
 * strings. Every comparison happens on a **normalised** title: lowercase, diacritics folded,
 * bracketed group/quality tags dropped, file extension dropped, punctuation turned into spaces.
 *
 * Three kinds of term are accepted, and the shape decides the meaning:
 *
 * | Term                    | Meaning                                            |
 * |-------------------------|----------------------------------------------------|
 * | `/body/flags`           | JavaScript regex (with `i` added when absent)       |
 * | `yagate*kimi`, `a?t`    | glob, anchored, tested against the normalised title |
 * | `Attack on Titan`       | literal: whole title, head, or tokens in order      |
 *
 * A `/regex/` is tested against the normalised title too, so it is accent-, case- and
 * bracket-insensitive by default; anchors keep their meaning (`^`/`$` see the normalised text).
 *
 * A literal is scored against the stored table, but a **one-word** literal is special (T18.1): it
 * names the show only as the whole title, as the head, or after a native-script name. Partial and
 * mid-title Latin matches are not reachable — that is what the pattern escape hatch is for.
 */

// The pass itself lives in `./title-match/`: normalisation, the term dialect, the vocabulary, the
// remainder rules and the comparison tiers, one module each. `filterTitleAliases` stays here because
// it never compares a title — it turns one series into the list every tier is scored against.

import { normalizeTitle } from './title-match/normalize.js';
import {
  ABBREVIATION_MAX_LENGTH,
  NEAR_VARIANT_THRESHOLD,
  NON_LATIN_SCRIPT_RE,
} from './title-match/vocabulary.js';

export { InvalidTitlePatternError } from './pattern-syntax.js';
export { normalizeTitle } from './title-match/normalize.js';
export { compileTitlePattern, isTitlePattern, matchesTitlePattern } from './title-match/pattern.js';
export { namesSeries, titleMatchScore } from './title-match/score.js';

function isAbbreviation(synonym: string): boolean {
  return !/\s/.test(synonym) && synonym.length <= ABBREVIATION_MAX_LENGTH;
}

function isNearVariant(synonym: string, titleTokens: ReadonlySet<string>): boolean {
  const tokens = normalizeTitle(synonym)
    .split(' ')
    .filter((token) => token !== '');
  if (tokens.length === 0) return false;
  const hits = tokens.filter((token) => titleTokens.has(token)).length;
  return hits / tokens.length >= NEAR_VARIANT_THRESHOLD;
}

/**
 * The aliases worth searching with: romaji, english, the series' own native title, then the AniList
 * synonyms that are either an abbreviation (`SnK`, `AoT`) or a near-variant of a title. Translations
 * and non-Latin **synonyms** are dropped — they never match a release named in romaji/english and
 * only cost search requests — but the native column is the show's own name, so it is kept even in a
 * non-Latin script (T35.1).
 */
export function filterTitleAliases(
  titleRomaji: string,
  titleEnglish: string | null,
  synonyms: readonly string[],
  titleNative?: string | null,
): string[] {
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

  push(titleRomaji);
  push(titleEnglish);
  push(titleNative);

  const titleTokens = new Set(
    [
      ...normalizeTitle(titleRomaji).split(' '),
      ...normalizeTitle(titleEnglish ?? '').split(' '),
    ].filter((token) => token !== ''),
  );

  for (const synonym of synonyms) {
    const trimmed = synonym.trim();
    if (trimmed === '') continue;
    if (NON_LATIN_SCRIPT_RE.test(trimmed)) continue;
    if (!isAbbreviation(trimmed) && !isNearVariant(trimmed, titleTokens)) continue;
    push(trimmed);
  }

  return aliases;
}
