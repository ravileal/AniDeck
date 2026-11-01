/**
 * Per-series scoring profile: the DataTable-editable knobs that turn a parsed release into a
 * verdict (plan §6). Plain arrays instead of Sonarr's Custom Formats schema.
 *
 * Matching semantics are fixed and case-insensitive:
 *
 * - `required` / `rejected` / `preferred` are **substrings of the raw release title**;
 * - `preferredGroups` is compared to the parsed `group` (whole token, case-insensitive);
 * - `maxSizeGb` is compared to `RawRelease.size`;
 * - `aliases` are **title patterns** (literal, glob or `/regex/`) matched against the normalised
 *   release title by `scoreRelease`; an empty list means "no title gate".
 *
 * Defaults are intentionally conservative: nothing is required, no group is favoured, and only
 * obvious junk (cam rips, screeners, watermarked encodes) is rejected. `preferPtbr` is on because
 * PT-BR releases land in Nyaa's non-English category (F2).
 *
 * T11.1 moved the value lists themselves into `values.ts` (`profile.values`): the four ordered
 * attribute sets plus the seeder tiers are data, and `weights` is one number per key derived from
 * them by `scoringWeightKeys`.
 */

import { InvalidTitlePatternError, compileTitlePattern } from './title-match.js';
import {
  ATTRIBUTE_KINDS,
  DEFAULT_SCORING_CATEGORIES,
  DEFAULT_VALUE_SETS,
  FIXED_WEIGHT_KEYS,
  compileValuePattern,
  scoringWeightKeys,
  seederWeightKey,
  signalWeightKey,
  type AttributeRule,
  type ScoringValueSets,
  type SeederTierRule,
} from './values.js';

export { FIXED_WEIGHT_KEYS } from './values.js';

/**
 * Every key the scorer can read: one per value of the active sets, followed by the fixed signals.
 *
 * The literal union below is the **default** key set. `scoringWeightKeys(values)` is the runtime
 * source of truth, so a custom value added on the rules screen gets its own key without a code
 * change; the explicit union keeps `keyof ScoringWeights` finite for typed index access.
 */
type DefaultScoringWeightKey =
  | 'subsPtbr'
  | 'subsMulti'
  | 'subsRaw'
  | 'subsEng'
  | 'subsUnknown'
  | 'res2160p'
  | 'res1080p'
  | 'res720p'
  | 'res480p'
  | 'codecAv1'
  | 'codecH265'
  | 'codecH264'
  | 'sourceBd'
  | 'sourceWeb'
  | 'sourceDvd'
  | 'sourceTv'
  | 'seeders50'
  | 'seeders10'
  | 'seeders1'
  | (typeof FIXED_WEIGHT_KEYS)[number];

/**
 * Every point value the scorer can add or remove (task T9.11), keyed by `scoringWeightKeys`.
 *
 * The keys used to be a closed interface inside `score.ts`; they are data now so one series can
 * rank releases differently from another.
 */
export type ScoringWeights = Record<DefaultScoringWeightKey, number>;

/** Fixed-signal defaults; the value points come from the value sets. */
const DEFAULT_FIXED_WEIGHTS: Record<(typeof FIXED_WEIGHT_KEYS)[number], number> = {
  trusted: 5,
  categoryEnglish: 2,
  categoryNonEnglish: 3,
  preferredGroup: 20,
  preferredTerm: 8,
  sizeWithinLimit: 5,
  sizeOverLimit: -20,
  titleMatch: 10,
  episodeMatch: 8,
  episodePack: -6,
  seasonMatch: 3,
  seasonMismatch: -10,
};

/** Flatten the value sets into their weight keys (value rules first, then the fixed signals). */
function weightsFromValueSets(values: ScoringValueSets): Record<string, number> {
  const weights: Record<string, number> = {};
  for (const rule of values.subtitles) {
    weights[signalWeightKey('subs', rule.id)] = rule.weight;
  }
  for (const rule of values.resolutions) {
    weights[signalWeightKey('resolution', rule.id)] = rule.weight;
  }
  for (const rule of values.codecs) {
    weights[signalWeightKey('codec', rule.id)] = rule.weight;
  }
  for (const rule of values.sources) {
    weights[signalWeightKey('source', rule.id)] = rule.weight;
  }
  for (const tier of values.seederTiers) {
    weights[seederWeightKey(tier.minSeeders)] = tier.weight;
  }
  for (const key of FIXED_WEIGHT_KEYS) {
    weights[key] = DEFAULT_FIXED_WEIGHTS[key];
  }
  return weights;
}

/** Today's constants, derived from {@link DEFAULT_VALUE_SETS} (no score changes on upgrade). */
export const DEFAULT_SCORING_WEIGHTS: ScoringWeights = weightsFromValueSets(
  DEFAULT_VALUE_SETS,
) as ScoringWeights;

/** One series' scoring preferences. Arrays are normalised (trimmed, de-duplicated) on merge. */
export interface SeriesScoreProfile {
  /** Title substrings that must all be present, else the release is rejected. */
  required: string[];
  /** Title substrings that add weight without gating the verdict. */
  preferred: string[];
  /** Title substrings that reject the release outright, whatever its score. */
  rejected: string[];
  /**
   * Title patterns (literal, glob or `/regex/`) the release title must match; empty means no title
   * gate. Built by `filterTitleAliases` + user edits, so wildcards and regex are expected.
   */
  aliases: string[];
  /** When true, only a release with the first subtitle class can be `accepted`. */
  preferPtbr: boolean;
  /** Release-group names that earn the group bonus. */
  preferredGroups: string[];
  /** Optional size ceiling in GiB; larger releases lose weight. */
  maxSizeGb?: number;
  /** Ordered attribute rules the parser and the scorer read (T11.1). */
  values: ScoringValueSets;
  /** Nyaa category ids the search may request; at most 10. */
  categories: string[];
  /** Every point value the scorer reads; always complete, merged key-by-key over the defaults. */
  weights: ScoringWeights;
}

/** The profile type under the plan's shorter name. */
export type ScoreProfile = SeriesScoreProfile;

export const DEFAULT_SCORE_PROFILE: SeriesScoreProfile = {
  required: [],
  preferred: [],
  rejected: ['camrip', 'hdcam', 'telesync', 'dvdscr', 'watermark'],
  aliases: [],
  preferPtbr: true,
  preferredGroups: [],
  values: DEFAULT_VALUE_SETS,
  categories: [...DEFAULT_SCORING_CATEGORIES],
  weights: DEFAULT_SCORING_WEIGHTS,
};

/** Raised by {@link validateScoreProfile} when an edited profile cannot be used. */
export class ScoreProfileValidationError extends Error {
  readonly errors: string[];

  constructor(errors: string[]) {
    super(`invalid score profile: ${errors.join('; ')}`);
    this.name = 'ScoreProfileValidationError';
    this.errors = errors;
  }
}

function cleanList(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed === '') continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/** Patch accepted by {@link mergeScoreProfile}: every scalar optional, `weights` optionally partial. */
export type SeriesScoreProfilePatch = Partial<Omit<SeriesScoreProfile, 'weights' | 'values'>> & {
  weights?: Partial<ScoringWeights>;
  values?: Partial<ScoringValueSets>;
};

/**
 * Merge a weights patch over a base, one key at a time, for the given value sets.
 *
 * Keys are exactly `scoringWeightKeys(values)`: a value removed from the set drops its key, a new
 * value is seeded with the weight the rule carries, and a surviving key keeps the base number
 * unless the patch names it.
 */
export function mergeScoringWeights(
  base: ScoringWeights = DEFAULT_SCORING_WEIGHTS,
  patch: Partial<ScoringWeights> = {},
  values: ScoringValueSets = DEFAULT_VALUE_SETS,
): ScoringWeights {
  const canonical = weightsFromValueSets(values);
  const patched = patch as Record<string, number | undefined>;
  const current = base as Record<string, number | undefined>;
  const merged: Record<string, number> = {};
  for (const key of scoringWeightKeys(values)) {
    const fromPatch = patched[key];
    if (fromPatch !== undefined) {
      merged[key] = fromPatch;
      continue;
    }
    const fromBase = current[key];
    merged[key] = fromBase !== undefined ? fromBase : (canonical[key] ?? 0);
  }
  return merged as ScoringWeights;
}

/**
 * Merge a patch over a base profile. Scalars are overwritten when present; arrays are replaced
 * (not concatenated) so removing an entry from the UI actually removes it, then normalised.
 *
 * A value set, `seederTiers` or `categories` is replaced **wholesale** when the patch carries it —
 * a list edit is a list, not a merge. `weights` is the exception: it is merged key-by-key so a
 * one-key edit keeps every other point.
 */
export function mergeScoreProfile(
  base: SeriesScoreProfile = DEFAULT_SCORE_PROFILE,
  patch: SeriesScoreProfilePatch = {},
): SeriesScoreProfile {
  const values: ScoringValueSets =
    patch.values === undefined ? base.values : { ...base.values, ...patch.values };
  return {
    required: cleanList(patch.required ?? base.required),
    preferred: cleanList(patch.preferred ?? base.preferred),
    rejected: cleanList(patch.rejected ?? base.rejected),
    aliases: cleanList(patch.aliases ?? base.aliases),
    preferPtbr: patch.preferPtbr ?? base.preferPtbr,
    preferredGroups: cleanList(patch.preferredGroups ?? base.preferredGroups),
    maxSizeGb: patch.maxSizeGb ?? base.maxSizeGb,
    values,
    categories: patch.categories === undefined ? base.categories : cleanList(patch.categories),
    weights: mergeScoringWeights(
      base.weights ?? DEFAULT_SCORING_WEIGHTS,
      patch.weights ?? {},
      values,
    ),
  };
}

const LIST_KEYS = ['required', 'preferred', 'rejected', 'aliases', 'preferredGroups'] as const;

const VALUE_SET_KEYS: Record<
  (typeof ATTRIBUTE_KINDS)[number],
  'subtitles' | 'resolutions' | 'codecs' | 'sources'
> = {
  subs: 'subtitles',
  resolution: 'resolutions',
  codec: 'codecs',
  source: 'sources',
};

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CATEGORY_RE = /^\d+_\d+$/;
const MIN_WEIGHT = -100;
const MAX_WEIGHT = 100;
const MAX_SEEDERS = 100_000;
const MAX_CATEGORIES = 10;

function isInteger(value: number): boolean {
  return Number.isInteger(value);
}

function validateAttributeSet(
  setName: 'subtitles' | 'resolutions' | 'codecs' | 'sources',
  input: unknown,
  errors: string[],
): AttributeRule[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) {
    errors.push(`values:${setName}:expected_array`);
    return undefined;
  }
  if (input.length === 0) {
    errors.push(`values:${setName}:empty`);
    return [];
  }

  const rules: AttributeRule[] = [];
  const seen = new Set<string>();
  for (const entry of input) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      errors.push(`values:${setName}:invalid_rule`);
      continue;
    }
    const record = entry as Record<string, unknown>;
    const rawId = record['id'];
    if (typeof rawId !== 'string' || !ID_RE.test(rawId)) {
      errors.push(`values:${setName}:invalid_id:${String(rawId)}`);
      continue;
    }
    if (seen.has(rawId)) {
      errors.push(`values:${setName}:duplicate_id:${rawId}`);
      continue;
    }
    seen.add(rawId);

    const patterns: string[] = [];
    const rawPatterns = record['patterns'];
    if (rawPatterns !== undefined) {
      if (!Array.isArray(rawPatterns)) {
        errors.push(`values:${setName}:${rawId}:invalid_pattern:${String(rawPatterns)}`);
      } else {
        for (const pattern of rawPatterns) {
          if (typeof pattern !== 'string') {
            errors.push(`values:${setName}:${rawId}:invalid_pattern:${String(pattern)}`);
            continue;
          }
          try {
            compileValuePattern(pattern);
            patterns.push(pattern);
          } catch (error) {
            if (!(error instanceof InvalidTitlePatternError)) throw error;
            errors.push(`values:${setName}:${rawId}:invalid_pattern:${pattern}`);
          }
        }
      }
    }

    const rawWeight = record['weight'];
    let weight = 0;
    if (typeof rawWeight !== 'number' || !isInteger(rawWeight)) {
      errors.push(`values:${setName}:${rawId}:expected_integer`);
    } else if (rawWeight < MIN_WEIGHT || rawWeight > MAX_WEIGHT) {
      errors.push(`values:${setName}:${rawId}:out_of_range`);
    } else {
      weight = rawWeight;
    }

    const rawLabel = record['label'];
    const label =
      typeof rawLabel === 'string' && rawLabel.trim() !== '' ? rawLabel.trim() : undefined;
    rules.push(
      label === undefined
        ? { id: rawId, patterns, weight }
        : { id: rawId, label, patterns, weight },
    );
  }

  if (setName === 'subtitles' && rules[rules.length - 1]?.id !== 'unknown') {
    errors.push('values:subtitles:unknown_required');
  }
  return rules;
}

function validateSeederTiers(input: unknown, errors: string[]): SeederTierRule[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) {
    errors.push('values:seederTiers:expected_array');
    return undefined;
  }

  const tiers: SeederTierRule[] = [];
  const seen = new Set<number>();
  for (const entry of input) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      errors.push('values:seederTiers:invalid_rule');
      continue;
    }
    const record = entry as Record<string, unknown>;
    const rawMin = record['minSeeders'];
    const minLabel = typeof rawMin === 'number' ? String(rawMin) : String(rawMin);
    const tierErrors = new Set<string>();
    const push = (code: string): void => {
      if (tierErrors.has(code)) return;
      tierErrors.add(code);
      errors.push(code);
    };

    let minSeeders = 0;
    if (typeof rawMin !== 'number' || !isInteger(rawMin)) {
      push(`values:seederTiers:${minLabel}:expected_integer`);
    } else if (rawMin < 1 || rawMin > MAX_SEEDERS) {
      push(`values:seederTiers:${minLabel}:out_of_range`);
    } else {
      minSeeders = rawMin;
      if (seen.has(rawMin)) push(`values:seederTiers:duplicate_min:${rawMin}`);
      seen.add(rawMin);
    }

    const rawWeight = record['weight'];
    let weight = 0;
    if (typeof rawWeight !== 'number' || !isInteger(rawWeight)) {
      push(`values:seederTiers:${minLabel}:expected_integer`);
    } else if (rawWeight < MIN_WEIGHT || rawWeight > MAX_WEIGHT) {
      push(`values:seederTiers:${minLabel}:out_of_range`);
    } else {
      weight = rawWeight;
    }

    tiers.push({ minSeeders, weight });
  }
  return tiers;
}

function validateCategories(input: unknown, errors: string[]): string[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) {
    errors.push('categories:expected_array');
    return undefined;
  }
  const categories: string[] = [];
  for (const entry of input) {
    if (typeof entry !== 'string' || !CATEGORY_RE.test(entry.trim())) {
      errors.push(`categories:invalid:${String(entry)}`);
      continue;
    }
    categories.push(entry.trim());
  }
  if (input.length > MAX_CATEGORIES) errors.push('categories:too_many');
  return cleanList(categories);
}

/**
 * Validate an untrusted profile (API body, JSON column) and merge it over the defaults. Returns a
 * normalised profile or throws {@link ScoreProfileValidationError} listing every problem at once.
 */
export function validateScoreProfile(input: unknown): SeriesScoreProfile {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ScoreProfileValidationError(['profile:expected_object']);
  }
  const record = input as Record<string, unknown>;
  const errors: string[] = [];
  const patch: SeriesScoreProfilePatch = {};

  for (const key of LIST_KEYS) {
    const value = record[key];
    if (value === undefined) continue;
    if (!Array.isArray(value)) {
      errors.push(`${key}:expected_array`);
      continue;
    }
    const entries: string[] = [];
    for (const entry of value) {
      if (typeof entry !== 'string' || entry.trim() === '') {
        errors.push(`${key}:invalid_entry`);
        continue;
      }
      entries.push(entry.trim());
    }
    if (key === 'aliases') {
      for (const entry of entries) {
        try {
          compileTitlePattern(entry);
        } catch (error) {
          if (!(error instanceof InvalidTitlePatternError)) throw error;
          errors.push(`aliases:invalid_pattern:${entry}`);
        }
      }
    }
    patch[key] = entries;
  }

  if (record['preferPtbr'] !== undefined) {
    if (typeof record['preferPtbr'] !== 'boolean') {
      errors.push('preferPtbr:expected_boolean');
    } else {
      patch.preferPtbr = record['preferPtbr'];
    }
  }

  if (record['maxSizeGb'] !== undefined) {
    const value = record['maxSizeGb'];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      errors.push('maxSizeGb:expected_positive_number');
    } else {
      patch.maxSizeGb = value;
    }
  }

  if (record['values'] !== undefined) {
    const rawValues = record['values'];
    if (typeof rawValues !== 'object' || rawValues === null || Array.isArray(rawValues)) {
      errors.push('values:expected_object');
    } else {
      const valueRecord = rawValues as Record<string, unknown>;
      const valuesPatch: Partial<ScoringValueSets> = {};
      for (const kind of ATTRIBUTE_KINDS) {
        const setName = VALUE_SET_KEYS[kind];
        const rules = validateAttributeSet(setName, valueRecord[setName], errors);
        if (rules !== undefined) valuesPatch[setName] = rules;
      }
      const tiers = validateSeederTiers(valueRecord['seederTiers'], errors);
      if (tiers !== undefined) valuesPatch.seederTiers = tiers;
      patch.values = valuesPatch;
    }
  }

  const categories = validateCategories(record['categories'], errors);
  if (categories !== undefined) patch.categories = categories;

  if (record['weights'] !== undefined) {
    const value = record['weights'];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      errors.push('weights:expected_object');
    } else {
      const effectiveValues: ScoringValueSets = {
        ...DEFAULT_VALUE_SETS,
        ...(patch.values ?? {}),
      };
      const knownKeys = scoringWeightKeys(effectiveValues);
      const weightsPatch: Partial<ScoringWeights> = {};
      const patchRecord = weightsPatch as Record<string, number | undefined>;
      for (const [key, rawValue] of Object.entries(value)) {
        if (!knownKeys.includes(key)) {
          errors.push(`weights:unknown_key:${key}`);
          continue;
        }
        if (typeof rawValue !== 'number' || !isInteger(rawValue)) {
          errors.push(`weights:${key}:expected_integer`);
          continue;
        }
        if (rawValue < MIN_WEIGHT || rawValue > MAX_WEIGHT) {
          errors.push(`weights:${key}:out_of_range`);
          continue;
        }
        patchRecord[key] = rawValue;
      }
      patch.weights = weightsPatch;
    }
  }

  if (errors.length > 0) throw new ScoreProfileValidationError(errors);
  return mergeScoreProfile(DEFAULT_SCORE_PROFILE, patch);
}
