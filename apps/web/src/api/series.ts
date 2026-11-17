import { api, request } from './client';
import type { RequestOptions } from './client';
import type {
  AnimeMetadataDTO,
  AnimePreviewDTO,
  DownloadAllResultDTO,
  EpisodeDTO,
  EpisodeProgressDTO,
  MediaSeason,
  SeriesDTO,
  SeriesDetailDTO,
} from './types';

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

/** `GET /api/v1/metadata/search?q=` — the ranked search for the library and the TV overlay. */
export const searchAnime = (
  query: string,
  options: RequestOptions = {},
): Promise<AnimeMetadataDTO[]> => api.searchMetadata(query, options);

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

/** `GET /api/v1/metadata/anilist/:id` — one entry plus its relations and local id (T9.16). */
export const fetchAnimePreview = (
  anilistId: number,
  options: RequestOptions = {},
): Promise<AnimePreviewDTO> => api.getAnimePreview(anilistId, options);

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

/**
 * `POST /api/v1/series` — materialises the series and its episodes on the api side (T20.2).
 * `mode` is the only intent the library sends: `all` sweeps the backlog, `future` follows the
 * airing scan and `none` leaves the series unmonitored.
 */
export type AddMode = 'all' | 'future' | 'none';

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
 * What removing a row means for the disk (T44).
 *
 * `false` (the default) removes the configured row and the episode bookkeeping and never unlinks a
 * file. `true` is the explicit "and take the files" the card's removal dialog asks for, which the
 * api serves with the same route plus `deleteFiles=true`.
 */
export type RemoveSeriesOptions = RequestOptions & { deleteFiles?: boolean };

/**
 * `DELETE /api/v1/series/:id?deleteFiles=` (T26.4, T44) — removes the tracked row and its queue
 * bookkeeping. `deleteFiles` is always spelled out at the call site instead of relying on the api
 * default, so neither the mode dialog nor the card's removal dialog can silently choose the disk for
 * the user.
 */
export const removeSeries = (
  id: number,
  { deleteFiles = false, ...options }: RemoveSeriesOptions = {},
): Promise<void> => api.deleteSeries(id, { deleteFiles }, options);

const episodePath = (seriesId: number, season: number, number: number): string =>
  `/api/v1/series/${encodeURIComponent(String(seriesId))}/episodes/${encodeURIComponent(
    String(season),
  )}/${encodeURIComponent(String(number))}`;

const patchEpisode = (
  seriesId: number,
  season: number,
  number: number,
  body: { monitored?: boolean; watched?: boolean },
  options: RequestOptions = {},
): Promise<EpisodeDTO> =>
  request<EpisodeDTO>(episodePath(seriesId, season, number), {
    ...options,
    method: 'PATCH',
    body: JSON.stringify(body),
  });

/**
 * `PATCH /api/v1/series/:id/episodes/:season/:number` — the episode's monitor flag (T20.1, T45).
 * The answer is the re-read row, so the caller gets the derived status (`ready`/`untracked`/…).
 */
export const patchEpisodeMonitored = (
  seriesId: number,
  season: number,
  number: number,
  monitored: boolean,
  options: RequestOptions = {},
): Promise<EpisodeDTO> => patchEpisode(seriesId, season, number, { monitored }, options);

/** The spelling the series screen has always used; kept so callers do not churn. */
export const setEpisodeMonitored = patchEpisodeMonitored;

/**
 * `PATCH …/episodes/:season/:number` with `{watched}` (T45). The marker is a server fact, never
 * `localStorage`: it survives a reload and is available for an episode that has no file at all.
 */
export const patchEpisodeWatched = (
  seriesId: number,
  season: number,
  number: number,
  watched: boolean,
  options: RequestOptions = {},
): Promise<EpisodeDTO> => patchEpisode(seriesId, season, number, { watched }, options);

/**
 * The one "assistido" answer the row uses (T45): the user's marker, or the player's own watched
 * verdict once the remaining-15% rule is met. A row with neither is unwatched.
 */
export const isEpisodeWatched = (
  episode: Pick<EpisodeDTO, 'hasFile' | 'watched' | 'progress'>,
): boolean => episode.watched === true || episode.progress?.watched === true;

/**
 * The row's resume timing (T45): how long is left, never a percentage and never a claim about a
 * file that is gone. `null` when there is nothing to resume — no file, no progress, or an episode
 * the user/player already considers watched (the watched icon says that instead).
 */
export const episodeProgressLabel = (
  episode: Pick<EpisodeDTO, 'hasFile' | 'watched' | 'progress'>,
): string | null => {
  if (!episode.hasFile) return null;
  if (isEpisodeWatched(episode)) return null;

  const progress: EpisodeProgressDTO | null | undefined = episode.progress;
  if (progress === null || progress === undefined) return null;
  if (!Number.isFinite(progress.positionSeconds) || !Number.isFinite(progress.durationSeconds)) {
    return null;
  }
  if (progress.durationSeconds <= 0) return null;

  const remaining = progress.durationSeconds - progress.positionSeconds;
  if (remaining <= 0) return null;
  const minutes = Math.max(1, Math.ceil(remaining / 60));
  return minutes === 1 ? 'Falta 1 min' : `Faltam ${minutes} min`;
};

/** How much of the season the user has watched, or `null` when nothing is watched yet (T45). */
export const seriesWatchProgress = (
  episodes: readonly Pick<EpisodeDTO, 'hasFile' | 'watched' | 'progress'>[],
): { watched: number; total: number; label: string } | null => {
  if (episodes.length === 0) return null;
  const watched = episodes.filter(isEpisodeWatched).length;
  if (watched === 0) return null;
  const total = episodes.length;
  return {
    watched,
    total,
    label: `${watched} de ${total} ${total === 1 ? 'assistido' : 'assistidos'}`,
  };
};

/**
 * `DELETE /api/v1/series/:id/episodes/:season/:number/file` (T20.1, T44) — unlinks the imported file,
 * deletes the `episode_files` row and clears the episode's `has_file`. 204, so the promise resolves
 * to `undefined`.
 *
 * The route answers the same `204` for a file that is already gone (ENOENT counts as removed), which
 * is why the screen offers it for **any** episode with a file instead of only for the status the api
 * happens to derive: the call is idempotent, and a row whose two fields disagree is not a reason to
 * hide the only way to delete the episode the user asked to delete.
 */
export const deleteEpisodeFile = (
  seriesId: number,
  season: number,
  number: number,
  options: RequestOptions = {},
): Promise<void> =>
  request<void>(`${episodePath(seriesId, season, number)}/file`, {
    ...options,
    method: 'DELETE',
  });

/** Fields shared by `SeriesDTO` and `AnimeMetadataDTO` that build the one-line summary. */
export interface TitleMeta {
  format: string | null;
  year: number | null;
  episodesTotal: number | null;
}

/** Formats whose releases are episodes of a season (T14.2; mirrors the api's `EPISODIC_FORMATS`). */
export const EPISODIC_FORMATS: ReadonlySet<string> = new Set([
  'TV',
  'TV_SHORT',
  'ONA',
  'OVA',
  'SPECIAL',
]);

/**
 * `true` when the entry is an episode-carrying series, so the rules preview can simulate the
 * automatic download of one episode. A film (`MOVIE`), a music video and an unclassified entry
 * answer `false`: there is no episode to choose.
 */
export const isEpisodicFormat = (format: string | null | undefined): boolean => {
  if (typeof format !== 'string') return false;
  return EPISODIC_FORMATS.has(format.trim().toUpperCase());
};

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
 * The same three facts in the short form a poster card shows under the title: `TV · 2018 · 13 eps`.
 * Only the gallery uses it; the detail screen and the add dialog keep the spelled-out
 * `titleMetaLabel`, because there the words have room. The separator stays a plain `·` — the kit
 * turns it into a real dot on the card's line.
 */
export const titleMetaCardLabel = ({ format, year, episodesTotal }: TitleMeta): string => {
  const mediaFormat = format === null || format.trim() === '' ? 'Formato desconhecido' : format;
  const releaseYear = year === null ? 'ano desconhecido' : String(year);
  const episodes =
    episodesTotal === null
      ? 'episódios desconhecidos'
      : `${episodesTotal} ${episodesTotal === 1 ? 'ep' : 'eps'}`;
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
