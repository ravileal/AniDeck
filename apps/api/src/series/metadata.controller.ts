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
} from '../metadata/index.js';
import type { AnimeMetadata, RankedAnime } from '../metadata/index.js';
import type { AnimePreviewDto } from './series.dto.js';
import { ANILIST_CLIENT } from './series.providers.js';
import type { AniListPort } from './series.providers.js';

/** The web app's add dialog asks for 10 results (task T2.2 / contracts `GET /metadata/search`). */
export const METADATA_SEARCH_LIMIT = DEFAULT_SEARCH_LIMIT;

/** T42: the route's ceiling. Type-ahead asks for 8 of the 10 by slicing the answer, so a suggestion
 * and the full search share one cache entry instead of paying two AniList calls. */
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
 * `GET /api/v1/metadata/search?q=&limit=` and `GET /api/v1/metadata/season?season=&year=&limit=`.
 *
 * The search used to be a thin AniList passthrough (T2.2). T42 turns it into a small pipeline:
 * the client derives the phrase AniList can answer and owns the cache; this controller adds the
 * local fallback (stored titles/synonyms AniList's `search:` does not index) and ranks both halves
 * with `rankSearchResults`. A tracked row that already carries a synonym is a legitimate answer —
 * the preview screen then offers "Abrir na biblioteca" instead of "add".
 *
 * The seasonal route is discovery, not refresh: `airing/scan` only revisits series the tracker
 * already has, while this one asks AniList for the cour's popular entries and never writes.
 *
 * `GET /api/v1/metadata/anilist/:id` (task T9.16) answers one entry plus the local series id when
 * the user already tracks it, so the preview screen knows whether to offer "add" or "open". The
 * repository lookup is a single indexed read; the AniList metadata itself is cached by T2.1.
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
   * default the browser uses before the library read supplies the year the tracker is watching.
   * A season name that is not AniList's vocabulary is a 400, never an empty AniList query.
   *
   * T63 — three things this route gained, and why:
   *
   * - **`page`**: a cour does not fit in one `perPage` (117 entries for FALL 2026 at 50 a page), so
   *   the answer is one page of it and `x-season-has-next` says whether there is another. That is
   *   what makes the whole cour reachable from the screen's lazy loading.
   * - **per-window caching** (1 day current, 15 min future, 3 days past): `SeasonListing` owns it,
   *   on disk, keyed by `season:year:page:perPage`. The headers are the proof, not a claim:
   *   `x-season-cache` (`hit`/`miss`), `x-season-cache-age-ms`, `x-season-cache-ttl-ms` and
   *   `x-season-window` (`current`/`future`/`past`).
   * - **`refresh=1`**: read past the cache and replace the stored page with the fresh answer.
   *
   * The payload stays `AnimeMetadata[]` — every existing caller (the desktop Temporada tab, the side
   * column) keeps working unchanged; only the headers are new.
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

    const seasonValue = seasonRaw?.trim() ?? '';
    const season = seasonValue === '' ? fallback.season : seasonValue.toUpperCase();
    if (!isMediaSeason(season)) {
      throw new BadRequestException({ error: 'invalid_season' });
    }

    const yearValue = yearRaw?.trim() ?? '';
    const year = yearValue === '' ? fallback.year : parseSeasonYear(yearValue);
    const limit = parseLimit(limitRaw, DEFAULT_SEASONAL_LIMIT, MAX_SEASONAL_LIMIT);

    const answer = await this.seasons.page({
      season,
      year,
      perPage: limit,
      page: parsePage(pageRaw),
      refresh: parseFlag(refreshRaw),
    });

    response.setHeader('x-season-window', answer.cache.window);
    response.setHeader('x-season-cache', answer.cache.hit ? 'hit' : 'miss');
    response.setHeader('x-season-cache-age-ms', String(Math.max(0, answer.cache.ageMs)));
    response.setHeader('x-season-cache-ttl-ms', String(answer.cache.ttlMs));
    response.setHeader('x-season-page', String(answer.pageInfo.page));
    response.setHeader('x-season-per-page', String(answer.pageInfo.perPage));
    response.setHeader('x-season-has-next', answer.pageInfo.hasNextPage ? 'true' : 'false');
    if (answer.pageInfo.total !== null) {
      response.setHeader('x-season-total', String(answer.pageInfo.total));
    }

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

const toSearchResult = (ranked: RankedAnime): MetadataSearchResultDto => ({
  ...ranked.media,
  matchScore: Math.round(ranked.matchScore * 1000) / 1000,
});

/**
 * `limit` is a convenience, not a contract to fail on: a non-numeric or negative value falls back
 * to the default and a value past the ceiling is clamped, so a client can never ask the route for
 * more than it promises (or for zero results by sending `limit=0`).
 */
function parseLimit(raw: string | undefined, fallback: number, max: number): number {
  const value = raw?.trim() ?? '';
  if (value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), 1), max);
}

/** Hard stop for the page index: AniList caps a cour well below this, and the key is a string. */
const MAX_SEASON_PAGE = 500;

/**
 * `page` is 1-based and forgiving like `limit`: a blank/non-numeric value is page 1, and an absurd
 * index is clamped, so a broken URL still answers the first page instead of a 400.
 */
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
