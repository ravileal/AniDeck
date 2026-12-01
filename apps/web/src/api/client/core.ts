/**
 * The client's vocabulary and its failure model.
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

export const resolveUrl = (path: string): string => {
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
