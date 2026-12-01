/**
 * The three term shapes of the dialect, compiled to the predicate the matcher runs: a
 * `/body/flags` literal, a glob, or a plain literal. Every one of them is tested against the
 * **normalised** title, so they are accent-, case- and bracket-insensitive by default and the
 * anchors of a regex see the normalised text.
 */

import {
  compileRegexLiteral,
  escapeRegExp,
  globSource,
  splitRegexLiteral,
} from '../pattern-syntax.js';
import { normalizeGlob, normalizeTitle } from './normalize.js';

function hasGlob(term: string): boolean {
  return term.includes('*') || term.includes('?');
}

/** `true` for a `/regex/` or a glob term; literal terms get the graduated scoring table. */
export function isTitlePattern(term: string): boolean {
  const trimmed = term.trim();
  return splitRegexLiteral(trimmed) !== null || hasGlob(trimmed);
}

/**
 * Compile one term to the predicate the matcher runs.
 *
 * - `/body/flags` → `new RegExp(body, flags)`, with `i` added when the flags omit it;
 * - a glob → anchored regex over the normalised title, `*` → `.*`, `?` → `.`;
 * - a literal → escaped, unanchored, accent- and case-insensitive.
 *
 * @throws {InvalidTitlePatternError} when a `/body/flags` term does not compile.
 */
export function compileTitlePattern(term: string): RegExp {
  const trimmed = term.trim();
  const regexLiteral = splitRegexLiteral(trimmed);
  if (regexLiteral !== null) return compileRegexLiteral(trimmed, regexLiteral);

  if (hasGlob(trimmed)) return new RegExp(`^${globSource(normalizeGlob(trimmed))}$`, 'i');

  return new RegExp(escapeRegExp(normalizeTitle(trimmed)), 'i');
}

/**
 * Normalised literal/glob/regex test against one release title.
 *
 * @throws {InvalidTitlePatternError} when `term` is a `/body/flags` regex that does not compile.
 */
export function matchesTitlePattern(text: string, term: string): boolean {
  const trimmed = term.trim();
  if (trimmed === '') return false;
  // A literal that normalises to nothing would compile to the empty regex and match everything.
  if (!isTitlePattern(trimmed) && normalizeTitle(trimmed) === '') return false;
  return compileTitlePattern(trimmed).test(normalizeTitle(text));
}
