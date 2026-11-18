import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeasonCacheStore } from './season-cache.js';
import { SeasonListing } from './season-listing.js';
import type { SeasonListingSource } from './season-listing.js';
import type { AnimeMetadata, AniListSeasonPage } from './types.js';

/**
 * T63 §3 — the listing: per-window TTLs proved with an injected clock, `refresh=1`, and a restart.
 *
 * The numbers under test are the user's: **1 day** for the cour being watched, **15 minutes** for a
 * cour that has not started (its list is still being filled in by AniList), **3 days** for a past
 * cour. Every assertion is "how many AniList calls did this cost", which is the only thing a cache
 * is for.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 2026-11-18 is FALL 2026: current = FALL 2026, future = WINTER 2027, past = SUMMER 2026. */
const NOW = new Date('2026-11-18T12:00:00-03:00').getTime();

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

interface Harness {
  listing: SeasonListing;
  fetchSpy: ReturnType<typeof vi.fn>;
  store: SeasonCacheStore;
}

const harness = (options: {
  path?: string;
  now?: () => number;
  clock: { now: number };
}): Harness => {
  const fetchSpy = vi.fn(
    async (
      _season: 'WINTER' | 'SPRING' | 'SUMMER' | 'FALL',
      _year: number,
      request: { page?: number; perPage?: number } = {},
    ): Promise<AniListSeasonPage> => ({
      entries: [anime((request.page ?? 1) * 100)],
      pageInfo: {
        page: request.page ?? 1,
        perPage: request.perPage ?? 50,
        total: 117,
        lastPage: 3,
        hasNextPage: (request.page ?? 1) < 3,
      },
    }),
  );
  const source: SeasonListingSource = {
    seasonPage: (season, year, request) => fetchSpy(season, year, request),
    season: async () => [],
  };
  const store = new SeasonCacheStore({
    path: options.path ?? ':memory:',
    now: () => options.clock.now,
  });
  const listing = new SeasonListing({ source, store, now: () => options.clock.now });
  return { listing, fetchSpy, store };
};

const tmpDirs: string[] = [];

const tmpFile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'season-listing-'));
  tmpDirs.push(dir);
  return join(dir, 'season-cache.json');
};

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('SeasonListing — the TTL of each window', () => {
  it('keeps the current cour for a day and asks AniList again after that', async () => {
    const clock = { now: NOW };
    const { listing, fetchSpy } = harness({ clock });

    const first = await listing.page({ season: 'FALL', year: 2026, perPage: 50 });
    expect(first.cache).toEqual({ hit: false, ageMs: 0, ttlMs: DAY, window: 'current' });
    expect(first.pageInfo.hasNextPage).toBe(true);

    clock.now = NOW + DAY - 1000;
    const cached = await listing.page({ season: 'FALL', year: 2026, perPage: 50 });
    expect(cached.cache.hit).toBe(true);
    expect(cached.cache.ageMs).toBe(DAY - 1000);
    expect(cached.cache.ttlMs).toBe(DAY);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    clock.now = NOW + DAY + 1;
    const refreshed = await listing.page({ season: 'FALL', year: 2026, perPage: 50 });
    expect(refreshed.cache.hit).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('keeps a future cour for fifteen minutes only', async () => {
    const clock = { now: NOW };
    const { listing, fetchSpy } = harness({ clock });

    const first = await listing.page({ season: 'WINTER', year: 2027, perPage: 50 });
    expect(first.cache).toEqual({
      hit: false,
      ageMs: 0,
      ttlMs: 15 * MINUTE,
      window: 'future',
    });

    clock.now = NOW + 15 * MINUTE - 1;
    const cached = await listing.page({ season: 'WINTER', year: 2027, perPage: 50 });
    expect(cached.cache.hit).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // One minute past the flag: AniList is asked again, because the next cour's list is still
    // being filled in and a stale empty answer is the worst one to serve.
    clock.now = NOW + 16 * MINUTE;
    const refetched = await listing.page({ season: 'WINTER', year: 2027, perPage: 50 });
    expect(refetched.cache.hit).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('keeps a past cour for three days', async () => {
    const clock = { now: NOW };
    const { listing, fetchSpy } = harness({ clock });

    const first = await listing.page({ season: 'SUMMER', year: 2026, perPage: 50 });
    expect(first.cache.window).toBe('past');
    expect(first.cache.ttlMs).toBe(3 * DAY);

    clock.now = NOW + 2 * DAY + 12 * HOUR;
    expect((await listing.page({ season: 'SUMMER', year: 2026, perPage: 50 })).cache.hit).toBe(
      true,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    clock.now = NOW + 3 * DAY + 1;
    expect((await listing.page({ season: 'SUMMER', year: 2026, perPage: 50 })).cache.hit).toBe(
      false,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('honours refresh=1 even when the cached page is one minute old, and replaces it', async () => {
    const clock = { now: NOW };
    const { listing, fetchSpy } = harness({ clock });

    await listing.page({ season: 'FALL', year: 2026, perPage: 50 });
    const refreshed = await listing.page({
      season: 'FALL',
      year: 2026,
      perPage: 50,
      refresh: true,
    });

    expect(refreshed.cache.hit).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    // The fresh answer is what the next reader gets, age counted from the refresh.
    clock.now = NOW + MINUTE;
    const later = await listing.page({ season: 'FALL', year: 2026, perPage: 50 });
    expect(later.cache.hit).toBe(true);
    expect(later.cache.ageMs).toBe(MINUTE);
  });
});

describe('SeasonListing — the key is the page', () => {
  it('caches page 1 and page 2 independently', async () => {
    const clock = { now: NOW };
    const { listing, fetchSpy } = harness({ clock });

    const one = await listing.page({ season: 'FALL', year: 2026, perPage: 50, page: 1 });
    const two = await listing.page({ season: 'FALL', year: 2026, perPage: 50, page: 2 });

    expect(one.cache.hit).toBe(false);
    expect(two.cache.hit).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(one.entries[0]?.anilistId).not.toBe(two.entries[0]?.anilistId);

    // Both are answers now, and neither shadows the other.
    expect(
      (await listing.page({ season: 'FALL', year: 2026, perPage: 50, page: 2 })).entries,
    ).toEqual(two.entries);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('shares one AniList call between two callers asking for the same page', async () => {
    const clock = { now: NOW };
    const { listing, fetchSpy } = harness({ clock });

    const [left, right] = await Promise.all([
      listing.page({ season: 'FALL', year: 2026, perPage: 50 }),
      listing.page({ season: 'FALL', year: 2026, perPage: 50 }),
    ]);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(left.entries).toEqual(right.entries);
  });

  it('survives a restart: a second listing over the same file answers without a fetch', async () => {
    const clock = { now: NOW };
    const path = tmpFile();
    const first = harness({ clock, path });

    await first.listing.page({ season: 'FALL', year: 2026, perPage: 50, page: 2 });

    // A new process: new listing, new store object, same file on disk.
    const second = harness({ clock, path });
    const answer = await second.listing.page({
      season: 'FALL',
      year: 2026,
      perPage: 50,
      page: 2,
    });

    expect(second.fetchSpy).not.toHaveBeenCalled();
    expect(answer.cache.hit).toBe(true);
    expect(answer.entries[0]?.anilistId).toBe(200);
  });
});
