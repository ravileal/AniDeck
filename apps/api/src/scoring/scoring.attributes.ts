import { BadRequestException } from '@nestjs/common';
import {
  DEFAULT_SCORE_PROFILE,
  DEFAULT_VALUE_SETS,
  ScoreProfileValidationError,
  attributeWeightKey,
  firstMatchingSeederTier,
  isLegacyValueSetName,
  mergeScoreProfile,
  seederTierLabel,
  seederWeightKey,
  validateScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type {
  AttributeSet,
  LegacyValueSetName,
  ScoringValueSets,
  ScoringWeights,
  SeederTierRule,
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

/** `true` for a plain object (never an array, never `null`). */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The set id each pre-T12.1 alias name mirrors, read once from the default profile: the package
 * aliases the **same array**, so the owning set is found by reference. The api therefore never
 * repeats the four names as a hand-written id map (T12.2).
 */
const LEGACY_SET_IDS: ReadonlyMap<LegacyValueSetName, string> = (() => {
  const ids = new Map<LegacyValueSetName, string>();
  for (const name of Object.keys(DEFAULT_VALUE_SETS)) {
    if (!isLegacyValueSetName(name)) continue;
    const alias = DEFAULT_VALUE_SETS[name];
    const set = DEFAULT_VALUE_SETS.sets.find((candidate) => candidate.values === alias);
    if (set !== undefined) ids.set(name, set.id);
  }
  return ids;
})();

/** The set ids whose parsed value also has a pre-T12.1 alias field (`subs`, `resolution`, …). */
const ALIASED_SET_IDS: ReadonlySet<string> = new Set(LEGACY_SET_IDS.values());

/**
 * Reduce the `values` slice of a validated body to the pieces the body actually named (T12.2).
 *
 * `values.sets` is a list of criteria: every set the body names is copied **whole**, by id, so a
 * removed set disappears and an added one is appended. A legacy body (`values.subtitles` …) keeps
 * its own keys: T12.1's validator converted it to the matching set ids, and `mergeValueSets`
 * replaces those sets by id while keeping the other criteria in place.
 */
const toValuesPatch = (rawValues: Record<string, unknown>, validated: SeriesScoreProfile) => {
  const valuesPatch: Partial<ScoringValueSets> = {};
  const target = valuesPatch as Record<string, unknown>;

  if (Array.isArray(rawValues['sets'])) {
    const named: AttributeSet[] = [];
    for (const entry of rawValues['sets'] as unknown[]) {
      if (!isRecord(entry)) continue;
      const id = entry['id'];
      if (typeof id !== 'string') continue;
      const set = validated.values.sets.find((candidate) => candidate.id === id);
      if (set !== undefined) named.push(set);
    }
    if (named.length > 0) valuesPatch.sets = named;
  }

  for (const [name, setId] of LEGACY_SET_IDS) {
    if (!(name in rawValues)) continue;
    const set = validated.values.sets.find((candidate) => candidate.id === setId);
    target[name] = set?.values ?? validated.values[name];
  }

  if ('seederTiers' in rawValues) valuesPatch.seederTiers = validated.values.seederTiers;
  return valuesPatch;
};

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
  if (isRecord(rawValues)) {
    const valuesPatch = toValuesPatch(rawValues, validated);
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
 * Merge the `values` slice of two patches (T12.2): `sets` merges **by id** — a set the new patch
 * names replaces the stored one in place and keeps every other set — and a set id not stored yet is
 * appended. The legacy arrays and `seederTiers` are replaced wholesale when the new patch carries
 * them, exactly like `mergeScoreProfile`.
 */
const mergeValuePatches = (
  base: Partial<ScoringValueSets> = {},
  patch: Partial<ScoringValueSets> = {},
): Partial<ScoringValueSets> => {
  const values: Partial<ScoringValueSets> = {};
  const target = values as Record<string, unknown>;

  const legacyNames = new Set<LegacyValueSetName>();
  for (const source of [base, patch]) {
    for (const name of Object.keys(source)) {
      if (isLegacyValueSetName(name)) legacyNames.add(name);
    }
  }
  for (const name of legacyNames) {
    const next = patch[name] ?? base[name];
    if (next !== undefined) target[name] = next;
  }

  if (base.sets !== undefined || patch.sets !== undefined) {
    const sets = [...(base.sets ?? [])];
    for (const set of patch.sets ?? []) {
      const index = sets.findIndex((candidate) => candidate.id === set.id);
      if (index >= 0) sets[index] = set;
      else sets.push(set);
    }
    if (sets.length > 0) values.sets = sets;
  }

  const seederTiers = patch.seederTiers ?? base.seederTiers;
  if (seederTiers !== undefined) values.seederTiers = seederTiers;
  return values;
};

/**
 * Overlay a new patch on the patch a series already had: named keys win, `weights` merges key by
 * key and `values.sets` merges set by set. Everything absent keeps inheriting the global profile.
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

  const values = mergeValuePatches(base.values, patch.values);
  if (Object.keys(values).length > 0) combined.values = values;

  return combined;
};

/** Read one weight by key; a key absent from the profile is worth `0`, never `NaN`. */
const weightAt = (weights: ScoringWeights, key: string): number =>
  (weights as Record<string, number | undefined>)[key] ?? 0;

/** Everything the attribute table needs from a persisted `releases.parsed` JSON column. */
interface ReleaseParsedShape {
  readonly attributes?: unknown;
  readonly resolution?: unknown;
  readonly codec?: unknown;
  readonly source?: unknown;
  readonly group?: unknown;
  readonly subs?: unknown;
  readonly trusted?: unknown;
}

const GIB = 1024 ** 3;

/**
 * The value a stored release carries for one set: the T12.1 map first, then — for the four ids the
 * parser has always written — the legacy alias field, because a `releases.parsed` row stored before
 * T12.1 has no `attributes` map at all.
 */
const parsedValue = (parsed: ReleaseParsedShape, setId: string): string | undefined => {
  const map = parsed.attributes;
  if (isRecord(map)) {
    const fromMap = map[setId];
    if (typeof fromMap === 'string') return fromMap;
  }
  if (!ALIASED_SET_IDS.has(setId)) return undefined;
  const alias = (parsed as Record<string, unknown>)[setId];
  return typeof alias === 'string' ? alias : undefined;
};

/** One group per stored set, in set order: its own values, their keys and the effective weight. */
const setGroup = (
  set: AttributeSet,
  counts: ReadonlyMap<string, number>,
  weights: ScoringWeights,
): ScoringAttributeGroup => ({
  key: set.id,
  label: set.label,
  values: set.values.map((rule) => {
    const weightKey = attributeWeightKey(set, rule.id);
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

/** First configured seeder band that contains the count, else `'0'`. */
const seederBucket = (seeders: number, tiers: readonly SeederTierRule[]): string =>
  String(firstMatchingSeederTier(tiers, seeders)?.minSeeders ?? 0);

/**
 * The band a stored row falls in, or `null` when the indexer never reported a count (T23.1).
 *
 * A null count is unknown, not zero: counting it in the `0` band would tell the rules screen that a
 * TokyoTosho release was measured at zero seeders, which is exactly the defect the nullable column
 * removes. Unknown rows therefore stay out of the histogram instead of being invented into a band.
 */
const seederBucketOf = (seeders: number | null, tiers: readonly SeederTierRule[]): string | null =>
  seeders === null ? null : seederBucket(seeders, tiers);

/**
 * Count what the stored releases actually carry, one group per criterion (T12.2).
 *
 * The set list comes from the profile, so a criterion nobody's release carries still appears with
 * count `0`, and a value added/renamed on the screen is counted by the id the parser now produces.
 * The four pre-T12.1 ids fall back to their alias field, so rows stored before the parser wrote
 * `attributes` keep counting. The fixed groups (`seeders`, `trusted`, `category`, `size`, `group`)
 * follow the criteria, exactly as today.
 */
export const buildAttributes = (
  profile: SeriesScoreProfile,
  releases: readonly Release[],
): ScoringAttributeGroup[] => {
  const setCounts = new Map<string, Map<string, number>>();
  for (const set of profile.values.sets) setCounts.set(set.id, new Map<string, number>());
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
    for (const [setId, counts] of setCounts) {
      const value = parsedValue(parsed, setId);
      if (value !== undefined) bump(counts, value);
    }
    const bucket = seederBucketOf(release.seeders, profile.values.seederTiers);
    if (bucket !== null) bump(seeders, bucket);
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
        label: seederTierLabel(tier),
        count: seeders.get(String(tier.minSeeders)) ?? 0,
        weight: weightAt(profile.weights, weightKey),
        key: weightKey,
      };
    }),
    fixedValue('0', '0', null, seeders, profile.weights),
  ];

  return [
    ...profile.values.sets.map((set) =>
      setGroup(set, setCounts.get(set.id) ?? new Map<string, number>(), profile.weights),
    ),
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
