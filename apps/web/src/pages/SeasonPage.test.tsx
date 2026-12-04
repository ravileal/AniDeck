import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SeasonPage, airsToday, seasonWindowForTab, seasonWindowLabel } from './SeasonPage';
import { currentSeasonWindow, nextSeasonWindow } from '../api/series';
import type { AnimeMetadataDTO, SeriesDTO } from '../api/types';

/**
 * T48 §2 — the Temporada tab.
 *
 * The page reads the T42 discovery route for the current and the next cour, shows the entries
 * airing today, joins the library by `anilistId` to mark what is already tracked (distinct surface,
 * no add button) and adds through `POST /api/v1/series` with the explicit `future` mode. A card only
 * opens the preview; `fetch` is stubbed, the components are real.
 */

/**
 * The day «Hoje» means in this file. The page reads the wall clock for the tab it opens, so the
 * suite pins `Date` to this instant: a schedule built from `new Date()` would otherwise change its
 * mind at midnight and at every cour boundary.
 */
const TODAY = new Date('2026-11-30T12:00:00.000Z');

const todayAt = (hour: number): string => {
  const date = new Date(TODAY);
  date.setHours(hour, 0, 0, 0);
  return date.toISOString();
};

const tomorrowAt = (hour: number): string => {
  const date = new Date(TODAY);
  date.setDate(date.getDate() + 1);
  date.setHours(hour, 0, 0, 0);
  return date.toISOString();
};

const anime = (
  anilistId: number,
  titleRomaji: string,
  overrides: Partial<AnimeMetadataDTO> = {},
): AnimeMetadataDTO => ({
  anilistId,
  malId: null,
  titleRomaji,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  status: 'RELEASING',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
  ...overrides,
});

/** Already tracked: the season card must wear the "Na biblioteca" badge and no add button. */
const trackedAnime = anime(111, 'Série Já Acompanhada', { airDates: { 5: todayAt(20) } });
/** Airing today and not tracked: the add button is the card's extra verb. */
const freshAnime = anime(222, 'Estreia De Hoje', { airDates: { 2: todayAt(18) } });
/** In the same cour, but airing tomorrow: not part of the "lançando hoje" list. */
const tomorrowAnime = anime(333, 'Só Amanhã', { airDates: { 3: tomorrowAt(19) } });
/** The next cour's announced show — the second tab's list. */
const nextAnime = anime(444, 'Anime Da Próxima', {
  status: 'NOT_YET_RELEASED',
  airDates: {},
});

const trackedSeries: SeriesDTO = {
  id: 7,
  anilistId: 111,
  malId: null,
  titleRomaji: 'Série Já Acompanhada',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
  airingStatus: 'RELEASING',
  nextEpisodeNumber: 5,
  nextEpisodeAt: todayAt(20),
  coverImage: null,
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-10-30T03:00:00.000Z',
};

const currentWindow = currentSeasonWindow();
const upcomingWindow = nextSeasonWindow();

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }) as unknown as Response;

interface StubOptions {
  current?: AnimeMetadataDTO[];
  next?: AnimeMetadataDTO[];
  series?: SeriesDTO[];
  add?: (body: unknown) => Response;
}

const stubApi = ({
  current = [trackedAnime, freshAnime, tomorrowAnime],
  next = [nextAnime],
  series = [trackedSeries],
  add = () => jsonResponse(trackedSeries, 201),
}: StubOptions = {}): ReturnType<typeof vi.fn> => {
  const calls: string[] = [];
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push(`${method} ${url}`);

    if (url === '/api/v1/series' && method === 'GET') return Promise.resolve(jsonResponse(series));
    if (url === '/api/v1/series' && method === 'POST') {
      return Promise.resolve(add(JSON.parse(String(init?.body ?? 'null')) as unknown));
    }
    if (url.startsWith('/api/v1/metadata/season')) {
      const params = new URL(url, 'http://localhost').searchParams;
      const season = params.get('season');
      const year = params.get('year');
      const isNext = season === upcomingWindow.season && Number(year) === upcomingWindow.year;
      return Promise.resolve(jsonResponse(isNext ? next : current));
    }

    return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
  });
  vi.stubGlobal('fetch', mock);
  (mock as unknown as { calls: string[] }).calls = calls;
  return mock;
};

const renderPage = (): ReturnType<typeof render> =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/season']}>
        <SeasonPage />
      </MemoryRouter>
    </ToastProvider>,
  );

const group = async (name: string): Promise<HTMLElement> => screen.findByRole('group', { name });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

beforeEach(() => {
  // Only `Date`: the timers of the screen (if any) stay real.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(TODAY);
});

describe('SeasonPage — current cour and the next one (T48)', () => {
  it('lists what airs today and marks the tracked entry without an add button', async () => {
    const fetchMock = stubApi();
    renderPage();

    const current = await group('Lançando hoje');

    expect(within(current).getByText('Série Já Acompanhada')).toBeTruthy();
    expect(within(current).getByText('Estreia De Hoje')).toBeTruthy();
    // The schedule is the filter: tomorrow's airing is not "hoje".
    expect(within(current).queryByText('Só Amanhã')).toBeNull();

    // Tracked: distinct surface, badge, no add control.
    const ownedCard = within(current).getByText('Série Já Acompanhada').closest('.ui-item');
    expect(ownedCard?.classList.contains('is-owned')).toBe(true);
    expect(within(current).getByText('Na biblioteca')).toBeTruthy();
    expect(
      within(current).queryByRole('button', {
        name: 'Adicionar Série Já Acompanhada à biblioteca',
      }),
    ).toBeNull();

    // Not tracked: the add control exists, and the card opens the preview.
    const addButton = within(current).getByRole('button', {
      name: 'Adicionar Estreia De Hoje à biblioteca',
    });
    expect(addButton).toBeTruthy();
    const link = within(current).getByRole('link', { name: /Estreia De Hoje/ });
    expect(link.getAttribute('href')).toBe('/anilist/222');

    const seasonCall = (fetchMock as unknown as { calls: string[] }).calls.find((call) =>
      call.includes('/api/v1/metadata/season'),
    );
    expect(seasonCall).toContain(`season=${currentWindow.season}`);
    expect(seasonCall).toContain(`year=${currentWindow.year}`);
    expect(seasonCall).toContain('limit=20');
    // The tab never writes by itself: the list is read-only.
    expect(
      (fetchMock as unknown as { calls: string[] }).calls.filter((call) => call.startsWith('POST')),
    ).toHaveLength(0);
  });

  it('adds the entry with the future mode and swaps the button for the badge', async () => {
    const bodies: unknown[] = [];
    stubApi({
      add: (body) => {
        bodies.push(body);
        return jsonResponse(trackedSeries, 201);
      },
    });
    renderPage();

    const current = await group('Lançando hoje');
    fireEvent.click(
      within(current).getByRole('button', { name: 'Adicionar Estreia De Hoje à biblioteca' }),
    );

    await waitFor(() => expect(bodies).toEqual([{ anilistId: 222, mode: 'future' }]));
    expect(await screen.findByText('Adicionado à biblioteca')).toBeTruthy();
    await waitFor(() =>
      expect(
        within(current).queryByRole('button', {
          name: 'Adicionar Estreia De Hoje à biblioteca',
        }),
      ).toBeNull(),
    );
    expect(within(current).getAllByText('Na biblioteca')).toHaveLength(2);
  });

  it('shows the add failure instead of pretending the series entered the library', async () => {
    stubApi({
      add: () =>
        jsonResponse(
          { statusCode: 502, error: 'anilist_unavailable', message: 'AniList indisponível' },
          502,
        ),
    });
    renderPage();

    const current = await group('Lançando hoje');
    fireEvent.click(
      within(current).getByRole('button', { name: 'Adicionar Estreia De Hoje à biblioteca' }),
    );

    expect(await screen.findByText('AniList indisponível')).toBeTruthy();
    expect(
      within(current).getByRole('button', { name: 'Adicionar Estreia De Hoje à biblioteca' }),
    ).toBeTruthy();
  });

  it('alternates to the next season and asks the route for that cour', async () => {
    const fetchMock = stubApi();
    renderPage();

    await group('Lançando hoje');
    fireEvent.click(screen.getByRole('tab', { name: 'Próxima temporada' }));

    const next = await group('Próxima temporada');
    expect(within(next).getByText('Anime Da Próxima')).toBeTruthy();
    expect(within(next).queryByText('Estreia De Hoje')).toBeNull();

    await waitFor(() => {
      const calls = (fetchMock as unknown as { calls: string[] }).calls;
      expect(
        calls.some(
          (call) =>
            call.includes('/api/v1/metadata/season') &&
            call.includes(`season=${upcomingWindow.season}`) &&
            call.includes(`year=${upcomingWindow.year}`),
        ),
      ).toBe(true);
    });

    // The button is still the way back to the current cour.
    fireEvent.click(screen.getByRole('tab', { name: 'Lançando hoje' }));
    expect(await group('Lançando hoje')).toBeTruthy();
  });

  it('gives every card the two reserved text boxes, even when the entry has no English title', async () => {
    stubApi();
    renderPage();

    const current = await group('Lançando hoje');
    const titles = [...current.querySelectorAll<HTMLElement>('.season-card-title')];
    const subtitles = [...current.querySelectorAll<HTMLElement>('.season-card-subtitle')];
    const cards = [...current.querySelectorAll('.ui-item')];

    // One of each per card — the box is the card's, not one entry's special case.
    expect(titles).toHaveLength(cards.length);
    expect(subtitles).toHaveLength(cards.length);
    for (const title of titles) {
      expect(title.style.getPropertyValue('-webkit-line-clamp')).toBe('2');
      expect(title.style.getPropertyValue('line-clamp')).toBe('2');
      expect(title.style.minHeight).toBe('2.6em');
    }
    // The fixtures carry no English title: the line is still reserved (empty), so the meta line of
    // this card sits where its neighbours' does instead of 15 px higher.
    for (const subtitle of subtitles) {
      expect(subtitle.textContent).toBe('');
      expect(subtitle.style.getPropertyValue('-webkit-line-clamp')).toBe('1');
      expect(subtitle.style.minHeight).toBe('1.3em');
    }
  });
});

describe('SeasonPage — the pure season helpers (T48)', () => {
  it('reads today from the schedule, and trusts an airing entry without one', () => {
    const now = new Date(TODAY);
    now.setHours(12, 0, 0, 0);

    const airingToday = anime(1, 'Hoje', { airDates: { 1: todayAt(20) } });
    expect(airsToday(airingToday, now)).toBe(true);

    const airingTomorrow = anime(2, 'Amanhã', { airDates: { 1: tomorrowAt(20) } });
    expect(airsToday(airingTomorrow, now)).toBe(false);

    // AniList did not send a schedule but says it is on air: still today's business.
    expect(airsToday(anime(3, 'Sem grade', { status: 'RELEASING', airDates: {} }), now)).toBe(true);
    // Announcements belong to the next tab.
    expect(airsToday(anime(4, 'Anunciado', { status: 'NOT_YET_RELEASED' }), now)).toBe(false);
    // A finished show is not "lançando", even when its old schedule names today.
    expect(
      airsToday(anime(5, 'Fim', { status: 'FINISHED', airDates: { 1: todayAt(20) } }), now),
    ).toBe(false);
  });

  it('steps one cour forward, wrapping FALL into next year WINTER', () => {
    expect(nextSeasonWindow(new Date(2026, 0, 15))).toEqual({ season: 'SPRING', year: 2026 });
    expect(nextSeasonWindow(new Date(2026, 4, 15))).toEqual({ season: 'SUMMER', year: 2026 });
    expect(nextSeasonWindow(new Date(2026, 7, 15))).toEqual({ season: 'FALL', year: 2026 });
    expect(nextSeasonWindow(new Date(2026, 10, 15))).toEqual({ season: 'WINTER', year: 2027 });
    expect(seasonWindowForTab('current', new Date(2026, 10, 15))).toEqual({
      season: 'FALL',
      year: 2026,
    });
    expect(seasonWindowForTab('next', new Date(2026, 10, 15))).toEqual({
      season: 'WINTER',
      year: 2027,
    });
    expect(seasonWindowLabel({ season: 'SUMMER', year: 2026 })).toBe('Verão de 2026');
  });
});
