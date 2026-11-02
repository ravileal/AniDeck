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
 * Defaults carry the settled collection policy (T13.3), in this order: **subtitles first**
 * (`ptbr` 30 above `multi` 26 above `eng` 6, `unknown` 0 — a multi-sub track is translatable to
 * PT-BR, so it sits on the top tier), **seeders second** (22 / 12 / 4, more than any other single
 * signal), and `subs/raw` at **-100** because a release with no subtitle track cannot be translated
 * at all: it is priced out of every bonus instead of carrying its own flag (T13.8). Nothing is
 * required by title and no group is favoured; only obvious junk (cam
 * rips, screeners, watermarked encodes) is rejected by term. `preferPtbr` stays on because PT-BR
 * releases land in Nyaa's non-English category (F2).
 *
 * T11.1 moved the value lists themselves into `values.ts` (`profile.values`): the four ordered
 * attribute sets plus the seeder tiers are data, and `weights` is one number per key derived from
 * them by `scoringWeightKeys`. T12.1 made the list of criteria data too: `values.sets` holds one
 * {@link AttributeSet} per criterion, and the pre-T12.1 `{subtitles, resolutions, codecs, sources}`
 * shape is still accepted (and still stored) through the documented legacy bridge.
 */

import { InvalidTitlePatternError, compileTitlePattern } from './title-match.js';
import {
  DEFAULT_SCORING_CATEGORIES,
  DEFAULT_VALUE_SETS,
  FIXED_WEIGHT_KEYS,
  LEGACY_VALUE_SET_IDS,
  attributeSetById,
  attributeWeightKey,
  compileValuePattern,
  createScoringValueSets,
  isDescriptionToken,
  isLegacyValueSetName,
  scoringWeightKeys,
  seederWeightKey,
  type AttributeRule,
  type AttributeSet,
  type AttributeSource,
  type DescriptionToken,
  type LegacyValueSetName,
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
  for (const set of values.sets) {
    for (const rule of set.values) {
      weights[attributeWeightKey(set, rule.id)] = rule.weight;
    }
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

/**
 * Merge a patch over a base profile. Scalars are overwritten when present; arrays are replaced
 * (not concatenated) so removing an entry from the UI actually removes it, then normalised.
 *
 * `values` (and its `sets`), `seederTiers` and `categories` are replaced **wholesale** when the
 * patch carries them — a list edit is a list, not a merge. `weights` is the exception: it is
 * merged key-by-key so a one-key edit keeps every other point.
 */
export function mergeScoreProfile(
  base: SeriesScoreProfile = DEFAULT_SCORE_PROFILE,
  patch: SeriesScoreProfilePatch = {},
): SeriesScoreProfile {
  const values = mergeValueSets(base.values, patch.values);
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

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CATEGORY_RE = /^\d+_\d+$/;
const MIN_WEIGHT = -100;
const MAX_WEIGHT = 100;
const MAX_SEEDERS = 100_000;
const MAX_CATEGORIES = 10;
const MAX_SETS = 12;

function isInteger(value: number): boolean {
  return Number.isInteger(value);
}

/**
 * Validate one ordered value list and return its normalised rules.
 *
 * `setId` names the set in every code (`values:sets:<id>:…`); the legacy arrays are validated
 * through this same function with their set id, so a stored pre-T12.1 body reports the same codes
 * as the new shape.
 */
function validateAttributeValues(
  setId: string,
  input: unknown,
  errors: string[],
  source: AttributeSource = 'title',
): AttributeRule[] | undefined {
  if (input === undefined) return undefined;
  const path = `values:sets:${setId}`;
  if (!Array.isArray(input)) {
    errors.push(`${path}:expected_array`);
    return undefined;
  }
  if (input.length === 0) {
    errors.push(`${path}:empty`);
    return [];
  }

  const rules: AttributeRule[] = [];
  const seen = new Set<string>();
  let fallbackReported = false;
  for (const [position, entry] of input.entries()) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      errors.push(`${path}:invalid_value`);
      continue;
    }
    const record = entry as Record<string, unknown>;
    const rawId = record['id'];
    if (typeof rawId !== 'string' || !ID_RE.test(rawId)) {
      errors.push(`${path}:invalid_id:${String(rawId)}`);
      continue;
    }
    if (seen.has(rawId)) {
      errors.push(`${path}:duplicate_value:${rawId}`);
      continue;
    }
    seen.add(rawId);

    const patterns: string[] = [];
    const rawPatterns = record['patterns'];
    if (rawPatterns !== undefined) {
      if (!Array.isArray(rawPatterns)) {
        errors.push(`${path}:${rawId}:invalid_pattern:${String(rawPatterns)}`);
      } else {
        for (const pattern of rawPatterns) {
          if (typeof pattern !== 'string') {
            errors.push(`${path}:${rawId}:invalid_pattern:${String(pattern)}`);
            continue;
          }
          try {
            compileValuePattern(pattern);
            patterns.push(pattern);
          } catch (error) {
            if (!(error instanceof InvalidTitlePatternError)) throw error;
            errors.push(`${path}:${rawId}:invalid_pattern:${pattern}`);
          }
        }
      }
    }

    // `tokens` is the description criterion's vocabulary (T14.1): a closed list of built-in names,
    // never a user regex, because a release page is free prose in three languages.
    const tokens: DescriptionToken[] = [];
    const rawTokens = record['tokens'];
    if (rawTokens !== undefined) {
      if (!Array.isArray(rawTokens)) {
        errors.push(`${path}:${rawId}:invalid_tokens`);
      } else {
        for (const token of rawTokens) {
          if (!isDescriptionToken(token)) {
            errors.push(`${path}:${rawId}:unknown_token:${String(token)}`);
            continue;
          }
          if (tokens.includes(token)) {
            errors.push(`${path}:${rawId}:duplicate_token:${token}`);
            continue;
          }
          tokens.push(token);
        }
      }
    }

    if (source === 'description' && patterns.length > 0) {
      // The screen must not mix the two dialects: a description criterion reads tokens only.
      errors.push(`${path}:${rawId}:unexpected_patterns`);
      patterns.length = 0;
    }
    if (source === 'title' && tokens.length > 0) {
      errors.push(`${path}:${rawId}:unexpected_tokens`);
      tokens.length = 0;
    }
    if (source === 'description' && patterns.length === 0 && tokens.length === 0) {
      // Only the last value may state nothing: it is the "description did not say it" fallback.
      if (position !== input.length - 1) errors.push(`${path}:${rawId}:expected_tokens`);
    }

    // At most one patternless value, and only as the last entry: it is the set's fallback.
    if (
      patterns.length === 0 &&
      tokens.length === 0 &&
      (fallbackReported || position !== input.length - 1)
    ) {
      if (!fallbackReported) errors.push(`${path}:fallback_must_be_last`);
      fallbackReported = true;
    }

    const rawWeight = record['weight'];
    let weight = 0;
    if (typeof rawWeight !== 'number' || !isInteger(rawWeight)) {
      errors.push(`${path}:${rawId}:expected_integer`);
    } else if (rawWeight < MIN_WEIGHT || rawWeight > MAX_WEIGHT) {
      errors.push(`${path}:${rawId}:out_of_range`);
    } else {
      weight = rawWeight;
    }

    const rawLabel = record['label'];
    const label =
      typeof rawLabel === 'string' && rawLabel.trim() !== '' ? rawLabel.trim() : undefined;

    // A value scores; it never blocks. An old client that still sends `reject` stores nothing for
    // it, so a profile written before T13.8 keeps its numbers and loses only the flag.
    rules.push({
      id: rawId,
      ...(label === undefined ? {} : { label }),
      patterns,
      ...(tokens.length === 0 ? {} : { tokens }),
      weight,
    });
  }

  // The subtitle criterion keeps its `unknown` fallback so `preferPtbr` always has a class.
  const last = rules[rules.length - 1];
  if (setId === 'subs' && last !== undefined && last.patterns.length > 0) {
    errors.push('values:sets:subs:missing_fallback');
  }
  return rules;
}

/** Validate the `values.sets` array of a profile body. */
function validateAttributeSets(input: unknown, errors: string[]): AttributeSet[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) {
    errors.push('values:sets:expected_array');
    return undefined;
  }
  if (input.length === 0) {
    errors.push('values:sets:empty');
    return [];
  }
  if (input.length > MAX_SETS) errors.push('values:sets:too_many');

  const sets: AttributeSet[] = [];
  const seenIds = new Set<string>();
  const seenPrefixes = new Set<string>();

  for (const entry of input) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      errors.push('values:sets:invalid_set');
      continue;
    }
    const record = entry as Record<string, unknown>;
    const rawId = record['id'];
    if (typeof rawId !== 'string' || !ID_RE.test(rawId)) {
      errors.push(`values:sets:${String(rawId)}:invalid_id`);
      continue;
    }
    if (seenIds.has(rawId)) {
      errors.push(`values:sets:${rawId}:duplicate_id`);
      continue;
    }
    seenIds.add(rawId);
    const path = `values:sets:${rawId}`;

    const rawLabel = record['label'];
    let label = rawId;
    if (typeof rawLabel !== 'string' || rawLabel.trim() === '') {
      errors.push(`${path}:expected_label`);
    } else {
      label = rawLabel.trim();
    }

    let keyPrefix: string | undefined;
    const rawPrefix = record['keyPrefix'];
    if (rawPrefix !== undefined) {
      if (typeof rawPrefix !== 'string' || !ID_RE.test(rawPrefix)) {
        errors.push(`${path}:invalid_prefix:${String(rawPrefix)}`);
      } else {
        keyPrefix = rawPrefix;
      }
    }
    const effectivePrefix = keyPrefix ?? rawId;
    if (seenPrefixes.has(effectivePrefix)) {
      errors.push(`${path}:duplicate_prefix:${effectivePrefix}`);
    }
    seenPrefixes.add(effectivePrefix);

    // `source` decides the dialect the values are validated in (T14.1): `title` patterns or
    // `description` tokens. Absent keeps every stored profile on `title`.
    let source: AttributeSource = 'title';
    const rawSource = record['source'];
    if (rawSource !== undefined) {
      if (rawSource !== 'title' && rawSource !== 'description') {
        errors.push(`${path}:invalid_source:${String(rawSource)}`);
      } else {
        source = rawSource;
      }
    }

    if (record['values'] === undefined) {
      errors.push(`${path}:empty`);
      continue;
    }
    const values = validateAttributeValues(rawId, record['values'], errors, source);
    if (values === undefined) continue;
    sets.push({
      id: rawId,
      label,
      ...(keyPrefix === undefined ? {} : { keyPrefix }),
      ...(source === 'title' ? {} : { source }),
      values,
    });
  }
  return sets;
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

    // A band may be open-ended (`maxSeeders` absent = "and above"); a closed one must contain its
    // own minimum, so the screen can never save `50–10`.
    let maxSeeders: number | undefined;
    const rawMax = record['maxSeeders'];
    if (rawMax !== undefined && rawMax !== null) {
      if (typeof rawMax !== 'number' || !isInteger(rawMax)) {
        push(`values:seederTiers:${minLabel}:max_expected_integer`);
      } else if (rawMax < 1 || rawMax > MAX_SEEDERS) {
        push(`values:seederTiers:${minLabel}:max_out_of_range`);
      } else if (typeof rawMin === 'number' && isInteger(rawMin) && rawMax < rawMin) {
        push(`values:seederTiers:${minLabel}:max_below_min`);
      } else {
        maxSeeders = rawMax;
      }
    }

    tiers.push(
      maxSeeders === undefined ? { minSeeders, weight } : { minSeeders, maxSeeders, weight },
    );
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
 * Retire the `reject` flag a stored profile still carries (T13.8).
 *
 * The flag used to gate a release on its own; the gate is now the total above zero, and the number
 * that says "never take this" is {@link MIN_WEIGHT}. A profile written before the change therefore
 * keeps its behaviour: exactly the values it flagged are re-priced to -100 and the flag itself is
 * already dropped by the parser. Idempotent — a second pass finds no flag — and it reads the raw
 * body because the parsed rules no longer have the field. The legacy arrays (`values.subtitles` …)
 * cannot carry it: they predate the flag.
 */
function retireRejectFlags(
  source: Record<string, unknown>,
  values: ScoringValueSets,
  weights: ScoringWeights,
): ScoringWeights {
  const rawValues = source['values'];
  if (typeof rawValues !== 'object' || rawValues === null || Array.isArray(rawValues))
    return weights;
  const rawSets = (rawValues as Record<string, unknown>)['sets'];
  if (!Array.isArray(rawSets)) return weights;

  let next = weights;
  for (const entry of rawSets) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const rawSet = entry as Record<string, unknown>;
    const setId = rawSet['id'];
    const rawRules = rawSet['values'];
    if (typeof setId !== 'string' || !Array.isArray(rawRules)) continue;
    const set = values.sets.find((candidate) => candidate.id === setId);
    if (set === undefined) continue;
    for (const rawRule of rawRules) {
      if (typeof rawRule !== 'object' || rawRule === null || Array.isArray(rawRule)) continue;
      const rule = rawRule as Record<string, unknown>;
      const id = rule['id'];
      if (rule['reject'] !== true || typeof id !== 'string') continue;
      next = { ...next, [attributeWeightKey(set, id)]: MIN_WEIGHT };
    }
  }
  return next;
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

  // `values.sets` is the new shape; the four pre-T12.1 arrays are converted to their sets by
  // `mergeValueSets` with today's prefixes, so the stored global row, the stored series patches and
  // the api fixtures keep validating with **no data migration**.
  if (record['values'] !== undefined) {
    const rawValues = record['values'];
    if (typeof rawValues !== 'object' || rawValues === null || Array.isArray(rawValues)) {
      errors.push('values:expected_object');
    } else {
      const valueRecord = rawValues as Record<string, unknown>;
      const valuesPatch: Partial<ScoringValueSets> = {};
      const sets = validateAttributeSets(valueRecord['sets'], errors);
      if (sets !== undefined) valuesPatch.sets = sets;
      for (const name of Object.keys(LEGACY_VALUE_SET_IDS)) {
        if (!isLegacyValueSetName(name) || !(name in valueRecord)) continue;
        const rules = validateAttributeValues(
          LEGACY_VALUE_SET_IDS[name],
          valueRecord[name],
          errors,
        );
        if (rules !== undefined) valuesPatch[name] = rules;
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
      const effectiveValues = mergeValueSets(DEFAULT_VALUE_SETS, patch.values ?? {});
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
  const profile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, patch);
  return { ...profile, weights: retireRejectFlags(record, profile.values, profile.weights) };
}
