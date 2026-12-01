import { BadRequestException } from '@nestjs/common';
import {
  DEFAULT_SEASONAL_LIMIT,
  MAX_SEASONAL_LIMIT,
  currentSeason,
  isMediaSeason,
} from '../metadata/index.js';
import type { MediaSeason, SeasonPageRequest } from '../metadata/index.js';

/**
 * The query strings of the metadata routes (T42, T63), read and validated in one place.
 *
 * `SeasonQuery` names the wire contract field by field, so the `season` handler takes the query as
 * one value instead of six positional `@Query`/`@Res` parameters, and the names the browser sends
 * (`season`, `year`, `limit`, `page`, `refresh`) are the names read below — the HTTP contract did
 * not move. `parseLimit` is shared with the search route: same clamp, different ceiling.
 */
export interface SeasonQuery {
  readonly season?: string;
  readonly year?: string;
  readonly limit?: string;
  readonly page?: string;
  readonly refresh?: string;
}

/**
 * The season page the query asks for. Without arguments the current calendar cour is answered
 * (`currentSeason`), which is also the default the browser uses before the library read supplies
 * the year the tracker is watching; a season name outside AniList's vocabulary is a 400, never an
 * empty AniList query.
 */
export const readSeasonQuery = (query: SeasonQuery): SeasonPageRequest => {
  const fallback = currentSeason();
  return {
    season: readSeason(query.season, fallback.season),
    year: readYear(query.year, fallback.year),
    perPage: parseLimit(query.limit, DEFAULT_SEASONAL_LIMIT, MAX_SEASONAL_LIMIT),
    page: parsePage(query.page),
    refresh: parseFlag(query.refresh),
  };
};

/** The `season` query value: the current cour when blank, a 400 when it is not AniList's word. */
const readSeason = (raw: string | undefined, fallback: MediaSeason): MediaSeason => {
  const value = (raw ?? '').trim().toUpperCase();
  if (value === '') return fallback;
  if (!isMediaSeason(value)) throw new BadRequestException({ error: 'invalid_season' });
  return value;
};

/** The `year` query value: the current cour's year when blank, a 400 on anything not four digits. */
const readYear = (raw: string | undefined, fallback: number): number => {
  const value = (raw ?? '').trim();
  return value === '' ? fallback : parseSeasonYear(value);
};

/** `limit` is a convenience, not a contract: a bad or negative value falls back to the default and
 * a value past the ceiling is clamped, so a client can never ask for more than the route promises. */
export function parseLimit(raw: string | undefined, fallback: number, max: number): number {
  const value = raw?.trim() ?? '';
  if (value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), 1), max);
}

/** Hard stop for the page index: AniList caps a cour well below this, and the key is a string. */
const MAX_SEASON_PAGE = 500;

/** `page` is 1-based and forgiving like `limit`: blank/non-numeric is page 1 and an absurd index
 * is clamped, so a broken URL still answers the first page instead of a 400. */
function parsePage(raw: string | undefined): number {
  const value = raw?.trim() ?? '';
  if (value === '') return 1;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 1;
  return Math.min(Math.max(Math.trunc(parsed), 1), MAX_SEASON_PAGE);
}

/** `refresh=1` / `refresh=true` (T63): read past the cache. Anything else is "use the cache". */
function parseFlag(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase() ?? '';
  return value === '1' || value === 'true' || value === 'yes';
}

/** Four-digit release year; anything else is a 400 `{error:'invalid_year'}`. */
function parseSeasonYear(raw: string): number {
  if (!/^\d{4}$/.test(raw)) throw new BadRequestException({ error: 'invalid_year' });
  const year = Number(raw);
  if (!Number.isSafeInteger(year) || year < 1940 || year > 2100) {
    throw new BadRequestException({ error: 'invalid_year' });
  }
  return year;
}
