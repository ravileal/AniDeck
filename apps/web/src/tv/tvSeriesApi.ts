import { ApiError, apiErrorFromResponse } from '../api/client';
import type { RequestOptions } from '../api/client';
import { request } from '../api/client';
import type {
  EpisodeDTO,
  PlaybackDTO,
  QueuePhase,
  QueueState,
  SeriesDTO,
  SeriesDetailDTO,
} from '../api/types';

/**
 * The TV series screen's view of the api contract (T37 F5, `/tmp/t37-f5-contract.md`).
 *
 * Two reasons this module exists instead of calling `api.getSeries` directly:
 *
 * 1. **The fields are newer than the frozen web DTO.** `episode.progress`, `episode.thumbUrl` and
 *    `series.bannerImage` arrived with F5; `../api/types` is the desktop's mirror of a contract that
 *    predates them. Widening it there would make every desktop screen read fields it does not use,
 *    so the TV layer declares the three additions for itself and treats a missing one as `null` —
 *    an api deployed before F5 keeps working instead of painting `undefined`.
 * 2. **`POST …/watch` answers a status the generic client throws away.** `200` and `202` mean
 *    different things here (\"already playable\" vs \"a download was just queued\"), and that is what
 *    decides whether the screen opens the player or starts polling.
 */

/** `episode_progress` as the api reports it (contract §Progresso de episódio). */
export interface TvEpisodeProgress {
  positionSeconds: number;
  durationSeconds: number;
  /** The api's verdict at `WATCHED_REMAINING_RATIO` — the front never recomputes it. */
  watched: boolean;
}

/** One episode as the TV screen consumes it: the desktop row plus the F5 additions. */
export interface TvEpisode extends EpisodeDTO {
  progress: TvEpisodeProgress | null;
  /** Absolute player URL of a still, or `null` when there is nothing playable to grab it from. */
  thumbUrl: string | null;
}

/** `GET /api/v1/series/:id` with the banner the TV paints behind the whole screen. */
export interface TvSeriesDetail extends SeriesDetailDTO {
  /** AniList `bannerImage`; `null` when the entry has none (the screen falls back to the cover). */
  bannerImage: string | null;
  /** AniList genres in AniList's order — the screen prints up to four as chips, never all of them. */
  genres: string[];
  /** Studio names, main studio first: `studios[0]` is what the metadata line names. */
  studios: string[];
  /** AniList `averageScore` 0–100, or `null` when the entry is unrated (no badge is painted). */
  averageScore: number | null;
  /** Free-form description, when a future api sends one. Absent today: see `seriesSynopsis`. */
  description?: string | null;
  episodes: TvEpisode[];
}

/** The series row the `PATCH` answers, with the same optional banner as the detail read. */
export interface TvSeriesSummary extends SeriesDTO {
  bannerImage: string | null;
}

/** What `POST …/watch` answers: the phase plus the playback (T71: `null` while preparing). */
export interface TvWatchAnswer {
  /** `202` when a release was grabbed now, `200` when nothing was queued (or it already was). */
  status: number;
  /** `queue_items.id` (uuid), or `null` when there was nothing to queue. */
  queueItemId: string | null;
  /** The row's phase at answer time; `null` only from an api deployed before T71. */
  state: QueuePhase | null;
  /**
   * T71: `null` whenever the api did not wait for the player — the normal `preparing` answer. The
   * screen reads `/playback` once the phase says the torrent is ready.
   */
  playback: PlaybackDTO | null;
  /**
   * The submission budget expired while the api was still preparing. Not an error: the wait
   * continues on the queue, exactly like a 202.
   */
  timedOut: boolean;
}

/** The download read the polling loop uses; only the facts that decide \"playable yet\" matter. */
export interface TvDownloadSnapshot {
  state: QueueState | null;
  /**
   * T71: the derived phase of the row — `preparing` while the player accepts the torrent, then
   * `downloading`. `null` from an api that predates the field, where the state alone answers.
   */
  phase: QueuePhase | null;
  /** `true` once the importer placed a library file — the moment `/playback` starts answering. */
  hasFile: boolean;
  /**
   * Why the row last failed, in the api's own vocabulary (`cancelled_by_user`, `import_failed`,
   * `torrent_swapped:no_peers`, …), or `null`. The screen prints it instead of one blanket sentence
   * (T40): a cancellation and an importer blow-up are not the same wait.
   */
  lastError: string | null;
  /** Why the player's preparation failed (`player_unavailable`, …), or `null` (T71). */
  prepareError: string | null;
}

/**
 * Request budget of `POST …/watch` (T71).
 *
 * The route answers as soon as the queue row exists, so this is a transport guard and nothing else.
 * An expired budget is read as "still preparing" — never as an error: the screen keeps waiting on
 * the queue, which is what the user asked for in the first place.
 */
export const WATCH_REQUEST_TIMEOUT_MS = 15_000;

const segment = (value: number | string): string => encodeURIComponent(String(value));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const optionalString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

/**
 * A JSON string array as the api sends it, read defensively: non-strings and blanks are dropped and
 * duplicates collapse, because the chips row is a list of labels and a repeated one is a bug on
 * screen. An api that predates the field answers `[]`, never `undefined`.
 */
const stringList = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const list: string[] = [];
  for (const candidate of value) {
    const item = optionalString(candidate);
    if (item === null || seen.has(item)) continue;
    seen.add(item);
    list.push(item);
  }
  return list;
};

/** AniList's 0–100 score, or `null`: anything that is not a finite number in range is "unknown". */
const score = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;

/** The phases the api derives (T71). A value outside the list is "this api does not say". */
const QUEUE_PHASES: readonly string[] = [
  'queued',
  'preparing',
  'downloading',
  'importing',
  'imported',
  'failed',
  'cancelled',
  'swapped',
];

const readPhase = (value: unknown): QueuePhase | null =>
  typeof value === 'string' && QUEUE_PHASES.includes(value) ? (value as QueuePhase) : null;

const readProgress = (value: unknown): TvEpisodeProgress | null => {
  if (!isRecord(value)) return null;
  const position = value['positionSeconds'];
  const duration = value['durationSeconds'];
  if (typeof position !== 'number' || typeof duration !== 'number') return null;
  return {
    positionSeconds: position,
    durationSeconds: duration,
    watched: value['watched'] === true,
  };
};

/** A row from an api that predates the field reads as `null`, never as `undefined`. */
const normalizeEpisode = (raw: EpisodeDTO): TvEpisode => {
  const episode = raw as EpisodeDTO & { progress?: unknown; thumbUrl?: unknown };
  return {
    ...raw,
    progress: readProgress(episode.progress),
    thumbUrl: optionalString(episode.thumbUrl),
  };
};

export function normalizeSeries(raw: SeriesDetailDTO): TvSeriesDetail {
  const series = raw as SeriesDetailDTO & {
    bannerImage?: unknown;
    description?: unknown;
    genres?: unknown;
    studios?: unknown;
    averageScore?: unknown;
  };
  return {
    ...raw,
    bannerImage: optionalString(series.bannerImage),
    genres: stringList(series.genres),
    studios: stringList(series.studios),
    averageScore: score(series.averageScore),
    description: optionalString(series.description),
    episodes: (Array.isArray(raw.episodes) ? raw.episodes : []).map(normalizeEpisode),
  };
}

/** The playback body, defensively: an answer with no `mode` is not playable, whatever it claims. */
function readPlayback(value: unknown): PlaybackDTO | null {
  if (!isRecord(value)) return null;
  const mode = value['mode'];
  if (mode !== 'file' && mode !== 'live' && mode !== 'none') return null;
  const subtitle = isRecord(value['subtitle']) ? value['subtitle'] : {};
  const state = subtitle['state'];
  const source = subtitle['source'];
  return {
    enabled: value['enabled'] === true,
    mode,
    hash: optionalString(value['hash']),
    file_index: typeof value['file_index'] === 'number' ? value['file_index'] : null,
    title: typeof value['title'] === 'string' ? value['title'] : '',
    hls_url: optionalString(value['hls_url']),
    subtitle: {
      state: state === 'ptbr' || state === 'live' ? state : 'none',
      source: source === 'embedded' || source === 'translated' ? source : 'none',
    },
    playerUrl: optionalString(value['playerUrl']),
    ...(optionalString(value['reason']) === null
      ? {}
      : { reason: optionalString(value['reason']) as string }),
  };
}

/** `GET /api/v1/series/:id` — the series, its banner and every episode with its progress. */
export async function fetchTvSeries(
  id: number,
  options: RequestOptions = {},
): Promise<TvSeriesDetail> {
  return normalizeSeries(await request<SeriesDetailDTO>(`/api/v1/series/${segment(id)}`, options));
}

/** The situation the screen writes: the desktop's two tracking flags, never a third field. */
export interface TrackingFlags {
  monitored: boolean;
  autoDownload: boolean;
}

/** `PATCH /api/v1/series/:id` — pauses or resumes what the tracker does with the series. */
export async function patchTracking(
  id: number,
  flags: TrackingFlags,
  options: RequestOptions = {},
): Promise<TrackingFlags> {
  const body = await request<SeriesDTO>(`/api/v1/series/${segment(id)}`, {
    ...options,
    method: 'PATCH',
    body: JSON.stringify({ monitored: flags.monitored, autoDownload: flags.autoDownload }),
  });
  return { monitored: body.monitored === true, autoDownload: body.autoDownload === true };
}

/**
 * `POST /api/v1/series/:id/episodes/:season/:number/watch` — \"assistir enquanto baixa\".
 *
 * A 2xx is either `200` (already playable / already queued) or `202` (a release was grabbed now);
 * both carry the playback the player will serve. A non-2xx is thrown as an `ApiError` with the
 * api's own `no_release` / `not_found` code, which the item renders instead of a spinner.
 */
export async function watchEpisode(
  seriesId: number,
  season: number,
  number: number,
  options: RequestOptions = {},
): Promise<TvWatchAnswer> {
  const path = `/api/v1/series/${segment(seriesId)}/episodes/${segment(season)}/${segment(number)}/watch`;

  const controller = new AbortController();
  const abort = (): void => controller.abort();
  if (options.signal?.aborted === true) controller.abort();
  else options.signal?.addEventListener('abort', abort);
  /** The budget fired: the api is still preparing, which is an answer and not an error (T71). */
  let budgetExpired = false;
  const timer = setTimeout(() => {
    budgetExpired = true;
    controller.abort();
  }, options.timeoutMs ?? WATCH_REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    const text = await response.text().catch(() => '');
    const body: unknown = text.trim() === '' ? undefined : safeJson(text);
    if (!response.ok) throw apiErrorFromResponse(response.status, body);

    const record = isRecord(body) ? body : {};
    const queueItemId = record['queueItemId'];
    return {
      status: response.status,
      queueItemId: typeof queueItemId === 'string' && queueItemId !== '' ? queueItemId : null,
      state: readPhase(record['state']),
      playback: readPlayback(record['playback']),
      timedOut: false,
    };
  } catch (reason: unknown) {
    // The submission outlived the budget. That is exactly the case that used to paint "Sem conexão
    // com o tracker / signal is aborted without reason" over a download that was in fact running:
    // answer what is true and let the queue drive the wait. A caller abort (the screen went away)
    // is rethrown — nobody is waiting for an answer any more.
    if (budgetExpired && options.signal?.aborted !== true) {
      return { status: 202, queueItemId: null, state: 'preparing', playback: null, timedOut: true };
    }
    throw reason;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

/**
 * `GET /api/v1/series/:id/episodes/:season/:number/download` — the initial and fallback read.
 *
 * The wait itself is fed by `event: queue` on `/api/v1/queue/stream` (T38.1); this call is the
 * screen's first snapshot before the first frame arrives, and the slow fallback while that stream
 * is not live.
 *
 * A 404 (`no_download`) is not a failure of the screen: the row may have been swapped or cancelled
 * between two reads, which the caller reads as "still waiting" until the 2 min budget ends.
 */
export async function fetchDownloadSnapshot(
  seriesId: number,
  season: number,
  number: number,
  options: RequestOptions = {},
): Promise<TvDownloadSnapshot | null> {
  const path = `/api/v1/series/${segment(seriesId)}/episodes/${segment(season)}/${segment(number)}/download`;
  try {
    const body = await request<unknown>(path, options);
    if (!isRecord(body)) return null;
    const state = body['state'];
    return {
      state: typeof state === 'string' ? (state as QueueState) : null,
      // T71: the phase the row answers with. Read defensively: an api without it still works,
      // because `watchPollVerdict` falls back to the state and the file.
      phase: readPhase(body['phase']),
      hasFile: isRecord(body['file']) && body['file'] !== null,
      // A read that predates the field answers `null`, never `undefined`.
      lastError: optionalString(body['lastError']),
      prepareError: optionalString(body['prepareError']),
    };
  } catch (error: unknown) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/**
 * `POST /api/v1/queue/:id/cancel` — cancel one in-flight download from the TV (T40 §5).
 *
 * The route is the queue screen's own (it is destructive: it writes `cancelled` and removes the
 * torrent with `delete-local-data`), and `canCancel` — `queued|published|downloading` — is the same
 * predicate the queue row uses, so the TV never offers a cancel the api would refuse.
 *
 * Answers the state the api wrote, so the caller can say something truthful without re-reading the
 * whole series; a body without a usable state answers `null`.
 */
export async function cancelDownload(
  queueItemId: string,
  options: RequestOptions = {},
): Promise<QueueState | null> {
  const body = await request<unknown>(`/api/v1/queue/${segment(queueItemId)}/cancel`, {
    ...options,
    method: 'POST',
  });
  const state = isRecord(body) ? body['state'] : null;
  return typeof state === 'string' ? (state as QueueState) : null;
}

/** `GET /api/v1/episodes/:id/playback` re-read while the download is in flight. */
export async function fetchEpisodePlayback(
  episodeId: number,
  options: RequestOptions = {},
): Promise<PlaybackDTO | null> {
  try {
    const body = await request<unknown>(`/api/v1/episodes/${segment(episodeId)}/playback`, options);
    return readPlayback(body);
  } catch {
    return null;
  }
}

/**
 * `DELETE /api/v1/series/:id/episodes/:season/:number/file` — delete the episode's file, from the sofa
 * (T44).
 *
 * The desktop route, unchanged: it unlinks the library file, deletes the `episode_files` row and
 * clears `episodes.has_file`, which is exactly the "deletar o EP" the user asked for — a removed
 * *row* would be a different feature and the api has no route for it. `204`, and idempotent for a
 * file that is already gone, so a stale still that still believes it has a file costs one no-op.
 */
export async function deleteEpisodeFile(
  seriesId: number,
  season: number,
  number: number,
  options: RequestOptions = {},
): Promise<void> {
  await request<unknown>(
    `/api/v1/series/${segment(seriesId)}/episodes/${segment(season)}/${segment(number)}/file`,
    { ...options, method: 'DELETE' },
  );
}

/**
 * `DELETE /api/v1/series/:id?deleteFiles=` — remove the tracked series (T44).
 *
 * `deleteFiles` is a parameter and never a constant: the TV asks only for the list removal (the
 * files stay), and the call site spells that out so the contract is visible where the button lives.
 * `204`; the screen then leaves for the shelf, because the route it was standing on no longer names
 * a series.
 */
export async function removeTvSeries(
  id: number,
  { deleteFiles = false, ...options }: RequestOptions & { deleteFiles?: boolean } = {},
): Promise<void> {
  const query = new URLSearchParams({ deleteFiles: String(deleteFiles) });
  await request<unknown>(`/api/v1/series/${segment(id)}?${query.toString()}`, {
    ...options,
    method: 'DELETE',
  });
}
