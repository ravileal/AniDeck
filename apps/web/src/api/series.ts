import { ApiError, api, request, toApiError, withQuery } from './client';
import type { RequestOptions } from './client';
import { grabRelease } from './queue';
import { getPlayback } from './playback';
import { fetchEpisodeOptions } from './releases';
import type {
  AnimeMetadataDTO,
  AnimePreviewDTO,
  DownloadAllResultDTO,
  EpisodeDTO,
  EpisodeProgressDTO,
  MediaSeason,
  PlaybackDTO,
  QueueItemDTO,
  ReleaseDTO,
  RemoveSeriesResultDTO,
  SeriesDTO,
  SeriesDetailDTO,
  TorrentProgressDTO,
  WatchEpisodeDTO,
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

/**
 * How many entries the TV season screen asks for per page (T63): the api's ceiling, which is
 * AniList's own `perPage` maximum. A cour of 117 entries is three pages, not one.
 */
export const TV_SEASON_DISCOVERY_LIMIT = 50;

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

/**
 * One page of a cour plus "is there more" (T63) — what the TV season screen's lazy loading walks.
 *
 * `hasNext` is the route's own answer (`x-season-has-next`), so the screen stops asking exactly
 * when the cour ends instead of guessing from a short page.
 */
export const fetchSeasonalAnimePage = (
  window: { season: MediaSeason; year: number },
  query: { page: number; limit?: number; refresh?: boolean } = { page: 1 },
  options: RequestOptions = {},
): Promise<{ entries: AnimeMetadataDTO[]; hasNext: boolean }> =>
  api.seasonalMetadataPage(
    {
      season: window.season,
      year: window.year,
      page: query.page,
      limit: query.limit ?? TV_SEASON_DISCOVERY_LIMIT,
      refresh: query.refresh,
    },
    options,
  );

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
 * `T1 · EP03` — the episode as the library speaks about it (T49).
 *
 * One label for the card's episode menu and for "Continuar assistindo": the season comes first
 * because one tracked item is one season, and the number is zero-padded to the width the episode
 * lists already use. Pure so the screens and the tests cannot drift on the exact words.
 */
export const episodeLabel = (episode: { season: number; number: number }): string =>
  `T${episode.season} · EP${String(episode.number).padStart(2, '0')}`;

/**
 * Request budget of `POST …/watch` (T71).
 *
 * The route no longer waits for the player, so a healthy answer is tens of milliseconds; the budget
 * is only a transport guard. A budget that expires is **not** an error on this route: it means the
 * api is still preparing, and the caller keeps waiting on the queue (see `watchEpisode`).
 */
export const WATCH_REQUEST_TIMEOUT_MS = 15_000;

/**
 * `POST /api/v1/series/:id/episodes/:season/:number/watch` (T37 F5, called from the card by T49):
 * "baixar e assistir". The api guarantees a queue row for the episode through the same selection
 * rule and grab path the bulk download uses, narrowed to that episode, and answers the phase of
 * that row — `preparing` — without waiting for the player (T71).
 *
 * **A timeout is an answer here.** Before T71 the call blocked on the player and outlived this
 * budget, so the screen showed "Sem conexão com o tracker" with the raw DOM abort message while the
 * server finished the add and playback worked afterwards. A budget that expires now says exactly
 * what is true — the preparation is still running — and the caller polls the queue instead of
 * painting an error.
 */
export const watchEpisode = async (
  seriesId: number,
  season: number,
  number: number,
  options: RequestOptions = {},
): Promise<WatchEpisodeDTO> => {
  try {
    return await request<WatchEpisodeDTO>(`${episodePath(seriesId, season, number)}/watch`, {
      ...options,
      method: 'POST',
      timeoutMs: options.timeoutMs ?? WATCH_REQUEST_TIMEOUT_MS,
    });
  } catch (reason: unknown) {
    if (isSubmissionTimeout(reason)) {
      return { queueItemId: null, state: 'preparing', playback: null };
    }
    throw reason;
  }
};

/**
 * `true` for the transport budget expiring — never for the caller's own abort (the screen went
 * away) and never for a 4xx/5xx the api really answered.
 */
export const isSubmissionTimeout = (reason: unknown): boolean =>
  reason instanceof ApiError && reason.status === 0 && reason.code === 'timeout';

/** What one card episode action produced: the queue row, or the api's own refusal. */
export type EpisodeDownloadOutcome =
  { ok: true; item: QueueItemDTO; release: ReleaseDTO } | { ok: false; error: ApiError };

/**
 * "Baixar" from the library card (T49): the exact chain the series page's `Baixar` runs — the
 * approved options of that one episode, then the first row of the api's order grabbed with the
 * season/episode selection that narrows a pack to the clicked file.
 *
 * The outcome is returned instead of thrown so the card can name the reason in its own surface
 * (T49's whole point: never one generic "não foi possível baixar"). An empty option list is a
 * local 404 `no_release` — the api's own code for the same fact — so both halves of the chain
 * reach the screen through one vocabulary.
 */
export const downloadEpisode = async (
  seriesId: number,
  season: number,
  number: number,
  options: RequestOptions = {},
): Promise<EpisodeDownloadOutcome> => {
  try {
    const { releases } = await fetchEpisodeOptions(seriesId, { season, episode: number }, options);
    const best = releases[0];
    if (best === undefined) {
      return {
        ok: false,
        error: new ApiError(404, 'no_release', 'Nenhum lançamento aprovado para este episódio'),
      };
    }
    const item = await grabRelease(best.id, { season, episodes: [number] }, options);
    return { ok: true, item, release: best };
  } catch (reason: unknown) {
    return { ok: false, error: toApiError(reason) };
  }
};

/**
 * The sentence a failed card action shows (T49), in the api's own vocabulary.
 *
 * The generic "não foi possível baixar" hid the four different situations the measured complaint
 * mixed together. Each of them gets its own title, and `retry` says whether pressing again is
 * worth it: `no_release` means the indexers answered without an approved row (the retry is a fresh
 * search), a blocked hash must not be retried, and a transport/hub failure is transient.
 *
 * T53 extends the table with the reasons the download actions were silently folding together:
 * `already_active` (a download really is in flight for that episode), `indexers_unavailable` and a
 * player that is off the air. The TV reads this same table through `watchStartNotice`, so one
 * reason is never two different sentences on two screens.
 */
export interface EpisodeFailureNotice {
  title: string;
  description: string;
  /** Whether "Procurar de novo" is the honest next step. */
  retry: boolean;
}

export const episodeFailureNotice = (error: ApiError): EpisodeFailureNotice => {
  switch (error.code) {
    case 'no_release':
      return {
        title: 'Nenhum lançamento aprovado',
        description:
          'Os indexadores não retornaram nenhum release aprovado para este episódio. Procure de novo para atualizar a lista.',
        retry: true,
      };
    case 'release_blocked':
      return {
        title: 'Release bloqueado',
        // The api's message carries the stored blocklist reason; printing it is the whole point.
        description: error.message,
        retry: false,
      };
    case 'already_active':
      return {
        title: 'Este episódio já está baixando',
        description:
          'A fila já tem um download deste episódio. Aguarde ele terminar ou cancele o download atual antes de pedir outro.',
        retry: false,
      };
    case 'not_monitored':
    case 'episode_unmonitored':
      return {
        title: 'Episódio desmarcado',
        description:
          'O episódio está fora do monitoramento da série. Marque o episódio e tente de novo.',
        retry: false,
      };
    case 'indexers_unavailable':
      return {
        title: 'Os indexadores não responderam',
        description:
          'A busca por lançamentos falhou: nenhum indexador respondeu. Tente de novo em instantes.',
        retry: true,
      };
    case 'player_disabled':
      return {
        title: 'O player está fora do ar',
        description:
          'O player não está habilitado nesta instalação, então o episódio não pode ser aberto agora.',
        retry: false,
      };
    case 'hub_unavailable':
      return {
        title: 'O hub não respondeu',
        description:
          'O download foi registrado, mas o hub não aceitou a publicação. Tente de novo.',
        retry: true,
      };
    case 'not_found':
      return {
        title: 'Episódio não encontrado',
        description: 'A série não tem este episódio no catálogo; recarregue a biblioteca.',
        retry: false,
      };
    default:
      break;
  }
  if (error.status === 0) {
    // T71: never the transport's own words ("signal is aborted without reason", "Failed to fetch")
    // — those said nothing the viewer could act on, and the abort one was *false* while the api
    // finished the download and playback worked afterwards.
    // `POST …/watch` never reaches this branch for a timeout: that route maps an expired budget to
    // "still preparing" instead of failing (see `watchEpisode`).
    return {
      title: 'Sem conexão com o tracker',
      description: 'A conexão com o tracker não respondeu. Tente de novo em instantes.',
      retry: true,
    };
  }
  if (error.status === 502) {
    return {
      title: 'O hub não respondeu',
      description: error.message,
      retry: true,
    };
  }
  if (error.status === 503) {
    return {
      title: 'O player está fora do ar',
      description: error.message,
      retry: false,
    };
  }
  if (error.status === 409) {
    return { title: 'Download bloqueado', description: error.message, retry: false };
  }
  return { title: 'O download não começou', description: error.message, retry: false };
};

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

/**
 * `PUT`/`DELETE`-side proof of a removal (T64).
 *
 * The golden rule of the episode controls is that the client never decides by itself that a removal
 * is over: it asks the api. The `204` of `DELETE …/file` says the write was accepted; what the
 * viewer needs is that the *episode* really has nothing left — no library file, no progress row and
 * no playback the player would still serve. This function is that question, in the same words the
 * screen prints when the answer is "not yet".
 */
export interface EpisodeRemovalTarget {
  seriesId: number;
  season: number;
  number: number;
  /** `episodes.id`, so the player can be asked about the same episode (`null`: no such route). */
  episodeId: number | null;
}

/** Why the api would not confirm a removal. Each one is a different sentence on the screen. */
export type EpisodeRemovalBlocker =
  'file_still_there' | 'progress_still_there' | 'player_still_plays' | 'unanswered';

export type EpisodeRemovalProof =
  { removed: true } | { removed: false; reason: EpisodeRemovalBlocker };

/** How many times the proof is asked for, and the pause between two asks, in ms. */
export const REMOVAL_CONFIRM_ATTEMPTS = 4;
export const REMOVAL_CONFIRM_DELAY_MS = 250;

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * A playback that can be opened right now — the same rule the TV's player uses, kept here so this
 * module has no dependency on a screen.
 */
const PLAYABLE = (playback: { enabled?: boolean; mode?: string }): boolean =>
  playback.enabled === true && playback.mode !== 'none';

/**
 * Asks the api whether a removal finished: file, progress and player session.
 *
 * `file_still_there` is final — the api writes those three facts in one transaction, so a file that
 * is still reported is not a write in flight but a removal that did not happen (the case the screen
 * must not paper over). The other three are retried for a short budget: an `ENOENT` unlink, a
 * database beat and the player's own session release are three separate machines.
 */
export const confirmEpisodeRemoval = async (
  target: EpisodeRemovalTarget,
  {
    attempts = REMOVAL_CONFIRM_ATTEMPTS,
    delayMs = REMOVAL_CONFIRM_DELAY_MS,
    signal,
  }: RequestOptions & { attempts?: number; delayMs?: number } = {},
): Promise<EpisodeRemovalProof> => {
  let verdict: EpisodeRemovalProof = { removed: false, reason: 'unanswered' };
  const budget = Math.max(1, attempts);

  for (let attempt = 0; attempt < budget; attempt += 1) {
    if (attempt > 0 && delayMs > 0) await pause(delayMs);

    let detail: SeriesDetailDTO;
    try {
      detail = await fetchSeriesDetail(target.seriesId, { signal });
    } catch {
      // A season that cannot be read is not proof of anything; the last answer stands.
      verdict = { removed: false, reason: 'unanswered' };
      continue;
    }

    const row = detail.episodes.find(
      (episode) => episode.season === target.season && episode.number === target.number,
    );
    // The row itself is gone: there is nothing left that could be played or re-downloaded from it.
    if (row === undefined) return { removed: true };
    if (row.hasFile) return { removed: false, reason: 'file_still_there' };
    if (row.progress !== null && row.progress !== undefined) {
      verdict = { removed: false, reason: 'progress_still_there' };
      continue;
    }

    if (target.episodeId === null) return { removed: true };
    try {
      const playback = await getPlayback('episode', target.episodeId, { signal });
      if (PLAYABLE(playback)) {
        verdict = { removed: false, reason: 'player_still_plays' };
        continue;
      }
    } catch {
      // A player that does not answer is not blocking by itself (T52): the file is gone, and the
      // screen already dropped the answer it held, so nothing here can be opened any more.
    }
    return { removed: true };
  }

  return verdict;
};

/**
 * What an episode accepts right now, once the api has answered about it (T67).
 *
 * Two answers are coherent, and they are mutually exclusive: a file remains and the player opens it
 * (`play`), or there is no file left and the episode can be downloaded again (`download`). Anything
 * else — a file the player will not open, a deleted file the player still serves — is `null`, and
 * `null` is exactly the state that must keep a removal indicator up: the card would be painted as a
 * dead button.
 */
export type EpisodeAction = 'play' | 'download';

export const episodeAction = (
  episode: Pick<EpisodeDTO, 'hasFile'>,
  playback: PlaybackDTO | null,
): EpisodeAction | null => {
  if (episode.hasFile !== true) return 'download';
  return playback !== null && PLAYABLE(playback) ? 'play' : null;
};

/** How many times the screen's own read is asked before the removal stops waiting for it (T67). */
export const REMOVAL_SETTLE_READS = 3;

/**
 * The episode as the screen paints it, after a removal (T67).
 *
 * The `204` of the DELETE and {@link confirmEpisodeRemoval}'s verdict are about the disk; the card is
 * only usable when the *read that feeds it* has landed, because that is the data its buttons are
 * drawn from. This is that read, asked through the caller's own loader — the same one the screen
 * paints — and answered only when the episode is coherently actionable again:
 *
 * - the row left the season → `download` (there is nothing left to play or grab);
 * - no file → `download`, the same offer the screen paints for a deleted episode;
 * - the file is still reported → `file_still_there`, a removal the api did not perform;
 * - the read never lands → `unanswered`, after {@link REMOVAL_SETTLE_READS} attempts.
 *
 * The caller keeps its removal indicator up for the whole of it and ends it on this answer, never
 * before: the window the user felt as "travado" is exactly the gap between the write's `204` and
 * this read.
 */
export interface EpisodeSettlement {
  /** What the episode accepts now; `null` when it accepts nothing yet (a failed removal). */
  action: EpisodeAction | null;
  /** Why there is no action, when there is none. */
  reason: EpisodeRemovalBlocker | null;
  /** The season the read returned (the caller paints it), or `null` when no read landed. */
  detail: SeriesDetailDTO | null;
}

export interface EpisodeSettlementTarget {
  season: number;
  number: number;
  /**
   * The playback answer the screen holds for an episode, when it holds one. A row that still has a
   * file is only actionable if that answer says the player opens it.
   */
  playbackFor?: (episode: EpisodeDTO) => PlaybackDTO | null;
}

export const awaitEpisodeAction = async (
  read: () => Promise<SeriesDetailDTO | null>,
  target: EpisodeSettlementTarget,
  attempts: number = REMOVAL_SETTLE_READS,
): Promise<EpisodeSettlement> => {
  const budget = Math.max(1, attempts);
  const playbackFor = target.playbackFor ?? ((): PlaybackDTO | null => null);
  let settlement: EpisodeSettlement = { action: null, reason: 'unanswered', detail: null };

  for (let attempt = 0; attempt < budget; attempt += 1) {
    const detail = await read();
    if (detail === null) {
      // The screen has nothing fresh to paint: asking again is the only honest answer.
      settlement = { action: null, reason: 'unanswered', detail: null };
      continue;
    }

    const episode =
      detail.episodes.find((row) => row.season === target.season && row.number === target.number) ??
      null;
    if (episode === null) return { action: 'download', reason: null, detail };

    const playback = episode.hasFile === true ? playbackFor(episode) : null;
    const action = episodeAction(episode, playback);
    if (action === null) return { action: null, reason: 'file_still_there', detail };
    return { action, reason: null, detail };
  }

  return settlement;
};

/**
 * `QueueState`s that are not a download any more: `importing` is already the copy into the library,
 * the others are settled. The ring is about bytes coming down, so none of them paints one.
 */
const SETTLED_QUEUE_STATES: ReadonlySet<string> = new Set([
  'importing',
  'imported',
  'failed',
  'cancelled',
  'swapped',
]);

/**
 * The live download share of one episode, from the queue as the api pushes it (T64).
 *
 * Two facts that already exist on the screen are joined here, and nothing is polled: the `queue`
 * frame names the rows (and, through `source.infoHash`, the torrent each one is), the
 * `download.progress` sample carries Transmission's `percent`. A row that already settled is
 * skipped — its torrent may still be seeding at 100 % and that is not a download — so the only
 * number that can ever be painted is one of a download really in flight. `null` means "not known
 * yet", never "0 %".
 */
export const downloadPercentFor = (
  rows: readonly QueueItemDTO[],
  torrents: ReadonlyMap<string, TorrentProgressDTO>,
  target: { seriesId: number; season: number; number: number },
): number | null => {
  for (const row of rows) {
    if (row.series?.id !== target.seriesId) continue;
    if (row.season !== target.season) continue;
    if (!Array.isArray(row.episodes) || !row.episodes.includes(target.number)) continue;
    if (SETTLED_QUEUE_STATES.has(row.state)) continue;
    const hash = row.source?.infoHash?.toLowerCase() ?? '';
    if (hash === '') continue;
    const sample = torrents.get(hash);
    if (sample === undefined || !Number.isFinite(sample.percent)) continue;
    return Math.max(0, Math.min(100, Math.round(sample.percent)));
  }
  return null;
};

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
