import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ImportFile } from '../../src/importer/map.js';
import { isVideoFile, planImport, SAMPLE_MIN_BYTES } from '../../src/importer/map.js';

const MB = 1024 * 1024;
const EPISODE_SIZE = 20 * MB;

function file(name: string, size = EPISODE_SIZE): ImportFile {
  return { path: `/downloads/${name}`, size };
}

const plan = (files: ImportFile[], overrides: Partial<Parameters<typeof planImport>[0]> = {}) =>
  planImport({
    files,
    seriesTitleRomaji: 'Natsu no Uta',
    season: 1,
    isSeasonPack: false,
    libraryRoot: '/animes',
    ...overrides,
  });

describe('isVideoFile', () => {
  it('accepts the five documented video extensions case-insensitively', () => {
    expect(isVideoFile('a.mkv')).toBe(true);
    expect(isVideoFile('a.MP4')).toBe(true);
    expect(isVideoFile('a.avi')).toBe(true);
    expect(isVideoFile('a.m4v')).toBe(true);
    expect(isVideoFile('a.webm')).toBe(true);
  });

  it('rejects subtitles, archives and extensionless files', () => {
    expect(isVideoFile('a.srt')).toBe(false);
    expect(isVideoFile('a.zip')).toBe(false);
    expect(isVideoFile('README')).toBe(false);
  });
});

describe('planImport', () => {
  it('plans a four-file season pack in episode order with titles', () => {
    const result = plan(
      [
        file('[Group] Natsu no Uta - 04 [1080p].mkv'),
        file('[Group] Natsu no Uta - 02 [1080p].mkv'),
        file('[Group] Natsu no Uta - 01 [1080p].mkv'),
        file('[Group] Natsu no Uta - 03 [1080p].mkv'),
      ],
      {
        isSeasonPack: true,
        episodeTitles: { 1: 'First Song', 2: 'Second Song' },
      },
    );

    expect(result.episodes.map((episode) => episode.episodeNumber)).toEqual([1, 2, 3, 4]);
    expect(result.episodes[0]).toMatchObject({
      sourcePath: '/downloads/[Group] Natsu no Uta - 01 [1080p].mkv',
      targetPath: path.join('/animes', 'Natsu no Uta', 'Natsu no Uta - S01E01 - First Song.mkv'),
      title: 'First Song',
    });
    expect(result.episodes[2]!.targetPath).toContain('S01E03 - Episode 3.mkv');
    expect(result.unmatched).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.season).toBe(1);
  });

  it('keeps the downloaded file name and folder when the plan is in-place', () => {
    const result = plan([file('[Group] Natsu no Uta - 07 [1080p].mkv')], {
      keepSourceName: true,
      // Neither the season folder nor the rename rule may fire: the file is already final.
      libraryRoot: '/animes',
      episodeTitles: { 7: 'A Title That Must Not Reach The Path' },
    });

    expect(result.episodes).toHaveLength(1);
    expect(result.episodes[0]!.targetPath).toBe('/downloads/[Group] Natsu no Uta - 07 [1080p].mkv');
    expect(result.episodes[0]!.targetPath).toBe(result.episodes[0]!.sourcePath);
    expect(result.episodes[0]!.episodeNumber).toBe(7);
  });

  it('maps an S01E01-E02 range file to its first episode and warns', () => {
    const result = plan([file('[Group] Natsu no Uta - S01E01-E02 [1080p].mkv')]);

    expect(result.episodes).toHaveLength(1);
    expect(result.episodes[0]!.episodeNumber).toBe(1);
    expect(result.warnings.some((warning) => /covers episodes 1-2/.test(warning))).toBe(true);
    expect(result.warnings.some((warning) => /mapped to episode 1/.test(warning))).toBe(true);
  });

  it('maps a 01-03 range file to its first episode and warns', () => {
    const result = plan([file('[Group] Natsu no Uta - 01-03 [1080p].mkv')]);

    expect(result.episodes.map((episode) => episode.episodeNumber)).toEqual([1]);
    expect(result.warnings[0]).toContain('covers episodes 1-3');
  });

  it('parses the 01v2 form and the " - 03" form with the indexer rules', () => {
    const result = plan([
      file('[Group] Natsu no Uta - 01v2 [1080p].mkv'),
      file('[Group] Natsu no Uta - 03 [1080p].mkv'),
    ]);

    expect(result.episodes.map((episode) => episode.episodeNumber)).toEqual([1, 3]);
  });

  it('ignores a file named sample and reports it as unmatched', () => {
    const result = plan([
      file('[Group] Natsu no Uta - 01 [1080p].mkv'),
      file('[Group] Natsu no Uta - 01 [1080p].sample.mkv', 1 * MB),
    ]);

    expect(result.episodes.map((episode) => episode.episodeNumber)).toEqual([1]);
    expect(result.unmatched).toEqual([
      {
        path: '/downloads/[Group] Natsu no Uta - 01 [1080p].sample.mkv',
        reason: 'sample',
      },
    ]);
    expect(result.warnings[0]).toContain('ignored sample file');
  });

  it('ignores a sub-15 MB sibling when a large episode file exists', () => {
    const result = plan([
      file('[Group] Natsu no Uta - 01 [1080p].mkv', SAMPLE_MIN_BYTES),
      file('[Group] Natsu no Uta - 02 [1080p].mkv', SAMPLE_MIN_BYTES - 1),
    ]);

    expect(result.episodes.map((episode) => episode.episodeNumber)).toEqual([1]);
    expect(result.unmatched).toEqual([
      { path: '/downloads/[Group] Natsu no Uta - 02 [1080p].mkv', reason: 'sample' },
    ]);
  });

  it('keeps a pack of tiny fixture files importable (no large sibling => no size sample)', () => {
    const result = plan([
      file('[Group] Natsu no Uta - 01 [1080p].mkv', 20),
      file('[Group] Natsu no Uta - 02 [1080p].mkv', 20),
    ]);

    expect(result.episodes.map((episode) => episode.episodeNumber)).toEqual([1, 2]);
    expect(result.unmatched).toEqual([]);
  });

  it('reports non-video files as unmatched instead of dropping them', () => {
    const result = plan([
      file('[Group] Natsu no Uta - 01 [1080p].mkv'),
      file('[Group] Natsu no Uta - 01.srt'),
      file('readme.nfo'),
    ]);

    expect(result.episodes).toHaveLength(1);
    expect(result.unmatched).toEqual([
      { path: '/downloads/[Group] Natsu no Uta - 01.srt', reason: 'not_video' },
      { path: '/downloads/readme.nfo', reason: 'not_video' },
    ]);
  });

  it('uses parsedEpisodes when filenames carry no number and counts line up', () => {
    const result = plan(
      [
        file('[Group] Natsu no Uta part A [1080p].mkv'),
        file('[Group] Natsu no Uta part B [1080p].mkv'),
      ],
      { isSeasonPack: true, parsedEpisodes: [5, 6] },
    );

    expect(result.episodes.map((episode) => episode.episodeNumber)).toEqual([5, 6]);
    expect(result.episodes[0]!.targetPath).toContain('S01E05');
  });

  it('uses parsedEpisodes for a single unnamed file', () => {
    const result = plan([file('[Group] Natsu no Uta [1080p].mkv')], {
      parsedEpisodes: [8],
    });

    expect(result.episodes.map((episode) => episode.episodeNumber)).toEqual([8]);
  });

  it('lines a mixed season pack up by filename order when some files carry numbers', () => {
    const result = plan(
      [
        file('[Group] Natsu no Uta - 01 [1080p].mkv'),
        file('[Group] Natsu no Uta part B [1080p].mkv'),
      ],
      { isSeasonPack: true, parsedEpisodes: [1, 2] },
    );

    expect(result.episodes.map((episode) => episode.episodeNumber)).toEqual([1, 2]);
  });

  it('reports an unnamed file when parsedEpisodes cannot be lined up', () => {
    const result = plan(
      [
        file('[Group] Natsu no Uta part A [1080p].mkv'),
        file('[Group] Natsu no Uta part B [1080p].mkv'),
      ],
      { parsedEpisodes: [1] },
    );

    expect(result.episodes).toEqual([]);
    expect(result.unmatched.map((item) => item.reason)).toEqual(['no_episode', 'no_episode']);
    expect(result.warnings).toHaveLength(2);
  });

  it('reports a duplicate episode instead of silently picking one', () => {
    const result = plan([
      file('[Group] Natsu no Uta - 01 [1080p].mkv'),
      file('[Group] Natsu no Uta S01E01 [1080p].mkv'),
    ]);

    expect(result.episodes).toHaveLength(1);
    expect(result.unmatched).toEqual([
      {
        path: '/downloads/[Group] Natsu no Uta S01E01 [1080p].mkv',
        reason: 'duplicate_episode',
      },
    ]);
    expect(result.warnings[0]).toContain('already planned');
  });

  it('infers the season from an S02E05 filename when no season is given', () => {
    const result = planImport({
      files: [file('[Group] Natsu no Uta S02E05 [1080p].mkv')],
      seriesTitleRomaji: 'Natsu no Uta',
      isSeasonPack: false,
      libraryRoot: '/animes',
    });

    expect(result.season).toBe(2);
    expect(result.episodes[0]!.targetPath).toContain('S02E05');
  });

  it('returns an empty plan for an empty file list', () => {
    const result = plan([]);

    expect(result.episodes).toEqual([]);
    expect(result.unmatched).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('builds relative target paths when libraryRoot is omitted', () => {
    const result = planImport({
      files: [file('[Group] Natsu no Uta - 03 [1080p].mkv')],
      seriesTitleRomaji: 'Natsu no Uta',
      isSeasonPack: false,
    });

    expect(result.episodes[0]!.targetPath).toBe(
      path.join('Natsu no Uta', 'Natsu no Uta - S01E03 - Episode 3.mkv'),
    );
  });
});
