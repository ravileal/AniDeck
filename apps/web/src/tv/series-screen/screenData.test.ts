import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chipHint, seriesPaint, situationAt, situationOfChip, stopIndexOf } from './screenData';
import type { TvChip } from '../tvSeriesScreen';
import type { TvSeriesDetail } from '../tvSeriesApi';

/**
 * The left column's words and the season's mapping, asserted directly: `seriesPaint` is what the
 * screen used to compute inline in a 1 051-line component, and a wrong eyebrow or a banner that
 * falls back to the cover is a viewer-visible bug that no DOM test needs to see.
 */

const TEST_NOW = Date.parse('2026-11-14T12:00:00.000Z');
const inDays = (days: number): string => new Date(TEST_NOW + days * 86_400_000).toISOString();

const detail = (overrides: Partial<TvSeriesDetail> = {}): TvSeriesDetail => ({
  id: 2,
  anilistId: 178083,
  malId: null,
  titleRomaji: 'Tokyo Revengers',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  season: 4,
  rootFolder: '/animes/Tokyo Revengers',
  monitored: true,
  autoDownload: true,
  airingStatus: 'RELEASING',
  nextEpisodeNumber: 8,
  nextEpisodeAt: inDays(7),
  coverImage: 'http://art.local/cover.jpg',
  description: null,
  bannerImage: 'http://art.local/banner.jpg',
  descriptionPt: null,
  genres: ['Action', 'Drama'],
  studios: ['Liden Films'],
  averageScore: 81,
  createdAt: '2026-11-07T22:28:08.956Z',
  relations: [],
  episodes: [],
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(TEST_NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('seriesPaint — one reading of the season', () => {
  it('paints the placeholder before the api answers, and no facts at all', () => {
    expect(seriesPaint(null)).toEqual({
      backdrop: null,
      title: 'Série',
      eyebrow: 'Série',
      nextEpisode: null,
      genres: [],
      score: null,
    });
  });

  it('prefers the banner and falls back to the cover', () => {
    expect(seriesPaint(detail()).backdrop).toBe('http://art.local/banner.jpg');
    expect(seriesPaint(detail({ bannerImage: null })).backdrop).toBe('http://art.local/cover.jpg');
    expect(seriesPaint(detail({ bannerImage: null, coverImage: null })).backdrop).toBeNull();
  });

  it('joins the format and the airing status, dropping a missing one', () => {
    expect(seriesPaint(detail()).eyebrow).toBe('TV · em exibição');
    expect(seriesPaint(detail({ airingStatus: null })).eyebrow).toBe('TV');
  });

  it('prints the next airing in the device calendar, and nothing without a date', () => {
    expect(seriesPaint(detail()).nextEpisode).toContain('EP 8');
    expect(seriesPaint(detail({ nextEpisodeAt: null })).nextEpisode).toBeNull();
  });

  it('caps the genre chips at four, in AniList order and without repeats', () => {
    const paint = seriesPaint(
      detail({ genres: ['Action', 'Drama', 'Action', 'Comedy', 'Mystery', 'Romance'] }),
    );
    expect(paint.genres).toEqual(['Action', 'Drama', 'Comedy', 'Mystery']);
  });

  it('formats the score on the 0–10 scale and paints nothing when it is unknown', () => {
    expect(seriesPaint(detail({ averageScore: 81 })).score).toBe('★ 8.1');
    expect(seriesPaint(detail({ averageScore: null })).score).toBeNull();
    expect(seriesPaint(detail({ averageScore: 120 })).score).toBeNull();
  });
});

describe('the chips row', () => {
  const AUTO: TvChip = {
    key: 'situation:downloading',
    label: 'Automático',
    active: true,
    description: 'baixa os episódios que faltam',
  };
  const PAUSED: TvChip = {
    key: 'situation:paused',
    label: 'Pausado',
    active: false,
    description: 'não baixa nada',
  };
  const chips = [AUTO, PAUSED];

  it('reads the situation a key names', () => {
    expect(situationOfChip(AUTO)).toBe('downloading');
    expect(situationOfChip(PAUSED)).toBe('paused');
  });

  it('answers the situation of a stop, and null for a stop with no chip', () => {
    expect(situationAt(chips, 1)).toBe('paused');
    expect(situationAt(chips, 2)).toBeNull();
    expect(situationAt(chips, -1)).toBeNull();
  });

  it('explains the removal stop, else the focused chip, else the whole column', () => {
    expect(chipHint(true, AUTO)).toBe('tira a série da biblioteca; os arquivos ficam no disco');
    expect(chipHint(false, AUTO)).toBe('baixa os episódios que faltam');
    expect(chipHint(false, null)).toBe('escolha uma situação para o tracker');
  });
});

describe('stopIndexOf — one position per row', () => {
  it('maps every key to its position, in display order', () => {
    const map = stopIndexOf([{ key: 'a' }, { key: 'b' }, { key: 'c' }]);
    expect([...map.entries()]).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ]);
  });

  it('is empty for a season that has not landed', () => {
    expect(stopIndexOf([]).size).toBe(0);
  });
});
