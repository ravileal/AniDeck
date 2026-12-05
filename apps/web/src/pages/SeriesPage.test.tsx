import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE_ARM_MS, REMOVAL_NOTICE_MS } from '../components/undo';
import { SeriesPage } from './SeriesPage';

/** Every text node inside `selector`, concatenated: the legend a control really prints. */
const textOf = (selector: string): string => {
  const root = document.querySelector(selector);
  if (root === null) return '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    text += String(node.nodeValue);
  }
  return text.trim();
};

/** The row a control sits in, as text: what the row says beside that control. */
const rowTextOf = (control: Element): string => control.closest('tr')?.textContent ?? '';

/** The stylesheet the app ships, read from disk: jsdom applies no CSS of its own. */
const styleSheet = (relative: string): string => {
  const candidates = [`src/${relative}`, `apps/web/src/${relative}`].map(
    (candidate) => `${process.cwd()}/${candidate}`,
  );
  const found = candidates.find((candidate) => existsSync(candidate));
  return found === undefined ? '' : readFileSync(found, 'utf8');
};

/** The player library is a recorder here: the assertions are about the mount options (T38). */
vi.mock('../player/playerMount', () => import('../test/fakePlayer'));

import { lastPlayerMount, resetPlayerMounts } from '../test/fakePlayer';
import type {
  EpisodeDownloadDTO,
  EpisodeDTO,
  ParsedReleaseDTO,
  PlaybackDTO,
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
  watched: false,
  progress: null,
  thumbUrl: null,
  aired: true,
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
  phase: 'imported',
  prepareError: null,
  jumpedAt: null,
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

type StreamListener = (event: Event) => void;

/**
 * jsdom has no `EventSource`, and the row's download percentage arrives on the queue stream (T64).
 * The test owns the transport and emits the two frames the api relay really writes.
 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];

  readonly url: string;
  closed = false;
  private readonly listeners = new Map<string, StreamListener[]>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, listener: StreamListener): void {
    const current = this.listeners.get(name) ?? [];
    this.listeners.set(name, [...current, listener]);
  }

  close(): void {
    this.closed = true;
  }

  emit(name: string, data: unknown): void {
    const event = { data: JSON.stringify(data) } as MessageEvent<string>;
    for (const listener of this.listeners.get(name) ?? []) listener(event as unknown as Event);
  }
}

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
    // The player's reachability probe (`usePlayerLoad.ts`): the row points at a live player.
    if (url.endsWith('/api/health')) return jsonResponse({ body: { ok: true } });
    throw new Error(`unexpected request: ${method} ${url}`);
  };

/** Two clicks on the same trash: the arm, then the decision. */
const armAndDelete = (button: HTMLElement | null): void => {
  if (button === null) throw new Error('the row has no trash');
  fireEvent.click(button);
  fireEvent.click(button);
};

/** A page whose `DELETE …/file` really changes the season, the way the api's write does. */
const removalApi = (
  initial: SeriesDetailDTO,
  episodeNumber = 1,
  {
    keepFile = false,
    releaseForEpisode,
  }: { keepFile?: boolean; releaseForEpisode?: (episode: string) => ReleaseDTO[] } = {},
): { handler: ApiHandler; deletes: () => number } => {
  let current = initial;
  let deletes = 0;
  const base = pageHandler(initial, releaseForEpisode);
  const handler: ApiHandler = (url, init) => {
    const method = methodOf(init);
    if (url === '/api/v1/series/7' && method === 'GET') return jsonResponse({ body: current });
    if (url === `/api/v1/series/7/episodes/1/${episodeNumber}/file` && method === 'DELETE') {
      deletes += 1;
      if (!keepFile) {
        current = {
          ...initial,
          episodes: initial.episodes.map((episode) =>
            episode.number === episodeNumber
              ? { ...episode, hasFile: false, file: null, progress: null, status: 'ready' }
              : episode,
          ),
        };
      }
      return jsonResponse({ status: 204 });
    }
    return base(url, init);
  };
  return { handler, deletes: () => deletes };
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
  watched: false,
  progress: null,
  thumbUrl: null,
  aired: true,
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
  queuePriority: 0,
  jumpedAt: null,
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
  vi.useRealTimers();
});

describe('SeriesPage — episodes', () => {
  it('renders the five columns, the date and the derived statuses', async () => {
    stubApi(pageHandler(series, () => [release()]));

    renderPage();

    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();
    const table = await screen.findByRole('table', { name: 'Episódios' });
    expect(within(table).getAllByRole('row')).toHaveLength(14);
    // T26.3: the picker moved to a leading glyph column and `Título` is gone — the api never fills
    // `episode.title`, so it printed `Episódio N` beside `E0N`.
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['', 'Episódio', 'Lançamento', 'Status', 'Ação']);
    expect(within(table).queryByRole('columnheader', { name: 'Título' })).toBeNull();
    expect(within(table).queryByText('Episódio 1')).toBeNull();

    const firstRow = within(table)
      .getByRole('button', { name: 'Opções de download de E01' })
      .closest('tr');
    expect(firstRow).not.toBeNull();
    // 15:30 UTC on the 5th is 00:30 JST on the 6th, and the column reads Japan's calendar.
    expect(within(firstRow as HTMLElement).getByText('06/10')).toBeTruthy();
    expect(within(firstRow as HTMLElement).getByText('Baixado')).toBeTruthy();
    // The number is plain text now: only the leading glyph is a button in that cell.
    expect(
      within(firstRow as HTMLElement)
        .getByText('E01')
        .closest('button'),
    ).toBeNull();

    const secondRow = within(table)
      .getByRole('button', { name: 'Opções de download de E02' })
      .closest('tr');
    expect(secondRow).not.toBeNull();
    expect(within(secondRow as HTMLElement).getByText('Pronto para baixar')).toBeTruthy();
    // A row without a known date shows an empty cell, not a dash.
    expect(within(secondRow as HTMLElement).queryByText('—')).toBeNull();
  });

  it('draws no Lançamento column when no row of the season has a date', async () => {
    // The measured series 20: nine rows imported from disk, no AniList schedule, no releases — no
    // date on any of them. The column used to be drawn anyway, 207 px of empty cells, and the two
    // undated rows ahead of the user read `Lançamento futuro` with no date anywhere.
    const detail: SeriesDetailDTO = {
      ...series,
      airingStatus: null,
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
      episodes: Array.from({ length: 9 }, (_unused, index) =>
        index < 2
          ? realEpisode(index + 1, { status: 'untracked', monitored: false, aired: false })
          : realEpisode(index + 1, { status: 'imported', hasFile: true, aired: false }),
      ),
    };
    stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    expect(headers).toEqual(['', 'Episódio', 'Status', 'Ação']);
    expect(within(table).queryByRole('columnheader', { name: 'Lançamento' })).toBeNull();
    // No promise of a launch without a when: the two future rows say the date is unknown.
    expect(within(table).queryByText('Lançamento futuro')).toBeNull();
    expect(within(table).getAllByText('Lançamento sem data')).toHaveLength(2);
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
    const secondRow = within(table)
      .getByRole('button', { name: 'Opções de download de E02' })
      .closest('tr');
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

    // T19.2 removed the old disabled row control: the row now offers the grab, and the number is
    // the entry to the picker. T22.1 dropped the extra options icon.
    expect(within(table).getByRole('button', { name: 'Baixar E02' })).toBeTruthy();
    expect(within(table).getByRole('button', { name: 'Opções de download de E02' })).toBeTruthy();
    expect(
      within(table).queryByRole('button', { name: 'Mais opções de download de E02' }),
    ).toBeNull();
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
    expect(within(table).getByRole('button', { name: 'Opções de download de E02' })).toBeTruthy();
    expect(
      within(table).queryByRole('button', { name: 'Mais opções de download de E02' }),
    ).toBeNull();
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
    // The row's options read is the only release read the page makes.
    expect(releaseCalls).toHaveLength(1);
    for (const url of releaseCalls) {
      expect(url.searchParams.has('season')).toBe(false);
      expect(url.searchParams.has('episode')).toBe(false);
    }
  });

  it('renders no Lançamentos panel and no release read on mount', async () => {
    const fetchMock = stubApi(pageHandler(series, () => [release()]));

    renderPage();

    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();
    const table = await screen.findByRole('table', { name: 'Episódios' });
    expect(within(table).getAllByRole('row')).toHaveLength(14);
    expect(screen.getByText('13 episódios')).toBeTruthy();
    expect(screen.queryByText('Lançamentos')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Lançamentos' })).toBeNull();

    const releaseReads = fetchMock.mock.calls.filter(
      ([input]) =>
        new URL(String(input), 'http://localhost').pathname === '/api/v1/series/7/releases',
    );
    expect(releaseReads).toHaveLength(0);
  });

  it('opens the approved-release picker from the episode number', async () => {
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

    const table = await screen.findByRole('table', { name: 'Episódios' });
    fireEvent.click(within(table).getByRole('button', { name: 'Opções de download de E02' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('E02 · Opções de download')).toBeTruthy();
    expect(await within(dialog).findByText('Yagate Kimi ni Naru - 02 [1080p][PT-BR]')).toBeTruthy();
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=2')).toBe(1),
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(within(table).getByRole('button', { name: 'Opções de download de E01' }));

    const reopened = await screen.findByRole('dialog');
    expect(within(reopened).getByText('E01 · Opções de download')).toBeTruthy();
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=1')).toBe(1),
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

  it('puts Baixar todos os episódios under Monitorado and above the removal icon', async () => {
    stubApi(pageHandler(series));

    renderPage();

    const monitored = await screen.findByRole('switch', { name: 'Monitorar Yagate Kimi ni Naru' });
    const actions = monitored.closest('.ui-switch-row')?.parentElement as HTMLElement;
    const downloadButton = screen.getByRole('button', { name: 'Baixar todos os episódios' });
    // T54: the removal is an icon now, named for the series it removes.
    const remove = screen.getByRole('button', {
      name: 'Excluir Yagate Kimi ni Naru da biblioteca',
    });
    const removeGroup = remove.parentElement as Element;
    const children = Array.from(actions.children);

    expect(actions.contains(downloadButton)).toBe(true);
    expect(children.indexOf(downloadButton)).toBeGreaterThan(
      children.indexOf(monitored.closest('.ui-switch-row') as Element),
    );
    expect(children.indexOf(downloadButton)).toBeLessThan(children.indexOf(removeGroup));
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

  it('deletes on a single click, with deleteFiles=false and no dialog in the way (T54)', async () => {
    const fetchMock = stubApi(pageHandler(series));

    renderPage();
    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();

    // The data decision is stated next to the control instead of asked in a modal.
    expect(screen.getByText('os arquivos ficam no disco')).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: 'Excluir Yagate Kimi ni Naru da biblioteca' }),
    );

    // No question: the request is already out on the first press.
    expect(screen.queryByRole('dialog')).toBeNull();
    // The card is the surface of the removal: it fades and the route waits for it (T54).
    expect(document.querySelector('.series-card-wrap')?.getAttribute('data-removing')).toBe('true');
    const remove = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input) === '/api/v1/series/7?deleteFiles=false' && methodOf(init) === 'DELETE',
    );
    expect(remove).toBeTruthy();

    expect(await screen.findByText('Biblioteca voltou')).toBeTruthy();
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
      download: {
        queueItemId: 'queue-cancel',
        state: 'downloading',
        infoHash: null,
        phase: 'downloading',
        prepareError: null,
        lastError: null,
        jumpedAt: null,
      },
    }),
    realEpisode(3, {
      status: 'failed',
      download: {
        queueItemId: 'queue-retry',
        state: 'failed',
        infoHash: null,
        phase: 'failed',
        prepareError: null,
        lastError: null,
        jumpedAt: null,
      },
    }),
    realEpisode(4, { status: 'ready' }),
    // The two `waiting` rows are ahead of us: an aired row would offer `Baixar`, not a monitor
    // toggle (T26.3), and these two exist to keep that toggle covered.
    realEpisode(5, { status: 'upcoming', aired: false, airDate: '2099-12-05T12:00:00.000Z' }),
    realEpisode(6, { status: 'untracked', monitored: false, aired: false }),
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
      // T26.3: neither row is released, so neither claims to wait for a release it cannot have.
      // Row 5 carries a date and may promise the launch; row 6 has none, so it says so.
      [5, 'Lançamento futuro'],
      [6, 'Lançamento sem data'],
    ] as const) {
      const row = within(table)
        .getByRole('button', { name: `Opções de download de E0${number}` })
        .closest('tr');
      expect(within(row as HTMLElement).getByText(label)).toBeTruthy();
    }
  });

  it('cancels the covering queue row and reloads the series', async () => {
    const fetchMock = stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    fireEvent.click(within(table).getByRole('button', { name: 'Cancelar o download de E02' }));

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

  /**
   * T64 — the two clicks and the api's proof.
   *
   * The complaint was a removal with no confirmation and a card that left before the write was over.
   * The screen now asks on the control itself (the trash turns into a check with the danger ring for
   * 3 s) and leaves only after the season read confirms the file, the progress and the player are gone.
   */

  it('asks on the trash itself: the first click arms, the second deletes (T64)', async () => {
    const withFile: SeriesDetailDTO = {
      ...series,
      episodes: [realEpisode(1, { hasFile: true, status: 'imported' })],
    };
    const { handler, deletes } = removalApi(withFile);
    stubApi(handler);

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    // The control is a trash glyph named for the episode *and* the series: no visible word on it.
    const button = within(table).getByRole('button', {
      name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
    });
    expect(button.textContent).toBe('');
    expect(button.closest('.episode-verb')?.getAttribute('data-armed')).toBe('false');

    fireEvent.click(button);

    // The first click asked: nothing was sent, and the same control now wants the second one.
    expect(deletes()).toBe(0);
    expect(screen.queryByRole('dialog')).toBeNull();
    const armed = within(table).getByRole('button', {
      name: 'Confirmar a exclusão do arquivo de E01 de Yagate Kimi ni Naru',
    });
    expect(armed.textContent).toBe('');
    expect(armed.closest('.episode-verb')?.getAttribute('data-armed')).toBe('true');

    fireEvent.click(armed);
    await waitFor(() => expect(deletes()).toBe(1));

    /*
     * T85: the toast only **tells**, and it opens on the api's confirmation — never before it. No
     * `Desfazer`, no countdown, no second chance: the file left the disk and that is the whole fact.
     */
    const toast = await waitFor(() => {
      const node = document.querySelector('[data-removal-toast]');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(toast.textContent).toContain('E01');
    expect(toast.textContent).toContain('Arquivo excluído do disco');
    expect(toast.textContent).not.toContain('desfazer');
    expect(toast.querySelectorAll('button').length).toBe(0);
    expect(within(toast).queryByRole('button')).toBeNull();
    expect(document.querySelector('.undo-toast-timer')).toBeNull();
  });

  it('disarms after 3 s, and arming another row disarms the first (T64)', async () => {
    const withFiles: SeriesDetailDTO = {
      ...series,
      episodes: [
        realEpisode(1, { hasFile: true, status: 'imported' }),
        realEpisode(2, { hasFile: true, status: 'imported' }),
      ],
    };
    const { handler, deletes } = removalApi(withFiles);
    stubApi(handler);

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    vi.useFakeTimers();
    fireEvent.click(
      within(table).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      within(table).queryByRole('button', {
        name: 'Confirmar a exclusão do arquivo de E01 de Yagate Kimi ni Naru',
      }),
    ).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DELETE_ARM_MS + 1);
    });
    // Back to the plain trash, and nothing was written.
    expect(
      within(table).queryByRole('button', {
        name: 'Confirmar a exclusão do arquivo de E01 de Yagate Kimi ni Naru',
      }),
    ).toBeNull();
    expect(deletes()).toBe(0);

    // One armed control at a time: arming row 2 puts row 1's trash back.
    fireEvent.click(
      within(table).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    );
    fireEvent.click(
      within(table).getByRole('button', {
        name: 'Excluir o arquivo de E02 de Yagate Kimi ni Naru',
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      within(table).queryByRole('button', {
        name: 'Confirmar a exclusão do arquivo de E01 de Yagate Kimi ni Naru',
      }),
    ).toBeNull();
    expect(
      within(table).queryByRole('button', {
        name: 'Confirmar a exclusão do arquivo de E02 de Yagate Kimi ni Naru',
      }),
    ).toBeTruthy();

    // A press anywhere else puts it back too: the question never outlives the click that made it.
    fireEvent.pointerDown(document.body);
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      within(table).queryByRole('button', {
        name: 'Confirmar a exclusão do arquivo de E02 de Yagate Kimi ni Naru',
      }),
    ).toBeNull();
    expect(deletes()).toBe(0);
  });

  it('keeps the row in place and locks it while the DELETE runs (T64)', async () => {
    const withFile: SeriesDetailDTO = {
      ...series,
      episodes: [realEpisode(1, { hasFile: true, status: 'imported' })],
    };
    const { handler } = removalApi(withFile);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sent = false;
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series/7/episodes/1/1/file' && method === 'DELETE') {
        sent = true;
        // Released, the write lands and the season read that follows reports the file gone.
        return gate.then(() => handler(url, init) as Response) as unknown as Response;
      }
      // The player answers before the removal and refuses after it, like the api really does.
      if (url === '/api/v1/episodes/201/playback') {
        return jsonResponse({
          body: sent
            ? {
                enabled: true,
                mode: 'none',
                hash: null,
                file_index: null,
                title: 'E01',
                hls_url: null,
                playerUrl: null,
                playerBaseUrl: '',
                playerToken: '',
                subtitle: { state: 'none', source: 'none', translated: false, track: null },
              }
            : {
                enabled: true,
                mode: 'file',
                hash: 'abc',
                file_index: 0,
                title: 'E01',
                hls_url: null,
                playerUrl: null,
                playerBaseUrl: '',
                playerToken: '',
                subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
              },
        });
      }
      return handler(url, init);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    await waitFor(() =>
      expect(within(table).getByRole('button', { name: 'Assistir E01' })).toBeTruthy(),
    );
    armAndDelete(
      within(table).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    );

    await waitFor(() => expect(sent).toBe(true));
    // The row did not leave and no undo window opened: the api has not answered yet.
    expect(document.querySelector('tbody [data-removing="true"]')).toBeTruthy();
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
    expect(within(table).getByRole('button', { name: 'Opções de download de E01' })).toBeTruthy();
    // The control wears the removal's ring, and the row answers nothing — play included.
    expect(document.querySelector('.episode-verb[data-busy="true"]')).toBeTruthy();
    expect(
      (within(table).getByRole('button', { name: 'Assistir E01' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    await act(async () => {
      release();
      await Promise.resolve();
    });
    await waitFor(() => expect(document.querySelector('[data-removal-toast]')).toBeTruthy());
  });

  it('keeps the row in removal state until the read that paints the answer lands (T67)', async () => {
    const withFile: SeriesDetailDTO = {
      ...series,
      episodes: [realEpisode(1, { hasFile: true, status: 'imported' })],
    };
    const api = removalApi(withFile, 1);
    let postDeleteReads = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stubApi(async (url, init) => {
      // The proof is read #1; read #2 is the one the row is drawn from, and the test holds it.
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET' && api.deletes() > 0) {
        postDeleteReads += 1;
        if (postDeleteReads > 1) await gate;
      }
      return api.handler(url, init);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    armAndDelete(
      within(table).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    );

    await waitFor(() => expect(api.deletes()).toBe(1));
    await waitFor(() => expect(postDeleteReads).toBe(2));

    // The api confirmed the removal, but the row is drawn from a read that has not landed: no undo
    // window, the ring still up, and every verb of the row shut.
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
    const busy = document.querySelector<HTMLElement>('tbody [data-removing="true"]');
    expect(busy).not.toBeNull();
    expect(busy?.getAttribute('aria-busy')).toBe('true');
    expect(document.querySelector('.episode-verb[data-busy="true"]')).toBeTruthy();
    expect(
      within(table)
        .getAllByRole('button')
        .filter((button) => (button as HTMLButtonElement).disabled === false)
        .map((button) => button.getAttribute('aria-label') ?? button.textContent),
    ).not.toContain('Assistir E01');

    await act(async () => {
      release();
      await Promise.resolve();
    });

    // It ends on the answer itself, and the row it paints is the deleted one: re-grabbable, no play.
    await waitFor(() => expect(document.querySelector('[data-removal-toast]')).toBeTruthy());
    expect(within(table).queryByRole('button', { name: 'Assistir E01' })).toBeNull();
  });

  /*
   * T68: the same split as the television — `data-removing` only while the write is in flight, and
   * `data-removal` for the notice that follows it, which is the state the stylesheet animates. The row
   * used to be marked `data-removing` for both, so the in-flight row faded away (the very blink T64
   * removed) and the undo window was never named in the DOM.
   */
  it('opens the removal notice as data-removal, not as data-removing (T68)', async () => {
    const withFile: SeriesDetailDTO = {
      ...series,
      episodes: [realEpisode(1, { hasFile: true, status: 'imported' })],
    };
    const api = removalApi(withFile, 1);
    stubApi(api.handler);

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    armAndDelete(
      within(table).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    );

    await waitFor(() => expect(api.deletes()).toBe(1));
    await waitFor(() => expect(document.querySelector('[data-removal-toast]')).toBeTruthy());

    // The window is the attribute of its own, on the cell the row's stylesheet looks at.
    const leaving = document.querySelector<HTMLElement>('tbody [data-removal="true"]');
    expect(leaving).not.toBeNull();
    expect(leaving?.getAttribute('data-removing')).toBe('false');
    expect(leaving?.getAttribute('aria-busy')).not.toBe('true');
    // Nothing on the row still claims a removal is running.
    expect(document.querySelector('tbody [data-removing="true"]')).toBeNull();

    // And the CSS joins the two: the leave animation keys on data-removal, the lock on both.
    const css = ['src/components/undo.css', 'apps/web/src/components/undo.css']
      .map((relative) => `${process.cwd()}/${relative}`)
      .find((candidate) => existsSync(candidate));
    const sheet = css === undefined ? '' : readFileSync(css, 'utf8');
    expect(sheet).toMatch(/tr:has\(\[data-removal='true'\]\)\s*\{[^}]*removal-row-leave/s);
    expect(sheet).not.toMatch(/tr:has\(\[data-removing='true'\]\)\s*\{[^}]*removal-row-leave/s);
  });

  it('keeps the row and says why when the api still reports the file (T64)', async () => {
    const withFile: SeriesDetailDTO = {
      ...series,
      episodes: [realEpisode(1, { hasFile: true, status: 'imported' })],
    };
    const { handler, deletes } = removalApi(withFile, 1, { keepFile: true });
    stubApi(handler);

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    armAndDelete(
      within(table).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    );
    await waitFor(() => expect(deletes()).toBe(1));

    expect(await screen.findByText(/ainda reporta o arquivo deste episódio/)).toBeTruthy();
    // The row never left, nothing was offered for undo, and the trash is usable again.
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
    expect(document.querySelector('tbody [data-removing="true"]')).toBeNull();
    expect(
      within(table).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    ).toBeTruthy();
  });

  it('draws the download share on the download button border, with the % as its only text (T85)', async () => {
    const downloading: SeriesDetailDTO = {
      ...series,
      episodes: [
        realEpisode(2, {
          status: 'downloading',
          download: {
            ...download({ state: 'downloading' }),
            infoHash: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    };
    const base = pageHandler(downloading);
    stubApi((url, init) => {
      if (url === '/api/v1/episodes/202/playback') {
        return jsonResponse({
          body: {
            enabled: true,
            mode: 'live',
            hash: 'abc',
            file_index: 0,
            title: 'E02',
            hls_url: null,
            playerUrl: null,
            playerBaseUrl: '',
            playerToken: '',
            subtitle: { state: 'none', source: 'none', translated: false, track: null },
          },
        });
      }
      return base(url, init);
    });
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
    const stream = FakeEventSource.instances[0];
    if (stream === undefined) throw new Error('the page did not listen to the queue stream');

    await act(async () => {
      stream.emit('queue', {
        revision: 1,
        generatedAt: '2026-11-14T12:00:00.000Z',
        count: 1,
        items: [
          {
            id: 'q-2',
            seriesId: 7,
            releaseId: 41,
            season: 1,
            episodes: [2],
            state: 'downloading',
            attempts: 0,
            lastError: null,
            createdAt: '2026-11-14T12:00:00.000Z',
            updatedAt: '2026-11-14T12:00:00.000Z',
            series: { id: 7, title: 'Yagate Kimi ni Naru' },
            source: {
              indexer: 'nyaa',
              title: 'Yagate Kimi ni Naru S01E02',
              pageUrl: null,
              infoHash: 'abc',
              size: 1_400_000_000,
              category: null,
            },
            timeline: [],
            files: [],
            translation: null,
          },
        ],
      });
      stream.emit('progress', {
        topic: 'download.progress',
        seq: 1,
        receivedAt: '2026-11-14T12:00:00.000Z',
        payload: {
          source: 'hub',
          sampledAt: '2026-11-14T12:00:00.000Z',
          count: 1,
          torrents: [
            {
              infoHash: 'abc',
              name: 'Yagate Kimi ni Naru S01E02',
              percent: 42.6,
              rateDownload: 2_000_000,
              rateUpload: 0,
              etaSeconds: 30,
              status: 4,
              leftBytes: 800,
              totalBytes: 1_400,
              downloadedBytes: 600,
              downloadDir: '/downloads/anime',
              error: 0,
              errorString: '',
            },
          ],
        },
      });
    });

    const ring = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('.episode-download[data-download-progress]');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });

    // 1. The share is the **download button's** border: whole, in the CSS property, in the paint.
    expect(ring.getAttribute('data-download-progress')).toBe('43');
    expect(ring.style.getPropertyValue('--episode-progress')).toBe('43');
    /*
     * jsdom has no stylesheet, so the paint is proved where it lives: the rule keys on the same
     * attribute the button carries, and it fills the border with a `conic-gradient` whose track is a
     * neutral grey (which is what keeps it readable on the light theme too).
     */
    expect(styleSheet('pages/components/episodeActions.css')).toMatch(
      /\.episode-download\[data-download-progress\]\s*\{[^}]*conic-gradient\(/s,
    );
    expect(styleSheet('pages/components/episodeActions.css')).toMatch(/rgb\(127 127 127/);
    expect(styleSheet('pages/components/episodeActions.css')).toMatch(
      /prefers-reduced-motion[\s\S]*episode-preparing::before/,
    );

    /*
     * 2. The legend is only the percent. `getByText` would also find a hidden node, so the proof
     *    walks the button's own text nodes and requires exactly `43%` — no `Baixando`, no `faltam`.
     *    jsdom has no layout (`getClientRects()` answers nothing for any node), so the *visible*
     *    half of this proof — every node with a box — is measured in Chromium by
     *    `tests/visual/episode-states.spec.ts`.
     */
    expect(textOf('.episode-download[data-download-progress]')).toBe('43%');
    expect(ring.textContent).toBe('43%');
    expect(ring.getAttribute('aria-label')).toBe('Opções de download de E02, 43% baixado');

    // 3. Nothing else on the row claims the download: the play button lost its ring, and the status
    //    cell prints no badge (the row's number lives on the button).
    expect(document.querySelector('.playback-progress')).toBeNull();
    expect(within(table).getByRole('button', { name: 'Assistir E02' })).toBeTruthy();
    expect(rowTextOf(ring)).not.toMatch(/Baixando|faltam/);
  });

  it('labels a client-queued episode and swaps play/download for jump/remove (T-jumpq)', async () => {
    const queued: SeriesDetailDTO = {
      ...series,
      episodes: [
        realEpisode(2, {
          status: 'downloading',
          download: {
            queueItemId: 'q-2',
            state: 'downloading',
            infoHash: null,
            phase: 'downloading',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    };
    const base = pageHandler(queued);
    stubApi((url, init) => {
      if (url === '/api/v1/episodes/202/playback') {
        return jsonResponse({
          body: {
            enabled: true,
            mode: 'live',
            hash: 'abc',
            file_index: 0,
            title: 'E02',
            hls_url: null,
            playerUrl: null,
            playerBaseUrl: '',
            playerToken: '',
            subtitle: { state: 'none', source: 'none', translated: false, track: null },
          },
        });
      }
      return base(url, init);
    });
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
    const stream = FakeEventSource.instances[0];
    if (stream === undefined) throw new Error('the page did not listen to the queue stream');

    await act(async () => {
      stream.emit('queue', {
        revision: 1,
        generatedAt: '2026-12-04T20:00:00.000Z',
        count: 1,
        items: [
          {
            id: 'q-2',
            seriesId: 7,
            releaseId: 41,
            season: 1,
            episodes: [2],
            state: 'downloading',
            queuePriority: 0,
            jumpedAt: null,
            attempts: 0,
            lastError: null,
            createdAt: '2026-12-04T20:00:00.000Z',
            updatedAt: '2026-12-04T20:00:00.000Z',
            series: { id: 7, title: 'Yagate Kimi ni Naru' },
            source: {
              indexer: 'nyaa',
              title: 'Yagate Kimi ni Naru S01E02',
              pageUrl: null,
              infoHash: 'abc',
              size: 1_400_000_000,
              category: null,
            },
            timeline: [],
            files: [],
            translation: null,
          },
        ],
      });
      stream.emit('progress', {
        topic: 'download.progress',
        seq: 1,
        receivedAt: '2026-12-04T20:00:00.000Z',
        payload: {
          source: 'hub',
          sampledAt: '2026-12-04T20:00:00.000Z',
          count: 1,
          torrents: [
            {
              infoHash: 'abc',
              name: 'Yagate Kimi ni Naru S01E02',
              percent: 0,
              rateDownload: 0,
              rateUpload: 0,
              etaSeconds: null,
              status: 3,
              leftBytes: 800,
              totalBytes: 1_400,
              downloadedBytes: 600,
              downloadDir: '/downloads/anime',
              error: 0,
              errorString: '',
            },
          ],
        },
      });
    });

    // The queue is the client's own status 3: the leading glyph removes and the play slot jumps.
    expect(
      await within(table).findByRole('button', { name: 'Remover da fila de E02' }),
    ).toBeTruthy();
    expect(within(table).getByRole('button', { name: 'Furar fila de E02' })).toBeTruthy();
    expect(within(table).queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expect(within(table).getByText('Fila de download')).toBeTruthy();

    // Status 4 means the client started it: the normal play and download picker are back.
    await act(async () => {
      stream.emit('progress', {
        topic: 'download.progress',
        seq: 2,
        receivedAt: '2026-12-04T20:00:02.000Z',
        payload: {
          source: 'hub',
          sampledAt: '2026-12-04T20:00:02.000Z',
          count: 1,
          torrents: [
            {
              infoHash: 'abc',
              name: 'Yagate Kimi ni Naru S01E02',
              percent: 43,
              rateDownload: 2_000_000,
              rateUpload: 0,
              etaSeconds: 30,
              status: 4,
              leftBytes: 800,
              totalBytes: 1_400,
              downloadedBytes: 600,
              downloadDir: '/downloads/anime',
              error: 0,
              errorString: '',
            },
          ],
        },
      });
    });

    expect(await within(table).findByRole('button', { name: 'Assistir E02' })).toBeTruthy();
    // T85: once a transfer is proven the download control carries the share in its own name (the
    // ring is the arc and the number inside it), so the picker is the `43%` variant, not the plain one.
    expect(
      within(table).getByRole('button', { name: 'Opções de download de E02, 43% baixado' }),
    ).toBeTruthy();
    expect(within(table).queryByRole('button', { name: 'Remover da fila de E02' })).toBeNull();
    expect(within(table).queryByRole('button', { name: 'Furar fila de E02' })).toBeNull();
  });

  it('draws the cancel of a downloading row as an icon with the whole sentence (T64)', async () => {
    const downloading: SeriesDetailDTO = {
      ...series,
      episodes: [
        realEpisode(2, {
          status: 'downloading',
          download: {
            ...download({ state: 'downloading' }),
            infoHash: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    };
    stubApi(pageHandler(downloading));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    const cancel = within(table).getByRole('button', { name: 'Cancelar o download de E02' });
    // An icon in the row's own control box, like the trash: no word on the row.
    expect(cancel.textContent).toBe('');
    expect(cancel.closest('.episode-verb')).toBeTruthy();
    expect(within(table).queryByText('Cancelar')).toBeNull();
  });

  it('shows a notice with no undo, and never requeues the episode by itself (T85)', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      episodes: [realEpisode(1, { hasFile: true, status: 'imported' })],
    };
    const { handler, deletes } = removalApi(detail, 1, { releaseForEpisode: () => [release()] });
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/queue' && methodOf(init) === 'POST') {
        return jsonResponse({ status: 202, body: queueItem });
      }
      return handler(url, init);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    armAndDelete(
      within(table).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    );
    await waitFor(() => expect(deletes()).toBe(1));
    const toast = await waitFor(() => {
      const node = document.querySelector('[data-removal-toast]');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });

    // The toast says what left, and the row is the only place a new download can be asked for.
    expect(toast.textContent).toContain('Arquivo excluído do disco');
    expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull();
    expect(toast.querySelectorAll('button').length).toBe(0);
    expect(grabs(fetchMock)).toHaveLength(0);
  });

  it('offers Excluir for any row with a file, not only for status=imported (T44)', async () => {
    // The derived `status` and the file are two fields of the same answer. When they disagree (an
    // api read a moment apart, a row whose download row moved on), the file is the fact that decides
    // whether there is something to delete — and the route is idempotent for a file already gone.
    const withFile = {
      ...series,
      episodes: [
        realEpisode(1, { hasFile: true, status: 'ready' }),
        realEpisode(2, { hasFile: true, status: 'downloading' }),
      ],
    };
    const { handler, deletes } = removalApi(withFile);
    stubApi(handler);

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    expect(within(table).getAllByRole('button', { name: /^Excluir o arquivo de E0/ })).toHaveLength(
      2,
    );
    // A file and an in-flight row: the file's verb wins, because it is the one that survives the
    // download and the cancel is for a torrent that is not the episode's content.
    expect(within(table).queryByRole('button', { name: 'Cancelar o download de E02' })).toBeNull();

    const firstRow = within(table)
      .getByRole('button', { name: 'Opções de download de E01' })
      .closest('tr') as HTMLElement;
    armAndDelete(
      within(firstRow).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    );

    await waitFor(() => expect(deletes()).toBe(1));
  });

  it('switches the row to "Pronto para baixar" once the file is gone (T44)', async () => {
    // The measured acceptance, in the screen's own words: the row offers Excluir, the call answers
    // 204, and the next read of the season says ready — no file, nothing to delete, a download
    // offered instead. T54 moved that read to the end of the undo window: until then the row is out.
    let current: SeriesDetailDTO = {
      ...series,
      episodes: [realEpisode(1, { hasFile: true, status: 'imported' })],
    };
    const base = pageHandler(current);
    let deletes = 0;

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({ body: current });
      }
      if (url === '/api/v1/series/7/episodes/1/1/file' && method === 'DELETE') {
        deletes += 1;
        current = {
          ...series,
          episodes: [realEpisode(1, { hasFile: false, status: 'ready' })],
        };
        return jsonResponse({ status: 204 });
      }
      return base(url, init);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    vi.useFakeTimers();
    armAndDelete(
      within(table).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    );
    // The arm is instant; the DELETE and the proof are promises the fake clock has to flush.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(deletes).toBe(1);

    // The window runs out with no undo: the season is read again, and the row returns as a download.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMOVAL_NOTICE_MS + 50);
    });

    expect(screen.queryByText('Pronto para baixar')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Baixar E01' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru' }),
    ).toBeNull();
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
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

/**
 * T26.3 — the series screen tells airing from finished, and stops offering to monitor what has
 * already aired.
 *
 * `airingStatus` is the header's fact; `episode.aired` is the row's. A finished show has nothing
 * left to follow, and an aired episode of an unmonitored series is something to download, not
 * something to watch for.
 */
/**
 * T45 — the row tells the truth and its own icons control it.
 *
 * The delete is a trash glyph; after the file is gone the row carries no timing and offers the
 * download again; watched is a server marker available without a file; the stopwatch toggles the
 * per-episode monitor flag. Each test reads the same PATCH/DELETE the screen sends.
 */
describe('SeriesPage — episode row controls (T45)', () => {
  const rowOfEpisode = (table: HTMLElement, code: string): HTMLElement =>
    within(table)
      .getByRole('button', { name: `Opções de download de ${code}` })
      .closest('tr') as HTMLElement;

  it('draws the file delete as a trash icon labelled with its whole sentence (T54)', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      episodes: [realEpisode(1, { hasFile: true, status: 'imported' })],
    };
    stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    const row = rowOfEpisode(table, 'E01');
    const trash = within(row).getByRole('button', {
      name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
    });

    // The name says the episode and the series; the paint says nothing at all.
    expect(trash.getAttribute('title')).toBe('Excluir o arquivo de E01 de Yagate Kimi ni Naru');
    expect(trash.textContent).toBe('');
    expect(within(row).queryByText('Excluir')).toBeNull();
  });

  it('drops the resume timing and offers the download again after the file is deleted', async () => {
    let current: SeriesDetailDTO = {
      ...series,
      episodes: [
        realEpisode(1, {
          hasFile: true,
          status: 'imported',
          progress: { positionSeconds: 60, durationSeconds: 600, watched: false },
        }),
      ],
    };
    const base = pageHandler(current);
    let deletes = 0;

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({ body: current });
      }
      if (url === '/api/v1/series/7/episodes/1/1/file' && method === 'DELETE') {
        deletes += 1;
        current = {
          ...series,
          episodes: [
            realEpisode(1, {
              hasFile: false,
              status: 'ready',
              file: null,
              progress: null,
              watched: false,
            }),
          ],
        };
        return jsonResponse({ status: 204 });
      }
      return base(url, init);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    // Time left is shown while the file exists...
    expect(within(table).getByText('Faltam 9 min')).toBeTruthy();

    vi.useFakeTimers();
    armAndDelete(
      within(rowOfEpisode(table, 'E01')).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(deletes).toBe(1);
    // The window closes with no undo, and the season is read again (T54).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMOVAL_NOTICE_MS + 50);
    });

    const refreshed = screen.getByRole('table', { name: 'Episódios' });
    expect(within(refreshed).getByRole('button', { name: 'Baixar E01' })).toBeTruthy();
    // ...and gone with it: no resume timing, no player.
    expect(within(refreshed).queryByText(/Faltam \d+ min/)).toBeNull();
    expect(within(refreshed).queryByRole('button', { name: 'Assistir E01' })).toBeNull();
  });

  it('never shows a resume timing for a row the server says has no file', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      episodes: [
        realEpisode(1, {
          hasFile: false,
          status: 'ready',
          // A stale progress row, exactly what a file deleted outside the api leaves behind.
          progress: { positionSeconds: 60, durationSeconds: 600, watched: false },
        }),
      ],
    };
    stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    expect(within(table).queryByText(/Faltam \d+ min/)).toBeNull();
    expect(within(table).getByRole('button', { name: 'Baixar E01' })).toBeTruthy();
  });

  it('marks and unmarks an episode with no file through the server PATCH', async () => {
    let current = realEpisode(1, { hasFile: false, status: 'ready', watched: false });
    const writes: { monitored?: boolean; watched?: boolean }[] = [];
    const base = pageHandler({ ...series, episodes: [current] });

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({ body: { ...series, episodes: [current] } });
      }
      if (/\/episodes\/1\/1$/.test(url) && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as {
          monitored?: boolean;
          watched?: boolean;
        };
        writes.push(body);
        current = { ...current, watched: body.watched ?? current.watched };
        return jsonResponse({ body: current });
      }
      return base(url, init);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    fireEvent.click(
      within(rowOfEpisode(table, 'E01')).getByRole('button', {
        name: 'Marcar E01 como assistido',
      }),
    );

    await waitFor(() => expect(writes).toEqual([{ watched: true }]));
    const marked = await screen.findByRole('button', { name: 'Desmarcar E01 como assistido' });
    expect(marked.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(marked);

    await waitFor(() => expect(writes).toEqual([{ watched: true }, { watched: false }]));
    const unmarked = await screen.findByRole('button', { name: 'Marcar E01 como assistido' });
    expect(unmarked.getAttribute('aria-pressed')).toBe('false');
  });

  it('toggles the per-episode stopwatch and shows its state', async () => {
    let current = realEpisode(1, { hasFile: false, status: 'ready', monitored: true });
    const writes: { monitored?: boolean; watched?: boolean }[] = [];
    const base = pageHandler({ ...series, episodes: [current] });

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({ body: { ...series, episodes: [current] } });
      }
      if (/\/episodes\/1\/1$/.test(url) && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as {
          monitored?: boolean;
          watched?: boolean;
        };
        writes.push(body);
        const monitored = body.monitored ?? current.monitored;
        current = {
          ...current,
          monitored,
          status: monitored ? 'ready' : 'untracked',
        };
        return jsonResponse({ body: current });
      }
      return base(url, init);
    });

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    const on = within(table).getByRole('button', { name: 'Não monitorar E01' });
    expect(on.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(on);

    await waitFor(() => expect(writes).toEqual([{ monitored: false }]));
    const off = await screen.findByRole('button', { name: 'Monitorar E01' });
    expect(off.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(off);
    await waitFor(() => expect(writes).toEqual([{ monitored: false }, { monitored: true }]));
  });

  it('shows the watched count only when the season has a watched episode', async () => {
    const none: SeriesDetailDTO = {
      ...series,
      episodes: [realEpisode(1, { hasFile: true }), realEpisode(2)],
    };
    stubApi(pageHandler(none));
    renderPage();
    expect(await screen.findByText('2 episódios')).toBeTruthy();
    expect(screen.queryByText(/assistidos?/)).toBeNull();
    cleanup();

    stubApi(
      pageHandler({
        ...series,
        episodes: [
          realEpisode(1, { hasFile: true, watched: true }),
          realEpisode(2, { hasFile: true }),
        ],
      }),
    );
    renderPage();
    expect(await screen.findByText('2 episódios · 1 de 2 assistidos')).toBeTruthy();
  });
});

describe('SeriesPage — airing status and released episodes (T26.3)', () => {
  it('shows Finalizado and drops the monitor switch on a finished series', async () => {
    stubApi(pageHandler({ ...series, airingStatus: 'FINISHED' }));

    renderPage();

    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();
    expect(screen.getByText('Finalizado')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Monitorar Yagate Kimi ni Naru' })).toBeNull();
    // Airing is not releases: the auto-download switch and the backlog download stay.
    expect(screen.getByRole('switch', { name: 'Download automático' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Baixar todos os episódios' })).toBeTruthy();
  });

  it('shows Em exibição with the next episode line for a releasing series', async () => {
    stubApi(
      pageHandler({
        ...series,
        airingStatus: 'RELEASING',
        nextEpisodeNumber: 3,
        nextEpisodeAt: '2026-11-12T21:00:00.000Z',
      }),
    );

    renderPage();

    expect(await screen.findByText('Em exibição')).toBeTruthy();
    expect(screen.getByText('Temporada 1 · Próximo: E03 em 12/11 21:00')).toBeTruthy();
  });

  it('draws no badge and keeps the monitor switch when the airing status is unknown', async () => {
    stubApi(pageHandler(series));

    renderPage();

    expect(await screen.findByRole('heading', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();
    expect(screen.queryByText('Finalizado')).toBeNull();
    expect(screen.queryByText('Em exibição')).toBeNull();
    expect(screen.getByRole('switch', { name: 'Monitorar Yagate Kimi ni Naru' })).toBeTruthy();
  });

  it('offers Baixar instead of Monitorar on an aired row of an unmonitored series', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      monitored: false,
      episodes: [
        realEpisode(1, {
          status: 'untracked',
          monitored: false,
          aired: true,
          airDate: '2018-10-05T15:30:00.000Z',
        }),
      ],
    };
    stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    // `untracked` used to mean "offer a Monitorar *button*" even for an episode that aired in 2018.
    // The stopwatch icon remains, because it is a row control, not the primary action.
    expect(within(table).getByRole('button', { name: 'Baixar E01' })).toBeTruthy();
    const stopwatch = within(table).getByRole('button', { name: 'Monitorar E01' });
    expect(stopwatch.getAttribute('aria-pressed')).toBe('false');
    expect(stopwatch.textContent).toBe('');
    expect(within(table).queryByText('Monitorar')).toBeNull();
    // The airing axis only decides the *future* label: an aired row promises the download (T27),
    // exactly like a `ready` row, instead of printing the bare fact that it was released.
    expect(within(table).getByText('Pronto para baixar')).toBeTruthy();
    expect(within(table).queryByText('Lançado')).toBeNull();
  });

  it('reads Pronto para baixar on every row of a finished series that has no download', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      airingStatus: 'FINISHED',
      episodes: [
        // AniList dates the premiere of a finished season and leaves the rest empty: this row has
        // no `airDate` and arrives `aired: false`, exactly like the 24 undated rows of a 2012 show.
        realEpisode(1, { status: 'untracked', monitored: false, aired: false }),
        realEpisode(2, { status: 'imported', hasFile: true, aired: true }),
      ],
    };
    stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    // Nothing of a closed series is still to come, so the undated row is a released episode to grab
    // (T27): it promises the download, never `Lançamento futuro` with a clock and a monitor toggle.
    expect(within(table).getAllByText('Pronto para baixar').length).toBeGreaterThan(0);
    expect(within(table).queryByText('Lançamento futuro')).toBeNull();
    expect(within(table).getByRole('button', { name: 'Baixar E01' })).toBeTruthy();
    // The per-episode stopwatch is an icon, not a text action: it says "Monitorar" to a screen
    // reader while the row's visible verb stays Baixar.
    const stopwatch = within(table).getByRole('button', { name: 'Monitorar E01' });
    expect(stopwatch.textContent).toBe('');
    expect(stopwatch.getAttribute('aria-pressed')).toBe('false');
    // The download states keep their own names beside it.
    expect(within(table).getByText('Baixado')).toBeTruthy();
  });

  it('keeps the monitor toggle and the clock tag on an episode that has not aired yet', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      episodes: [
        realEpisode(1, {
          status: 'untracked',
          monitored: false,
          aired: false,
          airDate: '2099-12-05T12:00:00.000Z',
        }),
      ],
    };
    stubApi(pageHandler(detail));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    expect(within(table).getByRole('button', { name: 'Monitorar E01' })).toBeTruthy();
    expect(within(table).queryByRole('button', { name: 'Baixar E01' })).toBeNull();
    expect(within(table).getByText('Lançamento futuro')).toBeTruthy();
    expect(within(table).queryByText('Aguardando lançamento')).toBeNull();
  });

  it('opens the picker from the leading glyph in every row state', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      episodes: [
        realEpisode(1, { status: 'imported', hasFile: true }),
        realEpisode(2, {
          status: 'failed',
          download: {
            queueItemId: 'queue-retry',
            state: 'failed',
            infoHash: null,
            phase: 'failed',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    };
    const fetchMock = stubApi(
      pageHandler(detail, (episode) => [release({ id: 90 + Number(episode) })]),
    );

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    // First column, not a button on the number: the picker is one glyph for every state.
    const firstCell = within(table)
      .getByRole('button', { name: 'Opções de download de E01' })
      .closest('td');
    expect(firstCell?.getAttribute('data-label')).toBe('Opções');
    expect(within(table).getByRole('button', { name: 'Opções de download de E02' })).toBeTruthy();

    fireEvent.click(within(table).getByRole('button', { name: 'Opções de download de E02' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('E02 · Opções de download')).toBeTruthy();
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/series/7/releases?season=1&episode=2')).toBe(1),
    );
  });

  it('opens the download details from the status badge and never draws the ⋯ button', async () => {
    stubApi(pageHandler(series, () => [release()]));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    const badge = await within(table).findByRole('button', {
      name: 'Detalhes do download de E01',
    });
    // The trigger is the badge itself, in the Status column, and it is a real button: the row is
    // keyboard reachable without a second entry point.
    expect(badge.closest('td')?.getAttribute('data-label')).toBe('Status');
    expect(badge.tagName).toBe('BUTTON');
    expect(within(table).queryByText('⋯')).toBeNull();

    fireEvent.click(badge);

    expect(await screen.findByText('0123456789abcdef0123456789abcdef01234567')).toBeTruthy();
    expect(within(table).queryByRole('button', { name: 'Detalhes do download de E02' })).toBeNull();
  });

  it('keeps Regras de pontuação in the right-hand action block, above Baixar todos', async () => {
    stubApi(pageHandler(series));

    renderPage();

    const rules = await screen.findByRole('link', { name: 'Regras de pontuação' });
    expect(rules.getAttribute('href')).toBe('/series/7/scoring');
    // T54: the removal is an icon inside its own little group (the icon plus the data hint).
    const actions = screen.getByRole('button', {
      name: 'Excluir Yagate Kimi ni Naru da biblioteca',
    }).parentElement?.parentElement as HTMLElement;
    expect(actions.contains(rules)).toBe(true);
    const children = Array.from(actions.children);
    const downloadAll = screen.getByRole('button', { name: 'Baixar todos os episódios' });
    expect(children.indexOf(rules)).toBeLessThan(children.indexOf(downloadAll));

    // The left row keeps the back link alone, and its glyph is centred on the label's box.
    const back = screen.getByRole('link', { name: '← Voltar para a biblioteca' });
    expect(back.parentElement?.contains(rules)).toBe(false);
    expect((back as HTMLElement).style.display).toBe('inline-flex');
    expect((back as HTMLElement).style.alignItems).toBe('center');
    expect((back as HTMLElement).style.gap).toBe('6px');
  });
});

/**
 * T36 — the player on the series screen. A row with something to play (an imported file, or a
 * download in flight) asks the api whether the player serves it and only then draws `▶ Assistir`;
 * a row with no video never asks at all. The modal is the same 16:9 iframe as on the queue.
 */
describe('SeriesPage — player (T36)', () => {
  const playback = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
    enabled: true,
    mode: 'file',
    hash: 'feedfacecafe',
    file_index: 0,
    title: 'Yagate Kimi ni Naru - E01',
    hls_url: null,
    playerBaseUrl: '',
    playerToken: '',
    subtitle: {
      state: 'ptbr',
      source: 'embedded',
      translated: false,
      track: { ordinal: 0, index: 1, lang: 'por', title: 'Português', source: 'embedded' },
    },
    playerUrl: 'https://player.lan/play',
    ...overrides,
  });

  /** Three rows: a file, a download in flight, and one with nothing to play. */
  const episodesWithVideo = (): EpisodeDTO[] => [
    realEpisode(1, { id: 100, hasFile: true, status: 'imported' }),
    realEpisode(2, { id: 101, hasFile: false, status: 'downloading' }),
    realEpisode(3, { id: 102, hasFile: false, status: 'ready' }),
  ];

  const detailWith = (list: EpisodeDTO[]): SeriesDetailDTO => ({
    ...series,
    episodes: list,
    episodesTotal: list.length,
  });

  const playerHandler =
    (detail: SeriesDetailDTO, answer: (id: string) => Response) =>
    (url: string, init?: RequestInit): Response => {
      const match = /^\/api\/v1\/episodes\/(\d+)\/playback$/.exec(url);
      if (match !== null && methodOf(init) === 'GET') return answer(match[1] ?? '');
      return pageHandler(detail)(url, init);
    };

  const rowOf = (table: HTMLElement, episode: string): HTMLElement =>
    within(table)
      .getByRole('button', { name: `Opções de download de ${episode}` })
      .closest('tr') as HTMLElement;

  beforeEach(() => {
    resetPlayerMounts();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('offers ▶ Assistir on rows with video and opens the player for that episode', async () => {
    vi.stubEnv('VITE_PLAYER_TOKEN', 'player-token-123');
    const detail = detailWith(episodesWithVideo());
    const fetchMock = stubApi(playerHandler(detail, () => jsonResponse({ body: playback() })));

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    const fileRow = rowOf(table, 'E01');
    const downloadingRow = rowOf(table, 'E02');
    const emptyRow = rowOf(table, 'E03');

    // A file and a download in flight both offer the player; a `ready` row has nothing to play.
    //
    // `findByRole`, not `getByRole`: the button only exists once `GET /episodes/:id/playback` has
    // answered `enabled` (`PlaybackButton` reads per row, on purpose), and the table is on screen
    // before that read settles. Asserting synchronously here was a race: the case passed inside the
    // file and failed 7 of 10 times on its own, where nothing else had warmed the microtask queue.
    expect((await within(fileRow).findByRole('button', { name: 'Assistir E01' })).textContent).toBe(
      '▶ Assistir',
    );
    expect(
      (await within(downloadingRow).findByRole('button', { name: 'Assistir E02' })).textContent,
    ).toBe('▶ Assistir');
    expect(within(emptyRow).queryByRole('button', { name: 'Assistir E03' })).toBeNull();
    expect(callsTo(fetchMock, '/api/v1/episodes/102/playback')).toBe(0);

    fireEvent.click(within(fileRow).getByRole('button', { name: 'Assistir E01' }));

    await waitFor(() => expect(lastPlayerMount()).not.toBeNull());
    const mount = lastPlayerMount();
    expect(callsTo(fetchMock, '/api/v1/episodes/100/playback')).toBeGreaterThan(0);
    // The library mount, not a frame: base and token apart, the torrent as the target (T38).
    expect(mount?.options.baseUrl).toBe('https://player.lan/play');
    expect(mount?.options.token).toBe('player-token-123');
    expect(mount?.options.target).toEqual({
      kind: 'torrent',
      hash: 'feedfacecafe',
      index: 0,
    });
    expect(screen.getByText('PT-BR')).toBeTruthy();
    expect(screen.getByText('arquivo completo')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('draws no button when the player is off on this stack', async () => {
    const detail = detailWith(episodesWithVideo());
    stubApi(
      playerHandler(detail, () =>
        jsonResponse({
          status: 503,
          body: { error: 'player_disabled', message: 'player disabled' },
        }),
      ),
    );

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    // The screen is unchanged: the rows, the status and the actions are all still there.
    expect(
      within(rowOf(table, 'E01')).getByRole('button', {
        name: 'Excluir o arquivo de E01 de Yagate Kimi ni Naru',
      }),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Assistir / })).toBeNull());
  });

  it('prints the pt-BR synopsis in the hero (T41)', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      description: 'Sequel to Tokyo Revengers.',
      descriptionPt: 'Sequência de Tokyo Revengers.',
    };
    stubApi(pageHandler(detail));

    renderPage();

    const synopsis = await screen.findByTestId('series-synopsis');
    expect(synopsis.textContent).toBe('Sequência de Tokyo Revengers.');
    expect(screen.queryByText('Sequel to Tokyo Revengers.')).toBeNull();
  });

  it('falls back to the original synopsis when no translation exists (T41)', async () => {
    const detail: SeriesDetailDTO = {
      ...series,
      description: 'Sequel to Tokyo Revengers.',
      descriptionPt: null,
    };
    stubApi(pageHandler(detail));

    renderPage();

    expect((await screen.findByTestId('series-synopsis')).textContent).toBe(
      'Sequel to Tokyo Revengers.',
    );
  });

  it('hides the button when the answer is enabled:false', async () => {
    const detail = detailWith(episodesWithVideo());
    stubApi(
      playerHandler(detail, () =>
        jsonResponse({ body: playback({ enabled: false, reason: 'player desligado' }) }),
      ),
    );

    renderPage();

    const table = await screen.findByRole('table', { name: 'Episódios' });
    await waitFor(() =>
      expect(within(table).queryByRole('button', { name: 'Assistir E01' })).toBeNull(),
    );
    expect(within(table).queryByRole('button', { name: 'Assistir E02' })).toBeNull();
  });
});
