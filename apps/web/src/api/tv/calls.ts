import { ApiError, apiErrorFromResponse } from '../client';
import type { RequestOptions } from '../client';
import { request } from '../client';
import type { PlaybackDTO, QueueState, SeriesDTO, SeriesDetailDTO } from '../types';
import { normalizeSeries, readPhase, readPlayback } from './normalize';
import type { TvDownloadSnapshot, TvSeriesDetail, TvWatchAnswer, TrackingFlags } from './types';
import { WATCH_REQUEST_TIMEOUT_MS } from './types';

/**
 * The TV's calls: the series read, the tracking flags, `watch` and the download polls.
 *
 * `POST …/watch` is the one route that does not go through the generic client: `200` and `202` mean
 * different things here ("already playable" vs "a download was just queued"), and a submission that
 * outlives its budget is an answer ("still preparing"), not a failure.
 */

const segment = (value: number | string): string => encodeURIComponent(String(value));

/** `GET /api/v1/series/:id` — the series, its banner and every episode with its progress. */
export async function fetchTvSeries(
  id: number,
  options: RequestOptions = {},
): Promise<TvSeriesDetail> {
  return normalizeSeries(await request<SeriesDetailDTO>(`/api/v1/series/${segment(id)}`, options));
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

/** Thrown when the submission outlived its budget; the caller answers "still preparing". */
class WatchBudgetExpired extends Error {
  constructor() {
    super('watch submission budget expired');
    this.name = 'WatchBudgetExpired';
  }
}

/**
 * The `POST …/watch` request with its own controller: the caller's signal (the screen went away)
 * and the budget both abort it, and the two are told apart by the thrown reason.
 */
const postWatch = async (
  path: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> => {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  if (signal?.aborted === true) controller.abort();
  else signal?.addEventListener('abort', abort);
  let budgetExpired = false;
  const timer = setTimeout(() => {
    budgetExpired = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(path, {
      method: 'POST',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
  } catch (reason: unknown) {
    if (budgetExpired && signal?.aborted !== true) throw new WatchBudgetExpired();
    throw reason;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
};

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

/** The `watch` answer, read from the response: status, row id, phase and the playback. */
const readWatchAnswer = async (response: Response): Promise<TvWatchAnswer> => {
  const text = await response.text().catch(() => '');
  const body: unknown = text.trim() === '' ? undefined : safeJson(text);
  if (!response.ok) throw apiErrorFromResponse(response.status, body);

  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const queueItemId = record['queueItemId'];
  return {
    status: response.status,
    queueItemId: typeof queueItemId === 'string' && queueItemId !== '' ? queueItemId : null,
    state: readPhase(record['state']),
    playback: readPlayback(record['playback']),
    timedOut: false,
  };
};

/**
 * `POST /api/v1/series/:id/episodes/:season/:number/watch` — "assistir enquanto baixa".
 *
 * A 2xx is either `200` (already playable / already queued) or `202` (a release was grabbed now);
 * both carry the playback the player will serve. A non-2xx is thrown as an `ApiError` with the
 * api's own `no_release` / `not_found` code, which the item renders instead of a spinner.
 *
 * **A budget that expires is an answer.** The submission used to outlive this budget and the card
 * painted "Sem conexão com o tracker / signal is aborted without reason" over a download that was
 * in fact running; now it answers `202 preparing` and the queue drives the wait. A caller abort
 * (the screen went away) is rethrown — nobody is waiting for an answer any more.
 */
export async function watchEpisode(
  seriesId: number,
  season: number,
  number: number,
  options: RequestOptions = {},
): Promise<TvWatchAnswer> {
  const path = `/api/v1/series/${segment(seriesId)}/episodes/${segment(season)}/${segment(number)}/watch`;
  try {
    const response = await postWatch(
      path,
      options.timeoutMs ?? WATCH_REQUEST_TIMEOUT_MS,
      options.signal ?? undefined,
    );
    return await readWatchAnswer(response);
  } catch (reason: unknown) {
    if (reason instanceof WatchBudgetExpired) {
      return { status: 202, queueItemId: null, state: 'preparing', playback: null, timedOut: true };
    }
    throw reason;
  }
}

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
    return readSnapshot(body);
  } catch (error: unknown) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

const readOptionalString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

const readSnapshot = (body: unknown): TvDownloadSnapshot | null => {
  if (typeof body !== 'object' || body === null) return null;
  const record = body as Record<string, unknown>;
  const state = record['state'];
  const file = record['file'];
  return {
    state: typeof state === 'string' ? (state as QueueState) : null,
    // T71: the phase the row answers with. Read defensively: an api without it still works,
    // because `watchPollVerdict` falls back to the state and the file.
    phase: readPhase(record['phase']),
    hasFile: typeof file === 'object' && file !== null,
    // A read that predates the field answers `null`, never `undefined`.
    lastError: readOptionalString(record['lastError']),
    prepareError: readOptionalString(record['prepareError']),
  };
};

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
  if (typeof body !== 'object' || body === null) return null;
  const state = (body as Record<string, unknown>)['state'];
  return typeof state === 'string' ? (state as QueueState) : null;
}

/**
 * `POST /api/v1/queue/:id/episodes/:number/cancel` (spec 51) — cancel only this episode of a
 * multi-episode item, from the TV. Same answer shape as {@link cancelDownload}: the state the api
 * wrote (still `downloading` for the trimmed item), or `null` for a body without a usable state.
 */
export async function cancelDownloadEpisode(
  queueItemId: string,
  episodeNumber: number,
  options: RequestOptions = {},
): Promise<QueueState | null> {
  const body = await request<unknown>(
    `/api/v1/queue/${segment(queueItemId)}/episodes/${segment(episodeNumber)}/cancel`,
    { ...options, method: 'POST' },
  );
  if (typeof body !== 'object' || body === null) return null;
  const state = (body as Record<string, unknown>)['state'];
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
