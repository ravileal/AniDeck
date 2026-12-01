import { ApiError, REQUEST_TIMEOUT_MS, apiErrorFromResponse, resolveUrl, toApiError } from './core';
import type { RequestInitWithTimeout } from './core';

/**
 * One request, with the budget and the single GET retry (T63): the transport half of the client.
 */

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
