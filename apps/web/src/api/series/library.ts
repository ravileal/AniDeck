import { api, request, withQuery } from '../client';
import type { RequestOptions } from '../client';
import type {
  AnimeMetadataDTO,
  AnimePreviewDTO,
  DownloadAllResultDTO,
  RemoveSeriesResultDTO,
  SeriesDTO,
  SeriesDetailDTO,
} from '../types';

/**
 * The library's own routes: the list, the add dialog, the tracking flags and the removal (T7.2,
 * T42, T20.2, T26.4, T44, T49).
 *
 * Thin by design: the endpoints, the `ApiError` normalisation and the 8 s budget already live in
 * `client.ts`; this module only names the calls the screens need.
 */

/** `GET /api/v1/series` — every tracked series, optionally filtered by `monitored`. */
export const fetchSeries = (options: RequestOptions = {}): Promise<SeriesDTO[]> =>
  api.listSeries({}, options);

/** `GET /api/v1/metadata/search?q=` — the ranked search for the library and the TV overlay. */
export const searchAnime = (
  query: string,
  options: RequestOptions = {},
): Promise<AnimeMetadataDTO[]> => api.searchMetadata(query, options);

/** `GET /api/v1/metadata/anilist/:id` — one entry plus its relations and local id (T9.16). */
export const fetchAnimePreview = (
  anilistId: number,
  options: RequestOptions = {},
): Promise<AnimePreviewDTO> => api.getAnimePreview(anilistId, options);

/**
 * `POST /api/v1/series` — materialises the series and its episodes on the api side (T20.2).
 * `mode` is the only intent the library sends: `all` sweeps the backlog, `future` follows the
 * airing scan and `none` leaves the series unmonitored.
 */
export type AddMode = 'all' | 'future' | 'none';

/**
 * `POST /api/v1/series` — add by AniList id with an explicit mode (T42).
 *
 * The mode is required: the preview asks the user which of the three consequences they want, so
 * the api must never fall back to its "monitor and sweep the whole backlog" default because a
 * caller forgot to choose.
 */
export const addAnimeToLibrary = (
  anilistId: number,
  mode: AddMode,
  options: RequestOptions = {},
): Promise<SeriesDTO> => api.addSeries({ anilistId, mode }, options);

/** The spelling the library screen has always used; kept so callers do not churn. */
export const addAnime = (
  anilistId: number,
  mode: AddMode,
  options: RequestOptions = {},
): Promise<SeriesDTO> => api.addSeries({ anilistId, mode }, options);

/** `POST /api/v1/series/:id/download-all` — the bulk download report (T9.18). */
export const downloadAllEpisodes = (
  id: number,
  options: RequestOptions = {},
): Promise<DownloadAllResultDTO> => api.downloadAllEpisodes(id, options);

/** `PATCH /api/v1/series/:id` — the one field the library toggle owns. */
export const setSeriesMonitored = (
  id: number,
  monitored: boolean,
  options: RequestOptions = {},
): Promise<SeriesDTO> => api.updateSeries(id, { monitored }, options);

/**
 * `GET /api/v1/series/:id` — the season's episodes plus the series row (T26.4). The mode modal
 * owns this read: only the episode list can tell "nothing downloaded yet" from "some downloaded",
 * which is what decides between `download-all` and `download-rest`.
 */
export const fetchSeriesDetail = (
  id: number,
  options: RequestOptions = {},
): Promise<SeriesDetailDTO> => api.getSeries(id, options);

/**
 * `PATCH /api/v1/series/:id` with both mode flags at once (T26.4). `monitored` decides whether the
 * airing scan keeps looking for new episodes, `autoDownload` whether a found one is queued; the
 * library's mode modal always sets both, because the api's `future` mode is exactly the pair
 * `true/true` and `none` is `false/false`.
 */
export const setSeriesTracking = (
  id: number,
  flags: { monitored: boolean; autoDownload: boolean },
  options: RequestOptions = {},
): Promise<SeriesDTO> => api.updateSeries(id, { ...flags }, options);

/**
 * What removing a row means for the disk (T44, T49).
 *
 * `false` (the default) removes the configured row and the episode bookkeeping and never unlinks a
 * file. `true` is the explicit "and take the files" the card's removal dialog asks for, which the
 * api serves with the same route plus `deleteFiles=true`.
 */
export type RemoveSeriesOptions = RequestOptions & { deleteFiles?: boolean };

/**
 * The removal's file count, read defensively: an api deployed before T49 answers the old `204`
 * with no body at all, and that must read as "no file was deleted", never as a crash.
 */
const deletedFilesOf = (body: unknown): number => {
  if (typeof body !== 'object' || body === null) return 0;
  const value = (body as { deletedFiles?: unknown }).deletedFiles;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
};

/**
 * `DELETE /api/v1/series/:id?deleteFiles=` (T26.4, T44, T49) — removes the tracked row and its
 * queue bookkeeping, and answers how many library files the removal unlinked.
 *
 * `deleteFiles` is always spelled out at the call site instead of relying on the api default, so
 * neither the mode dialog nor the card's removal dialog can silently choose the disk for the user.
 * The count is what lets the screen say "3 arquivos apagados" instead of hiding the outcome (T49).
 */
export const removeSeries = async (
  id: number,
  { deleteFiles = false, ...options }: RemoveSeriesOptions = {},
): Promise<RemoveSeriesResultDTO> => {
  const body = await request<unknown>(
    withQuery(`/api/v1/series/${encodeURIComponent(String(id))}`, { deleteFiles }),
    { ...options, method: 'DELETE' },
  );
  return { deletedFiles: deletedFilesOf(body) };
};
