import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeriesPage } from './SeriesPage';
import type {
  EpisodeDownloadDTO,
  EpisodeDTO,
  ParsedReleaseDTO,
  ReleaseDTO,
  SeriesDetailDTO,
  SeriesRelationDTO,
} from '../api/types';

/**
 * T9.17 acceptance for the series screen: the episode table names the date, what the tracker did
 * with the row and the torrent behind it. The five columns replace the old `Lançamentos` badge, and
 * the action opens the download modal without reloading the page.
 */

const episodes: EpisodeDTO[] = Array.from({ length: 13 }, (_unused, index) => ({
  id: 100 + index,
  seriesId: 7,
  season: 1,
  number: index + 1,
  title: `Episódio ${index + 1}`,
  airDate: index === 0 ? '2018-10-05T15:30:00.000Z' : null,
  monitored: true,
  hasFile: index === 0,
  file: null,
  status: index === 0 ? 'imported' : 'waiting',
  pack: null,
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

const release = (overrides: Partial<ReleaseDTO> = {}): ReleaseDTO => ({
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
  publishedAt: '2025-07-26T20:18:52.000Z',
  fetchedAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

const download = (overrides: Partial<EpisodeDownloadDTO> = {}): EpisodeDownloadDTO => ({
  queueItemId: '11111111-2222-3333-4444-555555555555',
  state: 'imported',
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:10:00.000Z',
  pack: false,
  season: 1,
  episodes: [1],
  torrent: {
    indexer: 'nyaa',
    title: 'Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
    guid: 'https://nyaa.si/view/1998395',
    infoHash: '0123456789abcdef0123456789abcdef01234567',
    size: 1_500_000_000,
    seeders: 18,
    category: '1_2',
    publishedAt: '2025-07-26T20:18:52.000Z',
    score: 87,
    verdict: 'accepted',
  },
  transitions: [{ from: null, to: 'imported', at: '2026-10-30T03:00:00.000Z' }],
  file: {
    id: 9,
    episodeId: 100,
    path: '/library/Yagate/E01.mkv',
    size: 1_400_000_000,
    quality: '1080p',
    releaseGroup: 'SubsPlease',
    importedAt: '2026-10-30T03:10:00.000Z',
  },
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

/** One detail payload plus the release list and the download detail (T9.17). */
const pageHandler =
  (
    detail: SeriesDetailDTO,
    releaseForEpisode: (episode: string) => ReleaseDTO[] = () => [],
    downloadBody: EpisodeDownloadDTO = download(),
  ) =>
  (url: string, init?: RequestInit): Response => {
    const method = methodOf(init);
    if (url === '/api/v1/series/7' && method === 'GET') return jsonResponse({ body: detail });
    if (/\/episodes\/1\/\d+\/download$/.test(url)) {
      return jsonResponse({ body: downloadBody });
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
          ...detail,
          monitored: body.monitored ?? detail.monitored,
          autoDownload: body.autoDownload ?? detail.autoDownload,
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
  status: 'waiting',
  pack: null,
  synthetic: false,
  ...overrides,
});

const relation = (overrides: Partial<SeriesRelationDTO> = {}): SeriesRelationDTO => ({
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

/** Number of calls the page made to one exact URL. */
const callsTo = (fetchMock: ReturnType<typeof vi.fn>, url: string): number =>
  fetchMock.mock.calls.filter(([input]) => String(input) === url).length;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SeriesPage — episodes', () => {
  it('renders the five columns, the date and the derived statuses', async () => {
    const fetchMock = stubApi(pageHandler(series, () => [release()]));

    renderPage();

    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();
    const table = await screen.findByRole('table', { name: 'Episódios' });
    expect(within(table).getAllByRole('row')).toHaveLength(14);
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Episódio', 'Título', 'Lançado em', 'Status', 'Ação']);

    const firstRow = within(table).getByRole('button', { name: 'E01' }).closest('tr');
    expect(firstRow).not.toBeNull();
    expect(within(firstRow as HTMLElement).getByText('05/10/2018')).toBeTruthy();
    expect(within(firstRow as HTMLElement).getByText('Importado')).toBeTruthy();

    const secondRow = within(table).getByRole('button', { name: 'E02' }).closest('tr');
    expect(secondRow).not.toBeNull();
    expect(within(secondRow as HTMLElement).getByText('Aguardando')).toBeTruthy();
    // A row without a known date shows an empty cell, not a dash.
    expect(within(secondRow as HTMLElement).queryByText('—')).toBeNull();

    await waitFor(() => {
      const releaseCall = fetchMock.mock.calls.find(([input]) =>
        String(input).startsWith('/api/v1/series/7/releases?'),
      );
      expect(releaseCall?.[0]).toBe('/api/v1/series/7/releases?season=1&episode=1');
    });
  });

  it('labels a pack download with the position inside it instead of Baixando', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      episodes: [
        realEpisode(1, { status: 'downloading', pack: { position: 1, total: 3 } }),
        realEpisode(2, { status: 'downloading', pack: { position: 2, total: 3 } }),
        realEpisode(3, { status: 'downloading', pack: { position: 3, total: 3 } }),
      ],
    };
    stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    const secondRow = within(table).getByRole('button', { name: 'E02' }).closest('tr');
    expect(secondRow).not.toBeNull();
    expect(within(secondRow as HTMLElement).getByText('2 de 3')).toBeTruthy();
    expect(within(secondRow as HTMLElement).queryByText('Baixando')).toBeNull();
  });

  it('disables the action when there is no download and opens the modal when there is one', async () => {
    const fetchMock = stubApi(pageHandler(series, () => [release()]));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    const firstAction = await within(table).findByRole('button', {
      name: 'Detalhes do download de E01',
    });
    const secondAction = within(table).getByRole('button', {
      name: 'Detalhes do download de E02',
    });
    expect((firstAction as HTMLButtonElement).disabled).toBe(false);
    expect((secondAction as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(firstAction);

    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(await screen.findByText('E01 · Episódio 1')).toBeTruthy();
    expect(await screen.findByText('0123456789abcdef0123456789abcdef01234567')).toBeTruthy();
    expect(screen.getByText('/library/Yagate/E01.mkv')).toBeTruthy();

    const detailCalls = callsTo(fetchMock, '/api/v1/series/7');
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(callsTo(fetchMock, '/api/v1/series/7')).toBe(detailCalls);
  });

  it('selects an episode when its row button is clicked and refetches releases for it', async () => {
    const fetchMock = stubApi(
      pageHandler(series, (episode) => [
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

  it('treats a movie as a film: one Filme row and a release request without context', async () => {
    const movie: SeriesDetailDTO = {
      ...series,
      format: 'MOVIE',
      episodesTotal: 1,
      episodes: [realEpisode(1)],
    };
    const fetchMock = stubApi(pageHandler(movie));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByRole('button', { name: 'Filme' })).toBeTruthy();
    expect(within(table).queryByRole('button', { name: 'E01' })).toBeNull();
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

  it('renders a synthetic row and selects it like a real one', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      episodes: [realEpisode(1, { id: null, synthetic: true }), realEpisode(2)],
    };
    const fetchMock = stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=1')).toBe(1),
    );

    fireEvent.click(within(table).getByRole('button', { name: 'E02' }));
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=2')).toBe(1),
    );

    fireEvent.click(within(table).getByRole('button', { name: 'E01' }));
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=1')).toBe(2),
    );
  });

  it('tells the user how to start the list for a series with no episodes at all', async () => {
    stubApi(pageHandler({ ...series, episodes: [] }));

    renderPage();

    expect(await screen.findByText('Nenhum episódio cadastrado')).toBeTruthy();
    expect(
      screen.getByText('O AniList não informou a contagem de episódios para esta série.', {
        exact: false,
      }),
    ).toBeTruthy();
    expect(screen.getByText('0 episódios')).toBeTruthy();
  });
});

describe('SeriesPage — header and actions', () => {
  it('flips the monitor switch optimistically and PATCHes the series', async () => {
    const fetchMock = stubApi(pageHandler(series));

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

  it('flips the auto-download switch and rolls it back when the PATCH fails', async () => {
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series/7' && method === 'PATCH') {
        return jsonResponse({ status: 500, body: { error: 'internal_error' } });
      }
      return pageHandler(series)(url, init);
    });

    renderPage();

    const toggle = await screen.findByRole('switch', { name: 'Download automático' });
    fireEvent.click(toggle);

    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(await screen.findByText('Não foi possível atualizar')).toBeTruthy();
  });

  it('puts Baixar todos os episódios under Monitorado and above Excluir série', async () => {
    stubApi(pageHandler(series));

    renderPage();

    const monitored = await screen.findByRole('switch', { name: 'Monitorar Yagate Kimi ni Naru' });
    const actions = monitored.closest('.ui-switch-row')?.parentElement as HTMLElement;
    const downloadButton = screen.getByRole('button', { name: 'Baixar todos os episódios' });
    const remove = screen.getByRole('button', { name: 'Excluir série' });
    const children = Array.from(actions.children);

    expect(actions.contains(downloadButton)).toBe(true);
    expect(children.indexOf(downloadButton)).toBeGreaterThan(
      children.indexOf(monitored.closest('.ui-switch-row') as Element),
    );
    expect(children.indexOf(downloadButton)).toBeLessThan(children.indexOf(remove));
  });

  it('posts download-all and reports queued, skipped and missing releases', async () => {
    stubApi((url, init) => {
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
      return pageHandler(series)(url, init);
    });

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Baixar todos os episódios' }));

    expect(await screen.findByText('Download em lote')).toBeTruthy();
    expect(
      await screen.findByText('2 episódios na fila, 1 ignorados, 1 sem lançamento'),
    ).toBeTruthy();
  });

  it('deletes with deleteFiles=false after the ConfirmModal confirmation', async () => {
    const fetchMock = stubApi(pageHandler(series));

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

  it('links a tracked sequel internally and an untracked prequel to the in-app preview', async () => {
    stubApi(
      pageHandler({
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

    expect(screen.getByRole('link', { name: 'Bloom Into You 2' }).getAttribute('href')).toBe(
      '/series/9',
    );
    expect(screen.getByRole('link', { name: 'Bloom Into You 0' }).getAttribute('href')).toBe(
      '/anilist/2002',
    );
    expect(screen.getByText('Sequência:')).toBeTruthy();
    expect(screen.getByText('Predecessora:')).toBeTruthy();
  });
});
