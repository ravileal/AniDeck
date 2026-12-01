import type { TvEpisode, TvSeriesSummary } from '../tvSeriesApi';
import { DAY_MS, parseInstant } from './labels';

/**
 * The two questions the home asks of a series' episodes: **what is news** («Lançando
 * recentemente») and **what is half-watched** («Continuar assistindo»).
 *
 * Both are pure: the caller passes the one instant the screen read, so nothing here reaches for the
 * wall clock and the same fixtures answer the same way on any day the suite runs.
 */

/** The window «Lançando recentemente» looks back for an episode that just aired. */
export const RECENT_PAST_DAYS = 7;

/**
 * And how far ahead it looks for the next one. Two weeks, not one: the sandbox's airing show has
 * its next episode 7 days and 4 hours away, and a show whose episode lands *next Friday* is still
 * news to a viewer standing in front of the TV tonight.
 */
export const RECENT_FUTURE_DAYS = 14;

/**
 * The episode that makes a series «recent»: the last one that aired inside the past window, else
 * the next one that airs inside the future window. A story that just released its episode is more
 * interesting than its schedule, so the aired one wins when both exist.
 */
export interface RecentHit {
  /** The aired/upcoming episode; `null` when only `series.nextEpisodeAt` carries the date. */
  episode: TvEpisode | null;
  season: number;
  number: number;
  /** Instant of that airing, in ms. */
  at: number;
  /** `true` when the instant is still in the future. */
  upcoming: boolean;
}

/** One episode that made a window, with the instant it did. */
interface Candidate {
  episode: TvEpisode;
  at: number;
}

/** The two windows, in ms. */
interface Windows {
  past: number;
  future: number;
}

const windows = (): Windows => ({
  past: RECENT_PAST_DAYS * DAY_MS,
  future: RECENT_FUTURE_DAYS * DAY_MS,
});

/**
 * The last episode aired inside the past window and the soonest one inside the future window — the
 * one walk both answers come from, so a single episode cannot be "both" by being read twice.
 */
function scanWindows(
  episodes: readonly TvEpisode[],
  now: number,
): { aired: Candidate | null; next: Candidate | null } {
  const { past, future } = windows();
  let aired: Candidate | null = null;
  let next: Candidate | null = null;

  for (const episode of episodes) {
    const at = parseInstant(episode.airDate);
    if (at === null) continue;
    if (at <= now) {
      if (now - at <= past && (aired === null || at > aired.at)) aired = { episode, at };
    } else if (at - now <= future && (next === null || at < next.at)) {
      next = { episode, at };
    }
  }

  return { aired, next };
}

/**
 * The series' own schedule, when no episode row carries a date yet (a just-tracked show). A date in
 * the past is the api's row, not news, so only a future one inside the window is a hit.
 */
function scheduledHit(series: TvSeriesSummary, now: number): RecentHit | null {
  const scheduled = parseInstant(series.nextEpisodeAt);
  if (scheduled === null || series.nextEpisodeNumber === null) return null;
  if (scheduled <= now || scheduled - now > windows().future) return null;
  return {
    episode: null,
    season: series.season,
    number: series.nextEpisodeNumber,
    at: scheduled,
    upcoming: true,
  };
}

/** The hit of one series, or `null` when neither its episodes nor its schedule are inside a window. */
export function recentHitOf(
  series: TvSeriesSummary,
  episodes: readonly TvEpisode[],
  now: number,
): RecentHit | null {
  const { aired, next } = scanWindows(episodes, now);
  if (aired !== null) return hitOf(aired.episode, aired.at, false);
  if (next !== null) return hitOf(next.episode, next.at, true);
  return scheduledHit(series, now);
}

const hitOf = (episode: TvEpisode, at: number, upcoming: boolean): RecentHit => ({
  episode,
  season: episode.season,
  number: episode.number,
  at,
  upcoming,
});

/**
 * The episode «Continuar assistindo» points at: the **last** one with progress and `watched=false`.
 * The api's `watched` is already the verdict at `WATCHED_REMAINING_RATIO`; the front never
 * recomputes it (it would drift from the server the day the ratio changes).
 */
export function continueEpisodeOf(episodes: readonly TvEpisode[]): TvEpisode | null {
  let best: TvEpisode | null = null;
  for (const episode of episodes) {
    const progress = episode.progress;
    if (progress === null || progress.watched) continue;
    if (best === null || episode.number > best.number) best = episode;
  }
  return best;
}
