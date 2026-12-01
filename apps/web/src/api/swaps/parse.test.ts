import { describe, expect, it } from 'vitest';
import { parseQueueHistory } from './parse';

/**
 * The swap-history parser (T28.4).
 *
 * The api's probe speaks six verdicts (`apps/api/src/queue/dto/torrent-health.dto.ts`):
 * `healthy`, `no_peers`, `idle`, `complete`, `stopped`, `missing`. Only three of them are swap
 * reasons — the others describe a torrent that was probed and not condemned. A verdict the web has
 * no word for must still leave the chain readable: the modal renders the probe facts, and a 502 on
 * `healthy` hides a history that is perfectly fine.
 */

/** Every verdict the api's `torrent-health` DTO can emit, in the api's own order. */
const API_VERDICTS = ['healthy', 'no_peers', 'idle', 'complete', 'stopped', 'missing'] as const;

/** The five tokens the swap-reason vocabulary labels. */
const SWAP_REASONS = ['no_peers', 'idle', 'missing', 'no_candidate', 'manual'] as const;

const health = (verdict: string) => ({
  verdict,
  checkedAt: '2026-10-31T18:10:00.000Z',
  peersConnected: 0,
  reason: '0 de 0 peers conectados',
});

const item = (payload: unknown) => ({
  id: 'torrent-1',
  state: 'swapped',
  infoHash: null,
  title: 'Release',
  indexer: 'nyaa',
  season: 1,
  episodes: [3],
  swapIndex: 0,
  swapReason: 'no_peers',
  createdAt: '2026-10-31T18:01:00.000Z',
  updatedAt: '2026-10-31T18:10:00.000Z',
  health: payload,
});

const swap = (details: unknown) => ({
  id: 'swap-1',
  at: '2026-10-31T18:10:00.000Z',
  reason: 'no_peers',
  from: { downloadId: 'row-1', infoHash: 'aa', title: 'Dropped', indexer: 'nyaa' },
  to: { downloadId: 'row-2', infoHash: 'bb', title: 'Next', indexer: 'nyaa' },
  details,
});

describe('parseQueueHistory', () => {
  it('parses a history payload and throws on an unknown shape', () => {
    const parsed = parseQueueHistory({
      chainId: 'chain-1',
      items: [item(null)],
      swaps: [],
    });

    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.swapReason).toBe('no_peers');

    expect(() => parseQueueHistory({ items: [] })).toThrow(/Resposta inesperada/);
    expect(() =>
      parseQueueHistory({
        items: [
          {
            id: 'torrent-1',
            state: 'teleported',
            title: 'Release',
            indexer: 'nyaa',
            season: 1,
            episodes: [3],
            swapIndex: 0,
            swapReason: null,
            createdAt: '2026-10-31T18:01:00.000Z',
            updatedAt: '2026-10-31T18:10:00.000Z',
            health: null,
          },
        ],
        swaps: [],
      }),
    ).toThrow(/Resposta inesperada/);
  });

  it.each(API_VERDICTS)('keeps item.health.verdict "%s" instead of 502ing the modal', (verdict) => {
    const parsed = parseQueueHistory({
      chainId: 'chain-1',
      items: [item(health(verdict))],
      swaps: [],
    });

    expect(parsed.items[0]?.health?.verdictRaw).toBe(verdict);
  });

  it.each(API_VERDICTS)('keeps details.verdict "%s" instead of 502ing the modal', (verdict) => {
    const parsed = parseQueueHistory({
      chainId: 'chain-1',
      items: [],
      swaps: [swap({ verdict, peersConnected: 0, ageSeconds: 540 })],
    });

    expect(parsed.swaps[0]?.details?.verdictRaw).toBe(verdict);
  });

  it.each(SWAP_REASONS)('still types a real swap reason as itself ("%s")', (reason) => {
    const parsed = parseQueueHistory({
      chainId: 'chain-1',
      items: [item(health(reason))],
      swaps: [swap({ verdict: reason, peersConnected: 0, ageSeconds: 540 })],
    });

    expect(parsed.items[0]?.health?.verdict).toBe(reason);
    expect(parsed.swaps[0]?.details?.verdict).toBe(reason);
  });

  it('keeps a token the api has not emitted yet, and invents no label for it', () => {
    const parsed = parseQueueHistory({
      chainId: 'chain-1',
      items: [item(health('tracker_blocked'))],
      swaps: [swap({ verdict: 'tracker_blocked', peersConnected: 0, ageSeconds: 540 })],
    });

    expect(parsed.items[0]?.health?.verdictRaw).toBe('tracker_blocked');
    expect(parsed.swaps[0]?.details?.verdictRaw).toBe('tracker_blocked');
  });

  it('still refuses a verdict that is not a string at all', () => {
    expect(() =>
      parseQueueHistory({
        chainId: 'chain-1',
        items: [item(health(42 as unknown as string))],
        swaps: [],
      }),
    ).toThrow(/Resposta inesperada/);
    expect(() =>
      parseQueueHistory({
        chainId: 'chain-1',
        items: [],
        swaps: [swap({ verdict: null, peersConnected: 0, ageSeconds: 540 })],
      }),
    ).toThrow(/Resposta inesperada/);
  });
});
