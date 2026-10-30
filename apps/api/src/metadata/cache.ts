/**
 * In-memory TTL + LRU cache for AniList answers (task T2.1: 30 minutes, no external dependency).
 *
 * Two design points that matter to callers:
 * - `null` is a valid cached value (`getById` of an id AniList does not know), so `get()` alone
 *   cannot distinguish "cached null" from "absent" — `lookup()` returns an explicit hit flag.
 * - `now` is injectable so tests advance 30 minutes without waiting, and the api's own clock in
 *   production. There is no timer: expiry is checked on read, which keeps the class passive and
 *   the process free of `setInterval` handles during shutdown.
 */

export const DEFAULT_CACHE_TTL_MS = 30 * 60 * 1000;
export const DEFAULT_CACHE_MAX_ENTRIES = 500;

export type CacheLookup<T> = { hit: true; value: T } | { hit: false };

export interface TtlCacheOptions {
  /** Lifetime of an entry; defaults to 30 min (task requirement). */
  ttlMs?: number;
  /**
   * Hard cap so a long-running api cannot grow without bound: when full, expired entries are
   * dropped first and then the least-recently-used one. `get` counts as use.
   */
  maxEntries?: number;
  /** Injectable clock (ms). Defaults to `Date.now`. */
  now?: () => number;
}

interface CacheEntry<T> {
  readonly value: T;
  readonly expiresAt: number;
}

export class TtlCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private hits = 0;
  private misses = 0;

  constructor(options: TtlCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES);
    this.now = options.now ?? Date.now;
  }

  /** Entries currently stored, expired ones excluded (they are dropped by this call). */
  get size(): number {
    this.prune();
    return this.entries.size;
  }

  get stats(): { readonly hits: number; readonly misses: number; readonly size: number } {
    return { hits: this.hits, misses: this.misses, size: this.entries.size };
  }

  lookup(key: string): CacheLookup<T> {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      this.misses += 1;
      return { hit: false };
    }
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      this.misses += 1;
      return { hit: false };
    }
    // Re-insert to move the key to the end of the Map's insertion order (LRU eviction order).
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return { hit: true, value: entry.value };
  }

  get(key: string): T | undefined {
    const result = this.lookup(key);
    return result.hit ? result.value : undefined;
  }

  set(key: string, value: T): void {
    this.entries.delete(key);
    if (this.entries.size >= this.maxEntries) this.makeRoom();
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  /** Drops expired entries; returns how many were removed. */
  prune(): number {
    if (this.entries.size === 0) return 0;
    const now = this.now();
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  private makeRoom(): void {
    this.prune();
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) return;
      this.entries.delete(oldest.value);
    }
  }
}

/**
 * Cache key normalisation: AniList search is case-insensitive for the latin titles users type, so
 * "  Yagate   Kimi ni Naru " and "yagate kimi ni naru" are the same lookup. NFKC folds full-width
 * characters (common when a title is pasted from a Japanese site) into their ASCII equivalents.
 *
 * Exported because the api will need the same normalisation to build stable cache keys around
 * the client (`GET /api/v1/metadata/search?q=`).
 */
export function normalizeQuery(query: string): string {
  return query.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
}
