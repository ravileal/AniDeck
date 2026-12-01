import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScoringPreviewDTO, ScoringProfile } from '../../api/scoring';
import type { SeriesDTO } from '../../api/types';
import { toForm } from './form';
import { usePreviewScoring } from './usePreviewScoring';
import { useSeriesList } from './useSeriesList';

const profile: ScoringProfile = {
  required: [],
  preferred: [],
  rejected: [],
  aliases: [],
  preferPtbr: true,
  preferredGroups: [],
  values: {
    sets: [
      {
        id: 'subs',
        label: 'Legendas',
        values: [{ id: 'ptbr', label: 'PT-BR', patterns: [], weight: 30 }],
      },
    ],
    seederTiers: [],
  },
  categories: ['1_3'],
  weights: { subsPtbr: 30 },
};

const preview: ScoringPreviewDTO = {
  releaseCount: 2,
  approvedCount: 1,
  episode: 1,
  rows: [
    {
      id: 1,
      title: 'Release',
      score: 45,
      seeders: 12,
      url: null,
      isPack: false,
      file: null,
      reasons: ['subs:ptbr'],
    },
  ],
  describedRows: 0,
  descriptionFetches: 0,
  descriptionCacheHits: 0,
  descriptionFailures: 0,
  descriptionElapsedMs: 0,
};

const seriesRow: SeriesDTO = {
  id: 7,
  anilistId: 1,
  malId: 2,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: false,
  airingStatus: null,
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const jsonResponse = (status: number, body?: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }) as unknown as Response;

const stubApi = (answer: () => Response = () => jsonResponse(200, preview)) => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({
        url,
        method,
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      if (url === '/api/v1/series') return Promise.resolve(jsonResponse(200, [seriesRow]));
      return Promise.resolve(answer());
    }),
  );
  const previewCalls = () => calls.filter((call) => call.url === '/api/v1/scoring/preview');
  return { calls, previewCalls };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** One stable profile object: the hook re-runs its effect whenever `profile` changes identity. */
const formProfile = toForm(profile);

describe('usePreviewScoring', () => {
  it('never calls the api without a series, however long it waits', async () => {
    const { previewCalls } = stubApi();
    renderHook(() => usePreviewScoring(formProfile));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(previewCalls()).toHaveLength(0);
  });

  it('debounces one call per selection and paints the answer', async () => {
    const { previewCalls } = stubApi();
    const { result } = renderHook(() => usePreviewScoring(formProfile));

    act(() => result.current.selectSeries(7));

    await waitFor(() => expect(previewCalls()).toHaveLength(1), { timeout: 3000 });
    expect(previewCalls()[0]?.body).toMatchObject({ seriesId: 7 });
    expect(previewCalls()[0]?.body).toHaveProperty('profile.weights');
    await waitFor(() => expect(result.current.preview?.approvedCount).toBe(1));
    expect(result.current.previewing).toBe(false);
  });

  it('adds the chosen episode and drops it when another series is selected', async () => {
    const { previewCalls } = stubApi();
    const { result } = renderHook(() => usePreviewScoring(formProfile));

    act(() => result.current.selectSeries(7));
    await waitFor(() => expect(previewCalls()).toHaveLength(1), { timeout: 3000 });
    expect(previewCalls()[0]?.body).not.toHaveProperty('episode');

    act(() => result.current.changeEpisode(4));
    await waitFor(() => expect(previewCalls()).toHaveLength(2), { timeout: 3000 });
    expect(previewCalls()[1]?.body).toMatchObject({ episode: 4 });

    act(() => result.current.selectSeries(8));
    expect(result.current.previewEpisode).toBeNull();
  });

  it('keeps every failure as a sentence', async () => {
    stubApi(() => jsonResponse(400, { message: 'boom', errors: ['boom'] }));
    const { result } = renderHook(() => usePreviewScoring(formProfile));

    act(() => result.current.selectSeries(7));

    await waitFor(() => expect(result.current.previewErrors).toEqual(['boom']), { timeout: 3000 });
    expect(result.current.preview).toBeNull();
  });
});

describe('useSeriesList', () => {
  it('loads the library and derives the selector options', async () => {
    stubApi();
    const { result } = renderHook(() => useSeriesList());

    await waitFor(() => expect(result.current.series).toHaveLength(1));
    expect(result.current.options).toEqual([{ value: 7, label: 'Yagate Kimi ni Naru' }]);
    expect(result.current.seriesError).toBeNull();
  });

  it('reports a failed read without inventing entries', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(jsonResponse(500, { message: 'nope', errors: ['nope'] }))),
    );
    const { result } = renderHook(() => useSeriesList());

    await waitFor(() => expect(result.current.seriesError).toBe('nope'));
    expect(result.current.series).toEqual([]);
  });
});
