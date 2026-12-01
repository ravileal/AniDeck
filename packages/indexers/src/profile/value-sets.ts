/**
 * Edits to the ordered attribute rules of a profile (T12.1): replace one set's values in place, or
 * honour a pre-T12.1 legacy array (`values.subtitles`, …) by translating it to its set id.
 *
 * The conversion is what keeps a stored row written before T12.1 validating and editing with **no
 * data migration**: the old shape and the new one meet here, with today's prefixes.
 */

import {
  DEFAULT_VALUE_SETS,
  LEGACY_VALUE_SET_IDS,
  attributeSetById,
  createScoringValueSets,
  type AttributeRule,
  type AttributeSet,
  type LegacyValueSetName,
  type ScoringValueSets,
} from '../values.js';

/**
 * Replace the values of the set with this id, keeping its position; append the set (with the
 * default label and prefix of its id) when it is not in the list yet.
 */
function replaceAttributeValues(
  sets: AttributeSet[],
  id: string,
  values: AttributeRule[],
): AttributeSet[] {
  const index = sets.findIndex((set) => set.id === id);
  if (index >= 0) {
    const next = [...sets];
    next[index] = { ...next[index]!, values };
    return next;
  }
  const template = attributeSetById(DEFAULT_VALUE_SETS, id);
  return [
    ...sets,
    {
      id,
      label: template?.label ?? id,
      ...(template?.keyPrefix === undefined ? {} : { keyPrefix: template.keyPrefix }),
      values,
    },
  ];
}

/**
 * Merge the `values` slice of a patch over a base (T12.1).
 *
 * `sets` is replaced **wholesale** when the patch carries it — a list edit is a list, exactly like
 * `categories`. The four legacy arrays are honoured as well, each replacing its set by id: the
 * pre-T12.2 API stores its value patches in that shape, so a stored row written before T12.1 keeps
 * validating and editing without a migration.
 */
export function mergeValueSets(
  base: ScoringValueSets = DEFAULT_VALUE_SETS,
  patch: Partial<ScoringValueSets> = {},
): ScoringValueSets {
  let sets = patch.sets === undefined ? [...base.sets] : [...patch.sets];
  const legacy = patch as Partial<Record<LegacyValueSetName, AttributeRule[] | undefined>>;
  for (const name of Object.keys(LEGACY_VALUE_SET_IDS) as LegacyValueSetName[]) {
    const values = legacy[name];
    if (values === undefined) continue;
    sets = replaceAttributeValues(sets, LEGACY_VALUE_SET_IDS[name], values);
  }
  const seederTiers = patch.seederTiers === undefined ? base.seederTiers : patch.seederTiers;
  return createScoringValueSets(sets, seederTiers);
}
