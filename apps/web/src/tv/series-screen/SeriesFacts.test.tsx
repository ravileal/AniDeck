import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { TvSeriesDetail } from '../tvSeriesApi';
import { seriesPaint } from './screenData';
import { SeriesFacts } from './SeriesFacts';

/**
 * The left column's facts: what the api gave is what is painted, and a season that has not landed
 * paints the placeholder and nothing else.
 */

const detail = (overrides: Partial<TvSeriesDetail> = {}): TvSeriesDetail =>
  ({
    titleRomaji: 'Tokyo Revengers',
    format: 'TV',
    year: 2026,
    episodesTotal: 12,
    episodes: [],
    genres: ['Action', 'Drama'],
    studios: ['Liden Films'],
    averageScore: 81,
    airingStatus: 'RELEASING',
    nextEpisodeNumber: 8,
    nextEpisodeAt: '2026-11-21T12:00:00.000Z',
    coverImage: 'http://art.local/cover.jpg',
    bannerImage: null,
    ...overrides,
  }) as unknown as TvSeriesDetail;

afterEach(cleanup);

describe('<SeriesFacts />', () => {
  it('paints the eyebrow, the title, the meta line and the synopsis from the season', () => {
    const series = detail();
    const { container } = render(<SeriesFacts series={series} paint={seriesPaint(series)} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Tokyo Revengers');
    expect(screen.getByText('TV · em exibição')).toBeTruthy();
    expect(container.querySelector('.tv-series-meta')?.textContent).toContain('Liden Films');
    expect(container.querySelector('.tv-series-synopsis')?.textContent).toContain(
      'Tokyo Revengers',
    );
  });

  it('paints the genre chips and the score badge as plain facts, never as cards', () => {
    const series = detail();
    const { container } = render(<SeriesFacts series={series} paint={seriesPaint(series)} />);
    expect(screen.getByLabelText('Gêneros').children).toHaveLength(2);
    expect(screen.getByLabelText('Nota ★ 8.1')).toBeTruthy();
    expect(container.querySelector('[data-tv-card]')).toBeNull();
  });

  it('paints the placeholder before the api answers, with no facts at all', () => {
    const { container } = render(<SeriesFacts series={null} paint={seriesPaint(null)} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Série');
    expect(screen.getAllByText('Série')).toHaveLength(2);
    expect(container.querySelector('[data-tv-facts]')).toBeNull();
    expect(container.querySelector('.tv-series-synopsis')).toBeNull();
  });

  it('paints no badge when AniList has no score', () => {
    const series = detail({ averageScore: null });
    const { container } = render(<SeriesFacts series={series} paint={seriesPaint(series)} />);
    expect(container.querySelector('[data-tv-score]')).toBeNull();
  });
});
