import { describe, expect, it } from 'vitest';
import { planImport } from './map.plan.js';
import { SAMPLE_MIN_BYTES, isVideoFile, rejectNonVideos, samplePathsOf } from './map.samples.js';
import type { ImportFile, UnmatchedFile } from './map.types.js';

/**
 * The sample rule of the planner: a `sample` token is conclusive, and the size rule only fires when
 * a genuinely large sibling exists — a pack of small fixture files is not an all-sample torrent.
 */

const file = (path: string, size = SAMPLE_MIN_BYTES * 8): ImportFile => ({ path, size });

describe('isVideoFile', () => {
  it('accepts the placement extensions case-insensitively and refuses anything else', () => {
    expect(isVideoFile('/x/Episode.mkv')).toBe(true);
    expect(isVideoFile('/x/Episode.MP4')).toBe(true);
    expect(isVideoFile('/x/Episode.webm')).toBe(true);
    expect(isVideoFile('/x/Episode.srt')).toBe(false);
    expect(isVideoFile('/x/Episode')).toBe(false);
  });
});

describe('samplePathsOf', () => {
  it('drops a named sample regardless of its size', () => {
    const files = [file('/x/Episode 01.mkv'), file('/x/sample.mkv', SAMPLE_MIN_BYTES * 8)];

    expect(samplePathsOf(files)).toEqual(new Set(['/x/sample.mkv']));
  });

  it('drops small siblings only when a large video exists', () => {
    const files = [file('/x/Episode 01.mkv'), file('/x/Extra.mkv', 3 * 1024 * 1024)];
    const samples = samplePathsOf(files);

    expect(samples.has('/x/Extra.mkv')).toBe(true);
    expect(samples.has('/x/Episode 01.mkv')).toBe(false);
  });

  it('keeps a pack of small files when no large sibling exists', () => {
    const small = SAMPLE_MIN_BYTES / 2;
    const files = [file('/x/a.mkv', small), file('/x/b.mkv', small)];

    expect(samplePathsOf(files)).toEqual(new Set());
  });
});

describe('rejectNonVideos', () => {
  it('classifies non-videos and samples into `unmatched`, warning once per sample', () => {
    const files = [file('/x/a.mkv'), file('/x/a.nfo'), file('/x/sample.mkv')];
    const unmatched: UnmatchedFile[] = [];
    const warnings: string[] = [];

    const candidates = rejectNonVideos(files, samplePathsOf(files), unmatched, warnings);

    expect(candidates.map((entry) => entry.path)).toEqual(['/x/a.mkv']);
    expect(unmatched).toEqual([
      { path: '/x/a.nfo', reason: 'not_video' },
      { path: '/x/sample.mkv', reason: 'sample' },
    ]);
    expect(warnings).toEqual(['ignored sample file: /x/sample.mkv']);
  });
});

describe('planImport — episodes requested by the queue item', () => {
  const pack = [
    file('/pack/Series - 09 [1080p].mkv'),
    file('/pack/Series - 10 [1080p].mkv'),
    file('/pack/Series - 11 [1080p].mkv'),
  ];

  it('plans only E10 when the item asks for E10, leaving E09/E11 of the pack out', () => {
    const plan = planImport({
      files: pack,
      seriesTitleRomaji: 'Series',
      season: 1,
      parsedEpisodes: [10],
      isSeasonPack: true,
      libraryRoot: '/library',
    });

    expect(plan.episodes.map((episode) => episode.episodeNumber)).toEqual([10]);
    expect(plan.episodes[0]?.sourcePath).toBe('/pack/Series - 10 [1080p].mkv');
    expect(plan.episodes[0]?.targetPath).toContain('S01E10');
  });

  it('keeps every file of the pack when the item names no episodes', () => {
    const plan = planImport({
      files: pack,
      seriesTitleRomaji: 'Series',
      season: 1,
      isSeasonPack: true,
      libraryRoot: '/library',
    });

    expect(plan.episodes.map((episode) => episode.episodeNumber)).toEqual([9, 10, 11]);
  });

  it('plans the requested number of a multi-episode file instead of its first number', () => {
    const plan = planImport({
      files: [file('/pack/Series - S01E01-E02 [1080p].mkv')],
      seriesTitleRomaji: 'Series',
      season: 1,
      parsedEpisodes: [2],
      isSeasonPack: false,
      libraryRoot: '/library',
    });

    expect(plan.episodes.map((episode) => episode.episodeNumber)).toEqual([2]);
  });
});
