import { describe, expect, it } from 'vitest';
import type { EpisodeDTO, SeriesDTO } from '../../api/types';
import { asTvEpisode, asTvSeries, readProgress } from './wire';

/**
 * The two facts the television reads that the desktop's types do not carry — the banner and the
 * episode progress. An api deployed before those columns existed must read as `null`, never as
 * `undefined` reaching a paint, which is what these normalisers are for.
 */

const seriesRow = (extra: Record<string, unknown> = {}): SeriesDTO =>
  ({
    id: 9,
    anilistId: 104103,
    malId: 114417,
    titleRomaji: 'Bloom Into You',
    titleEnglish: 'Bloom Into You',
    titleNative: null,
    synonyms: [],
    format: 'TV',
    year: 2018,
    episodesTotal: 13,
    season: 1,
    rootFolder: '/animes',
    monitored: true,
    autoDownload: true,
    airingStatus: 'FINISHED',
    nextEpisodeNumber: null,
    nextEpisodeAt: null,
    coverImage: 'https://img.invalid/9.jpg',
    bannerImage: null,
    genres: [],
    description: null,
    descriptionPt: null,
    studios: [],
    averageScore: null,
    createdAt: '2026-10-30T03:00:00.000Z',
    ...extra,
  }) as SeriesDTO;

const episodeRow = (extra: Record<string, unknown> = {}): EpisodeDTO =>
  ({
    id: 100,
    seriesId: 9,
    season: 1,
    number: 1,
    title: null,
    airDate: null,
    monitored: true,
    hasFile: true,
    download: null,
    watched: false,
    progress: null,
    thumbUrl: null,
    aired: true,
    status: 'imported',
    pack: null,
    synthetic: false,
    ...extra,
  }) as EpisodeDTO;

describe('asTvSeries', () => {
  it('keeps the row and normalises a banner an older api does not send', () => {
    expect(asTvSeries(seriesRow()).bannerImage).toBeNull();
    expect(asTvSeries(seriesRow({ bannerImage: '  https://img.invalid/b.jpg ' })).bannerImage).toBe(
      'https://img.invalid/b.jpg',
    );
    expect(asTvSeries(seriesRow({ bannerImage: 42 })).bannerImage).toBeNull();
    expect(asTvSeries(seriesRow()).coverImage).toBe('https://img.invalid/9.jpg');
  });
});

describe('asTvEpisode', () => {
  it('normalises progress and the thumb, and keeps the row as it came', () => {
    const episode = asTvEpisode(
      episodeRow({
        progress: { positionSeconds: 600, durationSeconds: 1440, watched: false },
        thumbUrl: 'https://img.invalid/thumb.jpg',
      }),
    );

    expect(episode.progress).toEqual({
      positionSeconds: 600,
      durationSeconds: 1440,
      watched: false,
    });
    expect(episode.thumbUrl).toBe('https://img.invalid/thumb.jpg');
    expect(episode.number).toBe(1);
  });

  it('answers null for the two facts when the api does not carry them', () => {
    const episode = asTvEpisode(episodeRow());
    expect(episode.progress).toBeNull();
    expect(episode.thumbUrl).toBeNull();
  });
});

describe('readProgress', () => {
  it('requires both numbers, and treats only `true` as watched', () => {
    expect(readProgress({ positionSeconds: 1, durationSeconds: 2 })).toEqual({
      positionSeconds: 1,
      durationSeconds: 2,
      watched: false,
    });
    expect(readProgress({ positionSeconds: 1, durationSeconds: 2, watched: 'yes' })?.watched).toBe(
      false,
    );
    expect(readProgress({ positionSeconds: 1 })).toBeNull();
    expect(readProgress({ positionSeconds: '1', durationSeconds: 2 })).toBeNull();
    expect(readProgress(null)).toBeNull();
    expect(readProgress('600/1440')).toBeNull();
  });
});
