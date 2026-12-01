import { describe, expect, it } from 'vitest';
import type { SelectableRelease } from '../series/series.selection.js';
import type { EpisodeDto } from '../series/series.dto.js';
import {
  claimEpisodes,
  coverageFor,
  createFanoutState,
  episodesCarriedAfter,
  recordFailure,
  recordQueued,
  selectMissing,
  sortByNumber,
  toResult,
} from './download-all.plan.js';

/**
 * The pure decisions of `POST /series/:id/download-all` (T9.18), tested without a repository or a
 * grab: which episodes are missing, what a pack claim covers, and how the command counts what it
 * did. The service spec still proves the order the walk happens in.
 */

const episode = (number: number, overrides: Partial<EpisodeDto> = {}): EpisodeDto => ({
  id: number,
  seriesId: 7,
  season: 1,
  number,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  watched: false,
  file: null,
  status: 'upcoming',
  aired: false,
  download: null,
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
  ...overrides,
});

const release = (overrides: Partial<SelectableRelease> = {}): SelectableRelease => ({
  id: 90,
  verdict: 'accepted',
  score: 80,
  seeders: 10,
  fetchedAt: '2026-11-30T00:00:00.000Z',
  parsed: { episodes: [1], isSeasonPack: false, isBatch: false },
  ...overrides,
});

describe('selectMissing', () => {
  it('keeps the monitored, unfiled episodes that are not already in flight', () => {
    const ordered = sortByNumber([
      episode(3),
      episode(1, { hasFile: true }),
      episode(2, { monitored: false }),
      episode(4),
    ]);

    expect(selectMissing(ordered, new Set([4])).map((row) => row.number)).toEqual([3]);
  });
});

describe('coverageFor', () => {
  const pack = release({
    id: 91,
    parsed: { episodes: [1, 2, 3, 4], isSeasonPack: true, isBatch: false },
  });

  it('is the episode alone for a single-episode release', () => {
    expect(coverageFor(release(), [episode(1), episode(2)], new Set(), 1)).toEqual([1]);
  });

  it('is the episode plus every later missing episode a pack carries', () => {
    const missing = [episode(1), episode(2), episode(3), episode(4)];

    expect(coverageFor(pack, missing, new Set(), 1)).toEqual([1, 2, 3, 4]);
    expect(episodesCarriedAfter(pack, missing, new Set([3]), 1)).toEqual([2, 4]);
  });
});

describe('claimEpisodes', () => {
  it('keeps the numbers the pack names and adds the ones this call needed, ascending', () => {
    const pack = release({
      parsed: { episodes: [3, 1], isSeasonPack: true, isBatch: false },
    });

    expect(claimEpisodes(pack, [1, 2])).toEqual([1, 2, 3]);
  });

  it('covers an unnumbered pack with the episodes the call needed', () => {
    const pack = release({ parsed: { episodes: [], isSeasonPack: true, isBatch: false } });

    expect(claimEpisodes(pack, [2, 1])).toEqual([1, 2]);
  });
});

describe('toResult', () => {
  it('counts queued and skipped, and lists failures by ascending episode', () => {
    const ordered = [episode(1), episode(2), episode(3), episode(4)];
    const missing = ordered.slice(1);
    const state = createFanoutState();
    recordFailure(state.failed, [4], 'release_blocked');
    recordFailure(state.failed, [2], 'no_release');
    recordQueued(state, [3]);

    expect(toResult(7, ordered, missing, state)).toEqual({
      seriesId: 7,
      queued: 1,
      skipped: 1,
      episodes: [3],
      failed: [
        { episode: 2, reason: 'no_release' },
        { episode: 4, reason: 'release_blocked' },
      ],
    });
  });

  it('clears an earlier failure when a later claim covers the episode', () => {
    const state = createFanoutState();
    recordFailure(state.failed, [1, 2], 'grab_failed');
    recordQueued(state, [1, 2]);

    expect(toResult(7, [episode(1), episode(2)], [episode(1), episode(2)], state).failed).toEqual(
      [],
    );
  });
});
