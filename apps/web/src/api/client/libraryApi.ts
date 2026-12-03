import { asCreatedSeries } from './created';
import { withQuery } from './core';
import type { RequestOptions } from './core';
import { get, segment, send } from './verbs';
import type {
  AddSeriesInput,
  DeleteSeriesQuery,
  DownloadAllResultDTO,
  EpisodeDTO,
  EpisodeDownloadDTO,
  ListEpisodesQuery,
  ListReleasesQuery,
  ListSeriesQuery,
  ReleaseDTO,
  SeriesDTO,
  SeriesDetailDTO,
  UpdateSeriesInput,
} from '../types';

/** The library's routes: the series resource, its episodes and its releases. */

export const libraryApi = {
  listSeries(query: ListSeriesQuery = {}, options: RequestOptions = {}): Promise<SeriesDTO[]> {
    return get<SeriesDTO[]>(withQuery('/api/v1/series', { ...query }), options);
  },

  getSeries(id: number, options: RequestOptions = {}): Promise<SeriesDetailDTO> {
    return get<SeriesDetailDTO>(`/api/v1/series/${segment(id)}`, options);
  },

  addSeries(input: AddSeriesInput, options: RequestOptions = {}): Promise<SeriesDTO> {
    return send<SeriesDTO>('POST', '/api/v1/series', input, options).then(asCreatedSeries);
  },

  updateSeries(
    id: number,
    input: UpdateSeriesInput,
    options: RequestOptions = {},
  ): Promise<SeriesDTO> {
    return send<SeriesDTO>('PATCH', `/api/v1/series/${segment(id)}`, input, options);
  },

  deleteSeries(
    id: number,
    query: DeleteSeriesQuery = {},
    options: RequestOptions = {},
  ): Promise<void> {
    return send<void>(
      'DELETE',
      withQuery(`/api/v1/series/${segment(id)}`, { deleteFiles: query.deleteFiles }),
      undefined,
      options,
    );
  },

  /**
   * `POST /api/v1/series/:id/download-all` (T9.18): one refresh for the whole series, then the
   * queue gains the best release of every episode without a file. Answers the report (200).
   */
  downloadAllEpisodes(id: number, options: RequestOptions = {}): Promise<DownloadAllResultDTO> {
    return send<DownloadAllResultDTO>(
      'POST',
      `/api/v1/series/${segment(id)}/download-all`,
      undefined,
      options,
    );
  },

  listEpisodes(
    seriesId: number,
    query: ListEpisodesQuery = {},
    options: RequestOptions = {},
  ): Promise<EpisodeDTO[]> {
    return get<EpisodeDTO[]>(
      withQuery(`/api/v1/series/${segment(seriesId)}/episodes`, { ...query }),
      options,
    );
  },

  /**
   * `GET /api/v1/series/:id/episodes/:season/:number/download` (T9.17): the queue row that covers
   * the episode, its torrent and the imported file. A 404 `no_download` is an `ApiError`.
   */
  getEpisodeDownload(
    seriesId: number,
    season: number,
    number: number,
    options: RequestOptions = {},
  ): Promise<EpisodeDownloadDTO> {
    return get<EpisodeDownloadDTO>(
      `/api/v1/series/${segment(seriesId)}/episodes/${segment(season)}/${segment(number)}/download`,
      options,
    );
  },

  listReleases(
    seriesId: number,
    query: ListReleasesQuery = {},
    options: RequestOptions = {},
  ): Promise<ReleaseDTO[]> {
    return get<ReleaseDTO[]>(
      withQuery(`/api/v1/series/${segment(seriesId)}/releases`, { ...query }),
      options,
    );
  },
};
