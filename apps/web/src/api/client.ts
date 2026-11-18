import { parseQueueHistory, parseQueueSwaps } from './queueSwap';
import type {
  AddSeriesInput,
  AnimeMetadataDTO,
  AnimePreviewDTO,
  ConfigDTO,
  CreateQueueItemInput,
  DeleteSeriesQuery,
  DownloadAllResultDTO,
  DownloadCompletedPayload,
  DownloadCompletedResultDTO,
  EpisodeDTO,
  EpisodeDownloadDTO,
  HealthDTO,
  ListEpisodesQuery,
  ListQueueQuery,
  ListReleasesQuery,
  ListSeriesQuery,
  QueueHistoryDTO,
  QueueItemDTO,
  QueueSwapReportDTO,
  ReleaseDTO,
  SeriesDTO,
  SeriesDetailDTO,
  SeasonalAnimeQuery,
  UpdateSeriesInput,
} from './types';

/**
 * Typed HTTP client for the api contracts (docs/contracts.md).
 *
 * Base URL is `''` on purpose: in production the api serves the built bundle from the same origin
 * (single ingress), and in dev Vite proxies `/api`, `/health` and `/config` to the api. Nothing in
 * the bundle therefore needs an absolute api URL or a CORS allowance.
 *
 * Failure model: every rejected call yields an `ApiError` with the HTTP status, a stable snake_case
 * `code` and the human message from Nest's error shape (`{statusCode, error, message}`). Transport
 * failures and timeouts use status `0` (`network`, `timeout`) and `aborted` (`aborted`), so callers
 * can distinguish "the api said no" from "the api was not reachable".
 */

/** Same-origin base; kept as a constant so tests can assert the produced URLs. */
export const API_BASE = '';

/** Contract budget for a UI request. `GET /health` has its own server-side budgets, not this one. */
export const REQUEST_TIMEOUT_MS = 8000;

/** Extras accepted by `request` on top of `fetch`'s init. */
export interface RequestInitWithTimeout extends RequestInit {
  /** Overrides `REQUEST_TIMEOUT_MS`; mostly useful for tests and long report exports. */
  timeoutMs?: number;
}

/** Options accepted by every typed method (signal from `useApi`, custom timeout, headers). */
export type RequestOptions = Omit<RequestInit, 'method' | 'body'> & {
  timeoutMs?: number;
};

/** Normalised api failure. `status === 0` means the request never reached the api. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** Default code per HTTP status, used when Nest does not send an `error` token. */
const STATUS_CODES: Readonly<Record<number, string>> = Object.freeze({
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  422: 'unprocessable_entity',
  429: 'too_many_requests',
  500: 'internal_error',
  502: 'bad_gateway',
  503: 'service_unavailable',
  504: 'gateway_timeout',
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** `Not Found` → `not_found`, `already_tracked` stays as is; empty → status fallback. */
const normalizeCode = (raw: string | null, status: number): string => {
  if (raw !== null && raw.trim() !== '') {
    const normalized = raw
      .trim()
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (normalized !== '') return normalized;
  }
  return STATUS_CODES[status] ?? `http_${status}`;
};

const codeFromBody = (body: unknown): string | null => {
  if (!isRecord(body)) return null;
  const candidate = body['error'] ?? body['code'];
  return typeof candidate === 'string' ? candidate : null;
};

const messageFromBody = (body: unknown, status: number): string => {
  if (isRecord(body)) {
    const message = body['message'];
    if (typeof message === 'string' && message !== '') return message;
    if (Array.isArray(message)) {
      const parts = message.filter((part): part is string => typeof part === 'string');
      if (parts.length > 0) return parts.join('; ');
    }
    const error = body['error'];
    if (typeof error === 'string' && error !== '') return error;
  }
  if (typeof body === 'string' && body !== '') return body;
  return `Request failed with status ${status}`;
};

/** Builds the `ApiError` for a non-2xx response from Nest's JSON error shape. */
export const apiErrorFromResponse = (status: number, body: unknown): ApiError =>
  new ApiError(status, normalizeCode(codeFromBody(body), status), messageFromBody(body, status));

/** Coerces any thrown value into an `ApiError` (used by the hook and by `request`). */
export const toApiError = (error: unknown): ApiError => {
  if (error instanceof ApiError) return error;
  const message =
    error instanceof Error && error.message !== '' ? error.message : 'Network request failed';
  return new ApiError(0, 'network', message);
};

const resolveUrl = (path: string): string => {
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE}${path}`;
};

/** Serialises defined query values in insertion order; `undefined` is dropped, booleans are JSON. */
export const withQuery = (
  path: string,
  query: Readonly<Record<string, string | number | boolean | undefined | null>>,
): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    params.set(key, String(value));
  }
  const search = params.toString();
  return search === '' ? path : `${path}?${search}`;
};

const readBody = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

const isAbortError = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');

/**
 * One fetch attempt with the 8 s budget. The internal controller is the only signal given to
 * `fetch`; the caller's signal (unmount) and the timer both abort it.
 */
const fetchWithBudget = async (
  path: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal: AbortSignal | undefined,
): Promise<Response> => {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  if (externalSignal?.aborted === true) {
    controller.abort();
  } else {
    externalSignal?.addEventListener('abort', abort);
  }
  const timer = setTimeout(abort, timeoutMs);
  try {
    return await fetch(resolveUrl(path), { ...init, signal: controller.signal });
  } catch (error) {
    // Order matters: the caller's abort and our own timer both abort the same controller, and the
    // caller must be able to tell "the screen went away" from "the api took longer than 8 s".
    if (externalSignal?.aborted === true) {
      throw new ApiError(0, 'aborted', 'Request aborted');
    }
    if (controller.signal.aborted) {
      throw new ApiError(0, 'timeout', `Request timed out after ${timeoutMs} ms`);
    }
    if (isAbortError(error)) throw new ApiError(0, 'aborted', 'Request aborted');
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', abort);
  }
};

/** One answered exchange: the parsed body plus the headers the route wrote (T63). */
export interface ApiExchange<T> {
  body: T;
  headers: Headers;
  status: number;
}

/**
 * `requestWithHeaders<T>` — `request` without throwing the response headers away.
 *
 * The season route proves its server-side cache in headers (`x-season-has-next`,
 * `x-season-cache-age-ms`, …), so the TV screen needs both halves of the answer. Same contract as
 * `request` in every other respect; `request` is this function with the headers dropped.
 */
export async function requestWithHeaders<T>(
  path: string,
  init: RequestInitWithTimeout = {},
): Promise<ApiExchange<T>> {
  const { timeoutMs = REQUEST_TIMEOUT_MS, signal, ...rest } = init;
  const method = (rest.method ?? 'GET').toUpperCase();
  const headers = new Headers(rest.headers);
  if (!headers.has('accept')) headers.set('accept', 'application/json');
  if (rest.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const attempt = (): Promise<Response> =>
    fetchWithBudget(path, { ...rest, headers }, timeoutMs, signal ?? undefined);

  let response: Response;
  try {
    response = await attempt();
  } catch (error) {
    if (method !== 'GET' || error instanceof ApiError) throw toApiError(error);
    try {
      response = await attempt();
    } catch (retryError) {
      throw toApiError(retryError);
    }
  }

  if (!response.ok) throw apiErrorFromResponse(response.status, await readBody(response));
  if (response.status === 204) {
    return { body: undefined as T, headers: response.headers, status: response.status };
  }
  return {
    body: (await readBody(response)) as T,
    headers: response.headers,
    status: response.status,
  };
}

/**
 * `request<T>` — the single entry point to the api.
 *
 * - JSON in/out, `accept: application/json`, `content-type` set when a body is present.
 * - 204 resolves to `undefined as T`.
 * - Non-2xx throws `ApiError` parsed from the Nest error shape.
 * - GETs are retried exactly once on a transport failure (`TypeError` from `fetch`); HTTP errors
 *   and timeouts are never retried.
 */
export async function request<T>(path: string, init: RequestInitWithTimeout = {}): Promise<T> {
  const answer = await requestWithHeaders<T>(path, init);
  return answer.body;
}

const get = <T>(path: string, options: RequestOptions): Promise<T> => request<T>(path, options);

const send = <T>(
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  options: RequestOptions,
): Promise<T> =>
  request<T>(path, {
    ...options,
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** Path segment guard: numeric ids and queue uuids both survive `encodeURIComponent`. */
const segment = (value: number | string): string => encodeURIComponent(String(value));

/**
 * Runs a payload parser and turns its rejection into a stable `ApiError`. A well-formed response
 * with an unreadable body is not a network failure; the screens distinguish it by `invalid_payload`
 * and still offer their retry.
 */
const parsePayload = <T>(parse: (value: unknown) => T, body: unknown): T => {
  try {
    return parse(body);
  } catch (error) {
    throw new ApiError(
      502,
      'invalid_payload',
      error instanceof Error && error.message !== ''
        ? error.message
        : 'Resposta inesperada do servidor',
    );
  }
};

/**
 * Typed methods for every contract endpoint the web bundle talks to. `/` (static index) is served
 * by the same origin and is not part of the client.
 */
export const api = {
  health(options: RequestOptions = {}): Promise<HealthDTO> {
    return get<HealthDTO>('/health', options);
  },

  config(options: RequestOptions = {}): Promise<ConfigDTO> {
    return get<ConfigDTO>('/config', options);
  },

  searchMetadata(
    query: string,
    options: RequestOptions = {},
    limit?: number,
  ): Promise<AnimeMetadataDTO[]> {
    return get<AnimeMetadataDTO[]>(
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

  listSeries(query: ListSeriesQuery = {}, options: RequestOptions = {}): Promise<SeriesDTO[]> {
    return get<SeriesDTO[]>(withQuery('/api/v1/series', { ...query }), options);
  },

  getSeries(id: number, options: RequestOptions = {}): Promise<SeriesDetailDTO> {
    return get<SeriesDetailDTO>(`/api/v1/series/${segment(id)}`, options);
  },

  addSeries(input: AddSeriesInput, options: RequestOptions = {}): Promise<SeriesDTO> {
    return send<SeriesDTO>('POST', '/api/v1/series', input, options);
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

  enqueue(input: CreateQueueItemInput, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return send<QueueItemDTO>('POST', '/api/v1/queue', input, options);
  },

  listQueue(query: ListQueueQuery = {}, options: RequestOptions = {}): Promise<QueueItemDTO[]> {
    return get<QueueItemDTO[]>(withQuery('/api/v1/queue', { ...query }), options);
  },

  getQueueItem(id: string, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return get<QueueItemDTO>(`/api/v1/queue/${segment(id)}`, options);
  },

  /**
   * `GET /api/v1/queue/:id/history` (T28.4): every torrent the row's swap chain consulted. The body
   * is parsed before it reaches the modal — an unreadable chain is an error, never a short list.
   */
  queueHistory(id: string, options: RequestOptions = {}): Promise<QueueHistoryDTO> {
    return get<unknown>(`/api/v1/queue/${segment(id)}/history`, options).then((body) =>
      parsePayload(parseQueueHistory, body),
    );
  },

  /** `GET /api/v1/queue/swaps?sinceHours=` (T28.4): the recent swaps the banner announces. */
  queueSwaps(
    query: { sinceHours: number; limit?: number },
    options: RequestOptions = {},
  ): Promise<QueueSwapReportDTO> {
    return get<unknown>(
      withQuery('/api/v1/queue/swaps', { sinceHours: query.sinceHours, limit: query.limit }),
      options,
    ).then((body) => parsePayload(parseQueueSwaps, body));
  },

  retryQueueItem(id: string, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return send<QueueItemDTO>('POST', `/api/v1/queue/${segment(id)}/retry`, undefined, options);
  },

  cancelQueueItem(id: string, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return send<QueueItemDTO>('POST', `/api/v1/queue/${segment(id)}/cancel`, undefined, options);
  },

  /** `POST /api/v1/queue/:id/pause` (T43): stops the torrent, keeps the row's state. */
  pauseQueueItem(id: string, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return send<QueueItemDTO>('POST', `/api/v1/queue/${segment(id)}/pause`, undefined, options);
  },

  /** `POST /api/v1/queue/:id/resume` (T43): the other half of a pause. */
  resumeQueueItem(id: string, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return send<QueueItemDTO>('POST', `/api/v1/queue/${segment(id)}/resume`, undefined, options);
  },

  /**
   * `DELETE /api/v1/queue/:id/file` (T43): removes the torrent and the payload of a settled row.
   * Answers 204, so the typed result is `void`; the rebuilt row arrives on the queue stream.
   */
  deleteQueueFiles: (id: string, options: RequestOptions = {}): Promise<void> =>
    send<void>('DELETE', `/api/v1/queue/${segment(id)}/file`, undefined, options),

  /**
   * Consumes the hub payload verbatim. The web UI never calls this in normal use; it is typed here
   * because it is part of the frozen contract and the sandbox/E2E tooling drives it.
   */
  ingestDownloadCompleted(
    payload: DownloadCompletedPayload,
    options: RequestOptions = {},
  ): Promise<DownloadCompletedResultDTO> {
    return send<DownloadCompletedResultDTO>(
      'POST',
      '/api/v1/events/download.completed',
      payload,
      options,
    );
  },
};

export type ApiClient = typeof api;
