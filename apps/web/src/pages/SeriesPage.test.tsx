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
  status: index === 0 ? 'imported' : 'ready',
  download: null,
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
    if (/\/episodes\/1\/\d+$/.test(url) && method === 'PATCH') {
      const body = JSON.parse(String(init?.body)) as { monitored: boolean };
      const number = Number(url.split('/').at(-1));
      return jsonResponse({ body: realEpisode(number, { monitored: body.monitored }) });
    }
    if (/\/episodes\/1\/\d+\/file$/.test(url) && method === 'DELETE') {
      return jsonResponse({ status: 204 });
    }
    if (/\/api\/v1\/queue\/[^/]+\/(cancel|retry)$/.test(url) && method === 'POST') {
      return jsonResponse({ body: queueItem });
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
  status: 'ready',
  download: null,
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

/** One queued item as `POST /api/v1/queue` answers it. */
const queueItem = {
  id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  seriesId: 7,
  releaseId: 420,
  season: 1,
  episodes: [2],
  state: 'queued',
  attempts: 0,
  lastError: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:00:00.000Z',
};

/** Every `POST /api/v1/queue` the page made, with its parsed body. */
const grabs = (
  fetchMock: ReturnType<typeof vi.fn>,
): { releaseId: number; season?: number; episodes?: number[] }[] =>
  fetchMock.mock.calls
    .filter(([input, init]) => String(input) === '/api/v1/queue' && methodOf(init) === 'POST')
    .map(
      ([, init]) =>
        JSON.parse(String(init?.body)) as {
          releaseId: number;
          season?: number;
          episodes?: number[];
        },
    );

/** The page handler plus an accepting `POST /api/v1/queue` (T19.2). */
const acceptingQueue =
  (detail: SeriesDetailDTO, releaseForEpisode: (episode: string) => ReleaseDTO[] = () => []) =>
  (url: string, init?: RequestInit): Response => {
    if (url === '/api/v1/queue' && methodOf(init) === 'POST') {
      return jsonResponse({ status: 202, body: queueItem });
    }
    return pageHandler(detail, releaseForEpisode)(url, init);
  };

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
    expect(within(firstRow as HTMLElement).getByText('Baixado')).toBeTruthy();

    const secondRow = within(table).getByRole('button', { name: 'E02' }).closest('tr');
    expect(secondRow).not.toBeNull();
    expect(within(secondRow as HTMLElement).getByText('Pronto para baixar')).toBeTruthy();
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

  it('opens the detail modal for a downloaded row and offers download actions on a ready one', async () => {
    const fetchMock = stubApi(pageHandler(series, () => [release()]));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    const firstAction = await within(table).findByRole('button', {
      name: 'Detalhes do download de E01',
    });
    expect((firstAction as HTMLButtonElement).disabled).toBe(false);

    // T19.2 removed the old disabled row control: the row now offers the grab and the options
    // modal, and no longer claims a download detail it does not have.
    expect(within(table).getByRole('button', { name: 'Baixar E02' })).toBeTruthy();
    expect(
      within(table).getByRole('button', { name: 'Mais opções de download de E02' }),
    ).toBeTruthy();
    expect(within(table).queryByRole('button', { name: 'Detalhes do download de E02' })).toBeNull();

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

  it('offers Baixar and the options menu on a ready row, without a detail button', async () => {
    stubApi(pageHandler(series, () => [release()]));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    expect(within(table).getByRole('button', { name: 'Baixar E02' })).toBeTruthy();
    expect(
      within(table).getByRole('button', { name: 'Mais opções de download de E02' }),
    ).toBeTruthy();
    expect(within(table).queryByRole('button', { name: 'Detalhes do download de E02' })).toBeNull();
  });

  it('grabs the first approved release of the stored read and reloads the series', async () => {
    const first = release({
      id: 420,
      title: 'Yagate Kimi ni Naru - 02 [1080p][PT-BR]',
      parsed: { ...parsed, episodes: [2] },
      score: 88,
    });
    const fetchMock = stubApi(acceptingQueue(series, () => [first]));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    const before = callsTo(fetchMock, '/api/v1/series/7');

    fireEvent.click(within(table).getByRole('button', { name: 'Baixar E02' }));

    await waitFor(() =>
      expect(grabs(fetchMock)).toEqual([{ releaseId: 420, season: 1, episodes: [2] }]),
    );
    await waitFor(() => expect(callsTo(fetchMock, '/api/v1/series/7')).toBe(before + 1));
    // The stored read had an approved row, so the indexers are never searched.
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('refresh=true'))).toBe(
      false,
    );
  });

  it('searches the indexers when the stored read has no approved row, then grabs the first hit', async () => {
    const fresh = release({
      id: 555,
      title: 'Yagate Kimi ni Naru - 02 [1080p][PT-BR]',
      parsed: { ...parsed, episodes: [2] },
    });
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/queue' && methodOf(init) === 'POST') {
        return jsonResponse({ status: 202, body: queueItem });
      }
      if (url.startsWith('/api/v1/series/7/releases')) {
        const params = new URL(url, 'http://localhost').searchParams;
        if (params.get('episode') === '2') {
          return jsonResponse({
            body: params.get('refresh') === 'true' ? [fresh] : [],
          });
        }
        return jsonResponse({ body: [] });
      }
      return pageHandler(series)(url, init);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    fireEvent.click(within(table).getByRole('button', { name: 'Baixar E02' }));

    await waitFor(() =>
      expect(grabs(fetchMock)).toEqual([{ releaseId: 555, season: 1, episodes: [2] }]),
    );
    expect(
      fetchMock.mock.calls.some(
        ([input]) => String(input) === '/api/v1/series/7/releases?season=1&episode=2&refresh=true',
      ),
    ).toBe(true);
  });

  it('warns and posts nothing when neither read has an approved release', async () => {
    const fetchMock = stubApi((url, init) => {
      if (url.startsWith('/api/v1/series/7/releases')) {
        return jsonResponse({
          body: [release({ id: 1, verdict: 'rejected', rejectedReason: 'episode_pack' })],
        });
      }
      return pageHandler(series)(url, init);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    fireEvent.click(within(table).getByRole('button', { name: 'Baixar E02' }));

    expect(await screen.findByText('Nenhum lançamento aprovado')).toBeTruthy();
    expect(grabs(fetchMock)).toHaveLength(0);
  });

  it('asks the options query without season or episode for a film', async () => {
    const movie: SeriesDetailDTO = {
      ...series,
      format: 'MOVIE',
      episodesTotal: 1,
      episodes: [realEpisode(1)],
    };
    const fetchMock = stubApi(acceptingQueue(movie, () => [release({ id: 777 })]));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    fireEvent.click(within(table).getByRole('button', { name: 'Baixar Filme' }));

    // A film has no season/episode context, so its click keeps the plain `{releaseId}` body.
    await waitFor(() => expect(grabs(fetchMock)).toEqual([{ releaseId: 777 }]));

    const releaseCalls = fetchMock.mock.calls
      .map(([input]) => new URL(String(input), 'http://localhost'))
      .filter((url) => url.pathname === '/api/v1/series/7/releases');
    // One from the release section, one from the row's options read.
    expect(releaseCalls.length).toBeGreaterThanOrEqual(2);
    for (const url of releaseCalls) {
      expect(url.searchParams.has('season')).toBe(false);
      expect(url.searchParams.has('episode')).toBe(false);
    }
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

/**
 * T20.1 — the row says what the tracker did and offers the action of that state.
 *
 * The six labels are contract, and so is the primary action: a delete with its confirm, a queue
 * cancel, a retry, a grab, and a monitor write only when there is a persisted row to write.
 */
describe('SeriesPage — episode row states and actions (T20.1)', () => {
  const stateRows: EpisodeDTO[] = [
    realEpisode(1, { status: 'imported', hasFile: true, file: null }),
    realEpisode(2, {
      status: 'downloading',
      download: { queueItemId: 'queue-cancel', state: 'downloading' },
    }),
    realEpisode(3, {
      status: 'failed',
      download: { queueItemId: 'queue-retry', state: 'failed' },
    }),
    realEpisode(4, { status: 'ready' }),
    realEpisode(5, { status: 'upcoming', airDate: '2099-12-05T12:00:00.000Z' }),
    realEpisode(6, { status: 'untracked', monitored: false }),
  ];

  const detail: SeriesDetailDTO = { ...series, episodes: stateRows };

  it('renders the six labels in their rows', async () => {
    stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    for (const [number, label] of [
      [1, 'Baixado'],
      [2, 'Baixando'],
      [3, 'Falhou'],
      [4, 'Pronto para baixar'],
      [5, 'Aguardando lançamento'],
      [6, 'Não monitorado'],
    ] as const) {
      const row = within(table)
        .getByRole('button', { name: `E0${number}` })
        .closest('tr');
      expect(within(row as HTMLElement).getByText(label)).toBeTruthy();
    }
  });

  it('cancels the covering queue row and reloads the series', async () => {
    const fetchMock = stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    fireEvent.click(within(table).getByRole('button', { name: 'Cancelar E02' }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === '/api/v1/queue/queue-cancel/cancel' && methodOf(init) === 'POST',
        ),
      ).toBe(true),
    );
  });

  it('retries the covering queue row', async () => {
    const fetchMock = stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    fireEvent.click(within(table).getByRole('button', { name: 'Tentar novamente E03' }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === '/api/v1/queue/queue-retry/retry' && methodOf(init) === 'POST',
        ),
      ).toBe(true),
    );
  });

  it('PATCHes monitored=false for an upcoming row and true for an untracked one', async () => {
    const fetchMock = stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    fireEvent.click(within(table).getByRole('button', { name: 'Não monitorar E05' }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === '/api/v1/series/7/episodes/1/5' && methodOf(init) === 'PATCH',
        ),
      ).toBe(true),
    );
    const monitorOff = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input) === '/api/v1/series/7/episodes/1/5' && methodOf(init) === 'PATCH',
    );
    expect(monitorOff?.[1]?.body).toBe(JSON.stringify({ monitored: false }));

    fireEvent.click(within(table).getByRole('button', { name: 'Monitorar E06' }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === '/api/v1/series/7/episodes/1/6' && methodOf(init) === 'PATCH',
        ),
      ).toBe(true),
    );
    const monitorOn = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input) === '/api/v1/series/7/episodes/1/6' && methodOf(init) === 'PATCH',
    );
    expect(monitorOn?.[1]?.body).toBe(JSON.stringify({ monitored: true }));
  });

  it('deletes the imported file only after the ConfirmModal round-trip', async () => {
    const fetchMock = stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    fireEvent.click(within(table).getByRole('button', { name: 'Excluir E01' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Excluir arquivo')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === '/api/v1/series/7/episodes/1/1/file' && methodOf(init) === 'DELETE',
        ),
      ).toBe(true),
    );
  });

  it('never offers a monitor write on a synthetic row: the primary action stays the grab', async () => {
    const synthetic: SeriesDetailDTO = {
      ...series,
      episodes: [
        realEpisode(1, {
          id: null,
          status: 'untracked',
          monitored: false,
          synthetic: true,
        }),
      ],
    };
    stubApi(pageHandler(synthetic));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    expect(within(table).getByRole('button', { name: 'Baixar E01' })).toBeTruthy();
    expect(within(table).queryByRole('button', { name: 'Monitorar E01' })).toBeNull();
    expect(within(table).queryByRole('button', { name: 'Não monitorar E01' })).toBeNull();
  });
});
