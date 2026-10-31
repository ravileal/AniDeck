/**
 * Release scorer: `ParsedRelease` + `RawRelease` + `SeriesScoreProfile` → `ScoredRelease`.
 *
 * Weights (plan §6):
 *
 * | Signal                                    | Weight |
 * |-------------------------------------------|--------|
 * | subs `ptbr` / `multi` / `unknown` / `eng` | +30 / +15 / 0 / -10 |
 * | resolution 2160p / 1080p / 720p / 480p    | +12 / +10 / +5 / -5 |
 * | codec av1 / h265 / h264                   | +6 / +6 / +3 |
 * | source BD / WEB / TV / DVD                | +8 / +5 / +2 / 0 |
 * | seeders `>= 50` / `>= 10` / `>= 1`        | +9 / +6 / +2 |
 * | trusted release (`raw.trusted`)           | +5 |
 * | category English-translated + subs `eng`  | +2 |
 * | category Non-English + subs `ptbr`        | +3 |
 * | best title-alias match                    | +round(score × 10) |
 * | preferred group / preferred term (each)   | +20 / +8 |
 * | size inside the profile ceiling           | +5 |
 * | size above the profile ceiling            | -20 |
 *
 * With a `ReleaseContext` the scorer also honours the season/episode the user asked for (T9.6):
 *
 * | Signal (only with the matching `context` field defined)      | Weight |
 * |--------------------------------------------------------------|--------|
 * | `parsed.episodes` includes `context.episode`                 | +8     |
 * | `parsed.isSeasonPack || parsed.isBatch`                      | -6     |
 * | `parsed.season === context.season` (both defined)            | +3     |
 * | `parsed.season` defined and different from `context.season`  | -10    |
 *
 * Without a context every number and verdict is the pre-T9.6 one.
 *
 * Rules, in this order:
 *
 * 1. a `rejected` title substring always wins (`verdict='rejected'`, `rejectedReason` set);
 * 2. a missing `required` substring rejects too (`missing_required:<term>`);
 * 3. a `isSeasonPack || isBatch` release rejects with `rejectedReason='episode_pack'` when
 *    `context.episode` is set — a pack is never the single episode the user asked for (T9.8);
 * 4. a release that names other episodes and is not a pack/batch rejects with
 *    `rejectedReason='episode_mismatch'` when `context.episode` is set;
 * 5. when `profile.aliases` is non-empty and no alias matches the title, the release cannot be this
 *    series: `verdict='rejected'`, `rejectedReason='title_mismatch'`;
 * 6. a release with no episode number at all (movie, unnumbered dump) is `unsure` with
 *    `rejectedReason='episode_missing'` when `context.episode` is set — unsure, not rejected: it
 *    may still be the right file, it just needs a human (T9.8);
 * 7. otherwise `accepted` when the additive score is non-negative, `unsure` when it is not. With
 *    `preferPtbr` on, anything without a PT-BR verdict can only be `unsure`, and every non-PT-BR
 *    release carries the `no_ptbr_signal` reason so the UI can explain the ordering — it is sorted
 *    below, never hidden.
 *
 * The verdict rules 3 and 6 push their own code as the first entry of `reasons`; they never change
 * a weight, so every score stays the T9.6 one. Rules 3 and 4/6 are inert without `context.episode`,
 * which keeps every series-level (or pre-T9.6) caller byte-identical.
 *
 * `reasons` starts with `subs:`, then the context signals (`episode:…` / `season:…`), then the rest.
 *
 * An empty `aliases` list means "no title gate", so every pre-T9.2 profile keeps its verdicts.
 *
 * Pure and deterministic: no clock, no randomness, no IO. `reasons` is a stable, ordered list.
 */
import type { ParsedRelease, SubtitleVerdict, VideoCodec, VideoResolution } from './parse.js';
import type { RawRelease } from './port.js';
import { DEFAULT_SCORE_PROFILE, type SeriesScoreProfile } from './profile.js';
import { titleMatchScore } from './title-match.js';

export type ReleaseVerdict = 'accepted' | 'rejected' | 'unsure';

/** The season/episode the user asked for; the release that names it must win (T9.6). */
export interface ReleaseContext {
  readonly season?: number;
  readonly episode?: number;
}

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
const TRUSTED_BONUS = 5;
const CATEGORY_ENGLISH_BONUS = 2;
const CATEGORY_NON_ENGLISH_BONUS = 3;
const TITLE_MATCH_WEIGHT = 10;
const EPISODE_MATCH_BONUS = 8;
const EPISODE_PACK_PENALTY = -6;
const SEASON_MATCH_BONUS = 3;
const SEASON_MISMATCH_PENALTY = -10;
const GIB = 1024 ** 3;

/** Highest threshold first; a release earns the weight of the first row it clears. */
const SEEDER_TIERS: readonly (readonly [threshold: number, weight: number])[] = [
  [50, 9],
  [10, 6],
  [1, 2],
];

function seederWeight(seeders: number | null): number {
  if (seeders === null) return 0;
  for (const [threshold, weight] of SEEDER_TIERS) {
    if (seeders >= threshold) return weight;
  }
  return 0;
}

/** Which way the feed's category label says the release is translated. */
function categoryLanguage(category: string | null): 'english' | 'non_english' | null {
  if (category === null) return null;
  if (/non[-_ ]?english/i.test(category)) return 'non_english';
  if (/english/i.test(category)) return 'english';
  return null;
}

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
  context?: ReleaseContext,
): ScoredRelease {
  const title = raw.title;
  const reasons: string[] = [];
  let score = 0;

  const rejectedTerm = findMatch(title, profile.rejected);
  const missingRequired = findMissing(title, profile.required);

  score += SUBS_WEIGHTS[parsed.subs];
  reasons.push(`subs:${parsed.subs}`);

  // Context signals sit right after `subs:` so the reason list keeps one stable order.
  let episodeMismatch = false;
  let episodePack = false;
  let episodeMissing = false;
  if (context?.episode !== undefined) {
    const requestedEpisode = context.episode;
    const isPack = parsed.isSeasonPack || parsed.isBatch;
    const includesEpisode = parsed.episodes.includes(requestedEpisode);

    if (includesEpisode) {
      score += EPISODE_MATCH_BONUS;
      reasons.push('episode:match');
    }
    if (isPack) {
      score += EPISODE_PACK_PENALTY;
      reasons.push('episode:pack');
    }
    episodeMismatch = parsed.episodes.length > 0 && !includesEpisode && !isPack;
    episodePack = isPack;
    episodeMissing = parsed.episodes.length === 0 && !isPack;
  }

  if (context?.season !== undefined) {
    if (parsed.season !== null && parsed.season === context.season) {
      score += SEASON_MATCH_BONUS;
      reasons.push('season:match');
    } else if (parsed.season !== null && parsed.season !== context.season) {
      score += SEASON_MISMATCH_PENALTY;
      reasons.push('season_mismatch');
    }
  }

  const titleMatch =
    profile.aliases.length === 0
      ? { matchedAlias: null, score: 0 }
      : titleMatchScore(title, profile.aliases);
  if (titleMatch.matchedAlias !== null) {
    score += Math.round(titleMatch.score * TITLE_MATCH_WEIGHT);
    reasons.push(`title_match:${titleMatch.matchedAlias}`);
  }

  const seeders = seederWeight(raw.seeders);
  if (seeders > 0) {
    score += seeders;
    reasons.push(`seeders:${raw.seeders}`);
  }

  if (raw.trusted) {
    score += TRUSTED_BONUS;
    reasons.push('trusted');
  }

  const language = categoryLanguage(raw.category);
  if (language === 'english' && parsed.subs === 'eng') {
    score += CATEGORY_ENGLISH_BONUS;
    reasons.push('category:english');
  } else if (language === 'non_english' && parsed.subs === 'ptbr') {
    score += CATEGORY_NON_ENGLISH_BONUS;
    reasons.push('category:non_english');
  }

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

  if (episodePack) {
    return {
      score,
      verdict: 'rejected',
      rejectedReason: 'episode_pack',
      reasons: ['episode_pack', ...reasons],
    };
  }

  if (episodeMismatch) {
    return {
      score,
      verdict: 'rejected',
      rejectedReason: 'episode_mismatch',
      reasons: ['episode_mismatch', ...reasons],
    };
  }

  if (profile.aliases.length > 0 && titleMatch.score === 0) {
    return {
      score,
      verdict: 'rejected',
      rejectedReason: 'title_mismatch',
      reasons: ['title_mismatch', ...reasons],
    };
  }

  if (episodeMissing) {
    return {
      score,
      verdict: 'unsure',
      rejectedReason: 'episode_missing',
      reasons: ['episode_missing', ...reasons],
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
