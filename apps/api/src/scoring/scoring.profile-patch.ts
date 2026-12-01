/**
 * Profile resolution and PATCH merging for both scoring routes (T11.2, T12.2).
 *
 * One resolver decides which layer wins — a series patch over the one global profile over the app
 * defaults — and the patch helpers reduce an untrusted body to the keys it actually names, so a
 * PATCH stores a patch instead of freezing the current global into the series. `SeriesScoringService`
 * and `ScoringService` both call these, so the inheritance order can never drift apart.
 */
import {
  DEFAULT_SCORE_PROFILE,
  DEFAULT_VALUE_SETS,
  ScoreProfileValidationError,
  isLegacyValueSetName,
  mergeScoreProfile,
  validateScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type {
  AttributeSet,
  LegacyValueSetName,
  ScoringValueSets,
  ScoringWeights,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import { BadRequestException } from '@nestjs/common';
import type { ScoringProfilePatch } from '../series/series.scoring.dto.js';

/** Where the effective numbers came from, for the response DTO. */
export interface ResolvedProfile {
  /** Always complete: every list, value set and weight key is present. */
  profile: SeriesScoreProfile;
  /** The last layer that contributed: a series override, the global row or the defaults. */
  source: 'series' | 'global' | 'defaults';
}

/** Deep comparison of two profiles built by `mergeScoreProfile` (stable key order by construction). */
export const profilesEqual = (left: SeriesScoreProfile, right: SeriesScoreProfile): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * Resolve the effective profile (T11.2). Order: defaults, then the global row, then the stored
 * series override. A stored series object written before T11.2 is a complete profile and therefore
 * overrides everything; a patch written by this task only overrides the keys it names.
 *
 * A series profile that deep-equals the resolved global contributes nothing and is reported as
 * `global` (or `defaults` when no global row exists), so the screen can offer "reset" honestly.
 */
export function resolveProfile(
  stored: SeriesScoreProfile | null,
  global: SeriesScoreProfile | null,
): ResolvedProfile {
  const base = mergeScoreProfile(DEFAULT_SCORE_PROFILE, global ?? {});
  const baseSource = global === null ? 'defaults' : 'global';
  if (stored === null) return { profile: base, source: baseSource };

  const merged = mergeScoreProfile(base, stored);
  return { profile: merged, source: profilesEqual(merged, base) ? baseSource : 'series' };
}

export const LIST_KEYS = [
  'required',
  'preferred',
  'rejected',
  'aliases',
  'preferredGroups',
] as const;

/** `true` for a plain object (never an array, never `null`). */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The set id each pre-T12.1 alias name mirrors, read once from the default profile: the package
 * aliases the **same array**, so the owning set is found by reference. The api therefore never
 * repeats the four names as a hand-written id map (T12.2).
 */
export const LEGACY_SET_IDS: ReadonlyMap<LegacyValueSetName, string> = (() => {
  const ids = new Map<LegacyValueSetName, string>();
  for (const name of Object.keys(DEFAULT_VALUE_SETS)) {
    if (!isLegacyValueSetName(name)) continue;
    const alias = DEFAULT_VALUE_SETS[name];
    const set = DEFAULT_VALUE_SETS.sets.find((candidate) => candidate.values === alias);
    if (set !== undefined) ids.set(name, set.id);
  }
  return ids;
})();

/** The set ids whose parsed value also has a pre-T12.1 alias field (`subs`, `resolution`, …). */
export const ALIASED_SET_IDS: ReadonlySet<string> = new Set(LEGACY_SET_IDS.values());

/** The whole sets a `values.sets` body names, copied by id (T12.2). */
const namedSets = (entries: unknown, validated: SeriesScoreProfile): AttributeSet[] => {
  if (!Array.isArray(entries)) return [];
  const named: AttributeSet[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const id = entry['id'];
    if (typeof id !== 'string') continue;
    const set = validated.values.sets.find((candidate) => candidate.id === id);
    if (set !== undefined) named.push(set);
  }
  return named;
};

/** The legacy alias arrays a body names, mapped back to their validated values. */
const legacyValuePatch = (
  rawValues: Record<string, unknown>,
  validated: SeriesScoreProfile,
): Record<string, unknown> => {
  const target: Record<string, unknown> = {};
  for (const [name, setId] of LEGACY_SET_IDS) {
    if (!(name in rawValues)) continue;
    const set = validated.values.sets.find((candidate) => candidate.id === setId);
    target[name] = set?.values ?? validated.values[name];
  }
  return target;
};

/**
 * Reduce the `values` slice of a validated body to the pieces the body actually named (T12.2).
 *
 * `values.sets` is a list of criteria: every set the body names is copied **whole**, by id, so a
 * removed set disappears and an added one is appended. A legacy body (`values.subtitles` …) keeps
 * its own keys: T12.1's validator converted it to the matching set ids, and `mergeValueSets`
 * replaces those sets by id while keeping the other criteria in place.
 */
const toValuesPatch = (
  rawValues: Record<string, unknown>,
  validated: SeriesScoreProfile,
): Partial<ScoringValueSets> => {
  const valuesPatch: Partial<ScoringValueSets> = {};
  const target = valuesPatch as Record<string, unknown>;

  const sets = namedSets(rawValues['sets'], validated);
  if (sets.length > 0) valuesPatch.sets = sets;

  Object.assign(target, legacyValuePatch(rawValues, validated));

  if ('seederTiers' in rawValues) valuesPatch.seederTiers = validated.values.seederTiers;
  return valuesPatch;
};

/** Untrusted body → validated profile, or the route's 400 with every problem listed at once. */
const validateOrThrow = (body: unknown, errorCode: string): SeriesScoreProfile => {
  try {
    return validateScoreProfile(body);
  } catch (error) {
    if (!(error instanceof ScoreProfileValidationError)) throw error;
    throw new BadRequestException({
      error: errorCode,
      message: error.errors,
      errors: error.errors,
    });
  }
};

/** The weights a body names, valued from the validated profile; `undefined` when it names none. */
const weightsPatch = (
  rawWeights: unknown,
  validated: SeriesScoreProfile,
): Partial<ScoringWeights> | undefined => {
  if (typeof rawWeights !== 'object' || rawWeights === null || Array.isArray(rawWeights)) {
    return undefined;
  }
  const weights: Partial<ScoringWeights> = {};
  const target = weights as Record<string, number>;
  for (const key of Object.keys(rawWeights)) {
    target[key] = validated.weights[key as keyof ScoringWeights];
  }
  return weights;
};

/**
 * Validate an untrusted body and reduce it to the keys it actually names, so a PATCH stores a patch
 * instead of freezing the current global into the series. Validation runs first so every problem is
 * reported at once; `errorCode` is the route's contract (`invalid_score_profile` / `invalid_profile`).
 */
export const toProfilePatch = (
  body: unknown,
  errorCode = 'invalid_score_profile',
): ScoringProfilePatch => {
  const validated = validateOrThrow(body, errorCode);

  const record = body as Record<string, unknown>;
  const patch: ScoringProfilePatch = {};
  const writable = patch as Record<string, unknown>;

  for (const key of LIST_KEYS) {
    if (key in record) writable[key] = validated[key];
  }
  if ('preferPtbr' in record) patch.preferPtbr = validated.preferPtbr;
  if ('maxSizeGb' in record) patch.maxSizeGb = validated.maxSizeGb;
  if ('categories' in record) patch.categories = validated.categories;

  const rawValues = record['values'];
  if (isRecord(rawValues)) {
    const valuesPatch = toValuesPatch(rawValues, validated);
    if (Object.keys(valuesPatch).length > 0) patch.values = valuesPatch;
  }

  const weights = weightsPatch(record['weights'], validated);
  if (weights !== undefined) patch.weights = weights;

  return patch;
};

/** Every legacy alias name either patch carries. */
const collectLegacyNames = (
  base: Partial<ScoringValueSets>,
  patch: Partial<ScoringValueSets>,
): Set<LegacyValueSetName> => {
  const legacyNames = new Set<LegacyValueSetName>();
  for (const source of [base, patch]) {
    for (const name of Object.keys(source)) {
      if (isLegacyValueSetName(name)) legacyNames.add(name);
    }
  }
  return legacyNames;
};

/** `sets` merged by id: a named set replaces the stored one in place, a new one is appended. */
const mergeSets = (
  base: readonly AttributeSet[] | undefined,
  patch: readonly AttributeSet[] | undefined,
): AttributeSet[] | undefined => {
  if (base === undefined && patch === undefined) return undefined;
  const sets = [...(base ?? [])];
  for (const set of patch ?? []) {
    const index = sets.findIndex((candidate) => candidate.id === set.id);
    if (index >= 0) sets[index] = set;
    else sets.push(set);
  }
  return sets.length > 0 ? sets : undefined;
};

/**
 * Merge the `values` slice of two patches (T12.2): `sets` merges **by id** — a set the new patch
 * names replaces the stored one in place and keeps every other set — and a set id not stored yet is
 * appended. The legacy arrays and `seederTiers` are replaced wholesale when the new patch carries
 * them, exactly like `mergeScoreProfile`.
 */
const mergeValuePatches = (
  base: Partial<ScoringValueSets> = {},
  patch: Partial<ScoringValueSets> = {},
): Partial<ScoringValueSets> => {
  const values: Partial<ScoringValueSets> = {};
  const target = values as Record<string, unknown>;

  for (const name of collectLegacyNames(base, patch)) {
    const next = patch[name] ?? base[name];
    if (next !== undefined) target[name] = next;
  }

  const sets = mergeSets(base.sets, patch.sets);
  if (sets !== undefined) values.sets = sets;

  const seederTiers = patch.seederTiers ?? base.seederTiers;
  if (seederTiers !== undefined) values.seederTiers = seederTiers;
  return values;
};

/**
 * Overlay a new patch on the patch a series already had: named keys win, `weights` merges key by
 * key and `values.sets` merges set by set. Everything absent keeps inheriting the global profile.
 */
export const mergeProfilePatches = (
  base: ScoringProfilePatch,
  patch: ScoringProfilePatch,
): ScoringProfilePatch => {
  const combined: ScoringProfilePatch = { ...base };
  const target = combined as Record<string, unknown>;
  for (const key of LIST_KEYS) {
    if (patch[key] !== undefined) target[key] = patch[key];
  }
  if (patch.preferPtbr !== undefined) combined.preferPtbr = patch.preferPtbr;
  if (patch.maxSizeGb !== undefined) combined.maxSizeGb = patch.maxSizeGb;
  if (patch.categories !== undefined) combined.categories = patch.categories;

  const weights = { ...base.weights, ...patch.weights };
  if (Object.keys(weights).length > 0) combined.weights = weights;

  const values = mergeValuePatches(base.values, patch.values);
  if (Object.keys(values).length > 0) combined.values = values;

  return combined;
};
