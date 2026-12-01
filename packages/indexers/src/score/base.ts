/**
 * The continuity-free core of the release scorer: the additive table's entry point and the gates
 * that depend only on the title and the profile.
 *
 * This module is the bottom of the score subsystem and imports nothing from `../score.js`, from
 * `./context.js` or from `./tally.js`, so the continuity wrapper can call it without a cycle:
 * `score.ts` composes this core with `./context.js`, and `./context.js` imports only this core.
 *
 * Nothing here knows about seasons beyond the ranking signals a `ReleaseContext` adds (+8 episode,
 * +3 matching season, -10 another cour); the season gate and the absolute-numbering rescue live in
 * `./context.js`. The value shapes live in `./types.js`, the leaf both this module and `./tally.js`
 * name without importing each other back.
 */

import type { ParsedRelease } from '../parse.js';
import type { RawRelease } from '../port.js';
import { DEFAULT_SCORE_PROFILE, type SeriesScoreProfile } from '../profile.js';
import { findMatch, findMissing } from './signals.js';
import type { ReleaseContext, ScoredRelease } from './types.js';
import {
  addCategoryPoints,
  addContextPoints,
  addCriteriaPoints,
  addPreferredPoints,
  addSeederPoints,
  addSizePoints,
  addSubsPoints,
  addTitleMatchPoints,
  addTrustedPoints,
  createScoringTally,
  finaliseScoring,
} from './tally.js';

/** Score one parsed release against one profile. */
export function scoreRelease(
  parsed: ParsedRelease,
  raw: RawRelease,
  profile: SeriesScoreProfile = DEFAULT_SCORE_PROFILE,
  context?: ReleaseContext,
): ScoredRelease {
  const tally = createScoringTally(parsed, raw, profile);
  const rejectedTerm = findMatch(raw.title, profile.rejected);
  const missingRequired = findMissing(raw.title, profile.required);

  addSubsPoints(tally);
  // Context signals sit right after `subs:` so the reason list keeps one stable order.
  const flags = addContextPoints(tally, context);
  const titleMatch = addTitleMatchPoints(tally);
  addSeederPoints(tally);
  addTrustedPoints(tally);
  addCategoryPoints(tally);
  addCriteriaPoints(tally);
  addPreferredPoints(tally);
  addSizePoints(tally);

  return finaliseScoring(tally, flags, { rejectedTerm, missingRequired, titleMatch });
}
