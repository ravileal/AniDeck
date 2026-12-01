/**
 * The season/episode context of a refresh: what the user asked for, the gate that rejects a release
 * naming another cour (T9.15), and the continuity rescue that proves an absolute-numbered run still
 * covers the tracked season (T18.3).
 *
 * `scoreWithContext` is the only entry point for a caller that knows the season: the feed refresh
 * that persists rows and the rules preview that re-scores them both call it, so a row can never be
 * `accepted` on one screen and `rejected` in the database. `scoreRelease` alone is for callers with
 * no season at all.
 */

import type { ParsedRelease } from '../parse.js';
import type { RawRelease } from '../port.js';
import type { SeriesScoreProfile } from '../profile.js';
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
  if (!isPositiveInteger(context.season)) return false;
  return isPositiveInteger(context.episodesTotal);
}

/**
 * `true` when the episode list is the evidence: a run of at least two episodes, every one inside
 * `1..episodesTotal`, and the run does not start at 1 — the uploader numbered across the seasons it
 * split, instead of restarting.
 */
function provenRun(episodes: readonly number[], episodesTotal: number | undefined): boolean {
  if (!isPositiveInteger(episodesTotal)) return false;
  if (!episodes.every((episode) => Number.isInteger(episode))) return false;
  const distinct = new Set(episodes);
  if (distinct.size < 2) return false;
  if (![...distinct].every((episode) => episode >= 1 && episode <= episodesTotal)) return false;
  return Math.min(...distinct) > 1;
}

/**
 * `true` when a release that names another season still proves it belongs to the tracked one: it
 * carries a run of at least two episodes, every one inside `1..episodesTotal`, and the run does not
 * start at 1.
 *
 * It reads the parsed release as stored, so a coverage list filled from the torrent's file list is
 * valid evidence and an unnumbered pack proves nothing. Nothing else is inferred: no title, file
 * name, indexer or AniList call (T18.3).
 */
export function continuesSeason(
  parsed: Pick<ParsedRelease, 'season' | 'episodes'>,
  context: Pick<ReleaseContext, 'season' | 'episodesTotal'>,
): boolean {
  if (!hasUsableContext(context)) return false;
  const season = parsed.season;
  if (!isPositiveInteger(season)) return false;
  if (season === context.season) return false;
  return provenRun(parsed.episodes, context.episodesTotal);
}

/**
 * The reason list of a rescued row: the label's `season_mismatch` becomes `season:absolute` at the
 * same index, so the order a test or the screen reads does not move (T18.3).
 */
function withAbsoluteSeason(reasons: readonly string[]): string[] {
  const next = [...reasons];
  const index = next.indexOf('season_mismatch');
  if (index === -1) next.push('season:absolute');
  else next[index] = 'season:absolute';
  return next;
}

/**
 * Score one parsed release with the season/episode the caller asked for (T9.6), then apply the
 * season gate (T9.15), read as continuity (T18.3).
 */
export function scoreWithContext(
  parsed: ParsedRelease,
  raw: RawRelease,
  profile: SeriesScoreProfile,
  context: Pick<ReleaseContext, 'season' | 'episode' | 'episodesTotal'>,
): ScoredRelease {
  const scored = scoreRelease(parsed, raw, profile, {
    season: context.season,
    episode: context.episode,
  });

  if (isForeignSeason(parsed.season, context.season)) {
    if (!continuesSeason(parsed, context)) {
      return { ...scored, verdict: 'rejected', rejectedReason: 'season_mismatch' };
    }
    // Rescued: the title still says another season, so the −10 stays and the verdict is the one
    // the additive scorer gave. Only the explanation changes, in place.
    return { ...scored, reasons: withAbsoluteSeason(scored.reasons) };
  }

  return scored;
}
