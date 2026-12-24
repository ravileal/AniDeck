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
    ['Dragon Ball Z.005.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv', 5],
  ])('reads the episode from %s', (name, expected) => {
    expect(episodeOfFile(`/library/x/${name}`)).toBe(expected);
  });

  it('never reads a year as an episode number', () => {
    expect(episodeOfFile('/library/x/Tokyo Revengers (2021).mkv')).toBeNull();
  });

  it('answers null for a special with no number', () => {
    expect(episodeOfFile('/library/x/Tokyo Revengers - OVA.mkv')).toBeNull();
  });

  /**
   * The title-number defect, measured on the shape that produced it: a series whose own name ends
   * in a number, files named `<title> - <episode>`. A whole-name read takes the title's `2` and the
   * three files collapse onto one episode; the number has to come from after the separator.
   */
  it.each<[string, number]>([
    ['Serie 2 - 01.mkv', 1],
    ['Serie 2 - 02.mkv', 2],
    ['Serie 2 - 12.mkv', 12],
    ['Serie 2 - S01E07.mkv', 7],
  ])('reads the episode after the separator of %s', (name, expected) => {
    expect(episodeOfFile(`/library/x/${name}`)).toBe(expected);
  });

  it('refuses a file of a numbered title whose name carries no episode', () => {
    expect(episodeOfFile('/library/x/Serie 2 - Opening.mkv')).toBeNull();
    expect(episodeOfFile('/library/x/Serie 2 - NCED.mkv')).toBeNull();
  });

  it('never reads the number inside a hyphenated title as an episode', () => {
    // `2-banme` belongs to the title: the episode is the segment after ` - `.
    const erai =
      '[Erai-raws] Class de 2-banme ni Kawaii Onnanoko to Tomodachi ni Natta - 09 (1080p CR WEB-DL AVC AAC)[MultiSub][A6DB78AF].mkv';

    expect(episodeOfFile(`/library/x/${erai}`)).toBe(9);
    expect(episodeOfFile('/library/x/Class de 2-banme ni Kawaii Onnanoko - 03.mkv')).toBe(3);
    expect(
      episodeOfFile('/library/x/Class de 2-banme ni Kawaii Onnanoko - Opening.mkv'),
    ).toBeNull();
  });

  it('reads the numbered prefix of a scene name that opens with the episode', () => {
    const scene = '03_S1_-_1080p.BluRay.x264_-_22.Apr.2002_-_Yukari and Nyamo_Azumanga Daioh.mkv';

    expect(episodeOfFile(`/library/x/${scene}`)).toBe(3);
  });

  it('does not read a size, a date or a resolution as an episode', () => {
    expect(episodeOfFile('/library/x/[Unknown]_Show_1440x1080_[092C336A].mkv')).toBeNull();
    expect(episodeOfFile('/library/x/[Group] Show - 1080p - HEVC.mkv')).toBeNull();
  });

  it('answers null for a credit a library marks with a letter', () => {
    const credit =
      '[Lolicons_Anônimos]_Flying_Witch_-_C01_(1440x1080_V_MPEG4_ISO_AVC)_[21CAF0DE].mkv';

    expect(episodeOfFile(`/library/x/${credit}`)).toBeNull();
  });

  it('never reads a scene CRC as an E-prefixed episode', () => {
    // `[E6ACF594]` is a checksum; `E6` would file a credit as episode 6 and `E40DAE92` as 40.
    expect(
      episodeOfFile(
        '/library/x/[Lolicons_Anônimos]_Flying_Witch_-_C02_(1440x1080_V_MPEG4_ISO_AVC)_[E6ACF594].mkv',
      ),
    ).toBeNull();
    expect(
      episodeOfFile(
        '/library/x/[Lolicons_Anônimos]_Flying_Witch_-_S10_(1440x1080_V_MPEG4_ISO_AVC)_[E40DAE92].mkv',
      ),
    ).toBeNull();
    expect(episodeOfFile('/library/x/[Erai-raws] Show - 04 [1080p][E40DAE92].mkv')).toBe(4);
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
