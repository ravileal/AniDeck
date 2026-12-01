import { describe, expect, it } from 'vitest';
import { withDefault } from './row-values.js';
import { mapDownloadSwap } from './swap.row.js';
import type { DownloadSwapRow } from './swap.row.js';

/**
 * `mapDownloadSwap` answers the notification feed and the chain history. Its one rule that is not a
 * plain rename is the chain id: `COALESCE(q.chain_id, q.id)` from the join, falling back to the
 * dropped download id when the row was pruned.
 */

const swapRow = (overrides: Partial<DownloadSwapRow> = {}): DownloadSwapRow => ({
  id: 's1',
  download_id: 'd1',
  next_download_id: 'd2',
  series_id: 7,
  season: 1,
  episodes: '[3,4]',
  from_info_hash: 'aaa',
  from_title: '[SubsPlease] Yagate - 03 (1080p)',
  from_indexer: 'nyaa',
  to_info_hash: 'bbb',
  to_title: '[Erai] Yagate - 03 (1080p)',
  to_indexer: 'anidex',
  reason: 'no_peers',
  details: '{"verdict":"dead","peersConnected":0}',
  created_at: '2026-01-01T00:00:00.000Z',
  chain_id: null,
  series_title: 'Yagate Kimi ni Naru',
  ...overrides,
});

describe('mapDownloadSwap', () => {
  it('decodes the episodes, the probe details and the joined series title', () => {
    const swap = mapDownloadSwap(swapRow());

    expect(swap.episodes).toEqual([3, 4]);
    expect(swap.details).toEqual({ verdict: 'dead', peersConnected: 0 });
    expect(swap.seriesTitle).toBe('Yagate Kimi ni Naru');
    expect(swap.nextDownloadId).toBe('d2');
  });

  it('prefers the joined chain id and falls back to the dropped download id', () => {
    expect(mapDownloadSwap(swapRow({ chain_id: 'root' })).chainId).toBe('root');
    expect(mapDownloadSwap(swapRow({ chain_id: null })).chainId).toBe('d1');
  });

  it('reads a missing details column as null, never as an empty object', () => {
    expect(mapDownloadSwap(swapRow({ details: null })).details).toBeNull();
    expect(mapDownloadSwap(swapRow({ details: 'not json' })).details).toBeNull();
  });
});

describe('withDefault', () => {
  it('keeps a stored falsy value and only replaces null/undefined', () => {
    expect(withDefault('', 'x')).toBe('');
    expect(withDefault(0, 5)).toBe(0);
    expect(withDefault(false, true)).toBe(false);
    expect(withDefault(null, 'x')).toBe('x');
    expect(withDefault(undefined, 5)).toBe(5);
  });
});
