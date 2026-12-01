import { describe, expect, it } from 'vitest';
import {
  SEASON_WINDOW_TTL_MS,
  isExpired,
  seasonCacheKey,
  seasonOrdinal,
  seasonWindowKind,
  seasonWindowTtlMs,
} from './season-cache.windows.js';

/**
 * The pure clock rules of the season cache (T63 §3) — the piece the store delegates to. The store
 * spec still proves the disk round trip; this one pins the rule itself, including the two edges no
 * integration test can reach: the quarter each month maps to, and a stamp from the future.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe('seasonWindowKind', () => {
  it('maps every quarter of the calendar to its cour', () => {
    const of = (month: number): string =>
      seasonWindowKind('SPRING', 2026, new Date(2026, month, 15));

    expect(of(0)).toBe('future'); // WINTER is current in January
    expect(of(3)).toBe('current');
    expect(of(6)).toBe('past');
    expect(of(11)).toBe('past');
  });

  it('compares by ordinal, not by year, in both directions', () => {
    const now = new Date('2026-11-18T12:00:00-03:00'); // FALL 2026

    expect(seasonWindowKind('FALL', 2026, now)).toBe('current');
    expect(seasonWindowKind('WINTER', 2027, now)).toBe('future');
    expect(seasonWindowKind('FALL', 2027, now)).toBe('future');
    expect(seasonWindowKind('SUMMER', 2026, now)).toBe('past');
    expect(seasonWindowKind('FALL', 2025, now)).toBe('past');
  });

  it('orders a cour cardinally across the year boundary', () => {
    expect(seasonOrdinal('WINTER', 2027)).toBeGreaterThan(seasonOrdinal('FALL', 2026));
    expect(seasonOrdinal('FALL', 2025)).toBeLessThan(seasonOrdinal('WINTER', 2026));
  });
});

describe('the three lifetimes', () => {
  it('are frozen and answered by the window', () => {
    expect(Object.isFrozen(SEASON_WINDOW_TTL_MS)).toBe(true);
    expect(seasonWindowTtlMs('current')).toBe(DAY);
    expect(seasonWindowTtlMs('future')).toBe(15 * 60 * 1000);
    expect(seasonWindowTtlMs('past')).toBe(3 * DAY);
  });
});

describe('isExpired', () => {
  const entry = { storedAt: 1_000, ttlMs: DAY };

  it('serves a stamp younger than its lifetime and expires it exactly at the boundary', () => {
    expect(isExpired(entry, 1_000 + DAY - 1)).toBe(false);
    expect(isExpired(entry, 1_000 + DAY)).toBe(true);
  });

  it('honours the lifetime the read asks for instead of the stored one', () => {
    expect(isExpired(entry, 1_000 + HOUR + 1, HOUR)).toBe(true);
    expect(isExpired(entry, 1_000 + HOUR + 1, 2 * HOUR)).toBe(false);
  });

  it('treats a stamp from the future as expired, never as a negative age', () => {
    expect(isExpired(entry, 999)).toBe(true);
  });
});

describe('seasonCacheKey', () => {
  it('keys the page, not just the cour', () => {
    const key = (page: number): string =>
      seasonCacheKey({ season: 'FALL', year: 2026, page, perPage: 50 });

    expect(key(2)).toBe('season:FALL:2026:2:50');
    expect(key(2)).not.toBe(key(3));
  });
});
