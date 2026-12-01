import {
  attributeWeightKey,
  cleanProfile,
  profilePatch,
  seederWeightKey,
  valueSetsOf,
} from '../../api/scoring';
import { isEpisodicFormat } from '../../api/series';
import type {
  AttributeRule,
  AttributeSet,
  AttributeSource,
  SeederTierRule,
  ScoringPreviewDTO,
  ScoringProfile,
} from '../../api/scoring';
import type { SeriesDTO } from '../../api/types';
import { DESCRIPTION_PRESET, SUBS_SET_ID } from './constants';
import type { FormProfile, RuleSource, ValueRowModel } from './types';

/** The stored profile as the form edits it: ordered sets, seeder tiers and the category list. */
export const toForm = (profile: ScoringProfile): FormProfile => ({
  ...profile,
  values: valueSetsOf(profile),
  categories: profile.categories ?? [],
});

export const isDirty = (saved: ScoringProfile, current: ScoringProfile): boolean =>
  Object.keys(profilePatch(cleanProfile(saved), cleanProfile(current))).length > 0;

/** `1440P` → `1440p`, `H.265` → `h.265`; empty input stays empty. */
export const slugify = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** First positive seeder threshold not used yet, so "Adicionar valor" never creates a duplicate. */
export const nextSeederMin = (tiers: readonly { minSeeders: number }[]): number => {
  const used = new Set(tiers.map((tier) => tier.minSeeders));
  let candidate = 1;
  while (used.has(candidate)) candidate += 1;
  return candidate;
};

/** The id a new criterion would get: taken ids are refused before the save can fail. */
export const isIdTaken = (profile: ScoringProfile, id: string): boolean => {
  const slug = slugify(id);
  return slug !== '' && valueSetsOf(profile).sets.some((set) => set.id === slug);
};

/**
 * The weight a row shows: the profile's value for the weight key when there is one, otherwise the
 * value's own weight — a saved value keeps its key even after a rename (T13.8).
 */
export const weightOfRule = (
  profile: FormProfile,
  saved: ScoringProfile | null,
  set: AttributeSet,
  rule: AttributeRule,
): number => {
  const key = attributeWeightKey(set, rule.id);
  const savedRule =
    saved === null
      ? undefined
      : valueSetsOf(saved)
          .sets.find((entry) => entry.id === set.id)
          ?.values.find((entry) => entry.id === rule.id);
  if (savedRule === undefined && profile.weights[key] === undefined) return rule.weight;
  return profile.weights[key] ?? rule.weight;
};

/** The ids the last save already knows: an existing value keeps its id when its label changes. */
export const savedIdsOf = (saved: ScoringProfile | null, setId: string): Set<string> => {
  if (saved === null) return new Set();
  const set = valueSetsOf(saved).sets.find((entry) => entry.id === setId);
  return new Set((set?.values ?? []).map((rule) => rule.id));
};

/** A seeder band's weight follows its saved key when one exists, like a value's does. */
export const seederWeightOf = (
  profile: FormProfile,
  saved: ScoringProfile | null,
  tier: SeederTierRule,
): number => {
  const savedTier =
    saved === null
      ? undefined
      : valueSetsOf(saved).seederTiers.find((entry) => entry.minSeeders === tier.minSeeders);
  if (savedTier === undefined) return tier.weight;
  return profile.weights[seederWeightKey(tier.minSeeders)] ?? tier.weight;
};

/** The reserved fallback is kept and the last row of a one-value set cannot be removed. */
export const canRemoveValue = (set: AttributeSet, rule: AttributeRule): boolean =>
  set.values.length > 1 && !(set.id === SUBS_SET_ID && rule.id === 'unknown');

/** One row per value of a criterion, with the weight and the remove permission resolved. */
export const valueRowsOf = (
  profile: FormProfile,
  saved: ScoringProfile | null,
  set: AttributeSet,
): ValueRowModel[] =>
  set.values.map((rule, index) => ({
    rule,
    index,
    weight: weightOfRule(profile, saved, set, rule),
    removable: canRemoveValue(set, rule),
  }));

/** One row per seeder band, with the weight the profile holds for its key. */
export const seederRowsOf = (
  profile: FormProfile,
  saved: ScoringProfile | null,
): { minSeeders: number; maxSeeders: number | undefined; weight: number }[] =>
  profile.values.seederTiers.map((tier) => ({
    minSeeders: tier.minSeeders,
    maxSeeders: tier.maxSeeders,
    weight: seederWeightOf(profile, saved, tier),
  }));

/** The library entries as the preview selector shows them. */
export const seriesOptionsOf = (series: readonly SeriesDTO[]): { value: number; label: string }[] =>
  series.map((row) => ({
    value: row.id,
    label: row.titleRomaji !== '' ? row.titleRomaji : (row.titleEnglish ?? `Série ${row.id}`),
  }));

/**
 * `true` when the ranking has an episode to rank: the entry is episodic (T14.2) and the payload did
 * not answer `episode: null` (a film), which is exactly when the selector is meaningless.
 */
export const showEpisodeSelectorOf = (
  series: readonly SeriesDTO[],
  selectedSeriesId: number | null,
  preview: ScoringPreviewDTO | null,
): boolean => {
  const row = series.find((entry) => entry.id === selectedSeriesId);
  if (row === undefined || !isEpisodicFormat(row.format)) return false;
  return preview === null || preview.episode !== null;
};

/** A new value keeps a set's fallback last, so validation is never hit from the screen. */
export const newRuleOf = (source: AttributeSource | undefined): AttributeRule =>
  source === 'description'
    ? { id: 'novo', patterns: [], tokens: ['ptbr'], weight: 0 }
    : { id: 'novo', patterns: [], weight: 0 };

/** A criterion the form creates, from the source the reader picked. */
export const newSetOf = (id: string, label: string, source: RuleSource): AttributeSet =>
  source === 'description'
    ? {
        id,
        label,
        source: 'description',
        values: DESCRIPTION_PRESET.map((rule) => ({ ...rule })),
      }
    : { id, label, values: [{ id: 'novo', patterns: [], weight: 0 }] };

/** A seeder band: `0` clears the ceiling so the band stays open-ended (`50+`). */
export const newTierOf = (minSeeders: number, maxSeeders: number): SeederTierRule => ({
  minSeeders,
  ...(maxSeeders >= minSeeders ? { maxSeeders } : {}),
  weight: 0,
});
