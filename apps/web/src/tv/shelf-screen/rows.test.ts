import { describe, expect, it } from 'vitest';
import type { TvEpisode, TvSeriesSummary } from '../tvSeriesApi';
import { shelfRows } from './rows';

/**
 * The pure half of `buildSections`: which series lands on which shelf, in what order, and under what
 * card id. The page's own suite proves the paint; this proves the choice, with the clock pinned so a
 * window test can never slide out of its range on the wall calendar.
 */

const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const HOUR = 3_600_000;
const at = (hours: number): string => new Date(NOW + hours * HOUR).toISOString();

const tvSeries = (
  id: number,
  title: string,
  extra: Partial<TvSeriesSummary> = {},
): TvSeriesSummary => ({
  id,
  anilistId: id,
  malId: null,
  titleRomaji: title,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 12,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: false,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  genres: [],
  description: null,
  studios: [],
  averageScore: null,
  bannerImage: null,
  descriptionPt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

const tvEpisode = (number: number, extra: Partial<TvEpisode> = {}): TvEpisode => ({
  id: number,
  seriesId: 1,
  season: 1,
  number,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  file: null,
  download: null,
  watched: false,
  aired: true,
  status: 'imported',
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
  ...extra,
});

describe('shelfRows', () => {
  it('prefixes every card id with its shelf and keeps the memory id on the series', () => {
    const rows = shelfRows({
      series: [tvSeries(5, 'Bloom Into You')],
      episodesById: {},
      now: NOW,
    });

    expect(rows.recent).toEqual([]);
    expect(rows.continue).toEqual([]);
    expect(rows.library.map((card) => card.id)).toEqual(['library:series:5']);
    expect(rows.library[0]?.memoryId).toBe('series:5');
    expect(rows.library[0]?.seriesId).toBe(5);
  });

  it('alphabetises case- and accent-insensitively, with numbers read as numbers', () => {
    const rows = shelfRows({
      series: [
        tvSeries(1, 'zeta'),
        tvSeries(2, 'Ácido'),
        tvSeries(3, 'Anime 10'),
        tvSeries(4, 'Anime 9'),
      ],
      episodesById: {},
      now: NOW,
    });

    expect(rows.library.map((card) => card.title)).toEqual([
      'Ácido',
      'Anime 9',
      'Anime 10',
      'zeta',
    ]);
  });

  it('orders «recent» by airdate, aired first and newest on top', () => {
    const rows = shelfRows({
      series: [tvSeries(1, 'Aired long ago'), tvSeries(2, 'Aired yesterday'), tvSeries(3, 'Soon')],
      episodesById: {
        1: [tvEpisode(2, { seriesId: 1, airDate: at(-24 * 4) })],
        2: [tvEpisode(3, { seriesId: 2, airDate: at(-20) })],
        3: [tvEpisode(2, { seriesId: 3, airDate: at(24 * 2) })],
      },
      now: NOW,
    });

    expect(rows.recent.map((card) => card.title)).toEqual([
      'Aired yesterday',
      'Aired long ago',
      'Soon',
    ]);
    expect(rows.recent.map((card) => card.id)).toEqual([
      'recent:series:2',
      'recent:series:1',
      'recent:series:3',
    ]);
  });

  it('orders «continue» by the episode that was watched most recently', () => {
    const rows = shelfRows({
      series: [tvSeries(1, 'Old'), tvSeries(2, 'Fresh')],
      episodesById: {
        1: [
          tvEpisode(1, {
            seriesId: 1,
            airDate: at(-24 * 3),
            progress: { positionSeconds: 60, durationSeconds: 1440, watched: false },
          }),
        ],
        2: [
          tvEpisode(4, {
            seriesId: 2,
            airDate: at(-24),
            progress: { positionSeconds: 600, durationSeconds: 1440, watched: false },
          }),
        ],
      },
      now: NOW,
    });

    expect(rows.continue.map((card) => card.id)).toEqual([
      'continue:series:2',
      'continue:series:1',
    ]);
    expect(rows.continue[0]?.episode).toBe('S01E04');
    expect(rows.continue[0]?.progress).toBe(42);
    expect(rows.continue[1]?.badge).toBe('faltam 23 min');
  });

  it('skips a series the episode read never answered, and keeps it in the library', () => {
    const rows = shelfRows({
      series: [tvSeries(7, 'Untouched')],
      episodesById: {},
      now: NOW,
    });

    expect(rows.recent).toHaveLength(0);
    expect(rows.continue).toHaveLength(0);
    expect(rows.library).toHaveLength(1);
    expect(rows.library[0]?.badge).toBeNull();
  });
});
