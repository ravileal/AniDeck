/**
 * T63 — the season cache: one TTL per *window*, persisted on disk, with the age of the answer.
 *
 * The rule the user asked for is a clock, not a memory budget:
 *
 * - the **current** cour changes during the day (an episode airs, a score moves), so its page lives
 *   one day;
 * - the **future** cour is announced and then filled in, and a stale "nothing listed yet" is the
 *   worst answer of the three, so it lives 15 minutes;
 * - a **past** cour is history: three days is plenty.
 *
 * Three consequences shape this file:
 *
 * 1. **The TTL is the server's.** The browser never decides how old a cour may be, and the store
 *    hands the age back with the answer so the route can prove it (`x-season-cache-age-ms`).
 * 2. **It survives a restart.** An in-memory `Map` cannot: a `docker compose up` after a deploy
 *    would throw away a day of cached cour and spend the AniList budget again. The store is a JSON
 *    file (`SEASON_CACHE_PATH`, default `./data/season-cache.json`) re-read on every lookup when
 *    the file changed, so a **new instance in the same or a later process** sees what an old one
 *    wrote — which is exactly what the restart test asserts.
 * 3. **The key is the page, not just the cour.** `season + year + page + perPage`: page 2 of a cour
 *    is a different answer from page 1 and they age independently.
 *
 * Nothing here imports Nest (`db/index.ts` / `metadata/client.ts` keep the same discipline); the
 * controller wires one instance per process.
 */
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { AnimeMetadata, AniListPageInfo } from './types.js';
import type { MediaSeason } from './client.js';

/** Which side of the calendar a cour sits on. The *only* input to the TTL. */
export type SeasonWindowKind = 'current' | 'future' | 'past';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The three lifetimes, in milliseconds (T63 §3): current 1 day, future 15 minutes, past 3 days.
 * Exported as a frozen record so the tests and the docs quote the same numbers the route uses.
 */
export const SEASON_WINDOW_TTL_MS: Readonly<Record<SeasonWindowKind, number>> = Object.freeze({
  current: DAY_MS,
  future: 15 * 60 * 1000,
  past: 3 * DAY_MS,
});

/**
 * Default store path when neither `SEASON_CACHE_PATH` nor `DB_PATH` says otherwise: beside the
 * database, relative to the process cwd, like `./data/anime-tracker.db`.
 */
export const DEFAULT_SEASON_CACHE_PATH = './data/season-cache.json';

/**
 * Where the file actually goes.
 *
 * `SEASON_CACHE_PATH` wins; failing that the store sits **next to the database** (`DB_PATH`), which
 * is the one directory the deployment already keeps on a volume. That matters more than it looks:
 * the container's own `/app/data` is thrown away when the image is recreated, and "the cache
 * survives a restart" is the requirement — putting it beside the SQLite file is what makes a
 * `docker compose up -d` after a deploy reuse the day-old cour instead of re-asking AniList.
 */
function defaultStorePath(): string {
  const explicit = process.env['SEASON_CACHE_PATH'];
  if (explicit !== undefined && explicit !== '') return explicit;

  const dbPath = process.env['DB_PATH'];
  if (
    dbPath !== undefined &&
    dbPath !== '' &&
    dbPath !== ':memory:' &&
    !dbPath.startsWith('file::memory:')
  ) {
    return join(dirname(dbPath), 'season-cache.json');
  }
  return DEFAULT_SEASON_CACHE_PATH;
}

/** Hard cap, so a store that is never cleaned cannot grow without bound. */
export const DEFAULT_SEASON_CACHE_MAX_ENTRIES = 200;

/** `WINTER`/`SPRING`/`SUMMER`/`FALL` in calendar order — the same list the client sends AniList. */
const SEASON_ORDER: readonly MediaSeason[] = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];

/** A cour as one integer: `year * 4 + seasonIndex`, which is what "before/after" means. */
export function seasonOrdinal(season: MediaSeason, year: number): number {
  const index = SEASON_ORDER.indexOf(season);
  return year * SEASON_ORDER.length + (index < 0 ? 0 : index);
}

/**
 * The window a cour belongs to, relative to `now`: the calendar cour is **current**, anything
 * later is **future** and anything earlier is **past**. The comparison is by ordinal (not by year)
 * so `WINTER 2027` seen from `FALL 2026` is future while `SUMMER 2026` is past.
 */
export function seasonWindowKind(
  season: MediaSeason,
  year: number,
  now: Date = new Date(),
): SeasonWindowKind {
  const currentMonth = now.getMonth();
  const currentSeason = SEASON_ORDER[Math.floor(currentMonth / 3)] ?? 'WINTER';
  const current = seasonOrdinal(currentSeason, now.getFullYear());
  const target = seasonOrdinal(season, year);
  if (target === current) return 'current';
  return target > current ? 'future' : 'past';
}

/** How long an answer for this window may be served. */
export function seasonWindowTtlMs(kind: SeasonWindowKind): number {
  return SEASON_WINDOW_TTL_MS[kind];
}

/** One cached page. Plain JSON: the store writes these objects verbatim. */
export interface SeasonCacheEntry {
  readonly season: MediaSeason;
  readonly year: number;
  readonly page: number;
  readonly perPage: number;
  /** Epoch ms of the AniList answer this entry came from. */
  readonly storedAt: number;
  /** The window TTL in force when the entry was written (used for pruning). */
  readonly ttlMs: number;
  readonly entries: readonly AnimeMetadata[];
  readonly pageInfo: AniListPageInfo;
}

/** A read that hit: the entry and how old it is, which is what the route reports. */
export interface SeasonCacheHit {
  readonly entry: SeasonCacheEntry;
  readonly ageMs: number;
}

/** Stable cache key: the cour, the page and the page size (T63 §3). */
export function seasonCacheKey(input: {
  season: MediaSeason;
  year: number;
  page: number;
  perPage: number;
}): string {
  return `season:${input.season}:${input.year}:${input.page}:${input.perPage}`;
}

export interface SeasonCacheStoreOptions {
  /** File the entries live in. `:memory:` (or an empty string) keeps them in this instance only. */
  path?: string;
  /** Injectable clock (ms), so the tests advance 1 day without waiting. */
  now?: () => number;
  maxEntries?: number;
}

interface StoredFile {
  version: 1;
  entries: Record<string, SeasonCacheEntry>;
}

/**
 * A TTL store whose entries live on disk.
 *
 * The in-memory map is only a mirror of the file: every read re-reads it when the file changed
 * (mtime or size), so two instances — the "restart" the acceptance asks for, and a second replica —
 * agree on what is cached. A missing or unreadable file is an empty store, never a boot failure:
 * losing the cache costs AniList calls, not availability.
 */
export class SeasonCacheStore {
  private readonly path: string | null;
  private readonly now: () => number;
  private readonly maxEntries: number;
  private entries = new Map<string, SeasonCacheEntry>();
  /** Signature (`mtimeMs:size`) of the file the mirror was read from; `null` when never read. */
  private loadedSignature: string | null = null;
  private loaded = false;

  constructor(options: SeasonCacheStoreOptions = {}) {
    const path = options.path ?? defaultStorePath();
    this.path = path === '' || path === ':memory:' ? null : resolvePath(path);
    this.now = options.now ?? Date.now;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_SEASON_CACHE_MAX_ENTRIES);
  }

  /** Where the entries live (`null` for an in-memory store); the probe and the tests print it. */
  get file(): string | null {
    return this.path;
  }

  /** Entries held right now, expired ones excluded (pruning them as it goes). */
  get size(): number {
    this.loadIfChanged();
    this.prune();
    return this.entries.size;
  }

  /** The entry for `key` when it is younger than `ttlMs`; `null` when absent or too old. */
  read(key: string, ttlMs: number): SeasonCacheHit | null {
    this.loadIfChanged();
    const entry = this.entries.get(key);
    if (entry === undefined) return null;

    const ageMs = this.now() - entry.storedAt;
    if (ageMs < 0 || ageMs >= ttlMs) return null;
    return { entry, ageMs };
  }

  /** Stores one page and persists the file (atomically: temp file, then rename). */
  write(entry: SeasonCacheEntry): void {
    this.loadIfChanged();
    this.entries.set(seasonCacheKey(entry), entry);
    this.prune();
    this.persist();
  }

  /** Drops every entry (`refresh=1` on a single page does not need this; tests do). */
  clear(): void {
    this.entries.clear();
    this.loaded = true;
    this.persist();
  }

  /** Removes expired entries; returns how many went away. */
  prune(): number {
    const now = this.now();
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.storedAt + entry.ttlMs <= now) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    // The cap is on *live* entries: drop the oldest until the store fits.
    if (this.entries.size > this.maxEntries) {
      const oldestFirst = [...this.entries.entries()].sort(
        (left, right) => left[1].storedAt - right[1].storedAt,
      );
      for (const [key] of oldestFirst.slice(0, this.entries.size - this.maxEntries)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * Re-reads the file when it changed under us. The first call in an instance is the "restart":
   * the file written by the previous instance is read here, which is why a fresh store answers from
   * disk without a single AniList call.
   */
  private loadIfChanged(): void {
    if (this.path === null) {
      this.loaded = true;
      return;
    }
    const signature = this.signature();
    if (this.loaded && signature === this.loadedSignature) return;

    this.loaded = true;
    this.loadedSignature = signature;
    if (signature === null) {
      this.entries = new Map();
      return;
    }

    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as unknown;
      this.entries = new Map(Object.entries(readEntries(parsed)));
    } catch {
      // A truncated/corrupt file is an empty cache: the api keeps answering, just slower.
      this.entries = new Map();
    }
  }

  /** `mtimeMs:size` of the file, or `null` when it does not exist yet. */
  private signature(): string | null {
    if (this.path === null) return null;
    try {
      const stat = statSync(this.path);
      return `${String(stat.mtimeMs)}:${String(stat.size)}`;
    } catch {
      return null;
    }
  }

  private persist(): void {
    if (this.path === null) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const payload: StoredFile = { version: 1, entries: Object.fromEntries(this.entries) };
      const temporary = `${this.path}.${String(process.pid)}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(payload)}\n`, 'utf8');
      renameSync(temporary, this.path);
      this.loadedSignature = this.signature();
    } catch {
      // A read-only or full disk must not fail the route: the in-memory answer is still correct,
      // it just will not survive the process.
    }
  }
}

/** Absolute path for a relative one; the api runs from the repo/app root, like `DB_PATH`. */
function resolvePath(path: string): string {
  return isAbsolute(path) ? path : resolve(path);
}

/**
 * The `entries` object of a stored file, defensively: an entry that lost its shape (an old
 * version, a hand-edited file) is dropped instead of being served as a half-page.
 */
function readEntries(parsed: unknown): Record<string, SeasonCacheEntry> {
  if (typeof parsed !== 'object' || parsed === null) return {};
  const entries = (parsed as StoredFile).entries;
  if (typeof entries !== 'object' || entries === null) return {};

  const usable: Record<string, SeasonCacheEntry> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (isEntry(value)) usable[key] = value;
  }
  return usable;
}

function isEntry(value: unknown): value is SeasonCacheEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as SeasonCacheEntry;
  return (
    typeof entry.storedAt === 'number' &&
    typeof entry.ttlMs === 'number' &&
    typeof entry.page === 'number' &&
    typeof entry.perPage === 'number' &&
    typeof entry.year === 'number' &&
    Array.isArray(entry.entries) &&
    typeof entry.pageInfo === 'object' &&
    entry.pageInfo !== null
  );
}
