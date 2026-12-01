/**
 * Rule matching over the **raw feed title** — never the normalised title, which drops bracketed
 * blocks: `[CR]` and `[Raw]` only exist before folding.
 *
 * A pattern term is a `/body/flags` regex, a glob containing `*`/`?`, or a case-insensitive
 * substring. First match wins in every set, so the order is behaviour. **The fallback rule, stated
 * once:** a set's fallback is its last value when that value has no patterns; a patternless value
 * that is not last is rejected by `validateScoreProfile`.
 */

import { compileRegexLiteral, globSource, splitRegexLiteral } from '../pattern-syntax.js';
import { descriptionTokenMatches } from './description-tokens.js';
import type { AttributeRule, AttributeSet } from './types.js';

/** `true` when the value is the set's fallback: no patterns and no tokens. */
export function isFallbackRule(rule: AttributeRule): boolean {
  return rule.patterns.length === 0 && (rule.tokens === undefined || rule.tokens.length === 0);
}

/** `true` when the rule (title patterns, or description tokens) matches `text`. */
export function matchesAttributeRule(rule: AttributeRule, text: string): boolean {
  if (rule.tokens !== undefined && rule.tokens.length > 0) {
    for (const token of rule.tokens) {
      if (descriptionTokenMatches(token, text)) return true;
    }
  }
  if (rule.patterns.length === 0) return rule.tokens === undefined || rule.tokens.length === 0;
  for (const pattern of rule.patterns) {
    if (compiledPattern(pattern)(text)) return true;
  }
  return false;
}

/**
 * The value a criterion carries for `text` — the title of a `title` criterion, the normalised
 * description of a `description` one. First match wins; the fallback fills the answer only when
 * nothing matched, which is what makes a description criterion say "not stated" instead of lying.
 */
export function matchAttributeSet(set: AttributeSet, text: string): AttributeRule | null {
  for (const rule of set.values) {
    if (isFallbackRule(rule)) continue;
    if (matchesAttributeRule(rule, text)) return rule;
  }
  return fallbackValue(set);
}

/**
 * Compile one pattern term into a predicate over a raw release title.
 *
 * @throws {InvalidTitlePatternError} when a `/body/flags` term is not a valid JavaScript regex.
 */
export function compileValuePattern(term: string): (title: string) => boolean {
  const trimmed = term.trim();
  if (trimmed === '') return () => false;

  const regexLiteral = splitRegexLiteral(trimmed);
  if (regexLiteral !== null) {
    const compiled = compileRegexLiteral(trimmed, regexLiteral);
    return (title) => compiled.test(title);
  }

  if (trimmed.includes('*') || trimmed.includes('?')) {
    const compiled = new RegExp(`^${globSource(trimmed)}$`, 'i');
    return (title) => compiled.test(title);
  }

  const needle = trimmed.toLowerCase();
  return (title) => title.toLowerCase().includes(needle);
}

const patternCache = new Map<string, (title: string) => boolean>();

function compiledPattern(term: string): (title: string) => boolean {
  const cached = patternCache.get(term);
  if (cached !== undefined) return cached;
  const compiled = compileValuePattern(term);
  patternCache.set(term, compiled);
  return compiled;
}

/** First rule matching the title, or `null` when nothing does. */
export function firstMatchingRule(
  rules: readonly AttributeRule[],
  title: string,
): AttributeRule | null {
  for (const rule of rules) {
    if (matchesAttributeRule(rule, title)) return rule;
  }
  return null;
}

/** The set's fallback: its last value when that value has no patterns and no tokens, else `null`. */
export function fallbackValue(set: AttributeSet): AttributeRule | null {
  const last = set.values[set.values.length - 1];
  if (last === undefined || !isFallbackRule(last)) return null;
  return last;
}
