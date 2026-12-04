import { describe, expect, it } from 'vitest';
import type { Series } from '../db/types.js';
import type { AnimeMetadata } from '../metadata/index.js';
import { pendingAnilistId } from '../series/series.identity.js';
import { pickMetadataCandidate, seriesTitleFromFolder } from './library-scan.adopt.rules.js';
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

describe('seriesTitleFromFolder', () => {
  it.each([
    ['Flying Witch', 'Flying Witch'],
    ['Cyberpunk- Edgerunners 2', 'Cyberpunk Edgerunners 2'],
    ['Class de 2-banme ni Kawaii Onnanoko', 'Class de 2-banme ni Kawaii Onnanoko'],
    ['Yagate_Kimi_ni_Naru', 'Yagate Kimi ni Naru'],
    ['Tokyo Revengers (2021) [BD]', 'Tokyo Revengers'],
    ['  Bleach  ', 'Bleach'],
  ])('reads %s as %s', (folder, expected) => {
    expect(seriesTitleFromFolder(folder)).toBe(expected);
  });

  it('answers an empty title for a folder that carries no name at all', () => {
    expect(seriesTitleFromFolder('[BD]')).toBe('');
  });
});

describe('pickMetadataCandidate', () => {
  const media = (overrides: Partial<AnimeMetadata> & Pick<AnimeMetadata, 'anilistId'>) =>
    ({
      malId: null,
      titleRomaji: `AniList ${overrides.anilistId}`,
      titleEnglish: null,
      titleNative: null,
      synonyms: [],
      format: 'TV',
      year: null,
      episodesTotal: null,
      status: null,
      coverImage: null,
      bannerImage: null,
      airDates: {},
      relations: [],
      ...overrides,
    }) as AnimeMetadata;

  it('accepts an entry whose romaji title is the folder name', () => {
    const bleach = media({ anilistId: 269, titleRomaji: 'Bleach' });

    expect(pickMetadataCandidate('Bleach', [bleach])?.anilistId).toBe(269);
  });

  it('accepts an english title and a synonym, never a partial name', () => {
    const bloom = media({
      anilistId: 101573,
      titleRomaji: 'Yagate Kimi ni Naru',
      titleEnglish: 'Bloom Into You',
    });
    const azumanga = media({ anilistId: 107, titleRomaji: 'Azumanga Daioh' });

    expect(pickMetadataCandidate('Bloom Into You', [bloom])?.anilistId).toBe(101573);
    // `Azumanga` is a folder name, not the entry's title: adoption keeps the folder name instead.
    expect(pickMetadataCandidate('Azumanga', [azumanga])).toBeNull();
  });

  it('prefers the serial entry when a movie carries the same name', () => {
    const movie = media({ anilistId: 1, titleRomaji: 'Bleach', format: 'MOVIE' });
    const tv = media({ anilistId: 269, titleRomaji: 'Bleach', format: 'TV' });

    expect(pickMetadataCandidate('Bleach', [movie, tv])?.anilistId).toBe(269);
  });
});

describe('pendingAnilistId', () => {
  it('is negative, deterministic and different per title', () => {
    const first = pendingAnilistId('Flying Witch');

    expect(first).toBeLessThan(0);
    expect(pendingAnilistId('Flying Witch')).toBe(first);
    expect(pendingAnilistId('Flying Witch (2016)')).toBe(first);
    expect(pendingAnilistId('Bleach')).not.toBe(first);
  });
});
