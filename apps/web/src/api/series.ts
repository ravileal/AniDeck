import { api } from './client';
import type { RequestOptions } from './client';
import type { AnimeMetadataDTO, SeriesDTO } from './types';

/**
 * Series/metadata data access for the library and the add dialog (task T7.2).
 *
 * Thin by design: the endpoints, the `ApiError` normalisation and the 8 s budget already live in
 * `client.ts`; this module only names the four calls the screens need and keeps the pure
 * presentation helpers (initials, `format · year · episodes`) next to them so both the card and
 * the search row render the same words.
 */

/** `GET /api/v1/series` — every tracked series, optionally filtered by `monitored`. */
export const fetchSeries = (options: RequestOptions = {}): Promise<SeriesDTO[]> =>
  api.listSeries({}, options);

/** `GET /api/v1/metadata/search?q=` — AniList passthrough for the add dialog. */
export const searchAnime = (
  query: string,
  options: RequestOptions = {},
): Promise<AnimeMetadataDTO[]> => api.searchMetadata(query, options);

/** `POST /api/v1/series` — materialises the series and its episodes on the api side. */
export const addAnime = (anilistId: number, options: RequestOptions = {}): Promise<SeriesDTO> =>
  api.addSeries({ anilistId }, options);

/** `PATCH /api/v1/series/:id` — the one field the library toggle owns. */
export const setSeriesMonitored = (
  id: number,
  monitored: boolean,
  options: RequestOptions = {},
): Promise<SeriesDTO> => api.updateSeries(id, { monitored }, options);

/** Fields shared by `SeriesDTO` and `AnimeMetadataDTO` that build the one-line summary. */
export interface TitleMeta {
  format: string | null;
  year: number | null;
  episodesTotal: number | null;
}

/**
 * `format · year · episodes`, e.g. `TV · 2018 · 13 episódios`. Missing values are spelled out
 * instead of printed as `null`: the card and the search row are the only place the user sees
 * AniList's incomplete records.
 */
export const titleMetaLabel = ({ format, year, episodesTotal }: TitleMeta): string => {
  const mediaFormat = format === null || format.trim() === '' ? 'Formato desconhecido' : format;
  const releaseYear = year === null ? 'ano desconhecido' : String(year);
  const episodes =
    episodesTotal === null
      ? 'episódios desconhecidos'
      : `${episodesTotal} ${episodesTotal === 1 ? 'episódio' : 'episódios'}`;
  return [mediaFormat, releaseYear, episodes].join(' · ');
};

/**
 * Cover fallback: the first letter of up to two words (`Yagate Kimi ni Naru` → `YK`). Empty titles
 * become `?` so the placeholder never renders an empty box.
 */
export const titleInitials = (title: string): string => {
  const words = title
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '');
  const initials = words
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('');
  return initials === '' ? '?' : initials.toUpperCase();
};
