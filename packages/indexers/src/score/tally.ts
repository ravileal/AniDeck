/**
 * The additive table of the scorer: every signal that adds (or removes) points and pushes its
 * reason, in the one order the reason list is documented to have — `subs:`, the context signals,
 * the title match, seeders, trusted, category, the remaining criteria in set order, the preferred
 * group/terms and the size — followed by the gates, which only decide the verdict.
 *
 * Splitting the table out of `score.ts` keeps each signal a small function that can be read (and
 * tested) on its own; the score itself is still one plain number, accumulated here.
 */

import type { ParsedRelease } from '../parse.js';
import type { RawRelease } from '../port.js';
import {
  DEFAULT_SCORING_WEIGHTS,
  type ScoringWeights,
  type SeriesScoreProfile,
} from '../profile.js';
import { titleMatchScore } from '../title-match.js';
import {
  DEFAULT_VALUE_SETS,
  attributeSetById,
  type AttributeSet,
  type ScoringValueSets,
} from '../values.js';
import type { ReleaseContext, ReleaseVerdict, ScoredRelease } from './types.js';
import { attributeMap, categoryLanguage, findPreferredGroup, matches } from './signals.js';
import { seederWeight, valuePoints, weightAt } from './weights.js';

const GIB = 1024 ** 3;

/** The running score of one release plus everything the signals read. */
export interface ScoringTally {
  readonly parsed: ParsedRelease;
  readonly raw: RawRelease;
  readonly profile: SeriesScoreProfile;
  readonly weights: ScoringWeights;
  readonly values: ScoringValueSets;
  readonly attributes: Readonly<Record<string, string | null>>;
  readonly subsSet: AttributeSet | undefined;
  score: number;
  readonly reasons: string[];
}

/** The two episode flags the context signals set, read by the gates. */
export interface EpisodeFlags {
  episodeMismatch: boolean;
  episodeMissing: boolean;
}

/** What the gates need beyond the tally. */
export interface GateInputs {
  readonly rejectedTerm: string | null;
  readonly missingRequired: string | null;
  readonly titleMatch: number;
}

export function createScoringTally(
  parsed: ParsedRelease,
  raw: RawRelease,
  profile: SeriesScoreProfile,
): ScoringTally {
  const weights = profile.weights ?? DEFAULT_SCORING_WEIGHTS;
  const values = profile.values ?? DEFAULT_VALUE_SETS;
  return {
    parsed,
    raw,
    profile,
    weights,
    values,
    attributes: attributeMap(parsed),
    subsSet: attributeSetById(values, 'subs'),
    score: 0,
    reasons: [],
  };
}

/** `subs:` sits first, and always: it is the class every other reason is read next to. */
export function addSubsPoints(tally: ScoringTally): void {
  const subsValue = tally.attributes['subs'] ?? tally.parsed.subs;
  tally.score += valuePoints(tally.weights, tally.subsSet, subsValue);
  tally.reasons.push(`subs:${subsValue}`);
}

/** The episode/season signals of the request; returns the flags the gates read. */
export function addContextPoints(
  tally: ScoringTally,
  context: ReleaseContext | undefined,
): EpisodeFlags {
  const flags = addEpisodePoints(tally, context?.episode);
  addSeasonPoints(tally, context?.season);
  return flags;
}

function addEpisodePoints(tally: ScoringTally, requestedEpisode: number | undefined): EpisodeFlags {
  const flags: EpisodeFlags = { episodeMismatch: false, episodeMissing: false };
  if (requestedEpisode === undefined) return flags;
  const isPack = tally.parsed.isSeasonPack || tally.parsed.isBatch;
  const includesEpisode = tally.parsed.episodes.includes(requestedEpisode);
  if (includesEpisode) {
    tally.score += weightAt(tally.weights, 'episodeMatch');
    tally.reasons.push('episode:match');
  }
  flags.episodeMismatch = tally.parsed.episodes.length > 0 && !includesEpisode && !isPack;
  flags.episodeMissing = tally.parsed.episodes.length === 0 && !isPack;
  return flags;
}

function addSeasonPoints(tally: ScoringTally, requestedSeason: number | undefined): void {
  if (requestedSeason === undefined) return;
  if (tally.parsed.season === null) return;
  if (tally.parsed.season === requestedSeason) {
    tally.score += weightAt(tally.weights, 'seasonMatch');
    tally.reasons.push('season:match');
    return;
  }
  tally.score += weightAt(tally.weights, 'seasonMismatch');
  tally.reasons.push('season_mismatch');
}

/** The best alias match, in points; the number the title gate reads. */
export function addTitleMatchPoints(tally: ScoringTally): number {
  const titleMatch =
    tally.profile.aliases.length === 0
      ? { matchedAlias: null, score: 0 }
      : titleMatchScore(tally.raw.title, tally.profile.aliases);
  if (titleMatch.matchedAlias !== null) {
    tally.score += Math.round(titleMatch.score * weightAt(tally.weights, 'titleMatch'));
    tally.reasons.push(`title_match:${titleMatch.matchedAlias}`);
  }
  return titleMatch.score;
}

export function addSeederPoints(tally: ScoringTally): void {
  const seeders = seederWeight(tally.raw.seeders, tally.values, tally.weights);
  if (seeders === 0) return;
  tally.score += seeders;
  tally.reasons.push(`seeders:${tally.raw.seeders}`);
}

export function addTrustedPoints(tally: ScoringTally): void {
  if (!tally.raw.trusted) return;
  tally.score += weightAt(tally.weights, 'trusted');
  tally.reasons.push('trusted');
}

export function addCategoryPoints(tally: ScoringTally): void {
  const language = categoryLanguage(tally.raw.category);
  if (language === 'english' && tally.parsed.subs === 'eng') {
    tally.score += weightAt(tally.weights, 'categoryEnglish');
    tally.reasons.push('category:english');
    return;
  }
  if (language === 'non_english' && tally.parsed.subs === 'ptbr') {
    tally.score += weightAt(tally.weights, 'categoryNonEnglish');
    tally.reasons.push('category:non_english');
  }
}

/**
 * Every remaining criterion pushes its reason where resolution/codec/source pushed theirs, in set
 * order; a set with no matched value (and no fallback) contributes nothing.
 */
export function addCriteriaPoints(tally: ScoringTally): void {
  for (const set of tally.values.sets) {
    if (set.id === 'subs') continue;
    const value = tally.attributes[set.id];
    if (value === null || value === undefined) continue;
    tally.score += valuePoints(tally.weights, set, value);
    tally.reasons.push(`${set.id}:${value}`);
  }
}

/** The preferred group (whole token) and every preferred term (substring). */
export function addPreferredPoints(tally: ScoringTally): void {
  const preferredGroup = findPreferredGroup(tally.parsed.group, tally.profile.preferredGroups);
  if (preferredGroup !== null) {
    tally.score += weightAt(tally.weights, 'preferredGroup');
    tally.reasons.push(`preferred_group:${preferredGroup}`);
  }
  for (const term of tally.profile.preferred) {
    const trimmed = term.trim();
    if (trimmed !== '' && matches(tally.raw.title, trimmed)) {
      tally.score += weightAt(tally.weights, 'preferredTerm');
      tally.reasons.push(`preferred_term:${trimmed}`);
    }
  }
}

export function addSizePoints(tally: ScoringTally): void {
  const maxSizeGb = tally.profile.maxSizeGb;
  if (maxSizeGb === undefined || tally.raw.size <= 0) return;
  if (tally.raw.size <= maxSizeGb * GIB) {
    tally.score += weightAt(tally.weights, 'sizeWithinLimit');
    tally.reasons.push('size_within_limit');
    return;
  }
  tally.score += weightAt(tally.weights, 'sizeOverLimit');
  tally.reasons.push('size_over_limit');
}

function rejected(tally: ScoringTally, code: string): ScoredRelease {
  return {
    score: tally.score,
    verdict: 'rejected',
    rejectedReason: code,
    reasons: [code, ...tally.reasons],
  };
}

function unsure(tally: ScoringTally, code: string): ScoredRelease {
  return {
    score: tally.score,
    verdict: 'unsure',
    rejectedReason: code,
    reasons: [code, ...tally.reasons],
  };
}

/** The class `preferPtbr` ranks first: the first value of the subtitle set. */
function ptbrClass(tally: ScoringTally): string {
  return tally.subsSet?.values[0]?.id ?? 'ptbr';
}

/** The gates, in their fixed order; `null` when none of them rejects. */
function gateResult(
  tally: ScoringTally,
  flags: EpisodeFlags,
  gate: GateInputs,
): ScoredRelease | null {
  if (gate.rejectedTerm !== null) return rejected(tally, `rejected_term:${gate.rejectedTerm}`);
  if (gate.missingRequired !== null) {
    return rejected(tally, `missing_required:${gate.missingRequired}`);
  }
  if (flags.episodeMismatch) return rejected(tally, 'episode_mismatch');
  if (tally.profile.aliases.length > 0 && gate.titleMatch === 0) {
    return rejected(tally, 'title_mismatch');
  }
  if (flags.episodeMissing) return unsure(tally, 'episode_missing');
  return null;
}

/**
 * Close the tally: the `no_ptbr_signal` explainer, then the gates in their fixed order, and
 * finally the only score-driven verdict (above zero is `accepted`, T13.8).
 */
export function finaliseScoring(
  tally: ScoringTally,
  flags: EpisodeFlags,
  gate: GateInputs,
): ScoredRelease {
  // Language is a ranking signal, never a gate (T13.2): `profile.preferPtbr` changes nothing here.
  if (tally.parsed.subs !== ptbrClass(tally)) tally.reasons.push('no_ptbr_signal');

  const gated = gateResult(tally, flags, gate);
  if (gated !== null) return gated;

  const verdict: ReleaseVerdict = tally.score > 0 ? 'accepted' : 'unsure';
  return { score: tally.score, verdict, rejectedReason: null, reasons: tally.reasons };
}
