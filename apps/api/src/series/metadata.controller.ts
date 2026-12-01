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
  localSeriesToMetadata,
  rankSearchResults,
  SeasonListing,
  tokenizeQuery,
  type AnimeMetadata,
  type RankedAnime,
  type SeasonPageAnswer,
} from '../metadata/index.js';
import { parseLimit, readSeasonQuery } from './metadata.query.js';
import type { SeasonQuery } from './metadata.query.js';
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
    @Query() query: SeasonQuery,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AnimeMetadata[]> {
    const answer = await this.seasons.page(readSeasonQuery(query));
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

const toSearchResult = (ranked: RankedAnime): MetadataSearchResultDto => ({
  ...ranked.media,
  matchScore: Math.round(ranked.matchScore * 1000) / 1000,
});

/** Positive integer path segment; `12abc` and `0` are both a 400, never an AniList call. */
const parsePositiveInteger = (raw: string): number => {
  if (!/^\d+$/.test(raw)) throw new BadRequestException({ error: 'invalid_id' });
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new BadRequestException({ error: 'invalid_id' });
  }
  return parsed;
};
