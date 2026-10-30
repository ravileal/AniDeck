/**
 * Typed failures of the AniList client. Three kinds, because callers act differently:
 *
 * - `AniListUnavailableError` — transient: timeout, network error, 5xx, or an HTTP 429 that
 *   survived the single retry. The api should answer 503/502 and the caller may retry later.
 * - `AniListRequestError` — the request itself was wrong: unknown id shape, GraphQL validation
 *   error, 4xx. Retrying is pointless; the api should surface 400/404.
 * - `AniListResponseError` — AniList answered 2xx with a body this client cannot read (HTML error
 *   page, truncated JSON, missing `data`). Treated like an outage, never like an empty result.
 */

export type AniListErrorKind = 'unavailable' | 'request' | 'malformed_response';

export interface AniListErrorDetails {
  /** HTTP status when a response was received. */
  status?: number | null;
  /** Server-provided wait (from `Retry-After`) in ms, already capped. */
  retryAfterMs?: number | null;
  url?: string;
  cause?: unknown;
}

export class AniListError extends Error {
  readonly kind: AniListErrorKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
  readonly url: string | null;

  constructor(message: string, kind: AniListErrorKind, details: AniListErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = 'AniListError';
    this.kind = kind;
    this.status = details.status ?? null;
    this.retryAfterMs = details.retryAfterMs ?? null;
    this.url = details.url ?? null;
  }
}

export class AniListUnavailableError extends AniListError {
  constructor(message: string, details: AniListErrorDetails = {}) {
    super(message, 'unavailable', details);
    this.name = 'AniListUnavailableError';
  }
}

export class AniListRequestError extends AniListError {
  constructor(message: string, details: AniListErrorDetails = {}) {
    super(message, 'request', details);
    this.name = 'AniListRequestError';
  }
}

export class AniListResponseError extends AniListError {
  constructor(message: string, details: AniListErrorDetails = {}) {
    super(message, 'malformed_response', details);
    this.name = 'AniListResponseError';
  }
}
