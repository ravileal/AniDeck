/**
 * Validation of an untrusted profile body (API body, JSON column) and the one legacy flag it
 * retires.
 *
 * The body is read slice by slice — lists, scalars, value sets, categories, weights — and every
 * problem is collected before the first throw, so a screen shows all of them at once. Each reader
 * only *reads*; the merge over the defaults happens once, at the end, through `mergeScoreProfile`.
 */

import { InvalidTitlePatternError, compileTitlePattern } from '../../title-match.js';
import {
  LEGACY_VALUE_SET_IDS,
  attributeWeightKey,
  isLegacyValueSetName,
  scoringWeightKeys,
  type AttributeSet,
  type ScoringValueSets,
} from '../../values.js';
import { DEFAULT_VALUE_SETS } from '../../values.js';
import { DEFAULT_SCORE_PROFILE, mergeScoreProfile } from '../assembly.js';
import type { ScoringWeights } from '../rules.js';
import type { SeriesScoreProfile, SeriesScoreProfilePatch } from '../types.js';
import { ScoreProfileValidationError } from '../types.js';
import { mergeValueSets } from '../value-sets.js';
import { validateAttributeValues } from './attribute-values.js';
import {
  validateAttributeSets,
  validateCategories,
  validateSeederTiers,
} from './values-section.js';
import { MAX_WEIGHT, MIN_WEIGHT, isInteger } from './limits.js';

const LIST_KEYS = ['required', 'preferred', 'rejected', 'aliases', 'preferredGroups'] as const;

/** Read the five string lists; `aliases` patterns must compile. */
function readListKeys(
  record: Record<string, unknown>,
  patch: SeriesScoreProfilePatch,
  errors: string[],
): void {
  for (const key of LIST_KEYS) {
    const value = record[key];
    if (value === undefined) continue;
    if (!Array.isArray(value)) {
      errors.push(`${key}:expected_array`);
      continue;
    }
    const entries: string[] = [];
    for (const entry of value) {
      if (typeof entry !== 'string' || entry.trim() === '') {
        errors.push(`${key}:invalid_entry`);
        continue;
      }
      entries.push(entry.trim());
    }
    if (key === 'aliases') checkAliasPatterns(entries, errors);
    patch[key] = entries;
  }
}

function checkAliasPatterns(entries: readonly string[], errors: string[]): void {
  for (const entry of entries) {
    try {
      compileTitlePattern(entry);
    } catch (error) {
      if (!(error instanceof InvalidTitlePatternError)) throw error;
      errors.push(`aliases:invalid_pattern:${entry}`);
    }
  }
}

function readPreferPtbr(
  record: Record<string, unknown>,
  patch: SeriesScoreProfilePatch,
  errors: string[],
): void {
  if (record['preferPtbr'] === undefined) return;
  if (typeof record['preferPtbr'] !== 'boolean') {
    errors.push('preferPtbr:expected_boolean');
    return;
  }
  patch.preferPtbr = record['preferPtbr'];
}

function readMaxSizeGb(
  record: Record<string, unknown>,
  patch: SeriesScoreProfilePatch,
  errors: string[],
): void {
  if (record['maxSizeGb'] === undefined) return;
  const value = record['maxSizeGb'];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    errors.push('maxSizeGb:expected_positive_number');
    return;
  }
  patch.maxSizeGb = value;
}

/**
 * Read `values`: the new `sets` shape plus the four pre-T12.1 arrays, which are converted to their
 * sets by `mergeValueSets` with today's prefixes — so the stored global row, the stored series
 * patches and the api fixtures keep validating with **no data migration**.
 */
function readValues(
  record: Record<string, unknown>,
  patch: SeriesScoreProfilePatch,
  errors: string[],
): void {
  if (record['values'] === undefined) return;
  const rawValues = record['values'];
  if (typeof rawValues !== 'object' || rawValues === null || Array.isArray(rawValues)) {
    errors.push('values:expected_object');
    return;
  }
  const valueRecord = rawValues as Record<string, unknown>;
  const valuesPatch: Partial<ScoringValueSets> = {};
  const sets = validateAttributeSets(valueRecord['sets'], errors);
  if (sets !== undefined) valuesPatch.sets = sets;
  readLegacySets(valueRecord, valuesPatch, errors);
  const tiers = validateSeederTiers(valueRecord['seederTiers'], errors);
  if (tiers !== undefined) valuesPatch.seederTiers = tiers;
  patch.values = valuesPatch;
}

/** The four pre-T12.1 arrays, each validated as its set's value list. */
function readLegacySets(
  valueRecord: Record<string, unknown>,
  valuesPatch: Partial<ScoringValueSets>,
  errors: string[],
): void {
  for (const name of Object.keys(LEGACY_VALUE_SET_IDS)) {
    if (!isLegacyValueSetName(name) || !(name in valueRecord)) continue;
    const rules = validateAttributeValues(LEGACY_VALUE_SET_IDS[name], valueRecord[name], errors);
    if (rules !== undefined) valuesPatch[name] = rules;
  }
}

function readWeights(
  record: Record<string, unknown>,
  patch: SeriesScoreProfilePatch,
  errors: string[],
): void {
  if (record['weights'] === undefined) return;
  const value = record['weights'];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    errors.push('weights:expected_object');
    return;
  }
  const effectiveValues = mergeValueSets(DEFAULT_VALUE_SETS, patch.values ?? {});
  const knownKeys = scoringWeightKeys(effectiveValues);
  const weightsPatch: Partial<ScoringWeights> = {};
  const patchRecord = weightsPatch as Record<string, number | undefined>;
  for (const [key, rawValue] of Object.entries(value)) {
    const weight = readWeightEntry(key, rawValue, knownKeys, errors);
    if (weight !== undefined) patchRecord[key] = weight;
  }
  patch.weights = weightsPatch;
}

/** One weight patch entry: a known key carrying an integer inside the scale. */
function readWeightEntry(
  key: string,
  rawValue: unknown,
  knownKeys: readonly string[],
  errors: string[],
): number | undefined {
  if (!knownKeys.includes(key)) {
    errors.push(`weights:unknown_key:${key}`);
    return undefined;
  }
  if (typeof rawValue !== 'number' || !isInteger(rawValue)) {
    errors.push(`weights:${key}:expected_integer`);
    return undefined;
  }
  if (rawValue < MIN_WEIGHT || rawValue > MAX_WEIGHT) {
    errors.push(`weights:${key}:out_of_range`);
    return undefined;
  }
  return rawValue;
}

/** The raw `values.sets` array of a stored body, or `null` when the body is not the new shape. */
function rawValueSets(source: Record<string, unknown>): unknown[] | null {
  const rawValues = source['values'];
  if (typeof rawValues !== 'object' || rawValues === null || Array.isArray(rawValues)) return null;
  const rawSets = (rawValues as Record<string, unknown>)['sets'];
  return Array.isArray(rawSets) ? rawSets : null;
}

function matchingSet(entry: unknown, values: ScoringValueSets): AttributeSet | undefined {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined;
  const setId = (entry as Record<string, unknown>)['id'];
  if (typeof setId !== 'string') return undefined;
  return values.sets.find((candidate) => candidate.id === setId);
}

function retireSetFlags(
  entry: unknown,
  set: AttributeSet,
  weights: ScoringWeights,
): ScoringWeights {
  const rawRules = (entry as Record<string, unknown>)['values'];
  if (!Array.isArray(rawRules)) return weights;
  let next = weights;
  for (const rawRule of rawRules) {
    if (typeof rawRule !== 'object' || rawRule === null || Array.isArray(rawRule)) continue;
    const rule = rawRule as Record<string, unknown>;
    const id = rule['id'];
    if (rule['reject'] !== true || typeof id !== 'string') continue;
    next = { ...next, [attributeWeightKey(set, id)]: MIN_WEIGHT };
  }
  return next;
}

/**
 * Retire the `reject` flag a stored profile still carries (T13.8).
 *
 * The flag used to gate a release on its own; the gate is now the total above zero, and the number
 * that says "never take this" is `MIN_WEIGHT`. A profile written before the change therefore keeps
 * its behaviour: exactly the values it flagged are re-priced to -100 and the flag itself is already
 * dropped by the parser. Idempotent — a second pass finds no flag — and it reads the raw body
 * because the parsed rules no longer have the field.
 */
function retireRejectFlags(
  source: Record<string, unknown>,
  values: ScoringValueSets,
  weights: ScoringWeights,
): ScoringWeights {
  const rawSets = rawValueSets(source);
  if (rawSets === null) return weights;
  let next = weights;
  for (const entry of rawSets) {
    const set = matchingSet(entry, values);
    if (set === undefined) continue;
    next = retireSetFlags(entry, set, next);
  }
  return next;
}

/**
 * Validate an untrusted profile (API body, JSON column) and merge it over the defaults. Returns a
 * normalised profile or throws {@link ScoreProfileValidationError} listing every problem at once.
 */
export function validateScoreProfile(input: unknown): SeriesScoreProfile {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ScoreProfileValidationError(['profile:expected_object']);
  }
  const record = input as Record<string, unknown>;
  const errors: string[] = [];
  const patch: SeriesScoreProfilePatch = {};

  readListKeys(record, patch, errors);
  readPreferPtbr(record, patch, errors);
  readMaxSizeGb(record, patch, errors);
  readValues(record, patch, errors);
  const categories = validateCategories(record['categories'], errors);
  if (categories !== undefined) patch.categories = categories;
  readWeights(record, patch, errors);

  if (errors.length > 0) throw new ScoreProfileValidationError(errors);
  const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, patch);
  return { ...profile, weights: retireRejectFlags(record, profile.values, profile.weights) };
}
