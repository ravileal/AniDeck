import { describe, expect, it } from 'vitest';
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
