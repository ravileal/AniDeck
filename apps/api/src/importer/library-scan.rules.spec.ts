import { describe, expect, it } from 'vitest';
import type { Series } from '../db/types.js';
import { episodeOfFile, matchSeriesFolder, seasonOfFile } from './library-scan.rules.js';

/**
 * The library scan's reconciliation rules, read without a filesystem: folder → series, path →
 * season, filename → episode. A wrong row is worse than a missing one, so every rule is asserted
 * for the case it refuses as well as the case it answers.
 */

const series = (overrides: Partial<Series> = {}): Series => ({
  id: 7,
  anilistId: 1,
  malId: null,
  titleRomaji: 'Tokyo Revengers',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2021,
  episodesTotal: 24,
  rootFolder: '/library/Tokyo Revengers',
  monitored: true,
  autoDownload: false,
  coverImage: null,
  seasonIndex: 1,
  scoreProfile: null,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('matchSeriesFolder', () => {
  it('answers the exact folder', () => {
    expect(matchSeriesFolder('Tokyo Revengers', [series()])).toEqual({ series: series() });
  });

  it('accepts a short form that opens a longer title, from two tokens on', () => {
    const full = series({ titleRomaji: 'Tokyo Revengers: Santen Sensou-hen' });

    expect(matchSeriesFolder('Tokyo Revengers', [full]).series?.id).toBe(7);
  });

  it('refuses a tie instead of picking the first row', () => {
    const twin = series({ id: 8 });

    expect(matchSeriesFolder('Tokyo Revengers', [series(), twin])).toEqual({
      series: null,
      reason: 'title_ambiguous',
    });
  });

  it('reports an unknown folder', () => {
    expect(matchSeriesFolder('Some Other Show', [series()])).toEqual({
      series: null,
      reason: 'title_unknown',
    });
  });
});

describe('seasonOfFile', () => {
  const folder = '/library/Tokyo Revengers';

  it('reads a long season folder below the series folder', () => {
    expect(seasonOfFile(`${folder}/Season 4/Episode 02.mkv`, folder, 1)).toBe(4);
  });

  it('reads the S04 folder shape', () => {
    expect(seasonOfFile(`${folder}/S04/episode 02.mkv`, folder, 1)).toBe(4);
  });

  it('falls back to the Sxx in the filename', () => {
    expect(seasonOfFile(`${folder}/Tokyo Revengers S02E02.mkv`, folder, 1)).toBe(2);
  });

  it('falls back to the series season, not a hard-coded 1', () => {
    expect(seasonOfFile(`${folder}/Episode 02.mkv`, folder, 4)).toBe(4);
  });

  it('answers season 1 for a series whose season index is unknown', () => {
    expect(seasonOfFile(`${folder}/Episode 02.mkv`, folder, 0)).toBe(1);
  });
});

describe('episodeOfFile', () => {
  it.each([
    ['[SubsPlease] Tokyo Revengers - 06 [1080p].mkv', 6],
    ['Tokyo Revengers S04E06.mkv', 6],
    ['Tokyo Revengers - E06.mkv', 6],
    ['Tokyo Revengers 06 [1080p].mkv', 6],
  ])('reads the episode from %s', (name, expected) => {
    expect(episodeOfFile(`/library/x/${name}`)).toBe(expected);
  });

  it('never reads a year as an episode number', () => {
    expect(episodeOfFile('/library/x/Tokyo Revengers (2021).mkv')).toBeNull();
  });

  it('answers null for a special with no number', () => {
    expect(episodeOfFile('/library/x/Tokyo Revengers - OVA.mkv')).toBeNull();
  });
});
