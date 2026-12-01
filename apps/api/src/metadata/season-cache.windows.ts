import type { MediaSeason } from './client.js';

/**
 * The season cache's clock rules (T63 §3): which cour a date belongs to, how long each window may
 * be served, the cache key, and the one expiry predicate both the read and the prune use.
 *
 * Split out of `season-cache.ts` — same numbers and same answers, re-exported there — so the rule
 * the user asked for is a pure module: no store, no disk, a clock passed in.
 *
 * The rule is a clock, not a memory budget:
 *
 * - the **current** cour changes during the day (an episode airs, a score moves), so its page lives
 *   one day;
 * - the **future** cour is announced and then filled in, and a stale "nothing listed yet" is the
 *   worst answer of the three, so it lives 15 minutes;
 * - a **past** cour is history: three days is plenty.
 */

/** Which side of the calendar a cour sits on. The *only* input to the TTL. */
export type SeasonWindowKind = 'current' | 'future' | 'past';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The three lifetimes, in milliseconds (T63 §3): current 1 day, future 15 minutes, past 3 days.
 * Exported as a frozen record so the tests and the docs quote the same numbers the route uses.
 */
export const SEASON_WINDOW_TTL_MS: Readonly<Record<SeasonWindowKind, number>> = Object.freeze({
  current: DAY_MS,
  future: 15 * 60 * 1000,
  past: 3 * DAY_MS,
});

/** `WINTER`/`SPRING`/`SUMMER`/`FALL` in calendar order — the same list the client sends AniList. */
const SEASON_ORDER: readonly MediaSeason[] = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];

/** A cour as one integer: `year * 4 + seasonIndex`, which is what "before/after" means. */
export function seasonOrdinal(season: MediaSeason, year: number): number {
  const index = SEASON_ORDER.indexOf(season);
  return year * SEASON_ORDER.length + (index < 0 ? 0 : index);
}

/**
 * The window a cour belongs to, relative to `now`: the calendar cour is **current**, anything
 * later is **future** and anything earlier is **past**. The comparison is by ordinal (not by year)
 * so `WINTER 2027` seen from `FALL 2026` is future while `SUMMER 2026` is past.
 */
export function seasonWindowKind(
  season: MediaSeason,
  year: number,
  now: Date = new Date(),
): SeasonWindowKind {
  const currentMonth = now.getMonth();
  const currentSeason = SEASON_ORDER[Math.floor(currentMonth / 3)] ?? 'WINTER';
  const current = seasonOrdinal(currentSeason, now.getFullYear());
  const target = seasonOrdinal(season, year);
  if (target === current) return 'current';
  return target > current ? 'future' : 'past';
}

/** How long an answer for this window may be served. */
export function seasonWindowTtlMs(kind: SeasonWindowKind): number {
  return SEASON_WINDOW_TTL_MS[kind];
}

/** Stable cache key: the cour, the page and the page size (T63 §3). */
export function seasonCacheKey(input: {
  season: MediaSeason;
  year: number;
  page: number;
  perPage: number;
}): string {
  return `season:${input.season}:${input.year}:${input.page}:${input.perPage}`;
}

/** The two stamps the expiry rule reads; `SeasonCacheEntry` satisfies it structurally. */
export interface ExpiryStamp {
  /** Epoch ms of the AniList answer the entry came from. */
  readonly storedAt: number;
  /** The window TTL in force when the entry was written. */
  readonly ttlMs: number;
}

/**
 * Whether an entry may no longer be served at `nowMs`. `ttlMs` overrides the stamp the entry was
 * written with — the read is asked for a lifetime, the prune uses the stored one.
 *
 * A stamp in the future (`storedAt > now`, a clock that went backwards) is expired too: serving it
 * would report a negative age the route's header cannot explain.
 */
export function isExpired(entry: ExpiryStamp, nowMs: number, ttlMs = entry.ttlMs): boolean {
  const ageMs = nowMs - entry.storedAt;
  return ageMs < 0 || ageMs >= ttlMs;
}
