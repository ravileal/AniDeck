/**
 * Season context: foreign-season gate (T9.15), own-season rescue (spec 63), continuity (T18.3).
 *
 * `scoreWithContext` is the only entry point for a caller that knows the season: feed refresh and
 * rules preview both call it, so a row can never be `accepted` on one screen and `rejected` in the
 * database. `scoreRelease` alone is for callers with no season at all.
 */
import type { ParsedRelease } from '../parse.js';
import type { RawRelease } from '../port.js';
import type { SeriesScoreProfile } from '../profile.js';
import { titleMatchScore } from '../title-match.js';
import { scoreRelease } from './base.js';
import type { ReleaseContext, ScoredRelease } from './types.js';
/**
 * A release belongs to another season when it names a positive integer season different from the
 * context. A missing/garbage season (movies, season-less batches) is untouched by this rule (T9.15).
 */
export function isForeignSeason(
  releaseSeason: number | null,
  contextSeason: number | undefined,
): boolean {
  if (contextSeason === undefined) return false;
  return isPositiveInteger(releaseSeason) && releaseSeason !== contextSeason;
}
/** A positive integer, as a season or an episode total must be. */
function isPositiveInteger(value: number | null | undefined): value is number {
  return value !== undefined && value !== null && Number.isInteger(value) && value > 0;
}
/**
 * `true` when the episode list is the evidence: 2+ episodes inside `1..episodesTotal`, not starting
 * at 1 — the uploader numbered across the seasons instead of restarting.
 */
function provenRun(episodes: readonly number[], episodesTotal: number | undefined): boolean {
  if (!isPositiveInteger(episodesTotal) || !episodes.every(Number.isInteger)) return false;
  const distinct = [...new Set(episodes)];
  if (distinct.length < 2) return false;
  if (!distinct.every((episode) => episode >= 1 && episode <= episodesTotal)) return false;
  return Math.min(...distinct) > 1;
}
/**
 * `true` when a release naming another season still proves it belongs to the tracked one: a run of
 * at least two episodes inside `1..episodesTotal`, not starting at 1. It reads the parsed release as
 * stored, so a coverage list from the file list is valid evidence and an unnumbered pack proves
 * nothing. Nothing else is inferred: no title, file name, indexer or AniList call (T18.3).
 */
export function continuesSeason(
  parsed: Pick<ParsedRelease, 'season' | 'episodes'>,
  context: Pick<ReleaseContext, 'season' | 'episodesTotal'>,
): boolean {
  if (!isPositiveInteger(context.season)) return false;
  if (!isPositiveInteger(context.episodesTotal)) return false;
  if (!isPositiveInteger(parsed.season)) return false;
  if (parsed.season === context.season) return false;
  return provenRun(parsed.episodes, context.episodesTotal);
}
/**
 * A positive integer season strictly earlier than the tracked one, rescued only when an alias of
 * the series matches the title (spec 63).
 */
function ownSeasonNumber(
  parsed: Pick<ParsedRelease, 'season'>,
  raw: RawRelease,
  profile: SeriesScoreProfile,
  context: Pick<ReleaseContext, 'season'>,
): number | null {
  if (!isPositiveInteger(context.season)) return null;
  if (!isPositiveInteger(parsed.season) || parsed.season >= context.season) return null;
  return titleMatchScore(raw.title, profile.aliases).score > 0 ? parsed.season : null;
}
/**
 * Replace a reason at the same index (appending when absent) so the stable order does not move:
 * `season_mismatch` becomes `season:absolute` (T18.3) and own-season `season:match` becomes
 * `season:own` (spec 63).
 */
function replaceReason(reasons: readonly string[], from: string, to: string): string[] {
  const index = reasons.indexOf(from);
  if (index === -1) return [...reasons, to];
  return reasons.map((reason, at) => (at === index ? to : reason));
}
/**
 * Apply the T9.15 gate: foreign season rejects unless it is the own earlier numbering (rescued
 * before this gate) or proves continuity (T18.3), which keeps the −10 and only swaps the reason in
 * place.
 */
function gateSeason(
  parsed: ParsedRelease,
  scored: ScoredRelease,
  context: Pick<ReleaseContext, 'season' | 'episodesTotal'>,
): ScoredRelease {
  if (!isForeignSeason(parsed.season, context.season)) return scored;
  if (!continuesSeason(parsed, context)) {
    return { ...scored, verdict: 'rejected', rejectedReason: 'season_mismatch' };
  }
  return {
    ...scored,
    reasons: replaceReason(scored.reasons, 'season_mismatch', 'season:absolute'),
  };
}
/**
 * Score one parsed release with the requested season/episode (T9.6), rescuing the series' own
 * earlier numbering (spec 63) before the T9.15 gate read as continuity (T18.3): own-season is priced
 * with its parsed season so `seasonMatch` applies, and `season:match` becomes `season:own` in place.
 */
export function scoreWithContext(
  parsed: ParsedRelease,
  raw: RawRelease,
  profile: SeriesScoreProfile,
  context: Pick<ReleaseContext, 'season' | 'episode' | 'episodesTotal'>,
): ScoredRelease {
  const ownSeason = ownSeasonNumber(parsed, raw, profile, context);
  if (ownSeason === null) {
    return gateSeason(parsed, scoreRelease(parsed, raw, profile, context), context);
  }
  const scored = scoreRelease(parsed, raw, profile, { ...context, season: ownSeason });
  return { ...scored, reasons: replaceReason(scored.reasons, 'season:match', 'season:own') };
}
