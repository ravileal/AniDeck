import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { EpisodeProgressRepository, QueueRepository } from '../db/ports.js';
import type { Episode, EpisodeProgress, NewEpisodeProgress, QueueItem } from '../db/types.js';
import { EpisodeProgressService } from './episode-progress.service.js';

/**
 * S71: the delete drops the progress row in the same transaction as the file, but a
 * player report landing after the delete used to resurrect it — `save` only required
 * the episode to exist. A report with no library file and no active download covering
 * the episode is accepted and discarded; with either one it is stored as before.
 */

const episode = (hasFile: boolean): Episode =>
  ({
    id: 33,
    seriesId: 7,
    season: 1,
    number: 3,
    hasFile,
    file: hasFile
      ? { id: 301, episodeId: 33, path: '/library/Show - S01E03.mkv', sourcePath: null }
      : null,
  }) as Episode;

const activeRow = (state: QueueItem['state']): QueueItem =>
  ({
    id: 'queue-active',
    seriesId: 7,
    season: 1,
    episodes: [3],
    state,
  }) as QueueItem;

const harness = (options: { hasFile: boolean; rows?: QueueItem[] }) => {
  const upserts: NewEpisodeProgress[] = [];
  const progress = {
    upsert: async (input: NewEpisodeProgress): Promise<EpisodeProgress> => {
      upserts.push(input);
      return { ...input, updatedAt: '2026-12-14T00:00:00.000Z' } as EpisodeProgress;
    },
    find: async () => null,
    listBySeries: async () => new Map(),
  } as unknown as EpisodeProgressRepository;
  const episodes = {
    findById: async () => episode(options.hasFile),
  } as never;
  const queue = {
    list: async (filter?: { state?: QueueItem['state'] }) =>
      (options.rows ?? []).filter(
        (row) => filter?.state === undefined || row.state === filter.state,
      ),
  } as unknown as QueueRepository;
  const service = new EpisodeProgressService(progress, episodes, queue);
  return { service, upserts };
};

const report = { positionSeconds: 600, durationSeconds: 1440 };

describe('EpisodeProgressService — a late report does not resurrect deleted progress (S71)', () => {
  it('discards the report when the episode has no file and no active download', async () => {
    const { service, upserts } = harness({ hasFile: false });

    await expect(service.save('33', report)).resolves.toBeUndefined();

    expect(upserts).toEqual([]);
  });

  it('stores the report while a download of the episode is active', async () => {
    const { service, upserts } = harness({
      hasFile: false,
      rows: [activeRow('downloading')],
    });

    await service.save('33', report);

    expect(upserts).toEqual([{ episodeId: 33, ...report }]);
  });

  it('stores the report while the row is importing (still a live download)', async () => {
    const { service, upserts } = harness({
      hasFile: false,
      rows: [activeRow('importing')],
    });

    await service.save('33', report);

    expect(upserts).toHaveLength(1);
  });

  it('stores the report for a library file with no active download', async () => {
    const { service, upserts } = harness({ hasFile: true });

    await service.save('33', report);

    expect(upserts).toEqual([{ episodeId: 33, ...report }]);
  });

  it('discards the report when only a settled (imported) row names the episode', async () => {
    const { service, upserts } = harness({
      hasFile: false,
      rows: [activeRow('imported')],
    });

    await service.save('33', report);

    expect(upserts).toEqual([]);
  });
});
