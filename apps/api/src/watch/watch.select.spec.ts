import { describe, expect, it, vi } from 'vitest';
import { Logger, NotFoundException } from '@nestjs/common';
import type { ReleasesService } from '../releases/releases.service.js';
import { WatchReleaseSelector } from './watch.select.js';

/**
 * Stored first, one refresh only when the stored rows cover nothing (T37 F5): the 20 s search must
 * never be on the path of an episode the series screen already knows about.
 */

const release = (overrides: Record<string, unknown> = {}) => ({
  id: 4,
  seriesId: 3,
  indexer: 'nyaa',
  title: '[SubsPlease] Yagate Kimi ni Naru - 05 [1080p][PT-BR]',
  guid: 'https://nyaa.si/view/4',
  infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  size: 1_000,
  seeders: 10,
  category: null,
  parsed: { episodes: [5], isSeasonPack: false, isBatch: false },
  score: 50,
  verdict: 'accepted' as const,
  rejectedReason: null,
  reasons: [],
  ...overrides,
});

const selectorWith = (list: ReturnType<typeof vi.fn>) =>
  new WatchReleaseSelector({ list } as unknown as ReleasesService, new Logger('test'));

describe('WatchReleaseSelector', () => {
  it('answers from the stored rows and never searches', async () => {
    const list = vi.fn(async (..._args: unknown[]) => [release()]);
    const selected = await selectorWith(list).select(3, 1, 5);

    expect(selected.stored).toBe(true);
    expect(selected.release.id).toBe(4);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0]?.[1]).toEqual({ season: 1, episode: 5, refresh: false });
  });

  it('pays exactly one refresh when the stored rows cover nothing', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([release({ score: 40 })]);
    const selected = await selectorWith(list).select(3, 1, 5);

    expect(selected.stored).toBe(false);
    expect(selected.release.score).toBe(40);
    expect(list).toHaveBeenCalledTimes(2);
    expect(list.mock.calls[1]?.[1]).toEqual({ season: 1, episode: 5, refresh: true });
  });

  it('answers 404 when neither read finds a release for the episode', async () => {
    const list = vi.fn(async (..._args: unknown[]) => [release({ parsed: { episodes: [6] } })]);

    await expect(selectorWith(list).select(3, 1, 5)).rejects.toBeInstanceOf(NotFoundException);
  });
});
