/**
 * The profile assembly: the shipped defaults and the merge that builds a series profile from a
 * patch. Scalars are overwritten when present; arrays are replaced (not concatenated) so removing
 * an entry from the UI actually removes it, then normalised. `values` (and its `sets`),
 * `seederTiers` and `categories` are replaced **wholesale**; `weights` is the exception, merged
 * key-by-key so a one-key edit keeps every other point.
 */

import { DEFAULT_SCORING_CATEGORIES, DEFAULT_VALUE_SETS } from '../values.js';
import { DEFAULT_SCORING_WEIGHTS, mergeScoringWeights } from './rules.js';
import type { SeriesScoreProfile, SeriesScoreProfilePatch } from './types.js';
import { mergeValueSets } from './value-sets.js';

/** Trim, drop empties and de-duplicate case-insensitively, keeping the first spelling. */
export function cleanList(values: readonly string[]): string[] {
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
 * The shipped policy (T13.3): subtitles first, seeders second, nothing required by title, no group
 * favoured, and only obvious junk rejected by term. `preferPtbr` stays on because PT-BR releases
 * land in Nyaa's non-English category (F2).
 */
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

/** The patch value when it is defined, else the base one: `0`/`false` stay meaningful. */
function pick<T>(value: T | undefined, fallback: T): T {
  return value ?? fallback;
}

/** Merge a patch over a base profile. */
export function mergeScoreProfile(
  base: SeriesScoreProfile = DEFAULT_SCORE_PROFILE,
  patch: SeriesScoreProfilePatch = {},
): SeriesScoreProfile {
  const values = mergeValueSets(base.values, patch.values);
  return {
    required: cleanList(pick(patch.required, base.required)),
    preferred: cleanList(pick(patch.preferred, base.preferred)),
    rejected: cleanList(pick(patch.rejected, base.rejected)),
    aliases: cleanList(pick(patch.aliases, base.aliases)),
    preferPtbr: pick(patch.preferPtbr, base.preferPtbr),
    preferredGroups: cleanList(pick(patch.preferredGroups, base.preferredGroups)),
    maxSizeGb: pick(patch.maxSizeGb, base.maxSizeGb),
    values,
    categories: patch.categories === undefined ? base.categories : cleanList(patch.categories),
    weights: mergeScoringWeights(
      pick(base.weights, DEFAULT_SCORING_WEIGHTS),
      pick(patch.weights, {}),
      values,
    ),
  };
}
