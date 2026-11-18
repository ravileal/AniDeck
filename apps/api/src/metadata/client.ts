/**
 * AniList GraphQL client (task T2.1) — the only module in the codebase that talks to AniList.
 *
 * Responsibilities, in the order a request flows through them:
 *   1. `RequestQueue` spaces outbound calls ≥ 700 ms apart (AniList's budget is 90 req/min).
 *   2. `TtlCache` answers repeats from memory for 30 min, keyed by normalized query/id.
 *   3. The rate-limit guard honours `X-RateLimit-Remaining`/`X-RateLimit-Reset`: once AniList says
 *      the budget is spent, the next call waits for the reset instead of burning a 429.
 *   4. HTTP 429 waits `Retry-After` (capped at 5 s), retries exactly once, then throws
 *      `AniListUnavailableError`. Timeouts are 10 s. Every failure is one of the typed errors in
 *      `errors.ts` — never a bare `TypeError` from `fetch`.
 *
 * Nothing here imports Nest: the api module (T2.2) wires this class as a provider, exactly like
 * `db/index.ts` stays Nest-free and `db/nest.providers.ts` owns the DI.
 */
import { normalizeQuery, TtlCache } from './cache.js';
import { BY_ID_QUERY, SEARCH_QUERY, SEASON_QUERY } from './documents.js';
import { AniListRequestError, AniListResponseError, AniListUnavailableError } from './errors.js';
import {
  parseMediaResponse,
  parseSearchResponse,
  parseSeasonPageResponse,
  readGraphQLErrors,
} from './parse.js';
import { DEFAULT_MIN_INTERVAL_MS, RequestQueue } from './rate-limit.js';
import { deriveAniListQuery } from './search-rank.js';
import type { AnimeMetadata, AniListSeasonPage } from './types.js';

export const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
export const ANILIST_USER_AGENT = 'anime-tracker/0.1';
export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_RETRY_AFTER_CAP_MS = 5_000;
export const DEFAULT_RETRY_AFTER_MS = 1_000;
export const DEFAULT_SEARCH_LIMIT = 10;
/** AniList's own `perPage` ceiling. */
export const MAX_SEARCH_LIMIT = 50;
/**
 * T42: the seasonal column asks for 20 entries. T63 raises the route's own ceiling to AniList's
 * `perPage` maximum: a cour holds more than 30 entries (117 for FALL 2026), and a ceiling below the
 * source is a silent cut — the screen asks for 50 and walks the pages.
 */
export const DEFAULT_SEASONAL_LIMIT = 20;
export const MAX_SEASONAL_LIMIT = 50;

/** AniList `MediaSeason` values, in calendar order. */
export const MEDIA_SEASONS = ['WINTER', 'SPRING', 'SUMMER', 'FALL'] as const;
export type MediaSeason = (typeof MEDIA_SEASONS)[number];

/** `true` for a season AniList accepts; case-insensitive so `winter` is a valid query value. */
export const isMediaSeason = (value: string): value is MediaSeason =>
  (MEDIA_SEASONS as readonly string[]).includes(value.trim().toUpperCase());

/**
 * The cour a date falls in: Dec–Feb WINTER, Mar–May SPRING, Jun–Aug SUMMER, Sep–Nov FALL.
 *
 * This is the default of `GET /metadata/season` when the caller names neither argument, and the
 * browser uses the same rule for the side column's initial request. AniList's own season boundaries
 * are the calendar quarters, so the month is the whole decision.
 */
export function currentSeason(now: Date = new Date()): { season: MediaSeason; year: number } {
  const month = now.getMonth();
  const season = MEDIA_SEASONS[Math.floor(month / 3)] ?? 'WINTER';
  return { season, year: now.getFullYear() };
}
/** Hard cap on a wait derived from `X-RateLimit-Reset`, so a bogus header cannot stall the api. */
export const MAX_RATE_LIMIT_WAIT_MS = 60_000;

/** Structural subset of `Response`; the tests hand back plain objects. */
export interface AniListHeadersLike {
  get(name: string): string | null;
}

export interface AniListResponseLike {
  readonly ok: boolean;
  readonly status: number;
  readonly headers?: AniListHeadersLike | null;
  text(): Promise<string>;
}

export interface AniListRequestInit {
  readonly method: 'POST';
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly signal: AbortSignal;
}

export type AniListFetchLike = (
  url: string,
  init: AniListRequestInit,
) => Promise<AniListResponseLike>;

export interface AniListLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
}

export interface AniListClientStats {
  /** HTTP attempts actually made, retries included. */
  readonly requests: number;
  /** 429 retries performed. */
  readonly retries: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly lastStatus: number | null;
  /** Bytes of the last response body (the probe prints this). */
  readonly lastBytes: number | null;
}

export interface AniListClientOptions {
  /** Overrides the endpoint (tests, or a local proxy during debugging). */
  endpoint?: string;
  /** Defaults to `globalThis.fetch`. */
  fetchImpl?: AniListFetchLike;
  timeoutMs?: number;
  /** Cap applied to `Retry-After`; default 5 s per the task contract. */
  retryAfterCapMs?: number;
  /** Cap applied to a `X-RateLimit-Reset` wait; default 60 s. */
  maxRateLimitWaitMs?: number;
  minIntervalMs?: number;
  /** Shared cache (the api wants one instance per process); a private one is created otherwise. */
  cache?: TtlCache<CacheValue>;
  queue?: RequestQueue;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  logger?: AniListLogger;
}

/** What the cache stores: a search page, one media, or a `null` "id not found" answer. */
export type CacheValue = AnimeMetadata | AnimeMetadata[] | null;

/** T63 — what one seasonal page request asks for. */
export interface SeasonPageOptions {
  /** AniList `perPage`, clamped to 1..`MAX_SEASONAL_LIMIT`. Defaults to `DEFAULT_SEASONAL_LIMIT`. */
  perPage?: number;
  /** 1-based AniList page. Defaults to 1; a smaller/absurd value is clamped instead of failing. */
  page?: number;
}

export type { AnimeMetadata } from './types.js';

const defaultFetch: AniListFetchLike = (url, init) => globalThis.fetch(url, init);

export class AniListClient {
  private readonly endpoint: string;
  private readonly fetchImpl: AniListFetchLike;
  private readonly timeoutMs: number;
  private readonly retryAfterCapMs: number;
  private readonly maxRateLimitWaitMs: number;
  private readonly cache: TtlCache<CacheValue>;
  private readonly queue: RequestQueue;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly logger: AniListLogger | undefined;
  /** Single-flight: two concurrent identical lookups share one request. */
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly counters = {
    requests: 0,
    retries: 0,
    cacheHits: 0,
    cacheMisses: 0,
    lastStatus: null as number | null,
    lastBytes: null as number | null,
  };
  /** Last budget reported by AniList; `remaining: 0` + `resetAtMs` blocks the next call. */
  private rateLimit: { remaining: number | null; resetAtMs: number | null } = {
    remaining: null,
    resetAtMs: null,
  };

  constructor(options: AniListClientOptions = {}) {
    this.endpoint = options.endpoint ?? ANILIST_ENDPOINT;
    this.fetchImpl = options.fetchImpl ?? defaultFetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.retryAfterCapMs = options.retryAfterCapMs ?? DEFAULT_RETRY_AFTER_CAP_MS;
    this.maxRateLimitWaitMs = options.maxRateLimitWaitMs ?? MAX_RATE_LIMIT_WAIT_MS;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? defaultSleep;
    this.cache = options.cache ?? new TtlCache<CacheValue>({ now: this.now });
    this.queue =
      options.queue ??
      new RequestQueue({
        minIntervalMs: options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS,
        now: this.now,
        sleep: this.sleep,
      });
    this.logger = options.logger;
  }

  /**
   * Search by title. Resolves to `[]` only for a blank query or a genuine empty result page;
   * every failure rejects with a typed `AniListError`.
   *
   * T42: the phrase sent to AniList is the derived title window, never the raw text. Two different
   * queries that start with the same three tokens (`yagate kimi ni naru` and `yagate kimi ni naru
   * bloom into you`) therefore share one cache entry **and** one outbound call — the prefix cache
   * the type-ahead needs. The caller still scores and merges the answer (`search-rank.ts`).
   */
  async search(query: string, limit: number = DEFAULT_SEARCH_LIMIT): Promise<AnimeMetadata[]> {
    const search = deriveAniListQuery(query);
    if (search === '') return [];

    const perPage = clampLimit(limit);
    const body = await this.load(`search:${normalizeQuery(search)}:${perPage}`, async () => {
      const payload = await this.send(SEARCH_QUERY, { search, perPage });
      return parseSearchResponse(payload);
    });
    return body;
  }

  /**
   * T63 — one AniList season page (`GET /api/v1/metadata/season`).
   *
   * The client owns no cache here any more: the season cache is per *window* (1 day current,
   * 15 min future, 3 days past), it survives a restart, and it has to report its own age — none of
   * which an in-memory 30-minute map can do. `season-listing.ts` is that cache; this method is the
   * single queued HTTP page it fills from, so a miss costs exactly one AniList call.
   *
   * The season/year are validated by the controller; the client clamps the page size and the page
   * index (AniList rejects `page: 0`).
   */
  async seasonPage(
    season: MediaSeason,
    year: number,
    options: SeasonPageOptions = {},
  ): Promise<AniListSeasonPage> {
    if (!Number.isInteger(year) || year < 1) {
      throw new AniListRequestError(`invalid season year: ${String(year)}`, {
        url: this.endpoint,
      });
    }

    const perPage = seasonalPageSize(options.perPage ?? DEFAULT_SEASONAL_LIMIT);
    const page = clampSeasonalPage(options.page ?? 1);
    const payload = await this.send(SEASON_QUERY, { season, seasonYear: year, perPage, page });
    return parseSeasonPageResponse(payload, { page, perPage });
  }

  /**
   * T42 — the entries of one cour page, without the paging answer.
   *
   * Kept as the small surface other callers (and the `AniListPort` stubs) already know. It goes
   * through `seasonPage`, so it is the same query and the same clamp.
   */
  async season(
    season: MediaSeason,
    year: number,
    limit: number = DEFAULT_SEASONAL_LIMIT,
  ): Promise<AnimeMetadata[]> {
    const result = await this.seasonPage(season, year, { perPage: limit });
    return result.entries;
  }

  /** One media by AniList id; `null` when AniList answers `data.Media: null`. */
  async getById(id: number): Promise<AnimeMetadata | null> {
    if (!Number.isInteger(id) || id <= 0) {
      throw new AniListRequestError(`invalid AniList id: ${String(id)}`, { url: this.endpoint });
    }

    return this.load(`id:${id}`, async () => {
      const body = await this.send(BY_ID_QUERY, { id });
      return parseMediaResponse(body);
    });
  }

  /** Snapshot of the client counters (the live probe and the tests read this). */
  get stats(): AniListClientStats {
    return { ...this.counters };
  }

  /** Cache counters, so the api can log hit rate without reaching into the cache instance. */
  get cacheStats(): { readonly hits: number; readonly misses: number; readonly size: number } {
    return this.cache.stats;
  }

  /** Drops every cached answer (used by tests and by a manual "refresh" route later). */
  clearCache(): void {
    this.cache.clear();
  }

  private load<T>(key: string, loader: () => Promise<T>): Promise<T> {
    return this.loadFrom(this.cache, key, loader);
  }

  private loadFrom<T>(
    cache: TtlCache<CacheValue>,
    key: string,
    loader: () => Promise<T>,
  ): Promise<T> {
    const cached = cache.lookup(key);
    if (cached.hit) {
      this.counters.cacheHits += 1;
      return Promise.resolve(cached.value as unknown as T);
    }
    this.counters.cacheMisses += 1;

    const inFlight = this.pending.get(key);
    if (inFlight !== undefined) return inFlight as Promise<T>;

    const promise = loader()
      .then((value) => {
        // Only successful answers are cached: a 500 must not poison the entry for 30 min.
        cache.set(key, value as CacheValue);
        return value;
      })
      .finally(() => {
        this.pending.delete(key);
      });

    this.pending.set(key, promise);
    return promise;
  }

  /** One queued HTTP exchange, including the 429 retry. */
  private async send(query: string, variables: Record<string, unknown>): Promise<unknown> {
    return this.queue.run(async () => {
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
        const retryAfterMs = Math.min(
          parseRetryAfter(response.headers, this.now()),
          this.retryAfterCapMs,
        );
        if (retried) {
          throw new AniListUnavailableError(
            'AniList kept answering HTTP 429 after the single retry',
            { status: 429, retryAfterMs, url: this.endpoint },
          );
        }
        retried = true;
        this.counters.retries += 1;
        this.logger?.debug('anilist rate limited the request, retrying once', { retryAfterMs });
        if (retryAfterMs > 0) await this.sleep(retryAfterMs);
        continue;
      }

      const parsed = tryParseJson(text);

      if (!response.ok) {
        const gqlErrors = parsed === null ? [] : readGraphQLErrors(parsed);
        if (gqlErrors.length > 0) {
          throw new AniListRequestError(`AniList rejected the request: ${gqlErrors.join('; ')}`, {
            status: response.status,
            url: this.endpoint,
          });
        }
        if (response.status >= 500) {
          throw new AniListUnavailableError(`AniList responded with HTTP ${response.status}`, {
            status: response.status,
            url: this.endpoint,
          });
        }
        throw new AniListRequestError(`AniList responded with HTTP ${response.status}`, {
          status: response.status,
          url: this.endpoint,
        });
      }

      if (parsed === null) {
        throw new AniListResponseError(
          `AniList returned a body that is not JSON (HTTP ${response.status})`,
          { status: response.status, url: this.endpoint },
        );
      }

      const gqlErrors = readGraphQLErrors(parsed);
      if (gqlErrors.length > 0) {
        throw new AniListRequestError(`AniList returned GraphQL errors: ${gqlErrors.join('; ')}`, {
          status: response.status,
          url: this.endpoint,
        });
      }

      return parsed;
    }
  }

  private async dispatch(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<AniListResponseLike> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(this.endpoint, {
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
          ? `AniList request timed out after ${this.timeoutMs} ms`
          : `AniList request failed: ${describe(error)}`,
        { url: this.endpoint, cause: error },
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
        { status: response.status, url: this.endpoint, cause: error },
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

    const wait = Math.min(Math.max(0, resetAtMs - this.now()), this.maxRateLimitWaitMs);
    this.rateLimit = { remaining: null, resetAtMs: null };
    if (wait <= 0) return;

    this.logger?.debug('anilist budget exhausted, waiting for the reset window', { waitMs: wait });
    await this.sleep(wait);
  }

  private observeRateLimit(headers: AniListHeadersLike | null | undefined): void {
    if (headers === null || headers === undefined) return;

    const remaining = parseInteger(headers.get('x-ratelimit-remaining'));
    const resetSeconds = parseInteger(headers.get('x-ratelimit-reset'));

    if (remaining !== null) this.rateLimit.remaining = remaining;
    if (resetSeconds !== null) this.rateLimit.resetAtMs = resetSeconds * 1000;
  }
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const clampLimit = (limit: number): number => {
  if (!Number.isFinite(limit)) return DEFAULT_SEARCH_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_SEARCH_LIMIT);
};

/**
 * An effective `perPage`: a non-numeric/absurd value falls back to the default and anything past
 * AniList's ceiling is clamped, so no caller can ask a cour for more than the source can answer in
 * one page (or for zero entries by sending `limit=0`).
 *
 * Exported because the season cache keys on the *effective* page size: `season-listing.ts` has to
 * produce the same number the client will actually send, or a hit would be stored under a key no
 * later request asks for.
 */
export function seasonalPageSize(limit: number): number {
  if (!Number.isFinite(limit)) return DEFAULT_SEASONAL_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_SEASONAL_LIMIT);
}

/** AniList pages are 1-based and reject `page: 0`; a caller that sends nonsense gets page 1. */
const clampSeasonalPage = (page: number): number => {
  if (!Number.isFinite(page)) return 1;
  return Math.max(Math.trunc(page), 1);
};

/**
 * `Retry-After` per RFC 9110: delta-seconds or an HTTP date. Missing/unparseable values fall back
 * to 1 s (AniList always sends seconds in practice, but a proxy may rewrite the header).
 */
export function parseRetryAfter(
  headers: AniListHeadersLike | null | undefined,
  nowMs: number,
): number {
  const raw = headers?.get('retry-after')?.trim() ?? '';
  if (raw === '') return DEFAULT_RETRY_AFTER_MS;

  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));

  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.max(0, date - nowMs);

  return DEFAULT_RETRY_AFTER_MS;
}

function parseInteger(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
