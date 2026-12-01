import { attributeWeightKey, seederWeightKey, valueSetsOf } from '../../api/scoring';
import type {
  AttributeRule,
  AttributeSet,
  SeederTierRule,
  ScoringProfile,
  ScoringValueSets,
} from '../../api/scoring';
import { newRuleOf, slugify, newSetOf } from './form';
import type { FormProfile, RuleSource } from './types';

/**
 * The profile as an immutable document: every edit returns a new profile and never mutates the
 * one it was given. These are the only functions that know how a criterion, a value or a band is
 * stored, so the screen's handlers are one line each and the shapes are unit-testable without a
 * render.
 */

const setsOf = (profile: FormProfile): ScoringValueSets => valueSetsOf(profile);

const setOf = (profile: FormProfile, setId: string): AttributeSet | undefined =>
  setsOf(profile).sets.find((entry) => entry.id === setId);

const withValues = (profile: FormProfile, values: ScoringValueSets): FormProfile => ({
  ...profile,
  values,
});

/** Replace one criterion (found by its stable id); `null` means "no change". */
export const withSet = (
  profile: FormProfile,
  setId: string,
  update: (set: AttributeSet) => AttributeSet | null,
): FormProfile => {
  const sets = setsOf(profile);
  const set = sets.sets.find((entry) => entry.id === setId);
  if (set === undefined) return profile;
  const next = update(set);
  if (next === null) return profile;
  return withValues(profile, {
    ...sets,
    sets: sets.sets.map((entry) => (entry.id === setId ? next : entry)),
  });
};

/** Replace one value of a criterion, leaving every other row untouched. */
export const withRule = (
  profile: FormProfile,
  setId: string,
  index: number,
  update: (rule: AttributeRule) => AttributeRule,
): FormProfile =>
  withSet(profile, setId, (set) => {
    const rule = set.values[index];
    if (rule === undefined) return null;
    return {
      ...set,
      values: set.values.map((entry, position) => (position === index ? update(rule) : entry)),
    };
  });

/** A saved value keeps its id when its label changes; a new one derives its id from the label. */
export const withRuleLabel = (
  profile: FormProfile,
  setId: string,
  index: number,
  label: string,
  savedIds: ReadonlySet<string>,
): FormProfile =>
  withRule(profile, setId, index, (rule) => {
    const next: AttributeRule = { ...rule, label };
    if (!savedIds.has(rule.id)) next.id = slugify(label);
    return next;
  });

export const withRulePatterns = (
  profile: FormProfile,
  setId: string,
  index: number,
  patterns: string[],
): FormProfile => withRule(profile, setId, index, (rule) => ({ ...rule, patterns }));

/** No mark at all is the set's fallback value, so the patterns go with the tokens. */
export const withRuleTokens = (
  profile: FormProfile,
  setId: string,
  index: number,
  tokens: string[],
): FormProfile =>
  withRule(profile, setId, index, (rule) => {
    const { tokens: _previous, ...rest } = rule;
    return tokens.length === 0 ? { ...rest, patterns: [] } : { ...rest, tokens };
  });

/**
 * A weight belongs to the weight key when the key exists (a saved value, or one the payload
 * already prices); only a keyless new value carries its weight on the rule itself.
 */
export const withRuleWeight = (
  profile: FormProfile,
  setId: string,
  index: number,
  weight: number,
  savedIds: ReadonlySet<string>,
): FormProfile => {
  const set = setOf(profile, setId);
  const rule = set?.values[index];
  if (set === undefined || rule === undefined) return profile;
  const key = attributeWeightKey(set, rule.id);
  const usesKey = key !== '' && (savedIds.has(rule.id) || profile.weights[key] !== undefined);
  if (usesKey) return { ...profile, weights: { ...profile.weights, [key]: weight } };
  return withRule(profile, setId, index, (entry) => ({ ...entry, weight }));
};

export const withoutRule = (profile: FormProfile, setId: string, index: number): FormProfile => {
  const sets = setsOf(profile);
  const set = setOf(profile, setId);
  const rule = set?.values[index];
  if (set === undefined || rule === undefined) return profile;
  const weights = { ...profile.weights };
  delete weights[attributeWeightKey(set, rule.id)];
  return {
    ...profile,
    values: {
      ...sets,
      sets: sets.sets.map((entry) =>
        entry.id === setId
          ? { ...entry, values: entry.values.filter((_, position) => position !== index) }
          : entry,
      ),
    },
    weights,
  };
};

/** A new value goes before the matcherless fallback, so the fallback stays last. */
export const withAddedRule = (profile: FormProfile, setId: string): FormProfile => {
  const set = setOf(profile, setId);
  if (set === undefined) return profile;
  const added = newRuleOf(set.source);
  const last = set.values[set.values.length - 1];
  const isFallback =
    last !== undefined && (last.tokens ?? []).length === 0 && last.patterns.length === 0;
  const values = isFallback ? [...set.values.slice(0, -1), added, last] : [...set.values, added];
  return withSet(profile, setId, (entry) => ({ ...entry, values }));
};

/** Removing a criterion drops the weight keys of every value it held. */
export const withoutSet = (profile: FormProfile, setId: string): FormProfile => {
  const set = setOf(profile, setId);
  if (set === undefined) return profile;
  const weights = { ...profile.weights };
  for (const rule of set.values) delete weights[attributeWeightKey(set, rule.id)];
  return {
    ...profile,
    values: {
      ...setsOf(profile),
      sets: setsOf(profile).sets.filter((entry) => entry.id !== setId),
    },
    weights,
  };
};

export const withAddedSet = (
  profile: FormProfile,
  id: string,
  label: string,
  source: RuleSource,
): FormProfile => {
  const sets = setsOf(profile);
  if (sets.sets.some((entry) => entry.id === id)) return profile;
  return { ...profile, values: { ...sets, sets: [...sets.sets, newSetOf(id, label, source)] } };
};

export const withProfileFields = (
  profile: FormProfile,
  patch: Partial<Omit<ScoringProfile, 'values'>>,
): FormProfile => ({ ...profile, ...patch });

/** Append a band to the same ordered list the scorer reads. */
export const withAppendedTier = (profile: FormProfile, tier: SeederTierRule): FormProfile => {
  const sets = setsOf(profile);
  return { ...profile, values: { ...sets, seederTiers: [...sets.seederTiers, tier] } };
};

export const withSeederWeight = (
  profile: FormProfile,
  index: number,
  weight: number,
  isSaved: boolean,
): FormProfile => {
  const sets = setsOf(profile);
  const tier = sets.seederTiers[index];
  if (tier === undefined) return profile;
  if (isSaved) {
    return {
      ...profile,
      weights: { ...profile.weights, [seederWeightKey(tier.minSeeders)]: weight },
    };
  }
  const tiers = sets.seederTiers.map((entry, position) =>
    position === index ? { ...tier, weight } : entry,
  );
  return { ...profile, values: { ...sets, seederTiers: tiers } };
};

/** A saved band keeps the weight its old key holds when its minimum moves. */
export const withSeederMin = (
  profile: FormProfile,
  index: number,
  minSeeders: number,
  savedTier: SeederTierRule | undefined,
): FormProfile => {
  const sets = setsOf(profile);
  const tier = sets.seederTiers[index];
  if (tier === undefined) return profile;
  const weight =
    savedTier === undefined
      ? tier.weight
      : (profile.weights[seederWeightKey(tier.minSeeders)] ?? tier.weight);
  const tiers = sets.seederTiers.map((entry, position) =>
    position === index ? { ...entry, minSeeders, weight } : entry,
  );
  return { ...profile, values: { ...sets, seederTiers: tiers } };
};

/** `0` clears the ceiling: the band becomes open-ended (`50+`), exactly like a stored row. */
export const withSeederMax = (
  profile: FormProfile,
  index: number,
  maxSeeders: number,
): FormProfile => {
  const sets = setsOf(profile);
  if (sets.seederTiers[index] === undefined) return profile;
  const tiers = sets.seederTiers.map((entry, position) => {
    if (position !== index) return entry;
    const { maxSeeders: _previous, ...rest } = entry;
    return maxSeeders > 0 ? { ...rest, maxSeeders } : rest;
  });
  return { ...profile, values: { ...sets, seederTiers: tiers } };
};

export const withoutSeederTier = (profile: FormProfile, index: number): FormProfile => {
  const sets = setsOf(profile);
  const tier = sets.seederTiers[index];
  if (tier === undefined) return profile;
  const weights = { ...profile.weights };
  delete weights[seederWeightKey(tier.minSeeders)];
  return {
    ...profile,
    values: { ...sets, seederTiers: sets.seederTiers.filter((_, position) => position !== index) },
    weights,
  };
};
