import { withQuery } from './core';
import type { RequestOptions } from './core';
import { requestWithHeaders } from './http';
import { get, segment, send } from './verbs';
import type {
  AnimeMetadataDTO,
  MetadataSearchResultDTO,
  AnimePreviewDTO,
  ConfigResponseDTO,
  DownloadCompletedPayload,
  CompletionOutcomeDTO,
  HealthResponseDTO,
  SeasonalAnimeQuery,
} from '../types';

/**
 * The shell's reads (health, config), the metadata routes and the one contract event.
 */

export const metaApi = {
  health(options: RequestOptions = {}): Promise<HealthResponseDTO> {
    return get<HealthResponseDTO>('/health', options);
  },

  config(options: RequestOptions = {}): Promise<ConfigResponseDTO> {
    return get<ConfigResponseDTO>('/config', options);
  },

  searchMetadata(
    query: string,
    options: RequestOptions = {},
    limit?: number,
  ): Promise<MetadataSearchResultDTO[]> {
    return get<MetadataSearchResultDTO[]>(
      withQuery('/api/v1/metadata/search', { q: query, limit }),
      options,
    );
  },

  /**
   * `GET /api/v1/metadata/season?season=&year=&limit=` (T42) — the current cour's popular
   * entries. The api caches each page for its *window* (T63: 1 day current, 15 min future, 3 days
   * past); the browser sends the season the library is watching so the column and the grid
   * describe the same cour.
   */
  seasonalMetadata(
    query: SeasonalAnimeQuery = {},
    options: RequestOptions = {},
  ): Promise<AnimeMetadataDTO[]> {
    return get<AnimeMetadataDTO[]>(
      withQuery('/api/v1/metadata/season', {
        season: query.season,
        year: query.year,
        limit: query.limit,
        page: query.page,
        refresh: query.refresh,
      }),
      options,
    );
  },

  /**
   * `GET /api/v1/metadata/season` with the paging verdict (T63) — one page of a cour and whether
   * the cour continues.
   *
   * `hasNext` comes from the route's `x-season-has-next` header and *not* from "the page came back
   * short": a cour whose length is an exact multiple of the page size would otherwise cost one
   * empty request (and one cached empty answer) before the screen could say "end of season". A
   * response without the header (an api older than the screen) falls back to that guess.
   */
  async seasonalMetadataPage(
    query: SeasonalAnimeQuery = {},
    options: RequestOptions = {},
  ): Promise<{ entries: AnimeMetadataDTO[]; hasNext: boolean }> {
    const answer = await requestWithHeaders<AnimeMetadataDTO[]>(
      withQuery('/api/v1/metadata/season', {
        season: query.season,
        year: query.year,
        limit: query.limit,
        page: query.page,
        refresh: query.refresh,
      }),
      options,
    );
    const entries = Array.isArray(answer.body) ? answer.body : [];
    const header = answer.headers.get('x-season-has-next');
    const limit = query.limit ?? entries.length;
    return {
      entries,
      hasNext: header === null ? entries.length >= limit && entries.length > 0 : header === 'true',
    };
  },

  /**
   * `GET /api/v1/metadata/anilist/:id` (T9.16): one entry with its relations and the local series
   * id when tracked. 404/502 arrive as `ApiError`, so the screen can distinguish them by status.
   */
  getAnimePreview(id: number, options: RequestOptions = {}): Promise<AnimePreviewDTO> {
    return get<AnimePreviewDTO>(`/api/v1/metadata/anilist/${segment(id)}`, options);
  },

  /**
   * Consumes the hub payload verbatim. The web UI never calls this in normal use; it is typed here
   * because it is part of the frozen contract and the sandbox/E2E tooling drives it.
   */
  ingestDownloadCompleted(
    payload: DownloadCompletedPayload,
    options: RequestOptions = {},
  ): Promise<CompletionOutcomeDTO> {
    return send<CompletionOutcomeDTO>(
      'POST',
      '/api/v1/events/download.completed',
      payload,
      options,
    );
  },
};
