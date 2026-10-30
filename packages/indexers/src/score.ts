/**
 * Release scorer: `ParsedRelease` + `RawRelease` + `SeriesScoreProfile` → `ScoredRelease`.
 *
 * Weights (plan §6):
 *
 * | Signal                                   | Weight |
 * |------------------------------------------|--------|
 * | subs `ptbr` / `multi` / `unknown` / `eng`| +30 / +15 / 0 / -10 |
 * | resolution 2160p / 1080p / 720p / 480p   | +12 / +10 / +5 / -5 |
 * | codec av1 / h265 / h264                  | +6 / +6 / +3 |
 * | source BD / WEB / TV / DVD               | +8 / +5 / +2 / 0 |
 * | preferred group / preferred term (each)  | +20 / +8 |
 * | size inside the profile ceiling          | +5 |
 * | size above the profile ceiling           | -20 |
 *
 * Rules, in this order:
 *
 * 1. a `rejected` title substring always wins (`verdict='rejected'`, `rejectedReason` set);
 * 2. a missing `required` substring rejects too (`missing_required:<term>`);
 * 3. with `preferPtbr` on, anything without a PT-BR verdict can only be `unsure`, and every
 *    non-PT-BR release carries the `no_ptbr_signal` reason so the UI can explain the ordering —
 *    it is sorted below, never hidden;
 * 4. otherwise `accepted` when the additive score is non-negative, `unsure` when it is not.
 *
 * Pure and deterministic: no clock, no randomness, no IO. `reasons` is a stable, ordered list.
 */
import type { ParsedRelease, SubtitleVerdict, VideoCodec, VideoResolution } from './parse.js';
import type { RawRelease } from './port.js';
import { DEFAULT_SCORE_PROFILE, type SeriesScoreProfile } from './profile.js';

export type ReleaseVerdict = 'accepted' | 'rejected' | 'unsure';

/** What the API persists in `releases` and returns in `ReleaseDTO`. */
export interface ScoredRelease {
  readonly score: number;
  readonly verdict: ReleaseVerdict;
  readonly rejectedReason: string | null;
  readonly reasons: string[];
}

const SUBS_WEIGHTS: Record<SubtitleVerdict, number> = {
  ptbr: 30,
  multi: 15,
  unknown: 0,
  eng: -10,
  raw: 0,
};

const RESOLUTION_WEIGHTS: Record<VideoResolution, number> = {
  '2160p': 12,
  '1080p': 10,
  '720p': 5,
  '480p': -5,
};

const CODEC_WEIGHTS: Record<VideoCodec, number> = {
  av1: 6,
  h265: 6,
  h264: 3,
};

const SOURCE_WEIGHTS: Record<'BD' | 'WEB' | 'TV' | 'DVD', number> = {
  BD: 8,
  WEB: 5,
  TV: 2,
  DVD: 0,
};

const PREFERRED_GROUP_BONUS = 20;
const PREFERRED_TERM_BONUS = 8;
const SIZE_WITHIN_LIMIT_BONUS = 5;
const SIZE_OVER_LIMIT_PENALTY = -20;
const GIB = 1024 ** 3;

function matches(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

function findMatch(title: string, terms: readonly string[]): string | null {
  for (const term of terms) {
    const trimmed = term.trim();
    if (trimmed !== '' && matches(title, trimmed)) return trimmed;
  }
  return null;
}

function findMissing(title: string, terms: readonly string[]): string | null {
  for (const term of terms) {
    const trimmed = term.trim();
    if (trimmed !== '' && !matches(title, trimmed)) return trimmed;
  }
  return null;
}

function findPreferredGroup(group: string | null, groups: readonly string[]): string | null {
  if (group === null) return null;
  const needle = group.toLowerCase();
  for (const candidate of groups) {
    const trimmed = candidate.trim();
    if (trimmed !== '' && trimmed.toLowerCase() === needle) return trimmed;
  }
  return null;
}

/** Score one parsed release against one profile. */
export function scoreRelease(
  parsed: ParsedRelease,
  raw: RawRelease,
  profile: SeriesScoreProfile = DEFAULT_SCORE_PROFILE,
): ScoredRelease {
  const title = raw.title;
  const reasons: string[] = [];
  let score = 0;

  const rejectedTerm = findMatch(title, profile.rejected);
  const missingRequired = findMissing(title, profile.required);

  score += SUBS_WEIGHTS[parsed.subs];
  reasons.push(`subs:${parsed.subs}`);

  if (parsed.resolution !== null) {
    score += RESOLUTION_WEIGHTS[parsed.resolution];
    reasons.push(`resolution:${parsed.resolution}`);
  }

  if (parsed.codec !== null) {
    score += CODEC_WEIGHTS[parsed.codec];
    reasons.push(`codec:${parsed.codec}`);
  }

  if (parsed.source !== null) {
    score += SOURCE_WEIGHTS[parsed.source];
    reasons.push(`source:${parsed.source}`);
  }

  const preferredGroup = findPreferredGroup(parsed.group, profile.preferredGroups);
  if (preferredGroup !== null) {
    score += PREFERRED_GROUP_BONUS;
    reasons.push(`preferred_group:${preferredGroup}`);
  }

  for (const term of profile.preferred) {
    const trimmed = term.trim();
    if (trimmed !== '' && matches(title, trimmed)) {
      score += PREFERRED_TERM_BONUS;
      reasons.push(`preferred_term:${trimmed}`);
    }
  }

  if (profile.maxSizeGb !== undefined && raw.size > 0) {
    if (raw.size <= profile.maxSizeGb * GIB) {
      score += SIZE_WITHIN_LIMIT_BONUS;
      reasons.push('size_within_limit');
    } else {
      score += SIZE_OVER_LIMIT_PENALTY;
      reasons.push('size_over_limit');
    }
  }

  if (parsed.subs !== 'ptbr') reasons.push('no_ptbr_signal');

  if (rejectedTerm !== null) {
    return {
      score,
      verdict: 'rejected',
      rejectedReason: `rejected_term:${rejectedTerm}`,
      reasons: [`rejected_term:${rejectedTerm}`, ...reasons],
    };
  }

  if (missingRequired !== null) {
    return {
      score,
      verdict: 'rejected',
      rejectedReason: `missing_required:${missingRequired}`,
      reasons: [`missing_required:${missingRequired}`, ...reasons],
    };
  }

  const lacksPtbr = profile.preferPtbr && parsed.subs !== 'ptbr';
  const verdict: ReleaseVerdict = lacksPtbr || score < 0 ? 'unsure' : 'accepted';

  return { score, verdict, rejectedReason: null, reasons };
}

/** Sort helper for the releases endpoint: accepted → unsure → rejected, score desc. */
export function compareScoredReleases(left: ScoredRelease, right: ScoredRelease): number {
  const rank: Record<ReleaseVerdict, number> = { accepted: 0, unsure: 1, rejected: 2 };
  const byVerdict = rank[left.verdict] - rank[right.verdict];
  if (byVerdict !== 0) return byVerdict;
  return right.score - left.score;
}
