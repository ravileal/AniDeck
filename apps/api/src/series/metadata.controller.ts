import {
  BadGatewayException,
  BadRequestException,
  Controller,
  Get,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { SEARCH_CANDIDATE_CAP } from '../db/repositories/series.repository.js';
import { SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { SeriesRepository } from '../db/ports.js';
import type { Series } from '../db/types.js';
import {
  AniListRequestError,
  AniListResponseError,
  AniListUnavailableError,
  DEFAULT_SEARCH_LIMIT,
  DEFAULT_SEASONAL_LIMIT,
  MAX_SEASONAL_LIMIT,
  currentSeason,
  isMediaSeason,
  localSeriesToMetadata,
  rankSearchResults,
  SeasonListing,
  tokenizeQuery,
  type AnimeMetadata,
  type MediaSeason,
  type RankedAnime,
  type SeasonPageAnswer,
} from '../metadata/index.js';
import type { AnimePreviewDto } from './series.dto.js';
import { ANILIST_CLIENT } from './series.providers.js';
import type { AniListPort } from './series.providers.js';

/** The web app's add dialog asks for 10 results (task T2.2 / contracts `GET /metadata/search`). */
export const METADATA_SEARCH_LIMIT = DEFAULT_SEARCH_LIMIT;

/** T42: the route's ceiling — type-ahead slices 8 of the 10, so both share one cache entry. */
export const METADATA_SEARCH_MAX_LIMIT = 20;

/** One search answer: the `AnimeMetadata` DTO plus the ranking number (T42). */
export interface MetadataSearchResultDto extends AnimeMetadata {
  /**
   * `tier + titleScore`: 4.x exact title, 3.x title prefix, 2.x every typed word opens a word, 1.x
   * every token, 0.x some tokens. The route sorts on it and the live proof prints it; it is not
   * stored anywhere.
   */
  matchScore: number;
}

/**
 * `GET /api/v1/metadata/search`, `/metadata/season` and `/metadata/anilist/:id`.
 *
 * Search used to be a thin AniList passthrough (T2.2); T42 makes it a small pipeline — the client
 * derives the phrase AniList can answer and owns the cache, this controller adds the local fallback
 * (stored titles/synonyms AniList's `search:` does not index) and ranks both halves. The seasonal
 * route is discovery, not refresh: it asks for the cour's popular entries and never writes. The
 * by-id route answers the preview screen, plus the local series id when the user tracks it.
 */
@Controller('api/v1/metadata')
export class MetadataController {
  private readonly logger = new Logger(MetadataController.name);
  /** T63: the per-window, disk-backed season cache. One instance per process. */
  private readonly seasons: SeasonListing;

  constructor(
    @Inject(ANILIST_CLIENT) private readonly aniList: AniListPort,
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
  ) {
    this.seasons = new SeasonListing({ source: this.aniList });
  }

  @Get('search')
  async search(
    @Query('q') query: string | undefined,
    @Query('limit') limitRaw: string | undefined,
  ): Promise<MetadataSearchResultDto[]> {
    const term = query ?? '';
    const tokens = tokenizeQuery(term);
    if (tokens.length === 0) return [];

    const limit = parseLimit(limitRaw, METADATA_SEARCH_LIMIT, METADATA_SEARCH_MAX_LIMIT);

    // The remote page is the relevance authority; the local fallback only fills terms it misses.
    // A database failure degrades the answer to the AniList half instead of failing the search.
    const remote = await this.aniList.search(term, limit);
    const local = await this.localFallback(tokens);

    return rankSearchResults(
      remote,
      local.map((series) => localSeriesToMetadata(series)),
      term,
      limit,
    ).map(toSearchResult);
  }

  /**
   * `GET /api/v1/metadata/season?season=&year=&limit=&page=&refresh=` — the cour, page by page.
   *
   * Without arguments the current calendar cour is answered (`currentSeason`), which is also the
   * default the browser uses before the library read supplies the year the tracker is watching; a
   * season name outside AniList's vocabulary is a 400, never an empty AniList query.
   *
   * T63: **`page`** answers one page of a cour (`x-season-has-next` drives the lazy loading),
   * **per-window caching** (1 day current, 15 min future, 3 days past) lives in `SeasonListing`,
   * keyed by `season:year:page:perPage`, and the headers are its proof; **`refresh=1`** reads past
   * the cache and replaces the stored page. The payload stays `AnimeMetadata[]`: the headers,
   * written by the `SEASON_HEADERS` table, are the only new surface.
   */
  @Get('season')
  async season(
    @Query('season') seasonRaw: string | undefined,
    @Query('year') yearRaw: string | undefined,
    @Query('limit') limitRaw: string | undefined,
    @Query('page') pageRaw: string | undefined,
    @Query('refresh') refreshRaw: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AnimeMetadata[]> {
    const fallback = currentSeason();
    const answer = await this.seasons.page({
      season: readSeason(seasonRaw, fallback.season),
      year: readYear(yearRaw, fallback.year),
      perPage: parseLimit(limitRaw, DEFAULT_SEASONAL_LIMIT, MAX_SEASONAL_LIMIT),
      page: parsePage(pageRaw),
      refresh: parseFlag(refreshRaw),
    });
    writeSeasonHeaders(response, answer);
    return answer.entries;
  }

  @Get('anilist/:id')
  async getAniListEntry(@Param('id') id: string): Promise<AnimePreviewDto> {
    const anilistId = parsePositiveInteger(id);

    let media: AnimeMetadata | null;
    try {
      media = await this.aniList.getById(anilistId);
    } catch (error) {
      if (
        error instanceof AniListUnavailableError ||
        error instanceof AniListRequestError ||
        error instanceof AniListResponseError
      ) {
        throw new BadGatewayException({ error: 'anilist_unavailable' });
      }
      throw error;
    }

    if (media === null) throw new NotFoundException({ error: 'anilist_not_found' });

    const tracked = await this.seriesRepo.findByAnilistId(anilistId);
    return { ...media, trackedSeriesId: tracked?.id ?? null };
  }

  /** Stored titles/synonyms, capped and never fatal: the remote half is still a valid answer. */
  private async localFallback(tokens: readonly string[]): Promise<Series[]> {
    try {
      return await this.seriesRepo.searchTitles(tokens, SEARCH_CANDIDATE_CAP);
    } catch (error) {
      this.logger.warn(
        `local title search failed, answering from AniList only: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return [];
    }
  }
}

/**
 * The response headers of the seasonal route (T63), one row per header, each reading its proof out
 * of the answer; a row answering `undefined` is not written, which is how `x-season-total` stays
 * absent when AniList did not count the cour.
 */
const SEASON_HEADERS: readonly [string, (answer: SeasonPageAnswer) => string | undefined][] = [
  ['x-season-window', (answer) => answer.cache.window],
  ['x-season-cache', (answer) => (answer.cache.hit ? 'hit' : 'miss')],
  ['x-season-cache-age-ms', (answer) => String(Math.max(0, answer.cache.ageMs))],
  ['x-season-cache-ttl-ms', (answer) => String(answer.cache.ttlMs)],
  ['x-season-page', (answer) => String(answer.pageInfo.page)],
  ['x-season-per-page', (answer) => String(answer.pageInfo.perPage)],
  ['x-season-has-next', (answer) => String(answer.pageInfo.hasNextPage)],
  [
    'x-season-total',
    (answer) => (answer.pageInfo.total === null ? undefined : String(answer.pageInfo.total)),
  ],
];

const writeSeasonHeaders = (response: Response, answer: SeasonPageAnswer): void => {
  for (const [name, read] of SEASON_HEADERS) {
    const value = read(answer);
    if (value !== undefined) response.setHeader(name, value);
  }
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

const toSearchResult = (ranked: RankedAnime): MetadataSearchResultDto => ({
  ...ranked.media,
  matchScore: Math.round(ranked.matchScore * 1000) / 1000,
});

/** `limit` is a convenience, not a contract: a bad or negative value falls back to the default and
 * a value past the ceiling is clamped, so a client can never ask for more than the route promises. */
function parseLimit(raw: string | undefined, fallback: number, max: number): number {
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

/** Positive integer path segment; `12abc` and `0` are both a 400, never an AniList call. */
const parsePositiveInteger = (raw: string): number => {
  if (!/^\d+$/.test(raw)) throw new BadRequestException({ error: 'invalid_id' });
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new BadRequestException({ error: 'invalid_id' });
  }
  return parsed;
};
