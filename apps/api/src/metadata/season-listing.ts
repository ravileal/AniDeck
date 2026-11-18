/**
 * T63 — one page of a cour, cached by *window*.
 *
 * This is the piece the season route talks to. It decides three things and nothing else:
 *
 * 1. **Which window** the requested cour is in (`current`, `future`, `past`) — `season-cache.ts`
 *    owns the clock, this file only asks it.
 * 2. **Whether the answer may be served from disk** — the entry is used when its age is under that
 *    window's TTL (1 day / 15 min / 3 days) and `refresh` was not asked for.
 * 3. **What to do on a miss** — one AniList page through the client, then the same page is written
 *    back to the store with its age reset to zero.
 *
 * The answer carries the cache verdict (`hit`, `ageMs`, `ttlMs`, `window`) instead of hiding it, so
 * the route can put it in a header and a reader can prove the TTL without a debugger. It is also
 * what makes `refresh=1` honest: the flag says "do not read, but do write", so a refresh is visible
 * to the *next* caller.
 *
 * Framework-free, like the rest of `metadata/`: no Nest import, no HTTP concern.
 */
import { DEFAULT_SEASONAL_LIMIT, seasonalPageSize } from './client.js';
import type { MediaSeason, SeasonPageOptions } from './client.js';
import {
  seasonCacheKey,
  seasonWindowKind,
  seasonWindowTtlMs,
  SeasonCacheStore,
} from './season-cache.js';
import type { SeasonWindowKind } from './season-cache.js';
import type { AnimeMetadata, AniListPageInfo, AniListSeasonPage } from './types.js';

/** The subset of `AniListClient` the listing needs. */
export interface SeasonListingSource {
  /**
   * One page plus its `pageInfo` (T63). Optional only because `AniListPort` is implemented by test
   * doubles written before paging existed; the real client always has it.
   */
  seasonPage?: (
    season: MediaSeason,
    year: number,
    options?: SeasonPageOptions,
  ) => Promise<AniListSeasonPage>;
  /** Entries of one page, without the paging answer — the fallback when `seasonPage` is absent. */
  season: (season: MediaSeason, year: number, limit?: number) => Promise<AnimeMetadata[]>;
}

export interface SeasonPageRequest {
  season: MediaSeason;
  year: number;
  /** 1-based page; defaults to 1 (AniList's own numbering). */
  page?: number;
  /** Entries per page; defaults to the route's own default and is clamped to AniList's ceiling. */
  perPage?: number;
  /** `refresh=1`: skip the cache read (and replace the cached page with the fresh answer). */
  refresh?: boolean;
}

/** What the route answers with: the page, its paging verdict and the cache proof. */
export interface SeasonPageAnswer {
  entries: AnimeMetadata[];
  pageInfo: AniListPageInfo;
  cache: {
    hit: boolean;
    /** Age of the served page in ms (0 for a fresh answer). */
    ageMs: number;
    /** The TTL the window allows. */
    ttlMs: number;
    window: SeasonWindowKind;
  };
}

export interface SeasonListingOptions {
  source: SeasonListingSource;
  /** Defaults to a store on `SEASON_CACHE_PATH` (see `season-cache.ts`). */
  store?: SeasonCacheStore;
  /** Injectable clock (ms) for the window decision and the ages. */
  now?: () => number;
}

export class SeasonListing {
  private readonly source: SeasonListingSource;
  private readonly store: SeasonCacheStore;
  private readonly now: () => number;
  /** Single-flight per page: two viewers opening the cour share one AniList call. */
  private readonly pending = new Map<string, Promise<SeasonPageAnswer>>();

  constructor(options: SeasonListingOptions) {
    this.source = options.source;
    this.store =
      options.store ?? new SeasonCacheStore(options.now === undefined ? {} : { now: options.now });
    this.now = options.now ?? Date.now;
  }

  /** The store, so a probe (or a test) can print the file and its size. */
  get cache(): SeasonCacheStore {
    return this.store;
  }

  async page(request: SeasonPageRequest): Promise<SeasonPageAnswer> {
    const perPage = seasonalPageSize(request.perPage ?? DEFAULT_SEASONAL_LIMIT);
    const page = Math.max(Math.trunc(request.page ?? 1) || 1, 1);
    const { season, year } = request;

    const key = seasonCacheKey({ season, year, page, perPage });
    const window = seasonWindowKind(season, year, new Date(this.now()));
    const ttlMs = seasonWindowTtlMs(window);

    if (request.refresh !== true) {
      const hit = this.store.read(key, ttlMs);
      if (hit !== null) {
        return {
          entries: [...hit.entry.entries],
          pageInfo: hit.entry.pageInfo,
          cache: { hit: true, ageMs: hit.ageMs, ttlMs, window },
        };
      }
    }

    const inFlight = this.pending.get(key);
    if (inFlight !== undefined) return inFlight;

    const promise = this.fill({ season, year, page, perPage, key, window, ttlMs }).finally(() => {
      this.pending.delete(key);
    });
    this.pending.set(key, promise);
    return promise;
  }

  /** One AniList page, written back to the store with a fresh `storedAt`. */
  private async fill(input: {
    season: MediaSeason;
    year: number;
    page: number;
    perPage: number;
    key: string;
    window: SeasonWindowKind;
    ttlMs: number;
  }): Promise<SeasonPageAnswer> {
    const answer = await this.fetchPage({
      season: input.season,
      year: input.year,
      page: input.page,
      perPage: input.perPage,
    });

    this.store.write({
      season: input.season,
      year: input.year,
      page: input.page,
      perPage: input.perPage,
      storedAt: this.now(),
      ttlMs: input.ttlMs,
      entries: answer.entries,
      pageInfo: answer.pageInfo,
    });

    return {
      entries: answer.entries,
      pageInfo: answer.pageInfo,
      cache: { hit: false, ageMs: 0, ttlMs: input.ttlMs, window: input.window },
    };
  }

  private async fetchPage(input: {
    season: MediaSeason;
    year: number;
    page: number;
    perPage: number;
  }): Promise<{ entries: AnimeMetadata[]; pageInfo: AniListPageInfo }> {
    if (this.source.seasonPage !== undefined) {
      return this.source.seasonPage(input.season, input.year, {
        page: input.page,
        perPage: input.perPage,
      });
    }

    /*
     * A source without `seasonPage` can still answer a page: `season()` is the same request. It
     * cannot say `hasNextPage`, so "the page came back full" is the only evidence of more — which
     * costs at most one empty extra request at the end of a cour and never drops an entry.
     */
    const entries = await this.source.season(input.season, input.year, input.perPage);
    return {
      entries,
      pageInfo: {
        page: input.page,
        perPage: input.perPage,
        total: null,
        lastPage: null,
        hasNextPage: entries.length >= input.perPage,
      },
    };
  }
}
