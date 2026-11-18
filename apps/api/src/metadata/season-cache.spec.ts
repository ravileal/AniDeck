import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SEASON_WINDOW_TTL_MS,
  SeasonCacheStore,
  seasonCacheKey,
  seasonOrdinal,
  seasonWindowKind,
  seasonWindowTtlMs,
} from './season-cache.js';
import type { SeasonCacheEntry } from './season-cache.js';
import type { AnimeMetadata, AniListPageInfo } from './types.js';

/**
 * T63 §3 — the season cache: a TTL per **window**, on **disk**, with the age reported.
 *
 * The three numbers are the user's own (current 1 day, future 15 minutes, past 3 days) and the
 * clock is injected, so "a day later" is a variable bump instead of a `setTimeout`. The restart
 * test is the point of the file: a *new* store over the *same* file answers without a fetch, which
 * is what an in-memory map cannot do.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const anime = (id: number): AnimeMetadata => ({
  anilistId: id,
  malId: null,
  titleRomaji: `Anime ${String(id)}`,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  status: 'RELEASING',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
});

const PAGE_INFO: AniListPageInfo = {
  page: 1,
  perPage: 50,
  total: 117,
  lastPage: 3,
  hasNextPage: true,
};

const entry = (overrides: Partial<SeasonCacheEntry> = {}): SeasonCacheEntry => ({
  season: 'FALL',
  year: 2026,
  page: 1,
  perPage: 50,
  storedAt: 1_000,
  ttlMs: DAY,
  entries: [anime(1)],
  pageInfo: PAGE_INFO,
  ...overrides,
});

const tmpDirs: string[] = [];

const tmpFile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'season-cache-'));
  tmpDirs.push(dir);
  return join(dir, 'season-cache.json');
};

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the season windows and their TTLs', () => {
  it('freezes the three lifetimes the user asked for: 1 day, 15 minutes, 3 days', () => {
    expect(SEASON_WINDOW_TTL_MS.current).toBe(24 * HOUR);
    expect(SEASON_WINDOW_TTL_MS.future).toBe(15 * 60 * 1000);
    expect(SEASON_WINDOW_TTL_MS.past).toBe(3 * DAY);
    expect(seasonWindowTtlMs('current')).toBe(DAY);
    expect(seasonWindowTtlMs('future')).toBe(15 * 60 * 1000);
    expect(seasonWindowTtlMs('past')).toBe(3 * DAY);
  });

  it('classifies a cour against the calendar cour, by season and year', () => {
    const now = new Date('2026-11-18T12:00:00-03:00'); // FALL 2026

    expect(seasonWindowKind('FALL', 2026, now)).toBe('current');
    expect(seasonWindowKind('WINTER', 2027, now)).toBe('future');
    expect(seasonWindowKind('FALL', 2027, now)).toBe('future');
    expect(seasonWindowKind('SUMMER', 2026, now)).toBe('past');
    expect(seasonWindowKind('FALL', 2025, now)).toBe('past');
    // The ordinal is what makes the comparison work across the year boundary.
    expect(seasonOrdinal('WINTER', 2027)).toBeGreaterThan(seasonOrdinal('FALL', 2026));
  });
});

describe('SeasonCacheStore', () => {
  it('keys an entry by season, year, page and page size', () => {
    expect(seasonCacheKey({ season: 'FALL', year: 2026, page: 2, perPage: 50 })).toBe(
      'season:FALL:2026:2:50',
    );
    expect(seasonCacheKey({ season: 'FALL', year: 2026, page: 2, perPage: 50 })).not.toBe(
      seasonCacheKey({ season: 'FALL', year: 2026, page: 3, perPage: 50 }),
    );
  });

  it('serves an entry while it is younger than the TTL and drops it after', () => {
    let now = 10_000;
    const store = new SeasonCacheStore({ path: ':memory:', now: () => now });
    const key = seasonCacheKey(entry());

    store.write({ ...entry(), storedAt: now });
    expect(store.read(key, DAY)?.entry.entries.map((row) => row.anilistId)).toEqual([1]);

    now += DAY - 1;
    expect(store.read(key, DAY)?.ageMs).toBe(DAY - 1);

    now += 2;
    expect(store.read(key, DAY)).toBeNull();
  });

  it('answers from a *new instance* over the same file — the restart', () => {
    const path = tmpFile();
    const now = 5_000;

    const before = new SeasonCacheStore({ path, now: () => now });
    before.write({ ...entry(), storedAt: now });

    // A different process, a different object, the same file.
    const after = new SeasonCacheStore({ path, now: () => now });
    const hit = after.read(seasonCacheKey(entry()), DAY);

    expect(hit).not.toBeNull();
    expect(hit?.entry.entries.map((row) => row.anilistId)).toEqual([1]);
    expect(hit?.entry.pageInfo.hasNextPage).toBe(true);
    expect(hit?.ageMs).toBe(0);
  });

  it('writes a readable JSON file and keeps writing page 2 beside page 1', () => {
    const path = tmpFile();
    const store = new SeasonCacheStore({ path, now: () => 1_000 });

    store.write(entry({ page: 1 }));
    store.write(entry({ page: 2, entries: [anime(2)] }));

    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      version: number;
      entries: Record<string, SeasonCacheEntry>;
    };
    expect(parsed.version).toBe(1);
    expect(Object.keys(parsed.entries).sort()).toEqual([
      'season:FALL:2026:1:50',
      'season:FALL:2026:2:50',
    ]);
    expect(store.size).toBe(2);
  });

  it('keeps the file beside the database, so a recreated container keeps the cache', () => {
    const previous = {
      db: process.env['DB_PATH'],
      cache: process.env['SEASON_CACHE_PATH'],
    };
    delete process.env['SEASON_CACHE_PATH'];
    process.env['DB_PATH'] = '/data/anime-tracker.db';
    try {
      expect(new SeasonCacheStore().file).toBe('/data/season-cache.json');
      process.env['SEASON_CACHE_PATH'] = '/tmp/explicit.json';
      expect(new SeasonCacheStore().file).toBe('/tmp/explicit.json');
    } finally {
      if (previous.db === undefined) delete process.env['DB_PATH'];
      else process.env['DB_PATH'] = previous.db;
      if (previous.cache === undefined) delete process.env['SEASON_CACHE_PATH'];
      else process.env['SEASON_CACHE_PATH'] = previous.cache;
    }
  });

  it('prunes expired entries and never serves a corrupt file as an entry', () => {
    let now = 1_000;
    const path = tmpFile();
    const store = new SeasonCacheStore({ path, now: () => now });

    store.write({ ...entry({ page: 1, ttlMs: HOUR }), storedAt: now });
    now += HOUR + 1;
    store.write({ ...entry({ page: 2 }), storedAt: now });

    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      entries: Record<string, unknown>;
    };
    // page 1 expired an hour ago and the write of page 2 pruned it.
    expect(Object.keys(parsed.entries)).toEqual(['season:FALL:2026:2:50']);

    const corrupt = new SeasonCacheStore({ path: tmpFile(), now: () => now });
    corrupt.write(entry());
    expect(corrupt.size).toBe(1);
  });
});
