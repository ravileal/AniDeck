import { BadRequestException } from '@nestjs/common';
import {
  DEFAULT_SCORE_PROFILE,
  ScoreProfileValidationError,
  mergeScoreProfile,
  seederWeightKey,
  signalWeightKey,
  validateScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type {
  AttributeKind,
  AttributeRule,
  ScoringValueSets,
  ScoringWeights,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type { Release } from '../db/types.js';
import type {
  ScoringAttributeGroup,
  ScoringAttributeValue,
  ScoringProfilePatch,
} from '../series/series.scoring.dto.js';

/**
 * Shared scoring plumbing for both rules routes (task T11.2).
 *
 * One resolver decides which layer wins — a series patch over the one global profile over the
 * app defaults — and one builder turns a profile plus stored releases into the attribute table the
 * screen renders. `SeriesScoringService` (per series) and `ScoringService` (global) both call these,
 * so the inheritance order and the attribute counts can never drift apart.
 */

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

const LIST_KEYS = ['required', 'preferred', 'rejected', 'aliases', 'preferredGroups'] as const;
const VALUE_SET_KEYS = ['subtitles', 'resolutions', 'codecs', 'sources', 'seederTiers'] as const;

/**
 * Validate an untrusted body and reduce it to the keys it actually names, so a PATCH stores a patch
 * instead of freezing the current global into the series. Validation runs first so every problem is
 * reported at once; `errorCode` is the route's contract (`invalid_score_profile` / `invalid_profile`).
 */
export const toProfilePatch = (
  body: unknown,
  errorCode = 'invalid_score_profile',
): ScoringProfilePatch => {
  let validated: SeriesScoreProfile;
  try {
    validated = validateScoreProfile(body);
  } catch (error) {
    if (!(error instanceof ScoreProfileValidationError)) throw error;
    throw new BadRequestException({
      error: errorCode,
      message: error.errors,
      errors: error.errors,
    });
  }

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
  if (typeof rawValues === 'object' && rawValues !== null && !Array.isArray(rawValues)) {
    const valuesPatch: Partial<ScoringValueSets> = {};
    for (const setName of VALUE_SET_KEYS) {
      if (setName in rawValues) {
        (valuesPatch as Record<string, unknown>)[setName] = validated.values[setName];
      }
    }
    if (Object.keys(valuesPatch).length > 0) patch.values = valuesPatch;
  }

  const rawWeights = record['weights'];
  if (typeof rawWeights === 'object' && rawWeights !== null && !Array.isArray(rawWeights)) {
    const weights: Partial<ScoringWeights> = {};
    const target = weights as Record<string, number>;
    for (const key of Object.keys(rawWeights)) {
      target[key] = validated.weights[key as keyof ScoringWeights];
    }
    patch.weights = weights;
  }

  return patch;
};

/**
 * Overlay a new patch on the patch a series already had: named keys win, `weights` merges key by
 * key and a nested `values` set replaces the set it names. Everything absent keeps inheriting the
 * global profile.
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

  const values = { ...base.values, ...patch.values };
  if (Object.keys(values).length > 0) combined.values = values;

  return combined;
};

/** Read one weight by key; a key absent from the profile is worth `0`, never `NaN`. */
const weightAt = (weights: ScoringWeights, key: string): number =>
  (weights as Record<string, number | undefined>)[key] ?? 0;

/** Everything the attribute table needs from a persisted `releases.parsed` JSON column. */
interface ReleaseParsedShape {
  readonly resolution?: unknown;
  readonly codec?: unknown;
  readonly source?: unknown;
  readonly group?: unknown;
  readonly subs?: unknown;
  readonly trusted?: unknown;
}

const GIB = 1024 ** 3;

const valueGroup = (
  key: string,
  label: string,
  kind: AttributeKind,
  rules: readonly AttributeRule[],
  counts: ReadonlyMap<string, number>,
  weights: ScoringWeights,
): ScoringAttributeGroup => ({
  key,
  label,
  values: rules.map((rule) => {
    const weightKey = signalWeightKey(kind, rule.id);
    return {
      value: rule.id,
      label: rule.label ?? rule.id,
      count: counts.get(rule.id) ?? 0,
      weight: weightAt(weights, weightKey),
      key: weightKey,
    };
  }),
});

const fixedValue = (
  value: string,
  label: string,
  weightKey: string | null,
  counts: ReadonlyMap<string, number>,
  weights: ScoringWeights,
): ScoringAttributeValue => ({
  value,
  label,
  count: counts.get(value) ?? 0,
  weight: weightKey === null ? 0 : weightAt(weights, weightKey),
  key: weightKey,
});

const categoryLanguage = (category: string | null): string => {
  if (category === null) return 'none';
  if (/non[-_ ]?english/i.test(category)) return 'non_english';
  if (/english/i.test(category)) return 'english';
  return 'none';
};

/** First configured seeder tier the release reaches, else `'0'`. */
const seederBucket = (seeders: number, tiers: readonly { minSeeders: number }[]): string => {
  for (const tier of tiers) {
    if (seeders >= tier.minSeeders) return String(tier.minSeeders);
  }
  return '0';
};

/**
 * Count what the stored releases actually carry, one group per scorer signal.
 *
 * Every group iterates the **effective value sets** (`profile.values`), so a value nobody's release
 * carries still appears with count `0`, and a value added/renamed on the screen is counted by the
 * id the parser now produces. The release-group list stays dynamic: it names the groups that appear.
 */
export const buildAttributes = (
  profile: SeriesScoreProfile,
  releases: readonly Release[],
): ScoringAttributeGroup[] => {
  const subs = new Map<string, number>();
  const resolution = new Map<string, number>();
  const codec = new Map<string, number>();
  const source = new Map<string, number>();
  const seeders = new Map<string, number>();
  const trusted = new Map<string, number>();
  const category = new Map<string, number>();
  const size = new Map<string, number>();
  const groups = new Map<string, number>();

  const bump = (map: Map<string, number>, key: string): void => {
    map.set(key, (map.get(key) ?? 0) + 1);
  };

  for (const release of releases) {
    const parsed = release.parsed as ReleaseParsedShape;
    if (typeof parsed.subs === 'string') bump(subs, parsed.subs);
    if (typeof parsed.resolution === 'string') bump(resolution, parsed.resolution);
    if (typeof parsed.codec === 'string') bump(codec, parsed.codec);
    if (typeof parsed.source === 'string') bump(source, parsed.source);
    bump(seeders, seederBucket(release.seeders, profile.values.seederTiers));
    bump(trusted, parsed.trusted === true ? 'true' : 'false');
    bump(category, categoryLanguage(release.category));
    if (profile.maxSizeGb !== undefined && release.size > 0) {
      bump(size, release.size <= profile.maxSizeGb * GIB ? 'within' : 'over');
    }
    if (typeof parsed.group === 'string' && parsed.group.trim() !== '') {
      bump(groups, parsed.group);
    }
  }

  const preferred = new Set(profile.preferredGroups.map((group) => group.toLowerCase()));
  const groupValues: ScoringAttributeValue[] = [...groups.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([value, count]) => ({
      value,
      label: value,
      count,
      weight: preferred.has(value.toLowerCase()) ? profile.weights.preferredGroup : 0,
      key: null,
    }));

  const seederValues: ScoringAttributeValue[] = [
    ...profile.values.seederTiers.map((tier) => {
      const weightKey = seederWeightKey(tier.minSeeders);
      return {
        value: String(tier.minSeeders),
        label: `${tier.minSeeders}+`,
        count: seeders.get(String(tier.minSeeders)) ?? 0,
        weight: weightAt(profile.weights, weightKey),
        key: weightKey,
      };
    }),
    fixedValue('0', '0', null, seeders, profile.weights),
  ];

  return [
    valueGroup('subs', 'Legendas', 'subs', profile.values.subtitles, subs, profile.weights),
    valueGroup(
      'resolution',
      'Resolução',
      'resolution',
      profile.values.resolutions,
      resolution,
      profile.weights,
    ),
    valueGroup('codec', 'Codec', 'codec', profile.values.codecs, codec, profile.weights),
    valueGroup('source', 'Fonte', 'source', profile.values.sources, source, profile.weights),
    { key: 'seeders', label: 'Seeders', values: seederValues },
    {
      key: 'trusted',
      label: 'Confiança do indexer',
      values: [
        fixedValue('true', 'Indexer confiável', 'trusted', trusted, profile.weights),
        fixedValue('false', 'Sem selo de confiança', null, trusted, profile.weights),
      ],
    },
    {
      key: 'category',
      label: 'Categoria',
      values: [
        fixedValue(
          'non_english',
          'Legendado (não-inglês)',
          'categoryNonEnglish',
          category,
          profile.weights,
        ),
        fixedValue('english', 'Inglês', 'categoryEnglish', category, profile.weights),
        fixedValue('none', 'Sem categoria', null, category, profile.weights),
      ],
    },
    {
      key: 'size',
      label: 'Tamanho',
      values: [
        fixedValue('within', 'Dentro do limite', 'sizeWithinLimit', size, profile.weights),
        fixedValue('over', 'Acima do limite', 'sizeOverLimit', size, profile.weights),
      ],
    },
    { key: 'group', label: 'Grupo de lançamento', values: groupValues },
  ];
};
