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
 */

import { InvalidTitlePatternError, compileTitlePattern } from './title-match.js';

/**
 * Every point value the scorer can add or remove (task T9.11).
 *
 * The numbers used to be module constants inside `score.ts`; they are data now so one series can
 * rank releases differently from another. Thresholds (seeders 50/10/1) and verdict rules are not
 * configurable — only the points each signal is worth.
 */
export interface ScoringWeights {
  subsPtbr: number;
  subsMulti: number;
  subsUnknown: number;
  subsRaw: number;
  subsEng: number;
  res2160p: number;
  res1080p: number;
  res720p: number;
  res480p: number;
  codecAv1: number;
  codecH265: number;
  codecH264: number;
  sourceBd: number;
  sourceWeb: number;
  sourceTv: number;
  sourceDvd: number;
  seeders50: number;
  seeders10: number;
  seeders1: number;
  trusted: number;
  categoryEnglish: number;
  categoryNonEnglish: number;
  preferredGroup: number;
  preferredTerm: number;
  sizeWithinLimit: number;
  sizeOverLimit: number;
  titleMatch: number;
  episodeMatch: number;
  episodePack: number;
  seasonMatch: number;
  seasonMismatch: number;
}

/** The ordered key list the rules UI iterates (stable JSON shape, stable form order). */
export const SCORING_WEIGHT_KEYS = [
  'subsPtbr',
  'subsMulti',
  'subsUnknown',
  'subsRaw',
  'subsEng',
  'res2160p',
  'res1080p',
  'res720p',
  'res480p',
  'codecAv1',
  'codecH265',
  'codecH264',
  'sourceBd',
  'sourceWeb',
  'sourceTv',
  'sourceDvd',
  'seeders50',
  'seeders10',
  'seeders1',
  'trusted',
  'categoryEnglish',
  'categoryNonEnglish',
  'preferredGroup',
  'preferredTerm',
  'sizeWithinLimit',
  'sizeOverLimit',
  'titleMatch',
  'episodeMatch',
  'episodePack',
  'seasonMatch',
  'seasonMismatch',
] as const satisfies readonly (keyof ScoringWeights)[];

/** Today's constants, copied exactly (T9.11 requirement: no score changes on upgrade). */
export const DEFAULT_SCORING_WEIGHTS: ScoringWeights = {
  subsPtbr: 30,
  subsMulti: 15,
  subsUnknown: 0,
  subsRaw: 0,
  subsEng: -10,
  res2160p: 12,
  res1080p: 10,
  res720p: 5,
  res480p: -5,
  codecAv1: 6,
  codecH265: 6,
  codecH264: 3,
  sourceBd: 8,
  sourceWeb: 5,
  sourceTv: 2,
  sourceDvd: 0,
  seeders50: 9,
  seeders10: 6,
  seeders1: 2,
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
  /** When true, only a PT-BR-looking release can be `accepted`; others are flagged `unsure`. */
  preferPtbr: boolean;
  /** Release-group names that earn the group bonus. */
  preferredGroups: string[];
  /** Optional size ceiling in GiB; larger releases lose weight. */
  maxSizeGb?: number;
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
export type SeriesScoreProfilePatch = Partial<Omit<SeriesScoreProfile, 'weights'>> & {
  weights?: Partial<ScoringWeights>;
};

/**
 * Merge a weights patch over a base, one key at a time. A partial patch therefore changes only the
 * keys it names, which is what the rules UI sends while the user edits a single number.
 */
export function mergeScoringWeights(
  base: ScoringWeights = DEFAULT_SCORING_WEIGHTS,
  patch: Partial<ScoringWeights> = {},
): ScoringWeights {
  const merged: ScoringWeights = { ...base };
  for (const key of SCORING_WEIGHT_KEYS) {
    const value = patch[key];
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

/**
 * Merge a patch over a base profile. Scalars are overwritten when present; arrays are replaced
 * (not concatenated) so removing an entry from the UI actually removes it, then normalised.
 * `weights` is the exception: it is merged key-by-key so a one-key edit keeps every other point.
 */
export function mergeScoreProfile(
  base: SeriesScoreProfile = DEFAULT_SCORE_PROFILE,
  patch: SeriesScoreProfilePatch = {},
): SeriesScoreProfile {
  return {
    required: cleanList(patch.required ?? base.required),
    preferred: cleanList(patch.preferred ?? base.preferred),
    rejected: cleanList(patch.rejected ?? base.rejected),
    aliases: cleanList(patch.aliases ?? base.aliases),
    preferPtbr: patch.preferPtbr ?? base.preferPtbr,
    preferredGroups: cleanList(patch.preferredGroups ?? base.preferredGroups),
    maxSizeGb: patch.maxSizeGb ?? base.maxSizeGb,
    weights: mergeScoringWeights(base.weights ?? DEFAULT_SCORING_WEIGHTS, patch.weights ?? {}),
  };
}

const LIST_KEYS = ['required', 'preferred', 'rejected', 'aliases', 'preferredGroups'] as const;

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

  if (record['weights'] !== undefined) {
    const value = record['weights'];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      errors.push('weights:expected_object');
    } else {
      const weightsPatch: Partial<ScoringWeights> = {};
      for (const [key, rawValue] of Object.entries(value)) {
        if (!(SCORING_WEIGHT_KEYS as readonly string[]).includes(key)) {
          errors.push(`weights:unknown_key:${key}`);
          continue;
        }
        if (typeof rawValue !== 'number' || !Number.isInteger(rawValue)) {
          errors.push(`weights:${key}:expected_integer`);
          continue;
        }
        if (rawValue < -100 || rawValue > 100) {
          errors.push(`weights:${key}:out_of_range`);
          continue;
        }
        weightsPatch[key as keyof ScoringWeights] = rawValue;
      }
      patch.weights = weightsPatch;
    }
  }

  if (errors.length > 0) throw new ScoreProfileValidationError(errors);
  return mergeScoreProfile(DEFAULT_SCORE_PROFILE, patch);
}
