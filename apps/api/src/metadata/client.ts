/**
 * AniList GraphQL client (task T2.1) — the only module in the codebase that talks to AniList.
 *
 * Responsibilities, in the order a request flows through them:
 *   1. `RequestQueue` spaces outbound calls ≥ 700 ms apart (AniList's budget is 90 req/min).
 *   2. `TtlCache` answers repeats from memory for 30 min, keyed by normalized query/id.
 *   3. `AniListTransport` owns HTTP: the rate-limit guard, the single 429 retry, the 10 s timeout
 *      and every typed error in `errors.ts` — never a bare `TypeError` from `fetch`.
 *
 * Nothing here imports Nest: the api module (T2.2) wires this class as a provider, exactly like
 * `db/index.ts` stays Nest-free and `db/nest.providers.ts` owns the DI. The wire constants, types
 * and pure helpers live in `client.protocol.ts`; the HTTP exchange lives in `client.transport.ts`.
 */
import { normalizeQuery, TtlCache } from './cache.js';
import { BY_ID_QUERY, SEARCH_QUERY, SEASON_QUERY } from './documents.js';
import { AniListRequestError } from './errors.js';
import { parseMediaResponse, parseSearchResponse, parseSeasonPageResponse } from './parse.js';
import { DEFAULT_MIN_INTERVAL_MS, RequestQueue } from './rate-limit.js';
import { deriveAniListQuery } from './search-rank.js';
import type { AnimeMetadata, AniListSeasonPage } from './types.js';
import {
  ANILIST_ENDPOINT,
  DEFAULT_RETRY_AFTER_CAP_MS,
  DEFAULT_SEARCH_LIMIT,
  DEFAULT_SEASONAL_LIMIT,
  DEFAULT_TIMEOUT_MS,
  MAX_RATE_LIMIT_WAIT_MS,
  clampLimit,
  clampSeasonalPage,
  defaultFetch,
  defaultSleep,
  seasonalPageSize,
} from './client.protocol.js';
import type {
  AniListClientStats,
  AniListFetchLike,
  AniListLogger,
  CacheValue,
  MediaSeason,
  SeasonPageOptions,
} from './client.protocol.js';
import { AniListTransport } from './client.transport.js';
import type { AniListTransportOptions } from './client.transport.js';

export {
  ANILIST_ENDPOINT,
  ANILIST_USER_AGENT,
  DEFAULT_RETRY_AFTER_CAP_MS,
  DEFAULT_RETRY_AFTER_MS,
  DEFAULT_SEARCH_LIMIT,
  DEFAULT_SEASONAL_LIMIT,
  DEFAULT_TIMEOUT_MS,
  MAX_RATE_LIMIT_WAIT_MS,
  MAX_SEARCH_LIMIT,
  MAX_SEASONAL_LIMIT,
  MEDIA_SEASONS,
  currentSeason,
  isMediaSeason,
  parseRetryAfter,
  seasonalPageSize,
} from './client.protocol.js';
export type {
  AniListClientStats,
  AniListFetchLike,
  AniListHeadersLike,
  AniListLogger,
  AniListRequestInit,
  AniListResponseLike,
  CacheValue,
  MediaSeason,
  SeasonPageOptions,
} from './client.protocol.js';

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

export type { AnimeMetadata } from './types.js';

/** The clock and sleep the cache, pacer and transport all share. */
const resolveClock = (options: AniListClientOptions) => ({
  now: options.now ?? Date.now,
  sleep: options.sleep ?? defaultSleep,
});

/** The process-wide pacer; a caller may inject one so two clients cannot pace each other out. */
const resolveQueue = (
  options: AniListClientOptions,
  now: () => number,
  sleep: (ms: number) => Promise<void>,
): RequestQueue =>
  options.queue ??
  new RequestQueue({
    minIntervalMs: options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS,
    now,
    sleep,
  });

/** Everything the transport reads, defaulted exactly as the client's fields always were. */
const resolveTransport = (
  options: AniListClientOptions,
  clock: ReturnType<typeof resolveClock>,
  queue: RequestQueue,
): AniListTransportOptions => ({
  endpoint: options.endpoint ?? ANILIST_ENDPOINT,
  fetchImpl: options.fetchImpl ?? defaultFetch,
  timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  retryAfterCapMs: options.retryAfterCapMs ?? DEFAULT_RETRY_AFTER_CAP_MS,
  maxRateLimitWaitMs: options.maxRateLimitWaitMs ?? MAX_RATE_LIMIT_WAIT_MS,
  now: clock.now,
  sleep: clock.sleep,
  logger: options.logger,
  queue,
});

export class AniListClient {
  private readonly cache: TtlCache<CacheValue>;
  private readonly transport: AniListTransport;
  /** Single-flight: two concurrent identical lookups share one request. */
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(options: AniListClientOptions = {}) {
    const clock = resolveClock(options);
    const queue = resolveQueue(options, clock.now, clock.sleep);
    this.transport = new AniListTransport(resolveTransport(options, clock, queue));
    this.cache = options.cache ?? new TtlCache<CacheValue>({ now: clock.now });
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
      const payload = await this.transport.send(SEARCH_QUERY, { search, perPage });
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
        url: this.transport.endpoint,
      });
    }

    const perPage = seasonalPageSize(options.perPage ?? DEFAULT_SEASONAL_LIMIT);
    const page = clampSeasonalPage(options.page ?? 1);
    const payload = await this.transport.send(SEASON_QUERY, {
      season,
      seasonYear: year,
      perPage,
      page,
    });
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
      throw new AniListRequestError(`invalid AniList id: ${String(id)}`, {
        url: this.transport.endpoint,
      });
    }

    return this.load(`id:${id}`, async () => {
      const body = await this.transport.send(BY_ID_QUERY, { id });
      return parseMediaResponse(body);
    });
  }

  /** Snapshot of the client counters (the live probe and the tests read this). */
  get stats(): AniListClientStats {
    return this.transport.stats;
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
      this.transport.counters.cacheHits += 1;
      return Promise.resolve(cached.value as unknown as T);
    }
    this.transport.counters.cacheMisses += 1;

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
}
