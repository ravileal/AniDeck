/**
 * The seeder bands: one numeric range over the count the indexer reported, priced by the scorer.
 *
 * A band is `minSeeders … maxSeeders` (both inclusive, absent max means "and above") and the first
 * band containing the count wins, exactly like `firstMatchingRule` does for titles — so the ordered
 * list is behaviour here too.
 */

import type { SeederTierRule } from './types.js';

/** `50` → `seeders50`. */
export function seederWeightKey(minSeeders: number): string {
  return `seeders${minSeeders}`;
}

/**
 * `true` when the band contains the count. Both bounds are inclusive and an absent `maxSeeders`
 * means "and above", so a stored tier written before bands existed (`{minSeeders: 10}`) keeps
 * meaning "10 or more" and no profile needs a migration.
 */
export function seederTierMatches(tier: SeederTierRule, seeders: number): boolean {
  if (seeders < tier.minSeeders) return false;
  return tier.maxSeeders === undefined || seeders <= tier.maxSeeders;
}

/** The first band that contains the count (the list order is the rule), or `null`. */
export function firstMatchingSeederTier(
  tiers: readonly SeederTierRule[],
  seeders: number,
): SeederTierRule | null {
  for (const tier of tiers) {
    if (seederTierMatches(tier, seeders)) return tier;
  }
  return null;
}

/** The band as the screen says it: `50+` for an open band, `10–49` for a closed one. */
export function seederTierLabel(tier: SeederTierRule): string {
  return tier.maxSeeders === undefined
    ? `${tier.minSeeders}+`
    : `${tier.minSeeders}–${tier.maxSeeders}`;
}

/**
 * The shipped seeder bands, in match order: `50+`, `10–49`, `1–9`. A release with no seeder count
 * (`0`) matches nothing and earns nothing — same numbers as the pre-band `>= min` list, now stated
 * as the ranges the screen edits.
 */
export const DEFAULT_SEEDER_TIERS: SeederTierRule[] = [
  { minSeeders: 50, weight: 22 },
  { minSeeders: 10, maxSeeders: 49, weight: 12 },
  { minSeeders: 1, maxSeeders: 9, weight: 4 },
];
