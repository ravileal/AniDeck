import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeriesPage } from './SeriesPage';
import type {
  CoverageDTO,
  CoverageEpisodeDTO,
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
  file: null,
  synthetic: false,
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
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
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
      const body = JSON.parse(String(init?.body)) as {
        monitored?: boolean;
        autoDownload?: boolean;
      };
      return jsonResponse({
        body: {
          ...series,
          monitored: body.monitored ?? series.monitored,
          autoDownload: body.autoDownload ?? series.autoDownload,
        },
      });
    }
    if (url === '/api/v1/series/7/download-all' && method === 'POST') {
      return jsonResponse({
        body: { seriesId: 7, queued: 2, skipped: 1, episodes: [1, 2], failed: [] },
      });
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

/** Handler that serves one detail payload plus one coverage payload (T9.10 scenarios). */
const pageHandler =
  (detail: SeriesDetailDTO, coverageBody: CoverageDTO) =>
  (url: string, init?: RequestInit): Response => {
    const method = methodOf(init);
    if (url === '/api/v1/series/7' && method === 'GET') return jsonResponse({ body: detail });
    if (url.startsWith('/api/v1/series/7/releases/coverage')) {
      return jsonResponse({ body: coverageBody });
    }
    if (url.startsWith('/api/v1/series/7/releases')) return jsonResponse({ body: [release({})] });
    throw new Error(`unexpected request: ${method} ${url}`);
  };

/** A row the api derived from releases: no id, no file, read-only (T9.10). */
const syntheticEpisode = (number: number): EpisodeDTO => ({
  id: null,
  seriesId: 7,
  season: 1,
  number,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  file: null,
  synthetic: true,
});

const realEpisode = (number: number, overrides: Partial<EpisodeDTO> = {}): EpisodeDTO => ({
  id: 200 + number,
  seriesId: 7,
  season: 1,
  number,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  file: null,
  synthetic: false,
  ...overrides,
});

const coverageRow = (overrides: Partial<CoverageEpisodeDTO> & { episode: number }) => ({
  releaseCount: 0,
  acceptedCount: 0,
  bestScore: null,
  hasFile: false,
  ...overrides,
});

const fullCoverage = (entries: CoverageEpisodeDTO[]): CoverageDTO => ({
  seriesId: 7,
  season: 1,
  episodes: entries,
  packs: 0,
  unnumbered: 0,
});

/** Number of calls the page made to one exact URL. */
const callsTo = (fetchMock: ReturnType<typeof vi.fn>, url: string): number =>
  fetchMock.mock.calls.filter(([input]) => String(input) === url).length;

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
    expect(screen.getByText('Temporada 1')).toBeTruthy();

    const episodeTable = screen.getByRole('table', { name: 'Episódios' });
    expect(within(episodeTable).getAllByRole('row')).toHaveLength(14);
    expect(within(episodeTable).getAllByText('Com arquivo')).toHaveLength(1);
    expect(within(episodeTable).getAllByText('Sem arquivo')).toHaveLength(12);

    expect(await screen.findByRole('table', { name: 'Lançamentos' })).toBeTruthy();
    expect(screen.getByText('Yagate Kimi ni Naru - 01 [1080p][PT-BR]')).toBeTruthy();

    const releaseCall = fetchMock.mock.calls.find(([input]) =>
      String(input).startsWith('/api/v1/series/7/releases?'),
    );
    expect(releaseCall?.[0]).toBe('/api/v1/series/7/releases?season=1&episode=1');
  });

  it('never offers a season selector (T9.15)', async () => {
    stubApi(standardHandler(() => [release({})]));

    renderPage();
    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();

    expect(screen.queryByRole('button', { name: 'Temporada' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Episódio' })).toBeNull();
    expect(screen.getByText('13 episódios')).toBeTruthy();
  });

  it('treats a movie as a film: one Filme row and a release request without context (T9.15)', async () => {
    const movie: SeriesDetailDTO = {
      ...series,
      format: 'MOVIE',
      episodesTotal: 1,
      episodes: [realEpisode(1)],
    };
    const fetchMock = stubApi(
      pageHandler(movie, fullCoverage([coverageRow({ episode: 1, releaseCount: 1 })])),
    );

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByRole('button', { name: 'Filme' })).toBeTruthy();
    expect(within(table).queryByRole('button', { name: 'E01' })).toBeNull();
    expect(screen.getAllByText('Filme').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('1 episódio')).toBeTruthy();

    await waitFor(() => expect(callsTo(fetchMock, '/api/v1/series/7/releases')).toBe(1));
    const releaseCall = fetchMock.mock.calls.find(([input]) => {
      const value = String(input);
      return (
        value === '/api/v1/series/7/releases' || value.startsWith('/api/v1/series/7/releases?')
      );
    });
    const url = new URL(String(releaseCall?.[0]), 'http://localhost');
    expect(url.pathname).toBe('/api/v1/series/7/releases');
    expect(url.searchParams.has('season')).toBe(false);
    expect(url.searchParams.has('episode')).toBe(false);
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

  it('keeps the monitor switch and the delete button in one right-aligned actions column', async () => {
    stubApi(standardHandler(() => [release({})]));

    renderPage();

    const toggle = await screen.findByRole('switch', { name: 'Monitorar Yagate Kimi ni Naru' });

    // The switch row is a child of the actions column, which stacks and right-aligns its content.
    const row = toggle.closest('.ui-switch-row') as HTMLElement;
    const actions = row.parentElement as HTMLElement;
    expect(actions.style.display).toBe('flex');
    expect(actions.style.flexDirection).toBe('column');
    expect(actions.style.alignItems).toBe('flex-end');
    expect(actions.contains(screen.getByRole('button', { name: 'Excluir série' }))).toBe(true);

    // Label and track are halves of one row, and the label sits on the left of the switch.
    expect(row.contains(screen.getByText('Monitorado'))).toBe(true);
    const labelIndex = Array.from(row.children).indexOf(
      row.querySelector('.ui-switch-copy') as Element,
    );
    const trackIndex = Array.from(row.children).indexOf(
      row.querySelector('button[role="switch"]') as Element,
    );
    expect(labelIndex).toBeLessThan(trackIndex);
  });

  it('flips the auto-download switch optimistically and PATCHes the series', async () => {
    const fetchMock = stubApi(standardHandler(() => [release({})]));

    renderPage();

    const toggle = await screen.findByRole('switch', { name: 'Download automático' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toggle);

    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    const patch = fetchMock.mock.calls.find(
      ([input, init]) => String(input) === '/api/v1/series/7' && methodOf(init) === 'PATCH',
    );
    expect(patch?.[1]?.body).toBe(JSON.stringify({ autoDownload: false }));
  });

  it('rolls the auto-download switch back when the PATCH fails', async () => {
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series/7' && method === 'PATCH') {
        return jsonResponse({ status: 500, body: { error: 'internal_error' } });
      }
      return standardHandler(() => [release({})])(url, init);
    });

    renderPage();

    const toggle = await screen.findByRole('switch', { name: 'Download automático' });
    fireEvent.click(toggle);

    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(await screen.findByText('Não foi possível atualizar')).toBeTruthy();
  });

  it('puts Baixar todos os episódios under Monitorado and above Excluir série', async () => {
    stubApi(standardHandler(() => [release({})]));

    renderPage();

    const monitored = await screen.findByRole('switch', { name: 'Monitorar Yagate Kimi ni Naru' });
    const actions = monitored.closest('.ui-switch-row')?.parentElement as HTMLElement;
    const download = screen.getByRole('button', { name: 'Baixar todos os episódios' });
    const remove = screen.getByRole('button', { name: 'Excluir série' });
    const children = Array.from(actions.children);

    expect(actions.contains(download)).toBe(true);
    expect(children.indexOf(download)).toBeGreaterThan(
      children.indexOf(monitored.closest('.ui-switch-row') as Element),
    );
    expect(children.indexOf(download)).toBeLessThan(children.indexOf(remove));
  });

  it('posts download-all and reports queued, skipped and missing releases', async () => {
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/series/7/download-all' && methodOf(init) === 'POST') {
        return jsonResponse({
          body: {
            seriesId: 7,
            queued: 2,
            skipped: 1,
            episodes: [1, 2],
            failed: [{ episode: 3, reason: 'no_release' }],
          },
        });
      }
      return standardHandler(() => [release({})])(url, init);
    });

    renderPage();
    const download = await screen.findByRole('button', { name: 'Baixar todos os episódios' });
    fireEvent.click(download);

    expect(await screen.findByText('Download em lote')).toBeTruthy();
    expect(
      await screen.findByText('2 episódios na fila, 1 ignorados, 1 sem lançamento'),
    ).toBeTruthy();
    const call = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input) === '/api/v1/series/7/download-all' && methodOf(init) === 'POST',
    );
    expect(call).toBeTruthy();
  });

  it('shows Não foi possível baixar when download-all fails', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series/7/download-all' && methodOf(init) === 'POST') {
        return jsonResponse({ status: 502, body: { error: 'indexers_unavailable' } });
      }
      return standardHandler(() => [release({})])(url, init);
    });

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Baixar todos os episódios' }));

    expect(await screen.findByText('Não foi possível baixar')).toBeTruthy();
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
    // T9.10: without coverage the subtitle keeps the single number instead of a fake gap.
    expect(screen.getByText('13 episódios')).toBeTruthy();
  });

  it('renders a synthetic row and selects it like a real one (T9.10)', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      episodes: [syntheticEpisode(1), realEpisode(2)],
    };
    const fetchMock = stubApi(
      pageHandler(
        detail,
        fullCoverage([
          coverageRow({
            episode: 1,
            releaseCount: 2,
            acceptedCount: 1,
            bestScore: 60,
            hasFile: true,
          }),
          coverageRow({ episode: 2 }),
        ]),
      ),
    );
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    const syntheticRow = await within(table).findByRole('button', { name: 'E01' });
    expect(within(table).getByRole('button', { name: 'E02' })).toBeTruthy();

    // Mount selects the synthetic first episode; selecting the real one and coming back proves the
    // synthetic row is selectable too.
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=1')).toBe(1),
    );

    fireEvent.click(within(table).getByRole('button', { name: 'E02' }));
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=2')).toBe(1),
    );

    fireEvent.click(syntheticRow);
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=1')).toBe(2),
    );

    // Both row kinds rendered together: no React duplicate-key warning.
    expect(consoleError.mock.calls.some(([message]) => String(message).includes('same key'))).toBe(
      false,
    );
  });

  it('reports the release gap in the section subtitle (T9.10)', async () => {
    stubApi(
      pageHandler(
        {
          ...series,
          episodes: [realEpisode(1, { hasFile: true }), realEpisode(2), realEpisode(3)],
        },
        fullCoverage([
          coverageRow({
            episode: 1,
            releaseCount: 2,
            acceptedCount: 1,
            bestScore: 60,
            hasFile: true,
          }),
          coverageRow({ episode: 2, releaseCount: 1, acceptedCount: 1, bestScore: 50 }),
          coverageRow({ episode: 3 }),
        ]),
      ),
    );

    renderPage();

    expect(await screen.findByText('3 episódios · 1 sem lançamento')).toBeTruthy();
  });

  it('filters the table to pending episodes without another release request (T9.10)', async () => {
    const fetchMock = stubApi(
      pageHandler(
        {
          ...series,
          episodes: [realEpisode(1, { hasFile: true }), realEpisode(2), realEpisode(3)],
        },
        fullCoverage([
          coverageRow({
            episode: 1,
            releaseCount: 2,
            acceptedCount: 1,
            bestScore: 60,
            hasFile: true,
          }),
          coverageRow({ episode: 2, releaseCount: 1, acceptedCount: 1, bestScore: 50 }),
          coverageRow({ episode: 3 }),
        ]),
      ),
    );

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    // Wait for the initial selection's release search so the count cannot move under the assertion.
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=1')).toBe(1),
    );
    const releasesBefore = callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=1');

    fireEvent.click(await screen.findByRole('switch', { name: 'Só sem lançamento' }));

    await waitFor(() => expect(within(table).queryByRole('button', { name: 'E01' })).toBeNull());
    expect(within(table).queryByRole('button', { name: 'E02' })).toBeNull();
    expect(within(table).getByRole('button', { name: 'E03' })).toBeTruthy();
    expect(callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=1')).toBe(releasesBefore);
  });

  it('shows Nenhum episódio pendente when the filter matches nothing (T9.10)', async () => {
    stubApi(
      pageHandler(
        {
          ...series,
          episodes: [realEpisode(1, { hasFile: true }), realEpisode(2), realEpisode(3)],
        },
        fullCoverage([
          coverageRow({
            episode: 1,
            releaseCount: 2,
            acceptedCount: 1,
            bestScore: 60,
            hasFile: true,
          }),
          coverageRow({ episode: 2, releaseCount: 1, acceptedCount: 1, bestScore: 50 }),
          coverageRow({ episode: 3, releaseCount: 1, acceptedCount: 0, bestScore: 30 }),
        ]),
      ),
    );

    renderPage();
    expect(await screen.findByRole('table', { name: 'Episódios' })).toBeTruthy();

    fireEvent.click(await screen.findByRole('switch', { name: 'Só sem lançamento' }));

    expect(await screen.findByText('Nenhum episódio pendente')).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Episódios' })).toBeNull();
  });

  it('tells the user how to start the list for a series with no episodes at all (T9.10)', async () => {
    stubApi(pageHandler({ ...series, episodes: [] }, fullCoverage([])));

    renderPage();

    expect(await screen.findByText('Nenhum episódio cadastrado')).toBeTruthy();
    expect(
      screen.getByText('O AniList não informou a contagem de episódios para esta série.', {
        exact: false,
      }),
    ).toBeTruthy();
    expect(screen.getByText('Lançamentos', { exact: false })).toBeTruthy();
    expect(screen.getByText('0 episódios')).toBeTruthy();
  });

  it("asks for confirmation before grabbing onto the selected episode's file (T9.19)", async () => {
    // The row says the episode has a file while the coverage snapshot says it does not: the table
    // must follow the row, never the lagging coverage map.
    const fetchMock = stubApi(
      pageHandler(
        { ...series, episodes: [realEpisode(1, { hasFile: true }), realEpisode(2)] },
        fullCoverage([
          coverageRow({ episode: 1, releaseCount: 1, acceptedCount: 1, bestScore: 60 }),
          coverageRow({ episode: 2 }),
        ]),
      ),
    );

    renderPage();

    const releases = await screen.findByRole('table', { name: 'Lançamentos' });
    fireEvent.click(within(releases).getByRole('button', { name: 'Baixar' }));

    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Substituir arquivo')).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([, init]) => methodOf(init) === 'POST')).toHaveLength(0);
  });
});
