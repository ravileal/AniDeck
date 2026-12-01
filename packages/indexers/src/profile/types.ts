/**
 * The profile contract: one series' scoring preferences and the error a rejected profile raises.
 *
 * The shape is the plan's plainer alternative to Sonarr's Custom Formats schema (plan §6). Arrays
 * are normalised (trimmed, de-duplicated) on merge; see `assembly.ts` for the merge itself and
 * `rules.ts` for the point table the profile carries.
 */

import type { ScoringValueSets } from '../values.js';
import type { ScoringWeights } from './rules.js';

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

/** Patch accepted by {@link mergeScoreProfile}: every scalar optional, `weights` optionally partial. */
export type SeriesScoreProfilePatch = Partial<Omit<SeriesScoreProfile, 'weights' | 'values'>> & {
  weights?: Partial<ScoringWeights>;
  values?: Partial<ScoringValueSets>;
};

/** Raised by `validateScoreProfile` when an edited profile cannot be used. */
export class ScoreProfileValidationError extends Error {
  readonly errors: string[];

  constructor(errors: string[]) {
    super(`invalid score profile: ${errors.join('; ')}`);
    this.name = 'ScoreProfileValidationError';
    this.errors = errors;
  }
}
