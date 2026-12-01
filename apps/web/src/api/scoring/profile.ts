import type {
  AttributeRule,
  AttributeSet,
  ScoringProfile,
  ScoringProfilePatch,
  ScoringValueSets,
  ScoringWeights,
  SeederTierRule,
} from './types';

/**
 * The profile arithmetic the rules screens do locally: which weight key a value edits, the diff
 * that becomes the PATCH body, and the cleaning that turns the form into a payload.
 *
 * The API stays the source of truth — everything here answers "what would the api be told", never
 * "what does this release score".
 */

/**
 * Which weight key a value of a set edits. The API derives the same key with `attributeWeightKey`
 * (`subs/ptbr → subsPtbr`, `resolution/1080p → res1080p`, `source/BD → sourceBd`,
 * `audio/jpn → audioJpn`); the screen needs it locally for rows the API has not seen yet (a value
 * the user just added). `keyPrefix ?? id` names the criterion, exactly like the api.
 */
export const attributeWeightKey = (set: AttributeSet, valueId: string): string => {
  const id = valueId.trim();
  const capitalized = id === '' ? '' : id.slice(0, 1).toUpperCase() + id.slice(1).toLowerCase();
  return `${set.keyPrefix ?? set.id}${capitalized}`;
};

/** `50` → `seeders50`. */
export const seederWeightKey = (minSeeders: number): string => `seeders${minSeeders}`;

/** The band as the screen says it: `50+` when open-ended, `10–49` when closed. */
export const seederTierLabel = (tier: SeederTierRule): string =>
  tier.maxSeeders === undefined ? `${tier.minSeeders}+` : `${tier.minSeeders}–${tier.maxSeeders}`;

const LISTS = ['required', 'preferred', 'rejected', 'aliases', 'preferredGroups'] as const;

const sameList = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((entry, index) => entry === right[index]);

/** The four pre-T12.1 arrays, with the id, PT-BR label and key prefix the api gives their set. */
export const LEGACY_SETS: readonly {
  name: 'subtitles' | 'resolutions' | 'codecs' | 'sources';
  id: string;
  label: string;
  keyPrefix: string;
}[] = [
  { name: 'subtitles', id: 'subs', label: 'Legendas', keyPrefix: 'subs' },
  { name: 'resolutions', id: 'resolution', label: 'Resolução', keyPrefix: 'res' },
  { name: 'codecs', id: 'codec', label: 'Codec', keyPrefix: 'codec' },
  { name: 'sources', id: 'source', label: 'Fonte', keyPrefix: 'source' },
];

/** Deep-enough equality for the ordered value sets (plain JSON by construction). */
const sameValueSet = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * The ordered criteria, normalising the pre-T12.1 payload into the four sets with the historical
 * labels and prefixes. A payload that already carries `sets` (any api answer since T12.1) passes
 * through untouched, so a stale cached legacy answer and a fresh one render the same screen.
 */
export const valueSetsOf = (profile: ScoringProfile): ScoringValueSets => {
  const stored = profile.values;
  if (stored === undefined) return { sets: [], seederTiers: [] };
  const seederTiers = stored.seederTiers ?? [];
  if (Array.isArray(stored.sets)) return { sets: stored.sets, seederTiers };
  return {
    sets: LEGACY_SETS.map(({ name, id, label, keyPrefix }) => ({
      id,
      label,
      keyPrefix,
      values: stored[name] ?? [],
    })),
    seederTiers,
  };
};

/** The configured Nyaa categories, empty when a pre-T11.2 fixture omits them. */
export const categoriesOf = (profile: ScoringProfile): string[] => profile.categories ?? [];

/** The criteria and tiers difference, or `{}` when the sets did not change. */
const valuesPatch = (saved: ScoringProfile, current: ScoringProfile): Partial<ScoringValueSets> => {
  const savedValues = valueSetsOf(saved);
  const currentValues = valueSetsOf(current);
  const values: Partial<ScoringValueSets> = {};
  if (!sameValueSet(savedValues.sets, currentValues.sets)) values.sets = currentValues.sets;
  if (!sameValueSet(savedValues.seederTiers, currentValues.seederTiers)) {
    values.seederTiers = currentValues.seederTiers;
  }
  return values;
};

/** The changed weights only — the api merges a partial map. */
const weightsPatch = (saved: ScoringProfile, current: ScoringProfile): Partial<ScoringWeights> => {
  const weights: Partial<ScoringWeights> = {};
  for (const key of Object.keys(current.weights)) {
    if (saved.weights[key] !== current.weights[key]) weights[key] = current.weights[key];
  }
  return weights;
};

/**
 * The PATCH body for the global rules screen: only keys whose value differs from the last saved
 * profile, with `weights` carrying only the changed numbers and the criteria list sent whole when
 * it changed (the api replaces every set the body names). `{}` means "nothing to save".
 */
export const profilePatch = (
  saved: ScoringProfile,
  current: ScoringProfile,
): ScoringProfilePatch => {
  const patch: ScoringProfilePatch = {};

  for (const key of LISTS) {
    if (!sameList(saved[key], current[key])) patch[key] = [...current[key]];
  }
  if (saved.preferPtbr !== current.preferPtbr) patch.preferPtbr = current.preferPtbr;
  if (saved.maxSizeGb !== current.maxSizeGb) patch.maxSizeGb = current.maxSizeGb;

  if (!sameList(categoriesOf(saved), categoriesOf(current))) {
    patch.categories = [...categoriesOf(current)];
  }

  const values = valuesPatch(saved, current);
  if (Object.keys(values).length > 0) patch.values = values;

  const weights = weightsPatch(saved, current);
  if (Object.keys(weights).length > 0) patch.weights = weights;

  return patch;
};

/**
 * The PATCH body for the per-series screen (T11.4): the same diff as {@link profilePatch}, minus
 * `values` and `categories`. Those two belong to the global profile — the series screen shows them
 * but never edits them, so a series can never fork a value set by saving an unrelated weight.
 */
export const seriesProfilePatch = (
  saved: ScoringProfile,
  current: ScoringProfile,
): ScoringProfilePatch => {
  const patch = profilePatch(saved, current);
  delete patch.values;
  delete patch.categories;
  return patch;
};

/** Strip blank lines before sending a list to the API. */
export const cleanList = (values: readonly string[]): string[] =>
  values.map((value) => value.trim()).filter((value) => value !== '');

const cleanRules = (rules: readonly AttributeRule[]): AttributeRule[] =>
  rules.map((rule) => {
    const label = rule.label?.trim();
    const tokens = [...new Set(rule.tokens ?? [])].filter((token) => token.trim() !== '');
    return {
      id: rule.id.trim(),
      ...(label !== undefined && label !== '' ? { label } : {}),
      patterns: cleanList(rule.patterns),
      // An empty list is the fallback value, not "no tokens": sending `[]` would make the api read
      // the value as matcherless, which is exactly the fallback the last row already is.
      ...(tokens.length === 0 ? {} : { tokens }),
      weight: rule.weight,
    };
  });

const cleanValueSets = (values: ScoringValueSets): ScoringValueSets => ({
  sets: values.sets.map((set) => ({
    id: set.id.trim(),
    label: set.label.trim(),
    ...(set.keyPrefix === undefined ? {} : { keyPrefix: set.keyPrefix.trim() }),
    ...(set.source === undefined || set.source === 'title' ? {} : { source: set.source }),
    values: cleanRules(set.values),
  })),
  seederTiers: values.seederTiers.map((tier) => ({
    minSeeders: tier.minSeeders,
    ...(tier.maxSeeders === undefined ? {} : { maxSeeders: tier.maxSeeders }),
    weight: tier.weight,
  })),
});

/** A form profile with every list trimmed and de-blanked, ready for PATCH/preview. */
export const cleanProfile = (profile: ScoringProfile): ScoringProfile => {
  const cleaned: ScoringProfile = {
    ...profile,
    required: cleanList(profile.required),
    preferred: cleanList(profile.preferred),
    rejected: cleanList(profile.rejected),
    aliases: cleanList(profile.aliases),
    preferredGroups: cleanList(profile.preferredGroups),
    weights: { ...profile.weights },
  };
  if (profile.values !== undefined) cleaned.values = cleanValueSets(valueSetsOf(profile));
  if (profile.categories !== undefined) cleaned.categories = cleanList(profile.categories);
  return cleaned;
};
