/**
 * Attribute table shared by both rules routes (task T11.2, T12.2).
 *
 * `buildAttributes` turns a profile plus stored releases into the counts the screen renders, one
 * group per criterion. `SeriesScoringService` (per series) and `ScoringService` (global) both call
 * it, so the attribute counts can never drift apart. Profile resolution and PATCH merging live in
 * `scoring.profile-patch.ts` and are re-exported here so callers keep one import.
 */
import {
  attributeWeightKey,
  firstMatchingSeederTier,
  seederTierLabel,
  seederWeightKey,
} from '@ravileal/anime-tracker-indexers';
import type {
  AttributeSet,
  ScoringWeights,
  SeederTierRule,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type { Release } from '../db/types.js';
import type { ScoringAttributeGroup, ScoringAttributeValue } from '../series/series.scoring.dto.js';
import { ALIASED_SET_IDS, isRecord } from './scoring.profile-patch.js';

export {
  mergeProfilePatches,
  profilesEqual,
  resolveProfile,
  toProfilePatch,
} from './scoring.profile-patch.js';
export type { ResolvedProfile } from './scoring.profile-patch.js';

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

/** Every counter one pass over the releases fills. */
interface Tallies {
  readonly setCounts: Map<string, Map<string, number>>;
  readonly seeders: Map<string, number>;
  readonly trusted: Map<string, number>;
  readonly category: Map<string, number>;
  readonly size: Map<string, number>;
  readonly groups: Map<string, number>;
}

const emptyTallies = (profile: SeriesScoreProfile): Tallies => {
  const setCounts = new Map<string, Map<string, number>>();
  for (const set of profile.values.sets) setCounts.set(set.id, new Map<string, number>());
  return {
    setCounts,
    seeders: new Map(),
    trusted: new Map(),
    category: new Map(),
    size: new Map(),
    groups: new Map(),
  };
};

const bump = (map: Map<string, number>, key: string): void => {
  map.set(key, (map.get(key) ?? 0) + 1);
};

/** One release into the histograms, in the order the groups render. */
const tallyRelease = (release: Release, profile: SeriesScoreProfile, tallies: Tallies): void => {
  const parsed = release.parsed as ReleaseParsedShape;
  for (const [setId, counts] of tallies.setCounts) {
    const value = parsedValue(parsed, setId);
    if (value !== undefined) bump(counts, value);
  }
  const bucket = seederBucketOf(release.seeders, profile.values.seederTiers);
  if (bucket !== null) bump(tallies.seeders, bucket);
  bump(tallies.trusted, parsed.trusted === true ? 'true' : 'false');
  bump(tallies.category, categoryLanguage(release.category));
  if (profile.maxSizeGb !== undefined && release.size > 0) {
    bump(tallies.size, release.size <= profile.maxSizeGb * GIB ? 'within' : 'over');
  }
  if (typeof parsed.group === 'string' && parsed.group.trim() !== '') {
    bump(tallies.groups, parsed.group);
  }
};

/** Count what the stored releases actually carry, one map per criterion. */
const countReleases = (profile: SeriesScoreProfile, releases: readonly Release[]): Tallies => {
  const tallies = emptyTallies(profile);
  for (const release of releases) tallyRelease(release, profile, tallies);
  return tallies;
};

/** The release groups seen, ordered by count then name, priced by the preferred list. */
const groupValues = (
  groups: ReadonlyMap<string, number>,
  profile: SeriesScoreProfile,
  preferred: ReadonlySet<string>,
): ScoringAttributeValue[] =>
  [...groups.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([value, count]) => ({
      value,
      label: value,
      count,
      weight: preferred.has(value.toLowerCase()) ? profile.weights.preferredGroup : 0,
      key: null,
    }));

/** The seeder bands the profile configures, plus the unbanded `0` bucket. */
const seederValues = (
  seeders: ReadonlyMap<string, number>,
  profile: SeriesScoreProfile,
): ScoringAttributeValue[] => [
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

const countGroup = (
  key: string,
  label: string,
  values: ScoringAttributeValue[],
): ScoringAttributeGroup => ({ key, label, values });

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
  const tallies = countReleases(profile, releases);
  const preferred = new Set(profile.preferredGroups.map((group) => group.toLowerCase()));

  return [
    ...profile.values.sets.map((set) =>
      setGroup(set, tallies.setCounts.get(set.id) ?? new Map<string, number>(), profile.weights),
    ),
    countGroup('seeders', 'Seeders', seederValues(tallies.seeders, profile)),
    countGroup('trusted', 'Confiança do indexer', [
      fixedValue('true', 'Indexer confiável', 'trusted', tallies.trusted, profile.weights),
      fixedValue('false', 'Sem selo de confiança', null, tallies.trusted, profile.weights),
    ]),
    countGroup('category', 'Categoria', [
      fixedValue(
        'non_english',
        'Legendado (não-inglês)',
        'categoryNonEnglish',
        tallies.category,
        profile.weights,
      ),
      fixedValue('english', 'Inglês', 'categoryEnglish', tallies.category, profile.weights),
      fixedValue('none', 'Sem categoria', null, tallies.category, profile.weights),
    ]),
    countGroup('size', 'Tamanho', [
      fixedValue('within', 'Dentro do limite', 'sizeWithinLimit', tallies.size, profile.weights),
      fixedValue('over', 'Acima do limite', 'sizeOverLimit', tallies.size, profile.weights),
    ]),
    countGroup('group', 'Grupo de lançamento', groupValues(tallies.groups, profile, preferred)),
  ];
};
