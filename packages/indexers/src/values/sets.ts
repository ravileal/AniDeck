/**
 * The {@link ScoringValueSets} container and its four legacy aliases (T12.1 bridge for `apps/api`).
 *
 * Every producer inside the package builds the sets through `createScoringValueSets`, so the
 * deprecated arrays can never drift from `sets`: they alias the same arrays, with no copies.
 */

import type { AttributeRule, AttributeSet, ScoringValueSets, SeederTierRule } from './types.js';

/** The legacy array each of the four pre-T12.1 set ids mirrors. */
export const LEGACY_VALUE_SET_IDS = {
  subtitles: 'subs',
  resolutions: 'resolution',
  codecs: 'codec',
  sources: 'source',
} as const;

export type LegacyValueSetName = keyof typeof LEGACY_VALUE_SET_IDS;

/** `true` when `name` is one of the four legacy array names. */
export function isLegacyValueSetName(name: string): name is LegacyValueSetName {
  return Object.prototype.hasOwnProperty.call(LEGACY_VALUE_SET_IDS, name);
}

/**
 * Build a complete {@link ScoringValueSets} from named sets, filling the four legacy aliases.
 *
 * Every producer inside the package goes through here, so `values.subtitles` can never drift from
 * `values.sets`. The aliases alias the **same arrays** (no copies).
 */
export function createScoringValueSets(
  sets: AttributeSet[],
  seederTiers: SeederTierRule[],
): ScoringValueSets {
  const valuesOf = (id: string): AttributeRule[] => sets.find((set) => set.id === id)?.values ?? [];
  return {
    sets,
    seederTiers,
    subtitles: valuesOf(LEGACY_VALUE_SET_IDS.subtitles),
    resolutions: valuesOf(LEGACY_VALUE_SET_IDS.resolutions),
    codecs: valuesOf(LEGACY_VALUE_SET_IDS.codecs),
    sources: valuesOf(LEGACY_VALUE_SET_IDS.sources),
  };
}
