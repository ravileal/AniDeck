/**
 * Weight keys, the one name a value has across the scorer, the API DTO and the screen:
 * `subs/ptbr → subsPtbr`, `resolution/1080p → res1080p`, `source/BD → sourceBd`. `keyPrefix ?? id`
 * names the criterion, so a custom `audio` set derives `audioJpn`/`audioEng`.
 */

import { DEFAULT_VALUE_SETS } from './defaults.js';
import { seederWeightKey } from './seeder.js';
import { LEGACY_VALUE_SET_IDS, isLegacyValueSetName } from './sets.js';
import type { AttributeKind, AttributeSet, ScoringValueSets } from './types.js';

/**
 * The non-value signals the scorer reads (task T9.11 kept them configurable, T11.1 keeps them
 * outside the value sets because no release attribute names them).
 */
export const FIXED_WEIGHT_KEYS = [
  'trusted',
  'categoryEnglish',
  'categoryNonEnglish',
  'preferredGroup',
  'preferredTerm',
  'sizeWithinLimit',
  'sizeOverLimit',
  'titleMatch',
  'episodeMatch',
  'seasonMatch',
  'seasonMismatch',
] as const;

/** First character upper-cased, the rest lower-cased (`ptbr` → `Ptbr`, `H265` → `H265`). */
function capitalize(value: string): string {
  if (value === '') return '';
  return value.slice(0, 1).toUpperCase() + value.slice(1).toLowerCase();
}

/** The value of the set with this id, or `undefined` when the set is absent. */
export function attributeSetById(values: ScoringValueSets, id: string): AttributeSet | undefined {
  return values.sets.find((set) => set.id === id);
}

/**
 * The one weight key per value, shared by the scorer, the API DTO and the screen:
 * `subs/ptbr → subsPtbr`, `resolution/1080p → res1080p`, `codec/h265 → codecH265`,
 * `source/BD → sourceBd`, `source/WEB → sourceWeb`, `source/TV → sourceTv`, `source/DVD → sourceDvd`.
 *
 * `keyPrefix ?? id` names the criterion, so a custom `audio` set derives `audioJpn`/`audioEng`.
 */
export function attributeWeightKey(set: AttributeSet, value: string): string {
  return `${set.keyPrefix ?? set.id}${capitalize(value)}`;
}

/** @deprecated T12.1 bridge for `apps/api` (T12.2 replaces it with `values.sets`). */
export const ATTRIBUTE_KINDS = ['subs', 'resolution', 'codec', 'source'] as const;

/**
 * @deprecated T12.1 bridge for `apps/api` (T12.2 replaces it with `attributeWeightKey`).
 *
 * Derives the key through the **default** set of that kind, so it keeps today's prefixes
 * (`resolution → res`, `source → source`) for the four historical criteria only.
 */
export function signalWeightKey(kind: AttributeKind, value: string): string {
  const id = isLegacyValueSetName(kind) ? LEGACY_VALUE_SET_IDS[kind] : kind;
  const set = attributeSetById(DEFAULT_VALUE_SETS, id);
  return attributeWeightKey(set ?? { id, label: id, values: [] }, value);
}

/** Every value key in set order, followed by the seeder tiers and the fixed signals. */
export function scoringWeightKeys(values: ScoringValueSets): string[] {
  const keys: string[] = [];
  for (const set of values.sets) {
    for (const rule of set.values) keys.push(attributeWeightKey(set, rule.id));
  }
  for (const tier of values.seederTiers) keys.push(seederWeightKey(tier.minSeeders));
  keys.push(...FIXED_WEIGHT_KEYS);
  return keys;
}
