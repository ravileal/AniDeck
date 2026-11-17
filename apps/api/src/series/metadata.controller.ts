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
} from '@nestjs/common';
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

  constructor(
    @Inject(ANILIST_CLIENT) private readonly aniList: AniListPort,
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
  ) {}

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
   * `GET /api/v1/metadata/season?season=&year=&limit=` — the "Lançando agora" column (T42).
   *
   * Without arguments the current calendar cour is answered (`currentSeason`), which is also the
   * default the browser uses before the library read supplies the year the tracker is watching.
   * A season name that is not AniList's vocabulary is a 400, never an empty AniList query.
   */
  @Get('season')
  async season(
    @Query('season') seasonRaw: string | undefined,
    @Query('year') yearRaw: string | undefined,
    @Query('limit') limitRaw: string | undefined,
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

    return this.aniList.season(season, year, limit);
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
