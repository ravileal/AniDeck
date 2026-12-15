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
 * (`ptbr` 46 above `multi` 26 above `eng` 6, `unknown` 0 — a multi-sub track is translatable to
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
 * `AttributeSet` per criterion, and the pre-T12.1 `{subtitles, resolutions, codecs, sources}` shape
 * is still accepted (and still stored) through the documented legacy bridge.
 *
 * This module is the public facade; the pieces live next to it — `profile/rules.ts` (the point
 * table), `profile/value-sets.ts` (value edits), `profile/assembly.ts` (defaults + merge) and
 * `profile/validation/` (the untrusted-body reader).
 */

export { FIXED_WEIGHT_KEYS } from './values.js';

export type { ScoreProfile, SeriesScoreProfile, SeriesScoreProfilePatch } from './profile/types.js';
export { ScoreProfileValidationError } from './profile/types.js';
export type { ScoringWeights } from './profile/rules.js';
export { DEFAULT_SCORING_WEIGHTS, mergeScoringWeights } from './profile/rules.js';
export { mergeValueSets } from './profile/value-sets.js';
export { DEFAULT_SCORE_PROFILE, mergeScoreProfile } from './profile/assembly.js';
export { validateScoreProfile } from './profile/validation/profile.js';
