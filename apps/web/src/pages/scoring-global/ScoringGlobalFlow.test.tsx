import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ScoringDTO,
  ScoringPreviewDTO,
  ScoringProfile,
  ScoringProfilePatch,
} from '../../api/scoring';
import type { SeriesDTO } from '../../api/types';
import { ScoringGlobalPage } from '../ScoringGlobalPage';

/**
 * One flow across the modules the page was split into: the document hook loads, the editor hook
 * changes a weight, the save sends exactly that weight, and the preview hook ranks the series.
 * The 22 cases in `../ScoringGlobalPage.test.tsx` assert the screen's details; this one asserts
 * that the extracted pieces still compose.
 */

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
        keyPrefix: 'subs',
        values: [
          { id: 'ptbr', label: 'PT-BR', patterns: ['/ptbr/'], weight: 30 },
          { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
        ],
      },
    ],
    seederTiers: [{ minSeeders: 10, weight: 6 }],
  },
  categories: ['1_3'],
  weights: { subsPtbr: 30, seeders10: 6 },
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

const preview: ScoringPreviewDTO = {
  releaseCount: 2,
  approvedCount: 1,
  episode: 1,
  rows: [
    {
      id: 1,
      title: 'Yagate Kimi ni Naru - 01 [1080p]',
      score: 45,
      seeders: 12,
      url: 'https://nyaa.si/view/1',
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

const jsonResponse = (status: number, body?: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }) as unknown as Response;

const stubApi = () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const answer = (patch: ScoringProfilePatch): ScoringDTO => ({
    seriesId: null,
    source: 'global',
    profile: {
      ...profile,
      weights: { ...profile.weights, ...(patch.weights as ScoringProfile['weights'] | undefined) },
    },
    defaults: profile,
    stored: true,
    attributes: [],
    releaseCount: 0,
  });

  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
      calls.push({ url, method, body });
      if (method === 'GET' && url === '/api/v1/series') {
        return Promise.resolve(jsonResponse(200, [seriesRow]));
      }
      if (method === 'GET' && url === '/api/v1/scoring') {
        return Promise.resolve(jsonResponse(200, answer({})));
      }
      if (method === 'PATCH' && url === '/api/v1/scoring') {
        return Promise.resolve(jsonResponse(200, answer(body as ScoringProfilePatch)));
      }
      if (method === 'POST' && url === '/api/v1/scoring/preview') {
        return Promise.resolve(jsonResponse(200, preview));
      }
      return Promise.resolve(jsonResponse(404, { error: 'not_found' }));
    }),
  );

  return calls;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('<ScoringGlobalPage /> composed flow', () => {
  it('loads, edits a weight, saves that weight and ranks a series in the preview', async () => {
    const calls = stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    // The document hook loaded the profile and the subtitle names its source.
    expect(screen.getByText(/Perfil global salvo/)).toBeTruthy();

    // The editor hook writes the weight into the key the saved profile already prices.
    fireEvent.change(screen.getByLabelText('Peso de PT-BR em Legendas'), {
      target: { value: '12' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    });
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
      weights: { subsPtbr: 12 },
    });
    expect(await screen.findByText('Regras salvas.')).toBeTruthy();

    // The preview hook scores the selected series against the saved profile.
    fireEvent.click(screen.getByRole('tab', { name: '4. Prévia' }));
    fireEvent.click(screen.getByRole('button', { name: 'Série para a prévia' }));
    fireEvent.click(screen.getByRole('option', { name: 'Yagate Kimi ni Naru' }));

    const table = await screen.findByLabelText('Prévia da pontuação global');
    expect(within(table).getByText('45')).toBeTruthy();
    expect(
      within(table).getByRole('link', { name: 'Yagate Kimi ni Naru - 01 [1080p]' }),
    ).toBeTruthy();
    expect(screen.getByLabelText('Episódio da prévia do download')).toHaveProperty('value', '1');
  });
});
