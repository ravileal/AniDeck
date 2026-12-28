import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TvSeriesSummary } from '../tvSeriesApi';
import { useShelfEpisodes } from './useShelfEpisodes';

const listEpisodes = vi.fn();

vi.mock('../../api/client', () => ({
  api: {
    listEpisodes: (...args: unknown[]) => listEpisodes(...args),
  },
}));

const SERIES = [
  {
    id: 10,
    title: 'A',
    titleOriginal: null,
    year: 2024,
    season: null,
    status: 'active',
    synopsis: null,
    genres: [],
    coverImage: null,
    bannerImage: null,
  },
] as unknown as TvSeriesSummary[];

describe('useShelfEpisodes', () => {
  beforeEach(() => {
    listEpisodes.mockReset();
  });

  it('reports not ready until the initial episode pass settles', async () => {
    let resolveEpisodes: ((value: unknown[]) => void) | null = null;
    listEpisodes.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveEpisodes = resolve as (value: unknown[]) => void;
        }),
    );

    const { result } = renderHook(() => useShelfEpisodes(SERIES, '10'));
    expect(result.current.ready).toBe(false);
    expect(result.current.episodesById[10]).toBeUndefined();

    await act(async () => {
      resolveEpisodes?.([]);
    });

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.episodesById[10]).toEqual([]);
  });
});
