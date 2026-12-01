import { api } from '../client';
import type { RequestOptions } from '../client';
import type { AnimeMetadataDTO, MediaSeason, SeriesDTO } from '../types';

/**
 * The calendar seasons and the seasonal discovery routes (T42, T48, T63).
 *
 * The web mirrors the api's `currentSeason` so the "Lançando agora" column, the Temporada tab and
 * the route agree on the same cour before any library read happens.
 */

/**
 * The type-ahead list is the same call as the full search, sliced in the component: one URL means
 * one api cache entry, and the 700 ms AniList queue is paid once per typed prefix instead of once
 * for the suggestion and again for the grid (T42).
 */
export const SUGGESTION_LIMIT = 8;

/** How many cards the "Lançando agora" column asks the seasonal route for (T42). */
export const SEASONAL_DISCOVERY_LIMIT = 12;

/** How many cards the Temporada tab asks for (T48): the route's own default, 20. */
export const SEASONAL_TAB_LIMIT = 20;

/**
 * How many entries the TV season screen asks for per page (T63): the api's ceiling, which is
 * AniList's own `perPage` maximum. A cour of 117 entries is three pages, not one.
 */
export const TV_SEASON_DISCOVERY_LIMIT = 50;

/** The four AniList seasons, in calendar order (the route's own vocabulary). */
export const MEDIA_SEASONS: readonly MediaSeason[] = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];

/**
 * The cour a date belongs to: Dec–Feb WINTER, Mar–May SPRING, Jun–Aug SUMMER, Sep–Nov FALL.
 * Mirrors the api's `currentSeason` so the column and the route agree before any library read.
 */
export const currentSeasonWindow = (
  now: Date = new Date(),
): { season: MediaSeason; year: number } => ({
  season: MEDIA_SEASONS[Math.floor(now.getMonth() / 3)] ?? 'WINTER',
  year: now.getFullYear(),
});

/**
 * The cour after the one a date belongs to (T48).
 *
 * `FALL` wraps into `WINTER` of the next year; the other three just step one season forward. The
 * Temporada tab uses it for its "próxima temporada" half, so the toggle and the route agree on the
 * same window the calendar gives.
 */
export const nextSeasonWindow = (now: Date = new Date()): { season: MediaSeason; year: number } => {
  const index = Math.floor(now.getMonth() / 3);
  const next = (index + 1) % MEDIA_SEASONS.length;
  return {
    season: MEDIA_SEASONS[next] ?? 'WINTER',
    year: next === 0 ? now.getFullYear() + 1 : now.getFullYear(),
  };
};

/**
 * The season the library is watching (T42).
 *
 * The calendar cour is the season; the year comes from the airing series when the library has
 * one, because a show that is airing right now is the most honest "current season/year" the
 * tracker holds. A library with nothing airing falls back to the calendar year — never to a
 * stored show's year, which would open the column years in the past.
 */
export const seasonWindowFor = (
  series: readonly SeriesDTO[],
  now: Date = new Date(),
): { season: MediaSeason; year: number } => {
  const calendar = currentSeasonWindow(now);
  const airingYears = series
    .filter(
      (item) =>
        item.airingStatus === 'RELEASING' &&
        typeof item.year === 'number' &&
        Number.isInteger(item.year),
    )
    .map((item) => item.year as number);
  if (airingYears.length === 0) return calendar;

  const counts = new Map<number, number>();
  for (const year of airingYears) counts.set(year, (counts.get(year) ?? 0) + 1);
  let best = calendar.year;
  let bestCount = 0;
  for (const [year, count] of counts) {
    if (count > bestCount || (count === bestCount && year > best)) {
      best = year;
      bestCount = count;
    }
  }
  return { season: calendar.season, year: best };
};

/** `GET /api/v1/metadata/season?season=&year=` — the "Lançando agora" column (T42). */
export const fetchSeasonalAnime = (
  window: { season: MediaSeason; year: number },
  options: RequestOptions = {},
  limit: number = SEASONAL_DISCOVERY_LIMIT,
): Promise<AnimeMetadataDTO[]> =>
  api.seasonalMetadata({ season: window.season, year: window.year, limit }, options);

/**
 * One page of a cour plus "is there more" (T63) — what the TV season screen's lazy loading walks.
 *
 * `hasNext` is the route's own answer (`x-season-has-next`), so the screen stops asking exactly
 * when the cour ends instead of guessing from a short page.
 */
export const fetchSeasonalAnimePage = (
  window: { season: MediaSeason; year: number },
  query: { page: number; limit?: number; refresh?: boolean } = { page: 1 },
  options: RequestOptions = {},
): Promise<{ entries: AnimeMetadataDTO[]; hasNext: boolean }> =>
  api.seasonalMetadataPage(
    {
      season: window.season,
      year: window.year,
      page: query.page,
      limit: query.limit ?? TV_SEASON_DISCOVERY_LIMIT,
      refresh: query.refresh,
    },
    options,
  );
