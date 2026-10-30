/**
 * `TtlCache` in isolation: expiry, LRU eviction and the cached-null distinction, all on a fake
 * clock — the 30-minute window is verified by moving the clock, never by waiting.
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_CACHE_TTL_MS, normalizeQuery, TtlCache } from '../../src/metadata/index.js';
import { FakeClock } from './helpers.js';

describe('TtlCache', () => {
  it('defaults to the 30-minute TTL the task requires', () => {
    expect(DEFAULT_CACHE_TTL_MS).toBe(30 * 60 * 1000);
  });

  it('returns a stored value until the TTL boundary, then misses', () => {
    const clock = new FakeClock();
    const cache = new TtlCache<string>({ ttlMs: 100, now: clock.now });

    cache.set('k', 'v');
    clock.advance(99);
    expect(cache.lookup('k')).toEqual({ hit: true, value: 'v' });

    clock.advance(1);
    expect(cache.lookup('k')).toEqual({ hit: false });
    expect(cache.get('k')).toBeUndefined();
  });

  it('distinguishes a cached null from a missing key', () => {
    const clock = new FakeClock();
    const cache = new TtlCache<string | null>({ now: clock.now });

    cache.set('unknown-id', null);

    expect(cache.lookup('unknown-id')).toEqual({ hit: true, value: null });
    expect(cache.lookup('never-seen')).toEqual({ hit: false });
    expect(cache.get('never-seen')).toBeUndefined();
  });

  it('evicts the least recently used entry when full', () => {
    const clock = new FakeClock();
    const cache = new TtlCache<number>({ ttlMs: 1000, maxEntries: 2, now: clock.now });

    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a'); // 'a' is now the most recently used
    cache.set('c', 3);

    expect(cache.lookup('b')).toEqual({ hit: false });
    expect(cache.lookup('a')).toEqual({ hit: true, value: 1 });
    expect(cache.lookup('c')).toEqual({ hit: true, value: 3 });
  });

  it('prunes expired entries and reports how many it dropped', () => {
    const clock = new FakeClock();
    const cache = new TtlCache<number>({ ttlMs: 10, now: clock.now });

    cache.set('a', 1);
    clock.advance(5);
    cache.set('b', 2);
    clock.advance(5);

    // 'a' expired at 10, 'b' expires at 15.
    expect(cache.prune()).toBe(1);
    expect(cache.size).toBe(1);
    clock.advance(5);
    expect(cache.prune()).toBe(1);
    expect(cache.size).toBe(0);
  });

  it('counts hits and misses', () => {
    const clock = new FakeClock();
    const cache = new TtlCache<number>({ now: clock.now });

    cache.set('a', 1);
    cache.get('a');
    cache.get('a');
    cache.get('missing');

    expect(cache.stats).toMatchObject({ hits: 2, misses: 1 });
  });

  it('clears everything on demand', () => {
    const clock = new FakeClock();
    const cache = new TtlCache<number>({ now: clock.now });

    cache.set('a', 1);
    cache.clear();

    expect(cache.lookup('a')).toEqual({ hit: false });
    expect(cache.size).toBe(0);
  });
});

describe('normalizeQuery', () => {
  it('folds case, collapses whitespace and trims', () => {
    expect(normalizeQuery('  Yagate   Kimi ni Naru ')).toBe('yagate kimi ni naru');
  });

  it('folds full-width latin characters pasted from a Japanese page', () => {
    expect(normalizeQuery('Ｍｕｓｈｏｋｕ Ｔｅｎｓｅｉ')).toBe('mushoku tensei');
  });

  it('keeps non-latin titles intact', () => {
    expect(normalizeQuery('やがて君になる')).toBe('やがて君になる');
  });
});
