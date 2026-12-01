import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../../api/client';
import { episodeFixture, seriesFixture } from '../../../test/seriesFixtures';
import { useSeriesDetail } from './useSeriesDetail';

/**
 * The series read (T7.3, T64, T67): what the page holds after the api answers, refuses or says
 * nothing, and which rows the answer produces.
 */

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { ...actual.api, getSeries: vi.fn() } };
});

vi.mock('../useQueueStream', () => ({
  useQueueStream: () => ({ items: [], torrents: new Map() }),
}));

const getSeries = vi.mocked(api.getSeries);

beforeEach(() => {
  getSeries.mockReset();
});

const detail = () =>
  seriesFixture({
    season: 1,
    format: 'TV',
    episodes: [
      episodeFixture({ season: 1, number: 2, id: 102 }),
      episodeFixture({ season: 1, number: 1, id: 101 }),
      episodeFixture({ season: 2, number: 1, id: 201 }),
    ],
  });

describe('useSeriesDetail', () => {
  it('paints the answer: the series, its own season ordered, and the format flag', async () => {
    getSeries.mockResolvedValueOnce(detail());
    const { result } = renderHook(() => useSeriesDetail(7, true));

    await waitFor(() => expect(result.current.series).not.toBeNull());
    expect(getSeries).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(result.current.seasonEpisodes.map((episode) => episode.number)).toEqual([1, 2]);
    expect(result.current.isMovie).toBe(false);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('keeps the refusal in the error and paints no series', async () => {
    getSeries.mockRejectedValueOnce(new ApiError(500, 'internal_error', 'api fora do ar'));
    const { result } = renderHook(() => useSeriesDetail(7, true));

    await waitFor(() => expect(result.current.error?.message).toBe('api fora do ar'));
    expect(result.current.series).toBeNull();
    expect(result.current.seasonEpisodes).toEqual([]);
    expect(result.current.loading).toBe(false);
  });

  it('stays loading, with no series and no error, while the api has not answered', async () => {
    getSeries.mockReturnValueOnce(new Promise(() => undefined));
    const { result } = renderHook(() => useSeriesDetail(7, true));

    expect(result.current.loading).toBe(true);
    expect(result.current.series).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.seasonEpisodes).toEqual([]);
  });

  it('asks nothing for a route that names no series', async () => {
    const { result } = renderHook(() => useSeriesDetail(Number.NaN, false));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(getSeries).not.toHaveBeenCalled();
    expect(result.current.series).toBeNull();
    expect(result.current.seasonEpisodes).toEqual([]);
  });
});
