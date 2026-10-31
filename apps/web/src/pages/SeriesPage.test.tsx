import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeriesPage } from './SeriesPage';
import type {
  CoverageDTO,
  EpisodeDTO,
  ParsedReleaseDTO,
  ReleaseDTO,
  SeriesDetailDTO,
  SeriesRelationDTO,
} from '../api/types';

/**
 * T7.3 acceptance for the series screen: header (romaji + synonyms + meta + monitor + delete),
 * the 13-episode list, the default S1E1 release search and the selector-triggered refetch.
 */

const episodes: EpisodeDTO[] = Array.from({ length: 13 }, (_, index) => ({
  id: 100 + index,
  seriesId: 7,
  season: 1,
  number: index + 1,
  title: `Episódio ${index + 1}`,
  airDate: null,
  monitored: true,
  hasFile: index === 0,
}));

const series: SeriesDetailDTO = {
  id: 7,
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: ['Bloom Into You', 'Yagate'],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  rootFolder: '/animes',
  monitored: true,
  coverImage: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  episodes,
  relations: [],
};

const parsed: ParsedReleaseDTO = {
  resolution: '1080p',
  source: 'WEB',
  codec: 'h264',
  audio: ['jpn'],
  group: 'SubsPlease',
  season: 1,
  episodes: [1],
  isSeasonPack: false,
  isBatch: false,
  version: 1,
  subs: 'ptbr',
  confidence: 0.94,
};

const release = (overrides: Partial<ReleaseDTO>): ReleaseDTO => ({
  id: 42,
  seriesId: 7,
  indexer: 'nyaa',
  title: 'Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
  guid: 'guid-42',
  infoHash: 'abc123',
  size: 1_500_000_000,
  seeders: 18,
  category: '1_2',
  parsed,
  score: 87,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: ['ptbr_signal'],
  fetchedAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

interface FakeResponseInit {
  status?: number;
  body?: unknown;
}

const jsonResponse = ({ status = 200, body }: FakeResponseInit = {}): Response => {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
  } as unknown as Response;
};

type ApiHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

const stubApi = (handler: ApiHandler): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(handler(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

const methodOf = (init?: RequestInit): string => (init?.method ?? 'GET').toUpperCase();

const renderPage = (): ReturnType<typeof render> =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/series/7']}>
        <Routes>
          <Route path="/series/:id" element={<SeriesPage />} />
          <Route path="/" element={<div>Biblioteca voltou</div>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );

const standardHandler =
  (releaseForEpisode: (episode: string) => ReleaseDTO[]) =>
  (url: string, init?: RequestInit): Response => {
    const method = methodOf(init);
    if (url === '/api/v1/series/7' && method === 'GET') return jsonResponse({ body: series });
    if (url.startsWith('/api/v1/series/7/releases/coverage')) {
      return jsonResponse({ body: coverage() });
    }
    if (url.startsWith('/api/v1/series/7/releases')) {
      const episode = new URL(url, 'http://localhost').searchParams.get('episode') ?? '1';
      return jsonResponse({ body: releaseForEpisode(episode) });
    }
    if (url === '/api/v1/series/7' && method === 'PATCH') {
      const body = JSON.parse(String(init?.body)) as { monitored?: boolean };
      return jsonResponse({ body: { ...series, monitored: body.monitored ?? true } });
    }
    if (url === '/api/v1/series/7?deleteFiles=false' && method === 'DELETE') {
      return jsonResponse({ status: 204 });
    }
    throw new Error(`unexpected request: ${method} ${url}`);
  };

/** Handler for a detail payload that differs only in its relations (T9.4). */
const detailHandler =
  (detail: SeriesDetailDTO) =>
  (url: string, init?: RequestInit): Response => {
    const method = methodOf(init);
    if (url === '/api/v1/series/7' && method === 'GET') return jsonResponse({ body: detail });
    if (url.startsWith('/api/v1/series/7/releases/coverage')) {
      return jsonResponse({ body: coverage({ episodes: [] }) });
    }
    if (url.startsWith('/api/v1/series/7/releases')) return jsonResponse({ body: [] });
    throw new Error(`unexpected request: ${method} ${url}`);
  };

/** Coverage payload (T9.9): E1 has accepted rows, E2 only unapproved ones, E3 has none. */
const coverage = (overrides: Partial<CoverageDTO> = {}): CoverageDTO => ({
  seriesId: 7,
  season: 1,
  episodes: [
    { episode: 1, releaseCount: 14, acceptedCount: 2, bestScore: 68, hasFile: true },
    { episode: 2, releaseCount: 3, acceptedCount: 0, bestScore: 44, hasFile: false },
    { episode: 3, releaseCount: 0, acceptedCount: 0, bestScore: null, hasFile: false },
  ],
  packs: 1,
  unnumbered: 2,
  ...overrides,
});

const relation = (overrides: Partial<SeriesRelationDTO>): SeriesRelationDTO => ({
  relationType: 'SEQUEL',
  anilistId: 2001,
  titleRomaji: 'Bloom Into You 2',
  titleEnglish: null,
  format: 'TV',
  year: 2019,
  coverImage: null,
  trackedSeriesId: null,
  ...overrides,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SeriesPage', () => {
  it('renders the header, the 13 episodes and the S1E1 release search', async () => {
    const fetchMock = stubApi(standardHandler(() => [release({})]));

    renderPage();

    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();
    expect(screen.getByText('Também conhecido como: Bloom Into You · Yagate')).toBeTruthy();
    expect(screen.getByText('TV · 2018 · 13 episódios')).toBeTruthy();

    const episodeTable = screen.getByRole('table', { name: 'Episódios' });
    expect(within(episodeTable).getAllByRole('row')).toHaveLength(14);
    expect(within(episodeTable).getAllByText('Com arquivo')).toHaveLength(1);
    expect(within(episodeTable).getAllByText('Sem arquivo')).toHaveLength(12);

    expect(await screen.findByRole('table', { name: 'Lançamentos' })).toBeTruthy();
    expect(screen.getByText('Yagate Kimi ni Naru - 01 [1080p][PT-BR]')).toBeTruthy();

    const releaseCall = fetchMock.mock.calls.find(([input]) =>
      String(input).startsWith('/api/v1/series/7/releases'),
    );
    expect(releaseCall?.[0]).toBe('/api/v1/series/7/releases?season=1&episode=1');
  });

  it('refetches releases when the episode selector changes', async () => {
    const fetchMock = stubApi(
      standardHandler((episode) => [
        release(
          episode === '2' ? { id: 44, title: 'Yagate Kimi ni Naru - 02 [1080p][PT-BR]' } : {},
        ),
      ]),
    );

    renderPage();
    expect(await screen.findByText('Yagate Kimi ni Naru - 01 [1080p][PT-BR]')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Episódio' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Episódio 2' }));

    expect(await screen.findByText('Yagate Kimi ni Naru - 02 [1080p][PT-BR]')).toBeTruthy();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input]) => String(input) === '/api/v1/series/7/releases?season=1&episode=2',
        ),
      ).toBe(true),
    );
  });

  it('flips the monitor switch optimistically and PATCHes the series', async () => {
    const fetchMock = stubApi(standardHandler(() => [release({})]));

    renderPage();

    const toggle = await screen.findByRole('switch', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toggle);

    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    const patch = fetchMock.mock.calls.find(
      ([input, init]) => String(input) === '/api/v1/series/7' && methodOf(init) === 'PATCH',
    );
    expect(patch?.[1]?.body).toBe(JSON.stringify({ monitored: false }));
  });

  it('deletes with deleteFiles=false after the ConfirmModal confirmation', async () => {
    const fetchMock = stubApi(standardHandler(() => [release({})]));

    renderPage();
    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Excluir série' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Excluir' }));

    expect(await screen.findByText('Biblioteca voltou')).toBeTruthy();
    const remove = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input) === '/api/v1/series/7?deleteFiles=false' && methodOf(init) === 'DELETE',
    );
    expect(remove).toBeTruthy();
  });

  it('links a tracked sequel internally and an untracked prequel to AniList', async () => {
    stubApi(
      detailHandler({
        ...series,
        relations: [
          relation({ anilistId: 2001, titleRomaji: 'Bloom Into You 2', trackedSeriesId: 9 }),
          relation({
            relationType: 'PREQUEL',
            anilistId: 2002,
            titleRomaji: 'Bloom Into You 0',
            trackedSeriesId: null,
          }),
        ],
      }),
    );

    renderPage();
    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();

    const sequel = screen.getByRole('link', { name: 'Bloom Into You 2' });
    expect(sequel.getAttribute('href')).toBe('/series/9');
    expect(sequel.getAttribute('target')).toBeNull();

    const prequel = screen.getByRole('link', { name: 'Bloom Into You 0' });
    expect(prequel.getAttribute('href')).toBe('https://anilist.co/anime/2002');
    expect(prequel.getAttribute('target')).toBe('_blank');
    expect(prequel.getAttribute('rel')).toBe('noreferrer');

    expect(screen.getByText('Sequência:')).toBeTruthy();
    expect(screen.getByText('Predecessora:')).toBeTruthy();
  });

  it('renders at most four relations with sequels before prequels', async () => {
    stubApi(
      detailHandler({
        ...series,
        relations: [
          relation({ relationType: 'PREQUEL', anilistId: 3001, titleRomaji: 'Predecessora 1' }),
          relation({ anilistId: 3002, titleRomaji: 'Sequência 1' }),
          relation({ relationType: 'PREQUEL', anilistId: 3003, titleRomaji: 'Predecessora 2' }),
          relation({ anilistId: 3004, titleRomaji: 'Sequência 2' }),
          relation({ anilistId: 3005, titleRomaji: 'Sequência 3' }),
        ],
      }),
    );

    renderPage();
    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();

    const list = screen.getByRole('list', { name: 'Sequências e predecessoras' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(within(rows[0] as HTMLElement).getByText('Sequência:')).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByRole('link').textContent).toBe('Sequência 1');
    expect(within(rows[1] as HTMLElement).getByRole('link').textContent).toBe('Sequência 2');
    expect(within(rows[2] as HTMLElement).getByRole('link').textContent).toBe('Sequência 3');
    expect(within(rows[3] as HTMLElement).getByText('Predecessora:')).toBeTruthy();
    expect(within(rows[3] as HTMLElement).getByRole('link').textContent).toBe('Predecessora 1');
  });

  it('renders no relations block when the list is empty', async () => {
    stubApi(detailHandler({ ...series, relations: [] }));

    renderPage();
    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();

    expect(screen.queryByRole('list', { name: 'Sequências e predecessoras' })).toBeNull();
    expect(screen.queryByText('Sequência:')).toBeNull();
    expect(screen.queryByText('Predecessora:')).toBeNull();
  });

  it('shows the Lançamentos badge for accepted, unapproved and empty episodes (T9.9)', async () => {
    stubApi(standardHandler(() => [release({})]));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    expect(await within(table).findByText('2 aprovados · 14')).toBeTruthy();
    expect(within(table).getByText('3 sem aprovado')).toBeTruthy();

    const header = within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    expect(header).toContain('Lançamentos');

    const emptyRow = within(table).getByRole('button', { name: 'E03' }).closest('tr');
    expect(emptyRow).not.toBeNull();
    expect(within(emptyRow as HTMLElement).getByText('—')).toBeTruthy();
  });

  it('selects an episode when its row button is clicked and refetches releases for it', async () => {
    const fetchMock = stubApi(
      standardHandler((episode) => [
        release({
          id: 40 + Number(episode),
          title: `Yagate Kimi ni Naru - ${episode.padStart(2, '0')} [1080p][PT-BR]`,
          parsed: { ...parsed, episodes: [Number(episode)] },
        }),
      ]),
    );

    renderPage();
    expect(await screen.findByText('Yagate Kimi ni Naru - 01 [1080p][PT-BR]')).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: 'E02' }));

    expect(await screen.findByText('Yagate Kimi ni Naru - 02 [1080p][PT-BR]')).toBeTruthy();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input]) => String(input) === '/api/v1/series/7/releases?season=1&episode=2',
        ),
      ).toBe(true),
    );
  });

  it('refetches coverage only after the release list finishes loading', async () => {
    let releaseCoverage: () => void = () => undefined;
    const releaseGate = new Promise<void>((resolve) => {
      releaseCoverage = resolve;
    });
    let coverageCalls = 0;

    stubApi(async (url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series/7' && method === 'GET') return jsonResponse({ body: series });
      if (url.startsWith('/api/v1/series/7/releases/coverage')) {
        coverageCalls += 1;
        return jsonResponse({ body: coverage() });
      }
      if (url.startsWith('/api/v1/series/7/releases')) {
        await releaseGate;
        return jsonResponse({ body: [release({})] });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    await waitFor(() => expect(coverageCalls).toBe(1));
    expect(coverageCalls).toBe(1);

    releaseCoverage();

    await waitFor(() => expect(coverageCalls).toBeGreaterThanOrEqual(2));
  });

  it('degrades the coverage column to dashes when coverage fails', async () => {
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series/7' && method === 'GET') return jsonResponse({ body: series });
      if (url.startsWith('/api/v1/series/7/releases/coverage')) {
        return jsonResponse({ status: 500, body: { error: 'internal_error' } });
      }
      if (url.startsWith('/api/v1/series/7/releases')) return jsonResponse({ body: [] });
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    await waitFor(() => expect(within(table).getAllByText('—')).toHaveLength(13));
    expect(screen.getByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();
  });
});
