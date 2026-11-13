import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO, PlaybackDTO, SeriesDetailDTO } from '../api/types';
import {
  TvSeriesPage,
  episodeCard,
  episodeCode,
  episodeKey,
  episodeReason,
  episodeSeal,
  hasPlaybackCandidate,
  seriesMetaLine,
} from './TvSeriesPage';
import { tvNavigation } from './tvNavigation';
import { tvFocusMemory, tvSeriesFocus } from './tvFocusMemory';

/**
 * T37/F3 acceptance for `/tv/series/:id`: the header carries the series' clean name and its facts,
 * every episode is a card with its code and the subtitle seal the api answers for it, OK opens the
 * player on a whole page (`location.href`, never the desktop's modal), Escape/461 climbs back to the
 * shelf, and the stop the viewer left is restored when the whole-page trip to the player comes back.
 */

const PLAYER_BASE = 'http://player.local:8482/watch';
const HASH = '0123456789abcdef0123456789abcdef01234567';

const episode = (overrides: Partial<EpisodeDTO> = {}): EpisodeDTO => ({
  id: 14,
  seriesId: 4,
  season: 1,
  number: 1,
  title: null,
  airDate: '2026-10-02T16:53:00.000Z',
  monitored: true,
  hasFile: true,
  aired: true,
  file: null,
  status: 'imported',
  download: { queueItemId: 'q1', state: 'imported' },
  pack: null,
  synthetic: false,
  ...overrides,
});

const detail = (overrides: Partial<SeriesDetailDTO> = {}): SeriesDetailDTO => ({
  id: 4,
  anilistId: 101573,
  malId: 37786,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes/Yagate Kimi ni Naru',
  monitored: true,
  autoDownload: true,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  relations: [],
  episodes: [1, 2, 3].map((number) => episode({ id: 13 + number, number })),
  ...overrides,
});

const playable = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: HASH,
  file_index: 2,
  title: 'Yagate Kimi ni Naru · E01',
  hls_url: null,
  subtitle: { state: 'ptbr', source: 'embedded' },
  playerUrl: PLAYER_BASE,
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

const renderPage = (entry = '/tv/series/4', series = detail()): void => {
  stubFetch({
    '/api/v1/series/4': () => jsonResponse({ body: series }),
    '/api/v1/episodes/14/playback': () => jsonResponse({ body: playable({ file_index: 0 }) }),
    '/api/v1/episodes/15/playback': () => jsonResponse({ body: playable({ file_index: 1 }) }),
    '/api/v1/episodes/16/playback': () =>
      jsonResponse({
        body: playable({ file_index: 2, subtitle: { state: 'live', source: 'embedded' } }),
      }),
  });

  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/tv/series/:id" element={<TvSeriesPage />} />
      </Routes>
    </MemoryRouter>,
  );
};

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('episode helpers', () => {
  it('prints the code with the season, which is what a tracked item is', () => {
    expect(episodeCode(4, 1)).toBe('S04E01');
    expect(episodeKey(episode({ season: 4, number: 12 }))).toBe('4:12');
  });

  it('shortens the subtitle verdict to what a 320px card can carry', () => {
    expect(episodeSeal('ptbr')).toEqual({ label: 'PT-BR', tone: 'success' });
    expect(episodeSeal('live')).toEqual({ label: 'ao vivo', tone: 'warning' });
    expect(episodeSeal('none')).toEqual({ label: 'sem legenda', tone: 'neutral' });
    expect(episodeSeal(undefined)).toEqual({ label: 'sem legenda', tone: 'neutral' });
  });

  it('says why an episode has nothing to play instead of looking broken', () => {
    expect(episodeReason(episode({ download: { queueItemId: 'q1', state: 'downloading' } }))).toBe(
      'baixando',
    );
    expect(episodeReason(episode({ hasFile: false, download: null, aired: false }))).toBe(
      'ainda não foi ao ar',
    );
    expect(episodeReason(episode({ hasFile: false, download: null, aired: true }))).toBe(
      'sem arquivo',
    );
  });

  it('only asks the api about episodes that can possibly play', () => {
    expect(hasPlaybackCandidate(episode())).toBe(true);
    expect(hasPlaybackCandidate(episode({ hasFile: false, download: null }))).toBe(false);
    expect(hasPlaybackCandidate(episode({ id: null, synthetic: true }))).toBe(false);
  });

  it('builds a playable card with the seal and a dead card with the api reason', () => {
    const open = episodeCard(episode(), playable());
    expect(open).toMatchObject({ code: 'S01E01', title: 'Episódio 1', badge: 'PT-BR', seal: true });
    expect(open.playerUrl).toContain(`hash=${HASH}`);
    expect(open.playerUrl).toContain('index=2');

    const dead = episodeCard(episode({ hasFile: false, download: null }), {
      ...playable(),
      enabled: false,
      reason: 'sem arquivo para assistir',
    });
    expect(dead).toMatchObject({
      badge: 'sem arquivo para assistir',
      seal: false,
      playerUrl: null,
    });
  });

  it('counts the episodes it actually has, with the year', () => {
    expect(seriesMetaLine(detail())).toBe('2018 · 3 episódios');
    // No episode rows yet: AniList's count is the only fact there is.
    expect(seriesMetaLine(detail({ year: null, episodes: [] }))).toBe(
      'ano desconhecido · 13 episódios',
    );
    expect(seriesMetaLine(detail({ year: null, episodes: [], episodesTotal: null }))).toBe(
      'ano desconhecido · nenhum episódio',
    );
  });
});

describe('<TvSeriesPage />', () => {
  it('renders a clean header and every episode with its code and subtitle seal', async () => {
    renderPage();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Yagate Kimi ni Naru' }),
    ).toBeTruthy();
    expect(screen.getByText('2018 · 3 episódios')).toBeTruthy();

    // The shelf waits for the playback answers: the ring's first stop is a card that can play.
    const shelf = await screen.findByRole('region', { name: 'Episódios' });
    expect(within(shelf).getByText('S01E01')).toBeTruthy();
    expect(within(shelf).getByText('S01E03')).toBeTruthy();
    expect(within(shelf).getByText('Episódio 2')).toBeTruthy();

    // Two PT-BR tracks and one the player will translate as it plays.
    await waitFor(() => expect(within(shelf).getAllByText('PT-BR')).toHaveLength(2));
    expect(within(shelf).getByText('ao vivo')).toBeTruthy();

    // The ring starts on the first episode: a remote has no pointer to pick it.
    expect(document.activeElement).toBe(shelf.querySelector('[data-tv-card]'));
  });

  it('opens the player on a whole page when OK hits a playable episode', async () => {
    const open = vi.spyOn(tvNavigation, 'open').mockImplementation(() => {});
    renderPage();

    // The card is playable only once the playback read has landed: wait for its seal, not the code.
    const shelf = await screen.findByRole('region', { name: 'Episódios' });
    await within(shelf).findAllByText('PT-BR');
    fireEvent.keyDown(window, { key: 'Enter' });

    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(`${PLAYER_BASE}?hash=${HASH}&index=0&autoplay=1`);
    // No modal, no iframe: this screen never mounts the desktop's `PlayerModal`.
    expect(document.querySelector('iframe')).toBeNull();
    // The trip back is a fresh document, so the stop is written before leaving.
    expect(tvFocusMemory.recall(tvSeriesFocus(4))).toBe('1:1');
  });

  it('walks to the next episode before opening it, and remembers that one', async () => {
    const open = vi.spyOn(tvNavigation, 'open').mockImplementation(() => {});
    renderPage();

    const shelf = await screen.findByRole('region', { name: 'Episódios' });
    await within(shelf).findByText('ao vivo');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'Enter' });

    expect(open).toHaveBeenCalledWith(`${PLAYER_BASE}?hash=${HASH}&index=1&autoplay=1`);
    expect(tvFocusMemory.recall(tvSeriesFocus(4))).toBe('1:2');
  });

  it('climbs back to the shelf on Escape and on the webOS back key', async () => {
    const back = vi.spyOn(tvNavigation, 'back').mockImplementation(() => {});
    renderPage();

    await screen.findByRole('region', { name: 'Episódios' });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(window, { keyCode: 461, key: 'Unidentified' });

    expect(back).toHaveBeenCalledTimes(2);
  });

  it('restores the episode the viewer left when the screen comes back from the player', async () => {
    tvFocusMemory.remember(tvSeriesFocus(4), '1:3');
    const open = vi.spyOn(tvNavigation, 'open').mockImplementation(() => {});
    renderPage();

    const shelf = await screen.findByRole('region', { name: 'Episódios' });
    await within(shelf).findAllByText('PT-BR');
    const third = within(shelf).getByText('S01E03').closest('[data-tv-card]');
    expect(third).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(third));

    fireEvent.keyDown(window, { key: 'Enter' });
    expect(open).toHaveBeenCalledWith(`${PLAYER_BASE}?hash=${HASH}&index=2&autoplay=1`);
  });

  it('starts the ring on the first episode that can actually play', async () => {
    const open = vi.spyOn(tvNavigation, 'open').mockImplementation(() => {});
    stubFetch({
      '/api/v1/series/4': () => jsonResponse({ body: detail() }),
      // The season's opening files are gone from the disk: the api says so instead of promising.
      '/api/v1/episodes/14/playback': () =>
        jsonResponse({
          body: {
            ...playable(),
            mode: 'none',
            hash: null,
            file_index: null,
            reason: 'file_missing',
          },
        }),
      '/api/v1/episodes/15/playback': () => jsonResponse({ body: playable({ file_index: 1 }) }),
      '/api/v1/episodes/16/playback': () => jsonResponse({ body: playable({ file_index: 2 }) }),
    });

    render(
      <MemoryRouter initialEntries={['/tv/series/4']}>
        <Routes>
          <Route path="/tv/series/:id" element={<TvSeriesPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const shelf = await screen.findByRole('region', { name: 'Episódios' });
    const second = within(shelf).getByText('S01E02').closest('[data-tv-card]');
    expect(second).not.toBeNull();
    await waitFor(() => expect(document.activeElement?.getAttribute('data-card-id')).toBe('1:2'));

    // E01 still says why it cannot play, one arrow away.
    expect(within(shelf).getByText('file_missing')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Enter' });
    expect(open).toHaveBeenCalledWith(`${PLAYER_BASE}?hash=${HASH}&index=1&autoplay=1`);
  });

  it('shows why an episode cannot play and swallows OK instead of opening a dead player', async () => {
    const open = vi.spyOn(tvNavigation, 'open').mockImplementation(() => {});
    renderPage(
      '/tv/series/4',
      detail({
        episodes: [
          episode({ id: 15, number: 1 }),
          episode({ id: null, number: 2, hasFile: false, download: null, synthetic: true }),
        ],
      }),
    );

    const shelf = await screen.findByRole('region', { name: 'Episódios' });
    expect(await within(shelf).findByText('sem arquivo')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'Enter' });

    expect(open).not.toHaveBeenCalled();
  });
});

describe('tvFocusMemory', () => {
  it('survives a whole-page trip and forgets on demand', () => {
    expect(tvFocusMemory.recall('shelf')).toBeNull();
    tvFocusMemory.remember('shelf', 'series:4');
    expect(tvFocusMemory.recall('shelf')).toBe('series:4');
    tvFocusMemory.forget('shelf');
    expect(tvFocusMemory.recall('shelf')).toBeNull();
  });

  it('never throws when the tab has no storage', () => {
    // jsdom's `Storage` answers through a proxy, so a spy on the instance does not intercept it:
    // the accessor itself is what a stalled/denied store looks like from the screen's point of view.
    const denied = (): never => {
      throw new Error('denied');
    };
    const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      value: { getItem: denied, setItem: denied, removeItem: denied },
    });

    try {
      expect(() => tvFocusMemory.remember('shelf', 'series:4')).not.toThrow();
      expect(tvFocusMemory.recall('shelf')).toBeNull();
      expect(() => tvFocusMemory.forget('shelf')).not.toThrow();
    } finally {
      if (original !== undefined) Object.defineProperty(window, 'sessionStorage', original);
    }
  });
});
