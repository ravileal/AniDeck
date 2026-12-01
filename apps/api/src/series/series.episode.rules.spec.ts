import { describe, expect, it } from 'vitest';
import type { ParsedReleaseData, Release } from '../db/types.js';
import {
  belongsToSeason,
  hasKnownTotal,
  isPositiveInteger,
  namedNumbers,
  numericMax,
  seasonTotal,
} from './series.episode.rules.js';
import { announcedMax } from './series.episode.schedule.js';

/**
 * T9.10 + T9.15 — the counting rules of one season, unit tested on their own.
 *
 * They were extracted out of `buildEpisodeList` so the builder states the rules instead of the
 * arithmetic; these tests pin the defensive edges (`parsed` is opaque JSON) and the boundary
 * between a known total and a schedule that keeps extending the season.
 */

const release = (parsed: Partial<ParsedReleaseData>): Release => ({
  id: 1,
  seriesId: 1,
  indexer: 'nyaa',
  title: 'release',
  guid: 'guid:1',
  infoHash: null,
  size: 1,
  seeders: 1,
  category: null,
  parsed: parsed as ParsedReleaseData,
  score: 50,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: '2026-10-30T03:00:00.000Z',
});

describe('isPositiveInteger', () => {
  it('accepts whole positive numbers only', () => {
    expect(isPositiveInteger(1)).toBe(true);
    expect(isPositiveInteger(12)).toBe(true);
    expect(isPositiveInteger(0)).toBe(false);
    expect(isPositiveInteger(-3)).toBe(false);
    expect(isPositiveInteger(1.5)).toBe(false);
    expect(isPositiveInteger(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isPositiveInteger(Number.NaN)).toBe(false);
  });
});

describe('hasKnownTotal / seasonTotal', () => {
  it('treats a positive integer as authoritative and anything else as unknown', () => {
    expect(hasKnownTotal(12)).toBe(true);
    expect(hasKnownTotal(null)).toBe(false);
    expect(hasKnownTotal(0)).toBe(false);
    expect(seasonTotal(12)).toBe(12);
    expect(seasonTotal(null)).toBe(0);
    expect(seasonTotal(0)).toBe(0);
  });
});

describe('numericMax', () => {
  it('answers the fallback for an empty list and the highest value otherwise', () => {
    expect(numericMax([])).toBe(0);
    expect(numericMax([], 5)).toBe(5);
    expect(numericMax([3, 7, 2])).toBe(7);
  });
});

describe('namedNumbers', () => {
  it('keeps the usable episode numbers a release names', () => {
    expect(namedNumbers(release({ episodes: [1, 2] }))).toEqual([1, 2]);
  });

  it('drops every number a garbage column carries instead of coercing it', () => {
    const parsed = {
      episodes: [1, 1.5, -3, Number.POSITIVE_INFINITY, 2],
    } as unknown as Partial<ParsedReleaseData>;

    expect(namedNumbers(release(parsed))).toEqual([1, 2]);
  });

  it('answers an empty list when the column has no episodes array', () => {
    expect(namedNumbers(release({}))).toEqual([]);
  });
});

describe('belongsToSeason', () => {
  it('accepts a release with no usable season, and rejects another cour', () => {
    expect(belongsToSeason(release({ season: null }), 1)).toBe(true);
    expect(belongsToSeason(release({ season: 1 }), 1)).toBe(true);
    expect(belongsToSeason(release({ season: 2 }), 1)).toBe(false);
    // A non-positive season says nothing, so the release still belongs to the season being built.
    expect(belongsToSeason(release({ season: 0 }), 1)).toBe(true);
  });
});

describe('announcedMax', () => {
  it('answers the highest scheduled episode, or the announced next one when it is higher', () => {
    const schedule = { 1: '2026-10-01T12:00:00.000Z', 3: '2026-10-15T12:00:00.000Z' };

    expect(announcedMax(schedule, 2)).toBe(3);
    expect(announcedMax(schedule, 5)).toBe(5);
    expect(announcedMax(schedule, null)).toBe(3);
    expect(announcedMax({}, null)).toBe(0);
  });
});
