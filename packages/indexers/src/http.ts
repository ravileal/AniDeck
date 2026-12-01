/**
 * Shared HTTP layer for the indexer adapters: 15 s timeout per request, one retry on 5xx/network
 * errors (never on 4xx — a 404 will still be a 404), fixed `User-Agent: anime-tracker/0.1`, and
 * every failure normalised into `IndexerUnavailableError`.
 *
 * Kept as its own module (both adapters need identical behaviour) and deliberately dependency
 * free: `fetchImpl` is injectable so the unit tests never touch the network.
 */
import { IndexerUnavailableError } from './port.js';
import type { FetchLike, HttpResponseLike, IndexerLogger } from './http-types.js';

export type { FetchLike, FetchLikeInit, HttpResponseLike, IndexerLogger } from './http-types.js';

export const INDEXER_USER_AGENT = 'anime-tracker/0.1';
export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_RETRIES = 1;

export interface FetchOptions {
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
  readonly retries?: number;
  readonly logger?: IndexerLogger;
}

const defaultFetch: FetchLike = (url, init) => globalThis.fetch(url, init);

/** A thrown fetch value, normalised to the one error type the port promises. */
function asUnavailableError(url: string, error: unknown): IndexerUnavailableError {
  if (error instanceof IndexerUnavailableError) return error;
  return new IndexerUnavailableError(`request to ${url} failed: ${describe(error)}`, {
    url,
    retryable: true,
    cause: error,
  });
}

/** One more attempt only while the failure is retryable and the loop is not exhausted. */
function shouldRetry(failure: IndexerUnavailableError, isLastAttempt: boolean): boolean {
  return failure.retryable && !isLastAttempt;
}

/**
 * GET `url` and return the body as text.
 *
 * Retry policy: exactly one extra attempt, and only when the failure is retryable (5xx, network
 * error, timeout). A 4xx or an unparseable body is final — retrying cannot fix it.
 */
export async function fetchText(url: string, options: FetchOptions = {}): Promise<string> {
  const attempts = (options.retries ?? DEFAULT_RETRIES) + 1;
  let last: IndexerUnavailableError | null = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await requestOnce(url, options);
    } catch (error) {
      last = asUnavailableError(url, error);
      if (!shouldRetry(last, attempt === attempts)) throw last;
      options.logger?.debug('indexer request failed, retrying once', {
        url,
        attempt,
        error: last.message,
      });
    }
  }

  throw last ?? new IndexerUnavailableError(`request to ${url} failed`, { url });
}

async function requestOnce(url: string, options: FetchOptions): Promise<string> {
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let response: HttpResponseLike;
    try {
      response = await fetchImpl(url, {
        signal: controller.signal,
        headers: {
          'user-agent': INDEXER_USER_AGENT,
          accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5',
        },
      });
    } catch (error) {
      const timedOut = controller.signal.aborted;
      throw new IndexerUnavailableError(
        timedOut
          ? `request to ${url} timed out after ${timeoutMs} ms`
          : `request to ${url} failed: ${describe(error)}`,
        { url, retryable: true, cause: error },
      );
    }

    if (!response.ok) {
      throw new IndexerUnavailableError(`${url} responded with HTTP ${response.status}`, {
        url,
        status: response.status,
        retryable: response.status >= 500,
      });
    }

    try {
      return await response.text();
    } catch (error) {
      throw new IndexerUnavailableError(`reading the body of ${url} failed: ${describe(error)}`, {
        url,
        status: response.status,
        retryable: true,
        cause: error,
      });
    }
  } finally {
    clearTimeout(timer);
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
