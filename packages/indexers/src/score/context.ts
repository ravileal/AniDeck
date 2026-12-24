/** Season context: foreign-season gate (T9.15), own-season rescue (spec 63), continuity (T18.3). */

import type { ParsedRelease } from '../parse.js';
import type { RawRelease } from '../port.js';
import type { SeriesScoreProfile } from '../profile.js';
import { titleMatchScore } from '../title-match.js';
import { scoreRelease } from './base.js';
import type { ReleaseContext, ScoredRelease } from './types.js';

/** A positive integer release season different from the context is foreign; missing/garbage is untouched (T9.15). */
export function isForeignSeason(
  releaseSeason: number | null,
  contextSeason: number | undefined,
): boolean {
  return (
    contextSeason !== undefined &&
    releaseSeason !== null &&
    Number.isInteger(releaseSeason) &&
    releaseSeason > 0 &&
    releaseSeason !== contextSeason
  );
}

/** A positive integer, as a season or an episode total must be. */
function isPositiveInteger(value: number | null | undefined): value is number {
  return value !== undefined && value !== null && Number.isInteger(value) && value > 0;
}

/** Both halves of the context must be usable before continuity can be proven. */
function hasUsableContext(context: Pick<ReleaseContext, 'season' | 'episodesTotal'>): boolean {
  return isPositiveInteger(context.season) && isPositiveInteger(context.episodesTotal);
}

/** A run of at least two episodes inside `1..episodesTotal`, not starting at 1. */
function provenRun(episodes: readonly number[], episodesTotal: number | undefined): boolean {
  if (!isPositiveInteger(episodesTotal)) return false;
  const distinct = new Set(episodes);
  if (!episodes.every((episode) => Number.isInteger(episode))) return false;
  if (distinct.size < 2) return false;
  if (![...distinct].every((episode) => episode >= 1 && episode <= episodesTotal)) return false;
  return Math.min(...distinct) > 1;
}

/** A release naming another season proves continuity with a run of 2+ episodes not starting at 1. */
export function continuesSeason(
  parsed: Pick<ParsedRelease, 'season' | 'episodes'>,
  context: Pick<ReleaseContext, 'season' | 'episodesTotal'>,
): boolean {
  if (!hasUsableContext(context)) return false;
  if (!isPositiveInteger(parsed.season)) return false;
  if (parsed.season === context.season) return false;
  return provenRun(parsed.episodes, context.episodesTotal);
}

/** A positive integer season strictly earlier than the tracked one, with an alias matching the title. */
function ownSeasonNumber(
  parsed: Pick<ParsedRelease, 'season'>,
  raw: RawRelease,
  profile: SeriesScoreProfile,
  context: Pick<ReleaseContext, 'season'>,
): number | null {
  const season = parsed.season;
  if (!isPositiveInteger(context.season)) return null;
  if (!isPositiveInteger(season) || season >= context.season) return null;
  return titleMatchScore(raw.title, profile.aliases).score > 0 ? season : null;
}

/** Replace a reason in place, appending it when the scorer did not push it (stable order). */
function replaceReason(reasons: readonly string[], from: string, to: string): string[] {
  const next = [...reasons];
  const index = next.indexOf(from);
  if (index === -1) next.push(to);
  else next[index] = to;
  return next;
}

/** Apply the season gate (T9.15) or its continuity rescue (T18.3). */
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

/** Score one parsed release with the season/episode context (T9.6), own-season and continuity. */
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
  const scored = scoreRelease(parsed, raw, profile, {
    season: ownSeason,
    episode: context.episode,
  });
  return { ...scored, reasons: replaceReason(scored.reasons, 'season:match', 'season:own') };
}
