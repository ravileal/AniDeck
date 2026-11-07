import { describe, expect, it } from 'vitest';
import type { QueueItem } from './entities.js';
import { episodeKey, IMPORT_ELIGIBLE_STATES, normaliseInfoHash, shouldImport } from './guards.js';
import { QUEUE_STATES, type QueueState } from './queue-state.js';

const T0 = '2026-10-30T03:00:00.000Z';
const HASH = '0123456789abcdef0123456789abcdef01234567';

const makeItem = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: '5f1b8a3e-6d4c-4f8e-9a1b-2c3d4e5f6a7b',
  seriesId: 12,
  releaseId: 34,
  season: 1,
  episodes: [3],
  magnet: `magnet:?xt=urn:btih:${HASH}`,
  torrentUrl: null,
  infoHash: HASH,
  state: 'downloading',
  attempts: 0,
  lastError: null,
  createdAt: T0,
  updatedAt: T0,
  transitions: [],
  ...overrides,
});

describe('episodeKey', () => {
  it('formats S{ss}E{ee} with two-digit padding', () => {
    expect(episodeKey(1, 3)).toBe('S01E03');
    expect(episodeKey(1, 12)).toBe('S01E12');
    expect(episodeKey(2, 1)).toBe('S02E01');
    expect(episodeKey(0, 0)).toBe('S00E00');
  });

  it('pads as a minimum, not a maximum, so long-runners stay readable', () => {
    expect(episodeKey(10, 100)).toBe('S10E100');
    expect(episodeKey(1, 1000)).toBe('S01E1000');
  });
});

describe('normaliseInfoHash', () => {
  it('lowercases and trims what Transmission and the feeds disagree on', () => {
    expect(normaliseInfoHash('  0123456789ABCDEF0123456789ABCDEF01234567 ')).toBe(HASH);
    expect(normaliseInfoHash(HASH)).toBe(HASH);
  });
});

describe('shouldImport', () => {
  it('accepts a completion for a downloading item', () => {
    expect(shouldImport(makeItem({ state: 'downloading' }), HASH)).toBe(true);
  });

  it('accepts a completion for a published item (torrent finished before the state write)', () => {
    expect(shouldImport(makeItem({ state: 'published' }), HASH)).toBe(true);
  });

  it('compares hashes case-insensitively in both directions', () => {
    const upper = HASH.toUpperCase();
    expect(shouldImport(makeItem({ infoHash: upper }), HASH)).toBe(true);
    expect(shouldImport(makeItem({ infoHash: HASH }), upper)).toBe(true);
    expect(shouldImport(makeItem({ infoHash: ` ${upper} ` }), HASH)).toBe(true);
  });

  it('rejects a different torrent', () => {
    expect(shouldImport(makeItem(), 'f'.repeat(40))).toBe(false);
  });

  it('rejects an item that never had an infohash', () => {
    expect(shouldImport(makeItem({ infoHash: null }), HASH)).toBe(false);
  });

  it('rejects every state outside published|downloading', () => {
    const ineligible: QueueState[] = QUEUE_STATES.filter(
      (state) => !IMPORT_ELIGIBLE_STATES.includes(state),
    );
    expect(ineligible).toEqual([
      'queued',
      'importing',
      'imported',
      'failed',
      'cancelled',
      'swapped',
    ]);

    for (const state of ineligible) {
      expect(shouldImport(makeItem({ state }), HASH)).toBe(false);
    }
  });

  it('rejects a terminal item even when the hash matches', () => {
    const imported = makeItem({ state: 'imported' });
    expect(shouldImport(imported, HASH)).toBe(false);
    expect(shouldImport(makeItem({ state: 'failed' }), HASH)).toBe(false);
    expect(shouldImport(makeItem({ state: 'cancelled' }), HASH)).toBe(false);
  });
});
