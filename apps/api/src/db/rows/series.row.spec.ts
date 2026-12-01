import { DEFAULT_SCORE_PROFILE, mergeScoreProfile } from '@ravileal/anime-tracker-indexers';
import { describe, expect, it } from 'vitest';
import { mapSeries } from './series.row.js';
import type { SeriesRow } from './series.row.js';

/**
 * `mapSeries` is the read boundary of the whole series screen: the JSON columns become arrays, a
 * column added later reads as its default, and a stored score profile is only trusted after it
 * validates — a corrupt one must never break a library read.
 */

const seriesRow = (overrides: Partial<SeriesRow> = {}): SeriesRow => ({
  id: 1,
  anilist_id: 104103,
  mal_id: null,
  title_romaji: 'Yagate Kimi ni Naru',
  title_english: 'Bloom Into You',
  title_native: null,
  synonyms: '["Yagate"]',
  format: 'TV',
  year: 2018,
  episodes_total: 13,
  root_folder: './data/animes/Yagate',
  monitored: 1,
  auto_download: 0,
  cover_image: null,
  banner_image: null,
  genres: '["Drama","Romance"]',
  studios: '["TROYCA"]',
  average_score: 78,
  description: 'A girl meets a girl and the story begins.',
  description_pt: null,
  description_translated_at: null,
  season_index: 1,
  score_profile: null,
  airing_status: 'FINISHED',
  next_episode_number: null,
  next_episode_at: null,
  created_at: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('mapSeries', () => {
  it('decodes the JSON columns and the boolean flags', () => {
    const series = mapSeries(seriesRow());

    expect(series.synonyms).toEqual(['Yagate']);
    expect(series.genres).toEqual(['Drama', 'Romance']);
    expect(series.studios).toEqual(['TROYCA']);
    expect(series.monitored).toBe(true);
    expect(series.autoDownload).toBe(false);
    expect(series.averageScore).toBe(78);
  });

  it('reads a column a later migration added as its documented default', () => {
    const legacy = {
      ...seriesRow(),
      banner_image: undefined,
      genres: undefined,
      studios: undefined,
      average_score: undefined,
      description: undefined,
      description_pt: undefined,
      description_translated_at: undefined,
      airing_status: undefined,
      next_episode_number: undefined,
      next_episode_at: undefined,
    } as unknown as SeriesRow;

    const series = mapSeries(legacy);

    expect(series).toMatchObject({
      bannerImage: null,
      genres: [],
      studios: [],
      averageScore: null,
      description: null,
      descriptionPt: null,
      descriptionTranslatedAt: null,
      airingStatus: null,
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
  });

  it('validates a stored score profile instead of trusting the column', () => {
    const stored = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      maxSizeGb: 8,
      preferredGroups: ['SubsPlease'],
    });
    const series = mapSeries(seriesRow({ score_profile: JSON.stringify(stored) }));

    expect(series.scoreProfile).toMatchObject({ maxSizeGb: 8, preferredGroups: ['SubsPlease'] });
  });

  it('reads a corrupt or unreadable profile as null so the defaults still score', () => {
    expect(mapSeries(seriesRow({ score_profile: '{not json' })).scoreProfile).toBeNull();
    expect(mapSeries(seriesRow({ score_profile: '{"weights":"nope"}' })).scoreProfile).toBeNull();
    expect(mapSeries(seriesRow({ score_profile: '   ' })).scoreProfile).toBeNull();
    expect(mapSeries(seriesRow({ score_profile: null })).scoreProfile).toBeNull();
  });
});
