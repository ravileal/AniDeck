import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigDTO, PlaybackDTO, QueueItemDTO, SeriesDTO } from '../api/types';
import type { TvCard, TvShelf } from './TvShelfPage';
import { FakeEventSource, lastSource, resetFakeEventSource } from '../test/fakeEventSource';
import { App } from '../App';
import { TvShelfPage, activeQueueItems, episodeLabel, firstActionableStop } from './TvShelfPage';
import { tvNavigation } from './tvNavigation';
import { TV_SHELF_FOCUS, tvFocusMemory } from './tvFocusMemory';

/**
 * T37/F1+F2 acceptance for `/tv`: the shelf renders both rows from the calls the desktop screens
 * already make, the cards carry a clean title, the state badge and the download percentage, OK on a
 * playable card navigates to the player on a *whole page*, a card without a player says why instead
 * of navigating, and a mouse click still works — that last one is the desktop regression the plan
 * asks to keep an eye on, because `/tv` is a route of the same app whose other screens must not
 * change at all.
 */

const PLAYER_BASE = 'http://player.local:8482/watch';

const config: ConfigDTO = {
  libraryPath: '/animes',
  downloadsPath: '/downloads',
  hubUrl: 'http://127.0.0.1:8095',
  importMode: 'copy',
  version: '0.1.0',
  indexers: ['nyaa'],
};

const series = (overrides: Partial<SeriesDTO> = {}): SeriesDTO => ({
  id: 9,
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Bloom Into You',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
  airingStatus: 'RELEASING',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

const queueItem = (overrides: Partial<QueueItemDTO> = {}): QueueItemDTO => ({
  id: 'q1',
  seriesId: 7,
  releaseId: 42,
  season: 1,
  episodes: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  state: 'downloading',
  attempts: 1,
  lastError: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:20:00.000Z',
  series: { id: 7, title: 'Yagate Kimi ni Naru' },
  source: {
    indexer: 'nyaa',
    // A release name: the card must never print this, only the series title.
    title: '[SubsPlease] Yagate Kimi ni Naru S01 (1080p) [ABCD1234]',
    pageUrl: 'https://nyaa.si/view/1998395',
    infoHash: '0123456789ABCDEF0123456789ABCDEF01234567',
    size: 1_234_567_890,
    category: 'Anime - English-translated',
  },
  timeline: [],
  files: [],
  translation: null,
  ...overrides,
});

const playable = (): PlaybackDTO => ({
  enabled: true,
  mode: 'live',
  hash: '0123456789abcdef0123456789abcdef01234567',
  file_index: 2,
  title: 'Yagate Kimi ni Naru · E03',
  hls_url: null,
  subtitle: { state: 'ptbr', source: 'embedded' },
  playerUrl: PLAYER_BASE,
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

type Handler = () => Response;

/** Stubs `fetch` per URL; an unlisted URL fails loudly so a stray request is never silent. */
const stubFetch = (handlers: Record<string, Handler>): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    const handler = handlers[url];
    if (handler === undefined) return Promise.reject(new Error(`unexpected request: ${url}`));
    return Promise.resolve(handler());
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

/** The queue rows only exist in a frame: `useQueueStream` is the real hook the page calls. */
const openQueue = (items: readonly QueueItemDTO[]): void => {
  const source = lastSource();
  act(() => {
    source.emit('ready');
    source.emit('queue', {
      revision: 1,
      generatedAt: '2026-10-30T03:21:00.000Z',
      count: items.length,
      items,
    });
  });
};

const LocationProbe = (): ReactElement => {
  const location = useLocation();
  return <span data-testid="location">{location.pathname}</span>;
};

const renderPage = (entry = '/tv?tv=1'): void => {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <TvShelfPage />
      <LocationProbe />
    </MemoryRouter>,
  );
};

const shelf = (name: string): HTMLElement => screen.getByRole('region', { name });

beforeEach(() => {
  // jsdom ships no EventSource; the fake is the repo's own double for the stream.
  vi.stubGlobal('EventSource', FakeEventSource);
  resetFakeEventSource();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('episodeLabel', () => {
  it('names one episode, a contiguous pack and a scattered list', () => {
    expect(episodeLabel(1, [3])).toBe('S01E03');
    expect(episodeLabel(1, [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])).toBe('S01E01–E12');
    expect(episodeLabel(2, [5, 7, 9])).toBe('S02E05+2');
    expect(episodeLabel(1, [])).toBe('S01');
  });
});

describe('what the shelf shows and where the ring starts', () => {
  it('keeps only rows the tracker is still working on', () => {
    const rows = [
      queueItem({ id: 'a', state: 'downloading' }),
      queueItem({ id: 'b', state: 'imported' }),
      queueItem({ id: 'c', state: 'swapped' }),
      queueItem({ id: 'd', state: 'cancelled' }),
      queueItem({ id: 'e', state: 'failed' }),
      queueItem({ id: 'f', state: 'published' }),
    ];

    expect(activeQueueItems(rows).map((row) => row.id)).toEqual(['a', 'e', 'f']);
  });

  it('starts on the first card OK can actually open, not on a dead one', () => {
    const card = (id: string, extra: Partial<TvCard> = {}): TvCard => ({
      id,
      title: id,
      meta: '',
      badge: '',
      progress: null,
      reason: null,
      href: null,
      playerUrl: null,
      cover: null,
      ...extra,
    });

    const shelves: TvShelf[] = [
      { id: 'queue', title: 'Na fila', cards: [card('q1', { reason: 'torrent_not_in_player' })] },
      { id: 'library', title: 'Biblioteca', cards: [card('s1', { href: '/tv/series/1' })] },
    ];

    expect(firstActionableStop(shelves)).toEqual({ row: 1, index: 0 });
    // Nothing openable: the ring still has a stop, so the cards can say why.
    expect(
      firstActionableStop([
        { id: 'queue', title: 'Na fila', cards: [card('q1', { reason: 'x' })] },
      ]),
    ).toBeNull();
    expect(firstActionableStop([])).toBeNull();
  });
});

describe('<TvShelfPage />', () => {
  it('renders both shelves with clean titles, badges and the download percentage', async () => {
    stubFetch({
      '/api/v1/series': () => jsonResponse({ body: [series()] }),
      '/api/v1/queue/q1/playback': () => jsonResponse({ body: playable() }),
    });

    renderPage();
    openQueue([queueItem()]);

    await waitFor(() => expect(screen.getByRole('region', { name: 'Na fila' })).toBeTruthy());
    expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy();

    const queue = shelf('Na fila');
    // The series' display name, never the release name the torrent carries.
    expect(within(queue).getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(within(queue).queryByText(/SubsPlease/)).toBeNull();
    expect(within(queue).getByText('S01E01–E12')).toBeTruthy();
    expect(within(queue).getByText(/^baixando/)).toBeTruthy();

    const library = shelf('Biblioteca');
    expect(within(library).getByText('Bloom Into You')).toBeTruthy();
    expect(within(library).getByText('TV · 2018 · 13 eps')).toBeTruthy();
    expect(within(library).getByText('em exibição')).toBeTruthy();
  });

  it('prints the live percentage from the queue stream, not from a second poll', async () => {
    stubFetch({
      '/api/v1/series': () => jsonResponse({ body: [] }),
      '/api/v1/queue/q1/playback': () => jsonResponse({ body: playable() }),
    });

    renderPage();
    openQueue([queueItem()]);

    await act(async () => {
      lastSource().emit('progress', {
        topic: 'download.progress',
        seq: 4,
        receivedAt: '2026-10-30T03:21:05.000Z',
        payload: {
          source: 'transmission',
          sampledAt: '2026-10-30T03:21:04.000Z',
          count: 1,
          torrents: [
            {
              infoHash: '0123456789abcdef0123456789abcdef01234567',
              name: 'Yagate Kimi ni Naru S01',
              percent: 42.7,
              rateDownload: 1_250_000,
              rateUpload: 0,
              etaSeconds: 300,
              status: 4,
              leftBytes: 10,
              totalBytes: 20,
              downloadedBytes: 10,
              downloadDir: '/downloads',
              error: 0,
              errorString: '',
            },
          ],
        },
      });
    });

    await waitFor(() => expect(screen.getByText('baixando · 43%')).toBeTruthy());
    expect(screen.getByRole('progressbar', { name: 'Progresso do download' })).toBeTruthy();
  });

  it('opens the player on a whole page when OK hits a playable card', async () => {
    const open = vi.spyOn(tvNavigation, 'open').mockImplementation(() => {});
    stubFetch({
      '/api/v1/series': () => jsonResponse({ body: [] }),
      '/api/v1/queue/q1/playback': () => jsonResponse({ body: playable() }),
    });

    renderPage();
    openQueue([queueItem()]);
    await act(async () => {});

    // The ring focuses the first card by itself: a remote has no pointer to do it.
    expect(document.activeElement).toBe(shelf('Na fila').querySelector('[data-tv-card]'));

    fireEvent.keyDown(window, { key: 'Enter' });

    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(
      `${PLAYER_BASE}?hash=0123456789abcdef0123456789abcdef01234567&index=2&autoplay=1`,
    );
    // No modal, no iframe: the desktop's `PlayerModal` is not mounted on this screen at all.
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('shows the reason and does not navigate when the card has no player', async () => {
    const open = vi.spyOn(tvNavigation, 'open').mockImplementation(() => {});
    stubFetch({
      '/api/v1/series': () => jsonResponse({ body: [] }),
      '/api/v1/queue/q1/playback': () =>
        jsonResponse({
          status: 503,
          body: {
            statusCode: 503,
            error: 'player_disabled',
            message: 'player_disabled',
          },
        }),
    });

    renderPage();
    openQueue([queueItem()]);
    await act(async () => {});

    await waitFor(() =>
      expect(within(shelf('Na fila')).getByText('player não configurado neste stack')).toBeTruthy(),
    );

    fireEvent.keyDown(window, { key: 'Enter' });
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps the mouse path working: a click on a library card opens the TV series screen', async () => {
    stubFetch({ '/api/v1/series': () => jsonResponse({ body: [series()] }) });

    renderPage('/tv');
    openQueue([]);

    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());

    fireEvent.click(within(shelf('Biblioteca')).getByText('Bloom Into You'));

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/tv/series/9'));
  });

  it('navigates on Enter to the series card it is on when the library card is reached', async () => {
    stubFetch({ '/api/v1/series': () => jsonResponse({ body: [series()] }) });

    renderPage();
    openQueue([]);

    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());
    expect(document.activeElement).toBe(shelf('Biblioteca').querySelector('[data-tv-card]'));

    fireEvent.keyDown(window, { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/tv/series/9'));
  });

  it('leaves finished rows out of "Na fila" and starts the ring on a card that opens', async () => {
    stubFetch({ '/api/v1/series': () => jsonResponse({ body: [series()] }) });

    renderPage();
    // The api's history: one imported row. An imported row is a file in the library, not a download.
    openQueue([queueItem({ id: 'done', state: 'imported' })]);

    const library = await screen.findByRole('region', { name: 'Biblioteca' });
    expect(screen.queryByRole('region', { name: 'Na fila' })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(library.querySelector('[data-tv-card]')),
    );
  });

  it('starts on the library when the queue only holds cards that cannot play', async () => {
    stubFetch({
      '/api/v1/series': () => jsonResponse({ body: [series()] }),
      '/api/v1/queue/q1/playback': () =>
        jsonResponse({ body: { ...playable(), enabled: false, reason: 'torrent_not_in_player' } }),
    });

    renderPage();
    openQueue([queueItem()]);

    // The queue card is there — with its reason — but OK would do nothing on it.
    await waitFor(() => expect(shelf('Na fila')).toBeTruthy());
    await waitFor(() =>
      expect(within(shelf('Na fila')).getByText('torrent_not_in_player')).toBeTruthy(),
    );

    const library = shelf('Biblioteca');
    await waitFor(() =>
      expect(document.activeElement).toBe(library.querySelector('[data-card-id="series:9"]')),
    );
  });

  it('remembers the card it opened, so the way back lands on it', async () => {
    stubFetch({ '/api/v1/series': () => jsonResponse({ body: [series()] }) });

    renderPage();
    openQueue([]);

    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());
    fireEvent.keyDown(window, { key: 'Enter' });

    // The series screen is a whole page away from the ring's state; the id is what survives.
    await waitFor(() => expect(tvFocusMemory.recall(TV_SHELF_FOCUS)).toBe('series:9'));
  });

  it('restores the ring to the remembered card when the shelf comes back', async () => {
    // Coming back from a series is a fresh document, so the store is the only memory left.
    tvFocusMemory.remember(TV_SHELF_FOCUS, 'series:9');
    stubFetch({
      '/api/v1/series': () =>
        jsonResponse({
          body: [series({ id: 9 }), series({ id: 10, titleRomaji: 'Yagate Kimi ni Naru' })],
        }),
    });

    renderPage();
    openQueue([]);

    const library = await screen.findByRole('region', { name: 'Biblioteca' });
    const target = library.querySelector('[data-card-id="series:9"]');
    expect(target).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(target));
  });
});

describe('<App /> in TV mode', () => {
  it('turns the shell into tv-mode for ?tv=1 and mounts the shelf on /tv', async () => {
    window.history.pushState({}, '', '/tv?tv=1');
    stubFetch({
      '/config': () => jsonResponse({ body: config }),
      '/api/v1/series': () => jsonResponse({ body: [series()] }),
    });

    render(<App />);

    const shellElement = document.querySelector('.app-shell');
    expect(shellElement?.classList.contains('tv-mode')).toBe(true);
    expect(shellElement?.getAttribute('data-tv-mode')).toBe('true');
    expect(await screen.findByText('anime-tracker')).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'Biblioteca' })).toBeTruthy();
  });

  it('serves /tv for a mouse client too, without the tv-mode class', async () => {
    window.history.pushState({}, '', '/tv');
    stubFetch({
      '/config': () => jsonResponse({ body: config }),
      '/api/v1/series': () => jsonResponse({ body: [series()] }),
    });

    render(<App />);

    const shellElement = document.querySelector('.app-shell');
    expect(shellElement?.classList.contains('tv-mode')).toBe(false);
    expect(await screen.findByRole('region', { name: 'Biblioteca' })).toBeTruthy();
  });
});
