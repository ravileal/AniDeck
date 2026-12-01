/**
 * The point table a profile carries: one key per value of the active sets plus the fixed signals,
 * and the merge that folds a one-key edit back over a base without losing any other point.
 *
 * Keys used to be a closed interface inside `score.ts`; they are data now (`scoringWeightKeys`), so
 * one series can rank releases differently from another. The literal union below is only the
 * **default** key set, kept finite for typed index access.
 */

import {
  DEFAULT_VALUE_SETS,
  FIXED_WEIGHT_KEYS,
  attributeWeightKey,
  scoringWeightKeys,
  seederWeightKey,
  type ScoringValueSets,
} from '../values.js';

type DefaultScoringWeightKey =
  | 'subsPtbr'
  | 'subsMulti'
  | 'subsRaw'
  | 'subsEng'
  | 'subsUnknown'
  | 'res2160p'
  | 'res1080p'
  | 'res720p'
  | 'res480p'
  | 'codecAv1'
  | 'codecH265'
  | 'codecH264'
  | 'sourceBd'
  | 'sourceWeb'
  | 'sourceDvd'
  | 'sourceTv'
  | 'seeders50'
  | 'seeders10'
  | 'seeders1'
  | (typeof FIXED_WEIGHT_KEYS)[number];

/**
 * Every point value the scorer can add or remove (task T9.11), keyed by `scoringWeightKeys`.
 */
export type ScoringWeights = Record<DefaultScoringWeightKey, number>;

/** Fixed-signal defaults; the value points come from the value sets. */
const DEFAULT_FIXED_WEIGHTS: Record<(typeof FIXED_WEIGHT_KEYS)[number], number> = {
  trusted: 5,
  categoryEnglish: 2,
  categoryNonEnglish: 3,
  preferredGroup: 20,
  preferredTerm: 8,
  sizeWithinLimit: 5,
  sizeOverLimit: -20,
  titleMatch: 10,
  episodeMatch: 8,
  seasonMatch: 3,
  seasonMismatch: -10,
};

/** Flatten the value sets into their weight keys (value rules first, then the fixed signals). */
function weightsFromValueSets(values: ScoringValueSets): Record<string, number> {
  const weights: Record<string, number> = {};
  for (const set of values.sets) {
    for (const rule of set.values) {
      weights[attributeWeightKey(set, rule.id)] = rule.weight;
    }
  }
  for (const tier of values.seederTiers) {
    weights[seederWeightKey(tier.minSeeders)] = tier.weight;
  }
  for (const key of FIXED_WEIGHT_KEYS) {
    weights[key] = DEFAULT_FIXED_WEIGHTS[key];
  }
  return weights;
}

/** Today's constants, derived from {@link DEFAULT_VALUE_SETS} (no score changes on upgrade). */
export const DEFAULT_SCORING_WEIGHTS: ScoringWeights = weightsFromValueSets(
  DEFAULT_VALUE_SETS,
) as ScoringWeights;

/**
 * Merge a weights patch over a base, one key at a time, for the given value sets.
 *
 * Keys are exactly `scoringWeightKeys(values)`: a value removed from the set drops its key, a new
 * value is seeded with the weight the rule carries, and a surviving key keeps the base number
 * unless the patch names it.
 */
export function mergeScoringWeights(
  base: ScoringWeights = DEFAULT_SCORING_WEIGHTS,
  patch: Partial<ScoringWeights> = {},
  values: ScoringValueSets = DEFAULT_VALUE_SETS,
): ScoringWeights {
  const canonical = weightsFromValueSets(values);
  const patched = patch as Record<string, number | undefined>;
  const current = base as Record<string, number | undefined>;
  const merged: Record<string, number> = {};
  for (const key of scoringWeightKeys(values)) {
    const fromPatch = patched[key];
    if (fromPatch !== undefined) {
      merged[key] = fromPatch;
      continue;
    }
    const fromBase = current[key];
    merged[key] = fromBase !== undefined ? fromBase : (canonical[key] ?? 0);
  }
  return merged as ScoringWeights;
}
