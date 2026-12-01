import { ApiError, request, toApiError } from '../client';
import type { RequestOptions } from '../client';
import { grabRelease } from '../queue';
import { fetchEpisodeOptions } from '../releases';
import type { EpisodeDTO, QueueItemDTO, ReleaseDTO, WatchEpisodeDTO } from '../types';

/**
 * The episode routes the library and the detail screen call (T20.1, T37 F5, T45, T49, T71).
 *
 * `downloadEpisode` and `watchEpisode` are the two chains that matter: both go through the api's
 * own selection rule (`GET …/releases`) and then the grab, so the screen never invents a release
 * order the api would disagree with.
 */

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
