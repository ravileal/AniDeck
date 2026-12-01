/**
 * Validation of one ordered value list (a criterion's values).
 *
 * Bonds every error to a `values:sets:<id>:…` code and returns the normalised rules; the same
 * function judges the legacy arrays (`values.subtitles` …) so a stored pre-T12.1 body reports the
 * same codes as the new shape. The checks run in one fixed order — id, patterns, tokens, dialect,
 * fallback, weight — so a body with several problems reports them deterministically.
 */

import { InvalidTitlePatternError } from '../../title-match.js';
import {
  compileValuePattern,
  isDescriptionToken,
  type AttributeRule,
  type AttributeSource,
  type DescriptionToken,
} from '../../values.js';
import { ID_RE, MAX_WEIGHT, MIN_WEIGHT, isInteger } from './limits.js';

/** Everything one list's validation carries between iterations. */
export interface ValuesContext {
  readonly path: string;
  readonly last: number;
  readonly source: AttributeSource;
  readonly seen: Set<string>;
  readonly errors: string[];
  fallbackReported: boolean;
  /** The index of the rule being validated; only the last value may be the set's fallback. */
  position: number;
}

/**
 * Validate one ordered value list and return its normalised rules.
 *
 * `setId` names the set in every code (`values:sets:<id>:…`); the legacy arrays are validated
 * through this same function with their set id.
 */
export function validateAttributeValues(
  setId: string,
  input: unknown,
  errors: string[],
  source: AttributeSource = 'title',
): AttributeRule[] | undefined {
  if (input === undefined) return undefined;
  const path = `values:sets:${setId}`;
  if (!Array.isArray(input)) {
    errors.push(`${path}:expected_array`);
    return undefined;
  }
  if (input.length === 0) {
    errors.push(`${path}:empty`);
    return [];
  }

  const context: ValuesContext = {
    path,
    last: input.length - 1,
    source,
    seen: new Set<string>(),
    errors,
    fallbackReported: false,
    position: 0,
  };
  const rules: AttributeRule[] = [];
  for (const [position, entry] of input.entries()) {
    context.position = position;
    const rule = validateRule(entry, context);
    if (rule !== undefined) rules.push(rule);
  }

  // The subtitle criterion keeps its `unknown` fallback so `preferPtbr` always has a class.
  const last = rules[rules.length - 1];
  if (setId === 'subs' && last !== undefined && last.patterns.length > 0) {
    errors.push('values:sets:subs:missing_fallback');
  }
  return rules;
}

function validateRule(entry: unknown, context: ValuesContext): AttributeRule | undefined {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    context.errors.push(`${context.path}:invalid_value`);
    return undefined;
  }
  const record = entry as Record<string, unknown>;
  const id = readRuleId(record, context);
  if (id === undefined) return undefined;

  const patterns = readPatterns(record, id, context);
  const tokens = readTokens(record, id, context);
  applyDialectRules(id, patterns, tokens, context);
  applyFallbackRule(patterns, tokens, context);
  const weight = readWeight(record, id, context);
  const label = readLabel(record);
  return {
    id,
    ...(label === undefined ? {} : { label }),
    patterns,
    ...(tokens.length === 0 ? {} : { tokens }),
    weight,
  };
}

/** The value id, registered in `seen`; `undefined` after pushing an invalid/duplicate code. */
function readRuleId(record: Record<string, unknown>, context: ValuesContext): string | undefined {
  const rawId = record['id'];
  if (typeof rawId !== 'string' || !ID_RE.test(rawId)) {
    context.errors.push(`${context.path}:invalid_id:${String(rawId)}`);
    return undefined;
  }
  if (context.seen.has(rawId)) {
    context.errors.push(`${context.path}:duplicate_value:${rawId}`);
    return undefined;
  }
  context.seen.add(rawId);
  return rawId;
}

/** The title patterns of a value; every one must compile. */
function readPatterns(
  record: Record<string, unknown>,
  id: string,
  context: ValuesContext,
): string[] {
  const patterns: string[] = [];
  const rawPatterns = record['patterns'];
  if (rawPatterns === undefined) return patterns;
  if (!Array.isArray(rawPatterns)) {
    context.errors.push(`${context.path}:${id}:invalid_pattern:${String(rawPatterns)}`);
    return patterns;
  }
  for (const pattern of rawPatterns) {
    if (typeof pattern !== 'string') {
      context.errors.push(`${context.path}:${id}:invalid_pattern:${String(pattern)}`);
      continue;
    }
    try {
      compileValuePattern(pattern);
      patterns.push(pattern);
    } catch (error) {
      if (!(error instanceof InvalidTitlePatternError)) throw error;
      context.errors.push(`${context.path}:${id}:invalid_pattern:${pattern}`);
    }
  }
  return patterns;
}

/** The description vocabulary of a value (T14.1): closed built-in names, never a user regex. */
function readTokens(
  record: Record<string, unknown>,
  id: string,
  context: ValuesContext,
): DescriptionToken[] {
  const tokens: DescriptionToken[] = [];
  const rawTokens = record['tokens'];
  if (rawTokens === undefined) return tokens;
  if (!Array.isArray(rawTokens)) {
    context.errors.push(`${context.path}:${id}:invalid_tokens`);
    return tokens;
  }
  for (const token of rawTokens) {
    if (!isDescriptionToken(token)) {
      context.errors.push(`${context.path}:${id}:unknown_token:${String(token)}`);
      continue;
    }
    if (tokens.includes(token)) {
      context.errors.push(`${context.path}:${id}:duplicate_token:${token}`);
      continue;
    }
    tokens.push(token);
  }
  return tokens;
}

/** The screen must not mix the two dialects: a description criterion reads tokens only. */
function applyDialectRules(
  id: string,
  patterns: string[],
  tokens: DescriptionToken[],
  context: ValuesContext,
): void {
  if (context.source === 'description' && patterns.length > 0) {
    context.errors.push(`${context.path}:${id}:unexpected_patterns`);
    patterns.length = 0;
  }
  if (context.source === 'title' && tokens.length > 0) {
    context.errors.push(`${context.path}:${id}:unexpected_tokens`);
    tokens.length = 0;
  }
  if (context.source === 'description' && patterns.length === 0 && tokens.length === 0) {
    // Only the last value may state nothing: it is the "description did not say it" fallback.
    if (context.position !== context.last) {
      context.errors.push(`${context.path}:${id}:expected_tokens`);
    }
  }
}

/** At most one patternless value, and only as the last entry: it is the set's fallback. */
function applyFallbackRule(
  patterns: readonly string[],
  tokens: readonly DescriptionToken[],
  context: ValuesContext,
): void {
  if (patterns.length > 0 || tokens.length > 0) return;
  if (!(context.fallbackReported || context.position !== context.last)) return;
  if (!context.fallbackReported) {
    context.errors.push(`${context.path}:fallback_must_be_last`);
  }
  context.fallbackReported = true;
}

function readWeight(record: Record<string, unknown>, id: string, context: ValuesContext): number {
  const rawWeight = record['weight'];
  if (typeof rawWeight !== 'number' || !isInteger(rawWeight)) {
    context.errors.push(`${context.path}:${id}:expected_integer`);
    return 0;
  }
  if (rawWeight < MIN_WEIGHT || rawWeight > MAX_WEIGHT) {
    context.errors.push(`${context.path}:${id}:out_of_range`);
    return 0;
  }
  return rawWeight;
}

function readLabel(record: Record<string, unknown>): string | undefined {
  const rawLabel = record['label'];
  return typeof rawLabel === 'string' && rawLabel.trim() !== '' ? rawLabel.trim() : undefined;
}
