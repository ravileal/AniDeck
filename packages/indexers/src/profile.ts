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

/**
 * Merge a patch over a base profile. Scalars are overwritten when present; arrays are replaced
 * (not concatenated) so removing an entry from the UI actually removes it, then normalised.
 */
export function mergeScoreProfile(
  base: SeriesScoreProfile = DEFAULT_SCORE_PROFILE,
  patch: Partial<SeriesScoreProfile> = {},
): SeriesScoreProfile {
  return {
    required: cleanList(patch.required ?? base.required),
    preferred: cleanList(patch.preferred ?? base.preferred),
    rejected: cleanList(patch.rejected ?? base.rejected),
    aliases: cleanList(patch.aliases ?? base.aliases),
    preferPtbr: patch.preferPtbr ?? base.preferPtbr,
    preferredGroups: cleanList(patch.preferredGroups ?? base.preferredGroups),
    maxSizeGb: patch.maxSizeGb ?? base.maxSizeGb,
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
  const patch: Partial<SeriesScoreProfile> = {};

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

  if (errors.length > 0) throw new ScoreProfileValidationError(errors);
  return mergeScoreProfile(DEFAULT_SCORE_PROFILE, patch);
}
