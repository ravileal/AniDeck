/**
 * Point lookups of the scorer: one attribute value, one criterion, one seeder band — always read
 * from the profile, never written down twice.
 *
 * `weightFor`/`halveWeightFor` are exported because the second level prices a single criterion
 * outside the scorer: a page that proves a `multi` title has no PT-BR track halves that one value
 * for that one row (T17.2).
 */

import {
  DEFAULT_VALUE_SETS,
  attributeWeightKey,
  firstMatchingSeederTier,
  seederWeightKey,
  type AttributeSet,
  type ScoringValueSets,
} from '../values.js';
import {
  DEFAULT_SCORING_WEIGHTS,
  type ScoringWeights,
  type SeriesScoreProfile,
} from '../profile.js';

/** Read one weight by key; a missing key (legacy profile) is worth `0`, never `NaN`. */
export function weightAt(weights: ScoringWeights, key: string): number {
  return (weights as Record<string, number | undefined>)[key] ?? 0;
}

/** The points of one attribute id, or `0` when the id is no longer in the set (or the set is gone). */
export function valuePoints(
  weights: ScoringWeights,
  set: AttributeSet | undefined,
  id: string,
): number {
  if (set === undefined) return 0;
  if (!set.values.some((rule) => rule.id === id)) return 0;
  return weightAt(weights, attributeWeightKey(set, id));
}

/**
 * The points one value of one criterion is worth in this profile, `0` when the set or the value is
 * gone.
 */
export function weightFor(profile: SeriesScoreProfile, setId: string, valueId: string): number {
  const values = profile.values ?? DEFAULT_VALUE_SETS;
  const set = values.sets.find((candidate) => candidate.id === setId);
  if (set === undefined) return 0;
  return valuePoints(profile.weights ?? DEFAULT_SCORING_WEIGHTS, set, valueId);
}

/**
 * The same points, halved: the price a `multi` subtitle claim pays for one row when the release
 * page shows no PT-BR track (T17.2, 26 → 13). It is a **per-row** price, never a new value in the
 * profile; rounded toward zero, so the shipped even weights stay exact.
 */
export function halveWeightFor(
  profile: SeriesScoreProfile,
  setId: string,
  valueId: string,
): number {
  return Math.trunc(weightFor(profile, setId, valueId) / 2);
}

/** Points of the first seeder band that contains the count (bands read torrent metadata). */
export function seederWeight(
  seeders: number | null,
  values: ScoringValueSets,
  weights: ScoringWeights,
): number {
  if (seeders === null) return 0;
  const tier = firstMatchingSeederTier(values.seederTiers, seeders);
  return tier === null ? 0 : weightAt(weights, seederWeightKey(tier.minSeeders));
}
