/**
 * One queued AniList HTTP exchange: the 700 ms pacer, the rate-limit budget and the single 429
 * retry. Extracted from `client.ts` so the public client stays a cache + typed API over it.
 *
 * The order is the original one and must stay that way: `send` enters the pacer, waits for a
 * reported exhausted budget, then each attempt counts itself, observes the headers, reads the body,
 * handles 429 before any decoding, and only then maps the payload to the typed errors.
 */
import { AniListRequestError, AniListResponseError, AniListUnavailableError } from './errors.js';
import { readGraphQLErrors } from './parse.js';
import type { RequestQueue } from './rate-limit.js';
import {
  ANILIST_USER_AGENT,
  type AniListClientStats,
  type AniListFetchLike,
  type AniListHeadersLike,
  type AniListLogger,
  type AniListResponseLike,
  describe,
  parseInteger,
  parseRetryAfter,
  tryParseJson,
} from './client.protocol.js';

/** Everything one transport needs, resolved once by `AniListClient`'s constructor. */
export interface AniListTransportOptions {
  readonly endpoint: string;
  readonly fetchImpl: AniListFetchLike;
  readonly timeoutMs: number;
  readonly retryAfterCapMs: number;
  readonly maxRateLimitWaitMs: number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly logger: AniListLogger | undefined;
  readonly queue: RequestQueue;
}

/**
 * The counters `AniListClient.stats` reports. `cacheHits`/`cacheMisses` are written by the client's
 * cache layer, the rest by the transport — one object so the snapshot stays one fact set.
 */
export interface AniListCounters {
  requests: number;
  retries: number;
  cacheHits: number;
  cacheMisses: number;
  lastStatus: number | null;
  lastBytes: number | null;
}

export class AniListTransport {
  readonly counters: AniListCounters = {
    requests: 0,
    retries: 0,
    cacheHits: 0,
    cacheMisses: 0,
    lastStatus: null,
    lastBytes: null,
  };
  /** Last budget reported by AniList; `remaining: 0` + `resetAtMs` blocks the next call. */
  private rateLimit: { remaining: number | null; resetAtMs: number | null } = {
    remaining: null,
    resetAtMs: null,
  };

  constructor(private readonly options: AniListTransportOptions) {}

  /** The endpoint this transport talks to (an override included). */
  get endpoint(): string {
    return this.options.endpoint;
  }

  /** Snapshot of the counters (the live probe and the tests read this). */
  get stats(): AniListClientStats {
    return { ...this.counters };
  }

  /** One queued HTTP exchange, including the 429 retry. */
  async send(query: string, variables: Record<string, unknown>): Promise<unknown> {
    return this.options.queue.run(async () => {
      await this.awaitBudget();
      return this.sendWithRetry(query, variables);
    });
  }

  private async sendWithRetry(query: string, variables: Record<string, unknown>): Promise<unknown> {
    let retried = false;

    for (;;) {
      const response = await this.dispatch(query, variables);
      this.counters.requests += 1;
      this.counters.lastStatus = response.status;
      this.observeRateLimit(response.headers);

      const text = await this.readBody(response);
      this.counters.lastBytes = Buffer.byteLength(text, 'utf8');

      if (response.status === 429) {
        retried = await this.retryOrThrow(response, retried);
        continue;
      }

      return this.payloadOf(response, tryParseJson(text));
    }
  }

  /** Sleeps the capped `Retry-After` and reports the new retried flag, or throws on the repeat. */
  private async retryOrThrow(response: AniListResponseLike, retried: boolean): Promise<boolean> {
    const retryAfterMs = Math.min(
      parseRetryAfter(response.headers, this.options.now()),
      this.options.retryAfterCapMs,
    );
    if (retried) {
      throw new AniListUnavailableError('AniList kept answering HTTP 429 after the single retry', {
        status: 429,
        retryAfterMs,
        url: this.options.endpoint,
      });
    }
    this.counters.retries += 1;
    this.options.logger?.debug('anilist rate limited the request, retrying once', { retryAfterMs });
    if (retryAfterMs > 0) await this.options.sleep(retryAfterMs);
    return true;
  }

  /** Maps a decoded body to the parsed document or one of the typed errors, in the original order. */
  private payloadOf(response: AniListResponseLike, parsed: unknown): unknown {
    if (!response.ok) {
      const gqlErrors = parsed === null ? [] : readGraphQLErrors(parsed);
      if (gqlErrors.length > 0) {
        throw new AniListRequestError(`AniList rejected the request: ${gqlErrors.join('; ')}`, {
          status: response.status,
          url: this.options.endpoint,
        });
      }
      if (response.status >= 500) {
        throw new AniListUnavailableError(`AniList responded with HTTP ${response.status}`, {
          status: response.status,
          url: this.options.endpoint,
        });
      }
      throw new AniListRequestError(`AniList responded with HTTP ${response.status}`, {
        status: response.status,
        url: this.options.endpoint,
      });
    }

    if (parsed === null) {
      throw new AniListResponseError(
        `AniList returned a body that is not JSON (HTTP ${response.status})`,
        { status: response.status, url: this.options.endpoint },
      );
    }

    const gqlErrors = readGraphQLErrors(parsed);
    if (gqlErrors.length > 0) {
      throw new AniListRequestError(`AniList returned GraphQL errors: ${gqlErrors.join('; ')}`, {
        status: response.status,
        url: this.options.endpoint,
      });
    }

    return parsed;
  }

  private async dispatch(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<AniListResponseLike> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
    try {
      return await this.options.fetchImpl(this.options.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'user-agent': ANILIST_USER_AGENT,
        },
        body: JSON.stringify({ query, variables }),
        signal: controller.signal,
      });
    } catch (error) {
      const timedOut = controller.signal.aborted;
      throw new AniListUnavailableError(
        timedOut
          ? `AniList request timed out after ${this.options.timeoutMs} ms`
          : `AniList request failed: ${describe(error)}`,
        { url: this.options.endpoint, cause: error },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async readBody(response: AniListResponseLike): Promise<string> {
    try {
      return await response.text();
    } catch (error) {
      throw new AniListUnavailableError(
        `reading the AniList response body failed: ${describe(error)}`,
        { status: response.status, url: this.options.endpoint, cause: error },
      );
    }
  }

  /**
   * Waits for `X-RateLimit-Reset` when the previous answer said the budget is exhausted.
   * Without this the client would always discover exhaustion through a 429.
   */
  private async awaitBudget(): Promise<void> {
    const { remaining, resetAtMs } = this.rateLimit;
    if (remaining === null || remaining > 0 || resetAtMs === null) return;

    const wait = Math.min(
      Math.max(0, resetAtMs - this.options.now()),
      this.options.maxRateLimitWaitMs,
    );
    this.rateLimit = { remaining: null, resetAtMs: null };
    if (wait <= 0) return;

    this.options.logger?.debug('anilist budget exhausted, waiting for the reset window', {
      waitMs: wait,
    });
    await this.options.sleep(wait);
  }

  private observeRateLimit(headers: AniListHeadersLike | null | undefined): void {
    if (headers === null || headers === undefined) return;

    const remaining = parseInteger(headers.get('x-ratelimit-remaining'));
    const resetSeconds = parseInteger(headers.get('x-ratelimit-reset'));

    if (remaining !== null) this.rateLimit.remaining = remaining;
    if (resetSeconds !== null) this.rateLimit.resetAtMs = resetSeconds * 1000;
  }
}
