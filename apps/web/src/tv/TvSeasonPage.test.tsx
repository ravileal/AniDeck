import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnimeMetadataDTO, SeriesDTO } from '../api/types';
import {
  TV_SEASON_LIMIT,
  TV_SEASON_PAST_COUNT,
  TV_SEASON_STOP_ROWS,
  TvSeasonPage,
  mergeEntries,
  pastSeasonWindows,
  sameWindow,
  seasonWindowFor,
  seasonWindowLabel,
  tvSeasonStopMap,
  windowKey,
} from './TvSeasonPage';
import { TvShellPage } from './TvShellPage';
import { TvPageHistoryProvider } from './tvPageHistory';
import { NO_STAGE, TvStageContext } from './tvStage';
import { moveOnStopMap } from './useTvFocus';
import { TvRefreshProvider } from './pullToRefresh';
import {
  pullToRefreshForTests,
  resetPullRefreshViewport,
  setMobileViewportForPullRefresh,
} from '../test/pullToRefreshGesture';

/**
 * T63 — «Lançamentos» is the whole cour, loaded lazily.
 *
 * What this file proves, in the order the spec asks for it:
 *
 * 1. **No pagination.** There is no pager on screen and no pager stop in the ring; the wall is the
 *    list and reaching its end is what loads the next page (once — a second trigger while the
 *    request is in flight must not ask twice).
 * 2. **Nothing is cut.** Every entry the route returns is painted, whatever its `status` — the
 *    measured regression of T63 §4 was exactly that filter (117 entries in the cour, 24 on screen).
 * 3. **The end is a state, not a loop.** When the route says there is no next page the foot says
 *    «Fim da temporada» and no further request leaves the screen.
 * 4. **Three windows**, with the four most recent past cours selectable, each keeping its own pages
 *    and its own end-of-list when the viewer walks away and comes back.
 */

/**
 * The instant the cour is read at. The page takes `new Date()` for the window it opens, so the
 * suite pins `Date` to this and every expectation is computed from the same clock — otherwise the
 * test would change its season at the first day of a cour.
 */
const SEASON_NOW = Date.parse('2026-11-30T12:00:00.000Z');

const anime = (overrides: Partial<AnimeMetadataDTO> = {}): AnimeMetadataDTO => ({
  anilistId: 101573,
  malId: 37786,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  status: 'RELEASING',
  coverImage: 'https://img.invalid/season-cover.jpg',
  bannerImage: null,
  airDates: {},
  relations: [],
  ...overrides,
});

const cour = (
  count: number,
  status: AnimeMetadataDTO['status'] = 'RELEASING',
): AnimeMetadataDTO[] =>
  Array.from({ length: count }, (_, index) =>
    anime({ anilistId: 1000 + index, titleRomaji: `Anime ${index}`, status }),
  );

const series = (overrides: Partial<SeriesDTO> = {}): SeriesDTO => ({
  id: 9,
  anilistId: 101573,
  malId: 37786,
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
  autoDownload: true,
  airingStatus: 'RELEASING',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: 'https://img.invalid/cover-9.jpg',
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

/** One page of one cour, as the stub route answers it. */
interface StubPage {
  entries: AnimeMetadataDTO[];
  hasNext: boolean;
}

interface RequestRecord {
  url: string;
  method: string;
  body: string | null;
}

const jsonResponse = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json', ...headers }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

interface Stub {
  /**
   * `season:year` → (page) → the page the route answers. `*` answers every cour, which is how a
   * test about the selector itself avoids stubbing four cours by hand.
   */
  pages?: Readonly<Record<string, (page: number) => StubPage>>;
  library?: readonly SeriesDTO[];
  add?: () => Response;
}

interface StubHandle {
  calls: RequestRecord[];
  /** The season requests, parsed: what the screen actually asked for. */
  seasonRequests: { season: string; year: number; page: number; limit: number }[];
}

const stubApi = (stub: Stub = {}): StubHandle => {
  const calls: RequestRecord[] = [];
  const seasonRequests: StubHandle['seasonRequests'] = [];

  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : null });

    if (url.startsWith('/api/v1/metadata/season')) {
      const params = new URL(url, 'http://tv.invalid').searchParams;
      const season = params.get('season') ?? '';
      const year = Number(params.get('year') ?? 0);
      const page = Number(params.get('page') ?? 1);
      const limit = Number(params.get('limit') ?? 20);
      seasonRequests.push({ season, year, page, limit });

      const answer = (stub.pages?.[`${season}:${String(year)}`] ?? stub.pages?.['*'])?.(page) ?? {
        entries: [],
        hasNext: false,
      };
      return Promise.resolve(
        jsonResponse(answer.entries, 200, {
          'x-season-has-next': answer.hasNext ? 'true' : 'false',
        }),
      );
    }
    if (url === '/api/v1/series' && method === 'GET') {
      return Promise.resolve(jsonResponse(stub.library ?? []));
    }
    if (url === '/api/v1/series' && method === 'POST') {
      // The write answers the row it created — the id is what the previews route to, so a bare
      // `{}` was a shape the api never sends and the client now refuses.
      return Promise.resolve(stub.add?.() ?? jsonResponse({ id: 42, anilistId: 101573 }, 201));
    }
    return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
  });
  vi.stubGlobal('fetch', mock);
  return { calls, seasonRequests };
};

/**
 * The scroll trigger, played by hand (jsdom has no layout and no `IntersectionObserver`).
 *
 * The component observes a sentinel after the foot of the list; "the viewer scrolled to the end" is
 * that sentinel becoming visible, which is exactly what `scrollToEnd()` says.
 */
class FakeIntersectionObserver {
  static live: FakeIntersectionObserver[] = [];

  readonly callback: IntersectionObserverCallback;
  readonly options: IntersectionObserverInit | undefined;
  readonly targets: Element[] = [];

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback;
    this.options = options;
    FakeIntersectionObserver.live.push(this);
  }

  observe(target: Element): void {
    this.targets.push(target);
  }

  unobserve(): void {}

  disconnect(): void {
    this.targets.length = 0;
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  /** Delivers one "the sentinel is on screen" record. */
  enter(): void {
    this.callback(
      this.targets.map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry),
      this as unknown as IntersectionObserver,
    );
  }
}

/**
 * The scroll trigger, played by hand (jsdom has no layout and no `IntersectionObserver`).
 *
 * The observation is installed in a passive effect of the commit that first paints the wall, so the
 * tiles are often in the DOM one tick before the observer exists — under a loaded machine that tick
 * is routinely lost, and a record delivered to no observer is a silent no-op (the measured flake:
 * no observer at the moment the test scrolled, and a page that was never requested). The helper
 * therefore waits for the sentinel to be *observed* before delivering, and delivers `times` records
 * in the same tick — the "two triggers, one request" case is exactly two of them.
 */
const scrollToEnd = async (times = 1): Promise<void> => {
  await waitFor(() =>
    expect(FakeIntersectionObserver.live.some((observer) => observer.targets.length > 0)).toBe(
      true,
    ),
  );
  const live = FakeIntersectionObserver.live;
  for (let press = 0; press < times; press += 1) live.forEach((observer) => observer.enter());
};

const LocationProbe = (): ReactElement => {
  const location = useLocation();
  return <span data-testid="tv-location">{`${location.pathname}${location.search}`}</span>;
};

const renderSeason = (props: { gridColumns?: number } = {}): void => {
  render(
    <MemoryRouter initialEntries={['/season?tv=1']}>
      <TvSeasonPage {...props} />
      <LocationProbe />
    </MemoryRouter>,
  );
};

/** The screen with the bar owning the ring (`ringOwner === 'bar'`), as the shell states it. */
const renderSeasonWithBar = (props: { gridColumns?: number } = {}): void => {
  render(
    <MemoryRouter initialEntries={['/season?tv=1']}>
      <TvStageContext.Provider value={{ ...NO_STAGE, hasRail: true, ringOwner: 'bar' }}>
        <TvSeasonPage {...props} />
      </TvStageContext.Provider>
      <LocationProbe />
    </MemoryRouter>,
  );
};

/** The posters of the wall (`data-tv-card` is what a stop wears on every TV screen). */
const tiles = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-tv-season-grid] [data-tv-card]'));

const focusedId = (): string | null =>
  document
    .querySelector<HTMLElement>('[data-tv-card][data-focused="true"]')
    ?.getAttribute('data-card-id') ?? null;

/**
 * Waits for the ring to stand on a stop.
 *
 * `useTvFocus` takes the screen's `initial` stop in an effect of the commit that paints the wall, so
 * the tiles can be in the DOM one tick before there is anything to press: a key that arrives in that
 * tick is buffered (never lost) and replayed after the assertion has already run, which is the
 * second measured flake — a ↓ that "did nothing" under a loaded machine. A remote-only screen has
 * no way to be used before the ring exists, so waiting for the stop is waiting for the precondition,
 * not retrying the assertion.
 */
const waitForRing = async (id?: string): Promise<void> => {
  await waitFor(() => {
    expect(focusedId()).not.toBeNull();
    if (id !== undefined) expect(focusedId()).toBe(id);
  });
};

const press = (key: string, keyCode?: number): void => {
  const target = document.activeElement ?? window;
  fireEvent.keyDown(target, keyCode === undefined ? { key } : { key, keyCode });
};

const pressAll = (...keys: string[]): void => {
  for (const key of keys) press(key);
};

beforeEach(() => {
  FakeIntersectionObserver.live = [];
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
  // Only `Date`: the lazy list's observers and timers stay real.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(SEASON_NOW);
});

afterEach(() => {
  resetPullRefreshViewport();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the season model', () => {
  it('names the three windows from the calendar and walks the last four past cours', () => {
    const now = new Date('2026-11-18T12:00:00-03:00');

    expect(seasonWindowFor('current', now)).toEqual({ season: 'FALL', year: 2026 });
    expect(seasonWindowFor('next', now)).toEqual({ season: 'WINTER', year: 2027 });
    expect(pastSeasonWindows(now)).toEqual([
      { season: 'SUMMER', year: 2026 },
      { season: 'SPRING', year: 2026 },
      { season: 'WINTER', year: 2026 },
      { season: 'FALL', year: 2025 },
    ]);
    expect(pastSeasonWindows(now)).toHaveLength(TV_SEASON_PAST_COUNT);
    // «passadas» opens on the most recent past cour, never on the current one.
    expect(seasonWindowFor('past', now)).toEqual({ season: 'SUMMER', year: 2026 });

    expect(seasonWindowLabel({ season: 'WINTER', year: 2027 })).toBe('Inverno de 2027');
    expect(windowKey({ season: 'FALL', year: 2026 })).toBe('FALL:2026');
    expect(sameWindow({ season: 'FALL', year: 2026 }, { season: 'FALL', year: 2026 })).toBe(true);
    expect(sameWindow({ season: 'FALL', year: 2026 }, { season: 'FALL', year: 2025 })).toBe(false);
  });

  it('never repeats an entry when two pages overlap, which AniList does while a cour shifts', () => {
    const first = cour(2);
    const merged = mergeEntries(first, [first[1] as AnimeMetadataDTO, anime({ anilistId: 2000 })]);

    expect(merged.map((entry) => entry.anilistId)).toEqual([1000, 1001, 2000]);
  });

  it('walks tabs → past chips → wall, and hands ↓ nowhere from the wall (there is no pager)', () => {
    const { tabs, past, grid } = TV_SEASON_STOP_ROWS;
    const withPasts = tvSeasonStopMap({ tiles: 12, pastCount: 4 });
    const withoutPasts = tvSeasonStopMap({ tiles: 12, pastCount: 0 });

    expect(withPasts.map((row) => row.count)).toEqual([3, 4, 12]);
    expect(moveOnStopMap({ row: tabs, index: 0 }, 'ArrowDown', withPasts, { columns: 6 })).toEqual({
      row: past,
      index: 0,
    });
    expect(moveOnStopMap({ row: past, index: 3 }, 'ArrowDown', withPasts, { columns: 6 })).toEqual({
      row: grid,
      index: 3,
    });
    // ↑ on the *first* line of the wall is the past chips, at the depth the viewer was on.
    expect(moveOnStopMap({ row: grid, index: 2 }, 'ArrowUp', withPasts, { columns: 6 })).toEqual({
      row: past,
      index: 2,
    });
    // A line above the first one is still the wall: ↑ walks lines before it leaves the row.
    expect(moveOnStopMap({ row: grid, index: 9 }, 'ArrowUp', withPasts, { columns: 6 })).toEqual({
      row: grid,
      index: 3,
    });
    // ↓ on the last line of the wall is the end of the list: nothing below, nothing to turn.
    expect(
      moveOnStopMap({ row: grid, index: 10 }, 'ArrowDown', withPasts, { columns: 6 }),
    ).toBeNull();

    // Without the past row ↓ from the tabs goes straight to the wall, and ↑ comes back to the tabs.
    expect(withoutPasts.map((row) => row.count)).toEqual([3, 0, 12]);
    expect(
      moveOnStopMap({ row: tabs, index: 1 }, 'ArrowDown', withoutPasts, { columns: 6 }),
    ).toEqual({
      row: grid,
      index: 1,
    });
    expect(moveOnStopMap({ row: grid, index: 0 }, 'ArrowUp', withoutPasts, { columns: 6 })).toEqual(
      {
        row: tabs,
        index: 0,
      },
    );
  });
});

describe('<TvSeasonPage /> — the lazy list', () => {
  it('paints every entry of the cour, whatever its status', async () => {
    stubApi({
      pages: {
        'FALL:2026': () => ({
          entries: [
            anime({ anilistId: 1, titleRomaji: 'Airing', status: 'RELEASING' }),
            anime({ anilistId: 2, titleRomaji: 'Finished', status: 'FINISHED' }),
            anime({ anilistId: 3, titleRomaji: 'Announced', status: 'NOT_YET_RELEASED' }),
          ],
          hasNext: false,
        }),
      },
    });
    renderSeason();

    await waitFor(() => expect(tiles()).toHaveLength(3));
    // T63 §4: the status filter is gone — a finished show AniList lists in the cour belongs to it.
    expect(screen.getByText('Finished')).toBeTruthy();
    expect(screen.getByText('Announced')).toBeTruthy();
    expect(screen.getByText(/Fim da temporada · 3 animes/u)).toBeTruthy();
  });

  it('asks the route its own maximum for page 1 and has no pager at all', async () => {
    const { seasonRequests } = stubApi({
      pages: { 'FALL:2026': () => ({ entries: cour(25), hasNext: false }) },
    });
    renderSeason({ gridColumns: 6 });

    await waitFor(() => expect(tiles()).toHaveLength(25));
    expect(seasonRequests[0]).toMatchObject({ page: 1, limit: TV_SEASON_LIMIT });
    expect(TV_SEASON_LIMIT).toBeGreaterThan(30);

    expect(screen.queryByText(/Página /u)).toBeNull();
    expect(document.querySelector('[data-card-id="pager:forward"]')).toBeNull();
    expect(document.querySelector('[data-card-id="pager:back"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Próxima' })).toBeNull();
  });

  it('loads the next page when the end of the list comes into view, exactly once', async () => {
    const { seasonRequests } = stubApi({
      pages: {
        'FALL:2026': (page) =>
          page === 1
            ? { entries: cour(50), hasNext: true }
            : {
                entries: cour(17, 'FINISHED').map((row, index) => ({
                  ...row,
                  anilistId: 2000 + index,
                })),
                hasNext: false,
              },
      },
    });
    renderSeason({ gridColumns: 6 });

    await waitFor(() => expect(tiles()).toHaveLength(50));
    // While there is more, the foot invites the viewer down instead of claiming the end.
    expect(document.querySelector('[data-tv-season-end]')).toBeNull();
    expect(document.querySelector('[data-tv-season-more]')).not.toBeNull();

    // Two triggers in the same tick (a scroll and a keypress) must cost one request.
    await scrollToEnd(2);

    await waitFor(() => expect(tiles()).toHaveLength(67));
    expect(seasonRequests.map((request) => request.page)).toEqual([1, 2]);
    await waitFor(() => expect(screen.getByText(/Fim da temporada · 67 animes/u)).toBeTruthy());
  });

  it('stops asking once the route says the cour is over', async () => {
    const { seasonRequests } = stubApi({
      pages: { 'FALL:2026': () => ({ entries: cour(10), hasNext: false }) },
    });
    renderSeason({ gridColumns: 6 });

    await waitFor(() => expect(tiles()).toHaveLength(10));
    expect(document.querySelector('[data-tv-season-end]')).not.toBeNull();

    await scrollToEnd(2);

    // Give the (would-be) requests a chance to land before asserting none did.
    await waitFor(() => expect(seasonRequests).toHaveLength(1));
    expect(tiles()).toHaveLength(10);
  });

  it('shows a loading card while the next page is in flight', async () => {
    stubApi({
      pages: {
        'FALL:2026': (page) =>
          page === 1
            ? { entries: cour(50), hasNext: true }
            : {
                entries: cour(5).map((row, index) => ({ ...row, anilistId: 7000 + index })),
                hasNext: false,
              },
      },
    });
    // A slow route for page 2 only: the answer is held until the test lets it go, so the loading
    // card has a frame to exist in. `fast` is the stub installed above, never `fetch` itself.
    const fast = globalThis.fetch;
    const answer = { release: null as null | ((value: StubPage) => void) };
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (!String(input).includes('page=2')) return fast(input, init);
        return new Promise<Response>((resolve) => {
          answer.release = (value: StubPage): void => {
            resolve(
              jsonResponse(value.entries, 200, {
                'x-season-has-next': value.hasNext ? 'true' : 'false',
              }),
            );
          };
        });
      }),
    );

    renderSeason({ gridColumns: 6 });
    await waitFor(() => expect(tiles()).toHaveLength(50));

    await scrollToEnd();
    await waitFor(() => expect(document.querySelector('[data-tv-season-loading]')).not.toBeNull());
    // The foot's wait is the mode's one loading block — the same mark, ring and announcement.
    const foot = document.querySelector('[data-tv-season-loading]');
    const footLoading = foot?.querySelector('[data-tv-loading]');
    expect(footLoading?.getAttribute('role')).toBe('status');
    expect(footLoading?.textContent).toContain('Carregando mais lançamentos');
    // Negative: the old loose line class is gone from the foot.
    expect(foot?.querySelector('.tv-season-loading')).toBeNull();

    answer.release?.({
      entries: cour(5).map((row, index) => ({ ...row, anilistId: 7000 + index })),
      hasNext: false,
    });
    await waitFor(() => expect(tiles()).toHaveLength(55));
    expect(document.querySelector('[data-tv-season-loading]')).toBeNull();
    expect(document.querySelector('[data-tv-season-end]')).not.toBeNull();
  });
});

describe('<TvSeasonPage /> — the windows', () => {
  it('offers current, next and the four past cours, and asks for the one selected', async () => {
    const now = new Date(SEASON_NOW);
    const current = seasonWindowFor('current', now);
    const next = seasonWindowFor('next', now);
    const pasts = pastSeasonWindows(now);
    const first = pasts[0] as { season: string; year: number };

    const { seasonRequests } = stubApi({
      pages: {
        [`${current.season}:${String(current.year)}`]: () => ({
          entries: [anime({ anilistId: 1, titleRomaji: 'Current Cour' })],
          hasNext: false,
        }),
        [`${next.season}:${String(next.year)}`]: () => ({
          entries: [anime({ anilistId: 2, titleRomaji: 'Next Cour' })],
          hasNext: false,
        }),
        [`${first.season}:${String(first.year)}`]: () => ({
          entries: [anime({ anilistId: 3, titleRomaji: 'Past Cour' })],
          hasNext: false,
        }),
      },
    });
    renderSeason();

    await waitFor(() => expect(tiles()).toHaveLength(1));
    expect(screen.getByText('Current Cour')).toBeTruthy();
    // The past chips only exist while «Temporadas passadas» is selected.
    expect(document.querySelector('[data-card-id="past:SUMMER:2026"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Próxima temporada' }));
    await waitFor(() => expect(screen.getByText('Next Cour')).toBeTruthy());
    expect(seasonRequests.at(-1)).toMatchObject({ season: next.season, year: next.year });

    fireEvent.click(screen.getByRole('button', { name: 'Temporadas passadas' }));
    await waitFor(() => expect(document.querySelector('.tv-season-pasts')).not.toBeNull());
    // Four chips, named by season and year, the most recent first.
    const chips = Array.from(
      document.querySelectorAll<HTMLElement>('.tv-season-pasts [data-tv-card]'),
    );
    expect(chips).toHaveLength(4);
    expect(chips[0]?.textContent).toBe(seasonWindowLabel(first as never));
    await waitFor(() => expect(screen.getByText('Past Cour')).toBeTruthy());
    expect(seasonRequests.at(-1)).toMatchObject({ season: first.season, year: first.year });

    // A different past cour is one chip away.
    fireEvent.click(chips[2] as HTMLElement);
    await waitFor(() =>
      expect(seasonRequests.at(-1)).toMatchObject({
        season: pasts[2]?.season,
        year: pasts[2]?.year,
      }),
    );
  });

  it("keeps each window's pages when the viewer walks away and comes back", async () => {
    const now = new Date(SEASON_NOW);
    const current = seasonWindowFor('current', now);
    const next = seasonWindowFor('next', now);
    const currentKey = `${current.season}:${String(current.year)}`;
    const nextKey = `${next.season}:${String(next.year)}`;

    const { seasonRequests } = stubApi({
      pages: {
        [currentKey]: (page) =>
          page === 1
            ? { entries: cour(50), hasNext: true }
            : {
                entries: cour(10).map((row, index) => ({ ...row, anilistId: 3000 + index })),
                hasNext: false,
              },
        [nextKey]: () => ({
          entries: [anime({ anilistId: 4000, titleRomaji: 'Next Cour' })],
          hasNext: false,
        }),
      },
    });
    renderSeason({ gridColumns: 6 });

    // Two pages of the current cour…
    await waitFor(() => expect(tiles()).toHaveLength(50));
    await scrollToEnd();
    await waitFor(() => expect(tiles()).toHaveLength(60));

    // …a trip to the next cour, and back.
    fireEvent.click(screen.getByRole('button', { name: 'Próxima temporada' }));
    await waitFor(() => expect(screen.getByText('Next Cour')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Temporada atual' }));
    await waitFor(() => expect(tiles()).toHaveLength(60));

    // The current cour kept both of its pages: no request was made for page 1 again.
    const currentRequests = seasonRequests.filter(
      (request) => `${request.season}:${String(request.year)}` === currentKey,
    );
    expect(currentRequests.map((request) => request.page)).toEqual([1, 2]);
    expect(screen.getByText(/Fim da temporada · 60 animes/u)).toBeTruthy();
  });

  it('remembers the scroll position of a window', async () => {
    const now = new Date(SEASON_NOW);
    const current = seasonWindowFor('current', now);
    const next = seasonWindowFor('next', now);

    stubApi({
      pages: {
        [`${current.season}:${String(current.year)}`]: () => ({
          entries: cour(30),
          hasNext: false,
        }),
        [`${next.season}:${String(next.year)}`]: () => ({
          entries: [anime({ anilistId: 4000, titleRomaji: 'Next Cour' })],
          hasNext: false,
        }),
      },
    });
    renderSeason({ gridColumns: 6 });
    await waitFor(() => expect(tiles()).toHaveLength(30));

    // jsdom has no layout: a data property stands in for the scroll offset of the scrollport.
    const section = document.querySelector<HTMLElement>('[data-tv-season]') as HTMLElement;
    Object.defineProperty(section, 'scrollTop', { value: 0, writable: true, configurable: true });
    section.scrollTop = 640;

    fireEvent.click(screen.getByRole('button', { name: 'Próxima temporada' }));
    await waitFor(() => expect(screen.getByText('Next Cour')).toBeTruthy());
    // A window the viewer has not scrolled opens at the top.
    expect(section.scrollTop).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Temporada atual' }));
    await waitFor(() => expect(tiles()).toHaveLength(30));
    expect(section.scrollTop).toBe(640);
  });
});

/**
 * The remote (T51 §3 follow-up, T63 §1): the lazy list has to work with five keys and no pointer.
 * Each test presses real `keydown`s on whatever has the focus, so the whole chain runs — the page's
 * capture listener, the ring in `useTvFocus`, the state change.
 */
describe('<TvSeasonPage /> — the remote', () => {
  it('loads the next page when the ring reaches the last tile', async () => {
    const { seasonRequests } = stubApi({
      pages: {
        'FALL:2026': (page) =>
          page === 1
            ? { entries: cour(12), hasNext: true }
            : { entries: [anime({ anilistId: 9001, titleRomaji: 'Page Two' })], hasNext: false },
      },
    });
    renderSeason({ gridColumns: 6 });

    await waitFor(() => expect(tiles()).toHaveLength(12));
    expect(seasonRequests).toHaveLength(1);
    await waitForRing('season:1000');

    // The ring is on the last tile of the page: that is the remote's "scroll to the end".
    pressAll(
      'ArrowDown',
      'ArrowDown',
      'ArrowRight',
      'ArrowRight',
      'ArrowRight',
      'ArrowRight',
      'ArrowRight',
    );
    await waitFor(() => expect(tiles()).toHaveLength(13));
    expect(screen.getByText('Page Two')).toBeTruthy();
    expect(seasonRequests.map((request) => request.page)).toEqual([1, 2]);
    // One request per arrival: walking back and forth over the last tile does not ask again.
    press('ArrowLeft');
    press('ArrowRight');
    await waitFor(() => expect(seasonRequests).toHaveLength(2));
  });

  it('walks tabs and past chips with the ring, and never reaches a pager', async () => {
    const { seasonRequests } = stubApi({
      pages: { '*': () => ({ entries: cour(3), hasNext: false }) },
    });
    renderSeason({ gridColumns: 3 });

    await waitFor(() => expect(tiles()).toHaveLength(3));
    await waitForRing('season:1000');

    press('ArrowUp');
    expect(focusedId()).toBe('tab:current');
    // The tab order is past → current → next (run anime-tracker-ui-v6, defeito 6): «próxima» is one
    // step right of «atual», and «passadas» is the first one, one step left.
    press('ArrowRight');
    expect(focusedId()).toBe('tab:next');
    pressAll('ArrowLeft', 'ArrowLeft');
    expect(focusedId()).toBe('tab:past');

    press('Enter');
    await waitFor(() => expect(document.querySelector('.tv-season-pasts')).not.toBeNull());
    // ↓ from the tabs lands on the past chips at the depth the ring was on (the first tab), and
    // they walk sideways.
    press('ArrowDown');
    expect(focusedId()).toBe('past:SUMMER:2026');
    press('ArrowRight');
    expect(focusedId()).toBe('past:SPRING:2026');
    // ↓ hands back to the wall where the viewer left it (the first poster), not at the chip depth.
    press('ArrowDown');
    expect(focusedId()).toBe('season:1000');

    // The wall's last line has nothing below it: no pager exists to catch the ring.
    pressAll('ArrowDown', 'ArrowDown');
    expect(focusedId()).toBe('season:1000');
    expect(document.querySelector('[data-card-id="pager:forward"]')).toBeNull();
    expect(seasonRequests.some((request) => request.season === 'SPRING')).toBe(false);
  });

  /**
   * Defeito 6 (run anime-tracker-ui-v6): a linha de abas e o anel obedecem ao calendário — passada,
   * atual, próxima. A abertura continua na atual (o índice 1); o que muda é para onde o `←`/`→` leva.
   */
  it('as abas pintam passada → atual → próxima e o anel anda nessa ordem, sem dar a volta', async () => {
    stubApi({ pages: { '*': () => ({ entries: cour(3), hasNext: false }) } });
    renderSeason({ gridColumns: 3 });

    await waitFor(() => expect(tiles()).toHaveLength(3));
    await waitForRing('season:1000');

    const tabIds = Array.from(document.querySelectorAll('[data-card-id^="tab:"]')).map((node) =>
      node.getAttribute('data-card-id'),
    );
    // Positiva: a sequência exata. Negativa: «atual» não é a primeira e «passada» não é a última.
    expect(tabIds).toEqual(['tab:past', 'tab:current', 'tab:next']);
    expect(tabIds[0]).not.toBe('tab:current');
    expect(tabIds[tabIds.length - 1]).not.toBe('tab:past');

    press('ArrowUp');
    expect(focusedId()).toBe('tab:current');
    press('ArrowLeft');
    expect(focusedId()).toBe('tab:past');
    expect(focusedId()).not.toBe('tab:next');
    pressAll('ArrowRight', 'ArrowRight');
    expect(focusedId()).toBe('tab:next');
    // Fim da linha: não dá a volta para a passada.
    press('ArrowRight');
    expect(focusedId()).toBe('tab:next');
    expect(focusedId()).not.toBe('tab:past');
  });

  it('não existe ação de «Adicionar»: → no fim da linha não abre botão nem escreve', async () => {
    const { calls } = stubApi({
      pages: { 'FALL:2026': () => ({ entries: cour(2), hasNext: false }) },
    });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(tiles()).toHaveLength(2));
    await waitForRing('season:1000');
    press('ArrowRight');
    expect(focusedId()).toBe('season:1001');

    // NEGATIVO: não há pill, nem stop de add, e → no fim da linha clampa no poster.
    press('ArrowRight');
    expect(document.querySelector('[data-tv-season-add]')).toBeNull();
    expect(document.querySelector('.tv-season-add')).toBeNull();
    expect(focusedId()).toBe('season:1001');

    press('Enter');
    expect(document.querySelector('[data-tv-season-add="1001"]')).toBeNull();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
    // OK no poster continua abrindo a prévia — o caminho de adicionar é outro.
    expect(screen.getByTestId('tv-location').textContent).toBe('/anilist/1001?tv=1');
  });

  it('does not paint a per-anime backdrop: focus follows the ring without a dynamic layer', async () => {
    stubApi({
      pages: {
        'FALL:2026': () => ({
          entries: [
            anime({
              anilistId: 1001,
              titleRomaji: 'Anime 0',
              bannerImage: 'https://img.invalid/season-b1.jpg',
              coverImage: 'https://img.invalid/season-c1.jpg',
            }),
            anime({
              anilistId: 1002,
              titleRomaji: 'Anime 1',
              bannerImage: 'https://img.invalid/season-b2.jpg',
              coverImage: 'https://img.invalid/season-c2.jpg',
            }),
          ],
          hasNext: false,
        }),
      },
    });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(focusedId()).toBe('season:1001'));
    // Spec 80: the focused poster's banner never becomes a page-background layer.
    expect(document.querySelector('.tv-focus-backdrop, .tv-season-backdrop')).toBeNull();
    expect(screen.queryByTestId('tv-season-focus-backdrop')).toBeNull();
    expect(document.querySelector('[style*="season-b1.jpg"], [style*="season-c1.jpg"]')).toBeNull();

    // DEPOIS: o anel anda e o foco acompanha o novo poster, sem backdrop dinâmico.
    press('ArrowRight');
    await waitFor(() => expect(focusedId()).toBe('season:1002'));
    expect(document.querySelector('.tv-focus-backdrop, .tv-season-backdrop')).toBeNull();
    expect(document.querySelector('[style*="season-b2.jpg"], [style*="season-c2.jpg"]')).toBeNull();

    // O anel sobe para a barra: foco transferido normalmente, nenhuma camada dinâmica entra.
    press('ArrowUp');
    await waitFor(() => expect(document.activeElement).not.toBeNull());
    expect(document.querySelector('.tv-focus-backdrop, .tv-season-backdrop')).toBeNull();
  });

  it('with the bar owning the ring, the wall and the tabs paint no control at all', async () => {
    stubApi({ pages: { 'FALL:2026': () => ({ entries: cour(3), hasNext: false }) } });
    renderSeasonWithBar({ gridColumns: 3 });

    await waitFor(() => expect(tiles()).toHaveLength(3));
    // The ring still takes its initial stop; the paint must not follow it while the bar owns it.
    await waitFor(() =>
      expect(document.querySelectorAll('[data-tv-card][data-focused="true"]').length).toBe(0),
    );
    expect(tiles().some((tile) => tile.getAttribute('data-focused') === 'true')).toBe(false);
    expect(document.querySelector('[data-card-id^="tab:"][data-focused="true"]')).toBeNull();
  });

  it('marks a tracked entry as «Na biblioteca» and offers no add button', async () => {
    stubApi({
      pages: { 'FALL:2026': () => ({ entries: cour(2), hasNext: false }) },
      library: [series({ id: 9, anilistId: 1000 })],
    });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(tiles()).toHaveLength(2));
    const tile = tiles()[0] as HTMLElement;
    expect(tile.getAttribute('data-owned')).toBe('true');
    expect(within(tile).getByText('Na biblioteca')).toBeTruthy();
    expect(document.querySelector('[data-tv-season-add="1000"]')).toBeNull();
  });

  it('opens the TV preview with OK on a poster', async () => {
    stubApi({ pages: { 'FALL:2026': () => ({ entries: cour(2), hasNext: false }) } });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(tiles()).toHaveLength(2));
    // "OK on a poster" needs the ring *on* the poster: the first stop is set in an effect of the
    // commit that paints the wall, and under load a press can land one tick before it (a press the
    // ring cannot attribute is buffered and replayed a tick later, on purpose).
    await waitForRing('season:1000');
    press('Enter');
    expect(screen.getByTestId('tv-location').textContent).toBe('/anilist/1000?tv=1');
  });

  it('leaves for the shelf on Escape and on the back key', async () => {
    stubApi({ pages: { 'FALL:2026': () => ({ entries: cour(2), hasNext: false }) } });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(tiles()).toHaveLength(2));
    press('Escape');
    expect(screen.getByTestId('tv-location').textContent).toBe('/?tv=1');
  });

  it('reads the same route for the back key, which arrives as keyCode 461', async () => {
    stubApi({ pages: { 'FALL:2026': () => ({ entries: cour(2), hasNext: false }) } });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(tiles()).toHaveLength(2));
    press('Unidentified', 461);
    expect(screen.getByTestId('tv-location').textContent).toBe('/?tv=1');
  });

  /*
   * S57 (run anideck-busca-voltar, Frente D): «Lançamentos» reached from the shelf returns
   * to the shelf on Voltar — the visited page below it in the stack (guard: the fixed
   * destination already landed there; the stack must keep landing there).
   */
  it('S57: voltar devolve a temporada à estante de onde foi acessada', async () => {
    stubApi({ pages: { 'FALL:2026': () => ({ entries: cour(2), hasNext: false }) } });
    function IrParaTemporada(): ReactElement {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate({ pathname: '/season', search: '?tv=1' })}>
          ir à temporada
        </button>
      );
    }
    render(
      <MemoryRouter initialEntries={['/?tv=1']}>
        <TvPageHistoryProvider>
          <Routes>
            <Route
              path="/"
              element={
                <div>
                  estante <IrParaTemporada />
                </div>
              }
            />
            <Route path="/season" element={<TvSeasonPage gridColumns={2} />} />
          </Routes>
          <LocationProbe />
        </TvPageHistoryProvider>
      </MemoryRouter>,
    );

    // ANTES: na estante; DURANTE: abre a temporada e aperta o voltar do controle.
    fireEvent.click(screen.getByRole('button', { name: 'ir à temporada' }));
    await waitFor(() => expect(tiles()).toHaveLength(2));
    expect(screen.getByTestId('tv-location').textContent).toBe('/season?tv=1');
    press('Unidentified', 461);

    // DEPOIS: a estante acessada, sem temporada montada.
    await waitFor(() => expect(screen.getByTestId('tv-location').textContent).toBe('/?tv=1'));
    expect(screen.getByText(/estante/)).toBeTruthy();
    expect(tiles()).toHaveLength(0);
  });
});

/**
 * T66 §1 — «Lançamentos» is a grid too, and its leftmost column belongs to the bar.
 *
 * The hand-over is the shell's: the wall says which line it was on, the bar takes the ring, and `↓`
 * on a bar item hands it back to that same line's first poster. Since the operator's decision the
 * navigation is the top bar — same stage counters, no rail.
 */
describe('← on the wall opens the bar (T66 §1)', () => {
  it('hands the ring to the bar and → comes back to the line it left from', async () => {
    stubApi({ pages: { '*': () => ({ entries: cour(7), hasNext: false }) } });

    render(
      <MemoryRouter initialEntries={['/season?tv=1']}>
        <TvShellPage>
          <TvSeasonPage gridColumns={3} />
        </TvShellPage>
      </MemoryRouter>,
    );

    await waitFor(() => expect(tiles()).toHaveLength(7));
    await waitForRing('season:1000');

    // Second line, first column.
    press('ArrowDown');
    expect(focusedId()).toBe('season:1003');

    press('ArrowLeft');

    const bar = document.querySelector('[data-tv-topnav]') as HTMLElement;
    /*
     * Run anime-tracker-ui-v6 (defeito 3, F1): entering the bar focuses the item of the **route** —
     * «Lançamentos» on this screen — not always the first one. The ring on the screen still plays
     * its part: `↓` hands it back to the line it left from.
     */
    const seasonItem = screen.getByRole('button', { name: 'Lançamentos' });
    expect(document.activeElement).toBe(seasonItem);
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Biblioteca' }));
    expect(bar).not.toBeNull();
    /*
     * Run anime-tracker-ui-v8 (defeito 3): the wall keeps its own stop, but paints **nothing** while
     * the bar owns the ring — the bar item is the only selected control on screen.
     */
    expect(focusedId()).toBeNull();
    expect(document.querySelectorAll('[data-tv-card][data-focused="true"]')).toHaveLength(0);

    fireEvent.keyDown(seasonItem, { key: 'ArrowDown' });

    expect(document.activeElement).toBe(tiles()[3]);
    expect(focusedId()).toBe('season:1003');
  });

  it('leaves the wall alone when the screen is rendered without a shell', async () => {
    stubApi({ pages: { '*': () => ({ entries: cour(7), hasNext: false }) } });
    renderSeason({ gridColumns: 3 });
    await waitFor(() => expect(tiles()).toHaveLength(7));
    await waitForRing('season:1000');

    press('ArrowDown');
    expect(focusedId()).toBe('season:1003');
    // No shell, no bar: the ring clamps on the left edge exactly as it always did.
    press('ArrowLeft');
    expect(focusedId()).toBe('season:1003');
    expect(document.activeElement).toBe(tiles()[3]);
  });

  /*
   * Run anime-tracker-ui-v3: a barra é a linha acima do cabeçalho, então `↑` nas abas também
   * entrega o anel a ela — antes deste teste o `↑` clampava e a barra era inalcançável pelo controle.
   */
  it('↑ nas abas também entrega o anel à barra', async () => {
    stubApi({ pages: { '*': () => ({ entries: cour(7), hasNext: false }) } });

    render(
      <MemoryRouter initialEntries={['/season?tv=1']}>
        <TvShellPage>
          <TvSeasonPage gridColumns={3} />
        </TvShellPage>
      </MemoryRouter>,
    );

    await waitFor(() => expect(tiles()).toHaveLength(7));
    await waitForRing('season:1000');

    // ANTES: a parede no primeiro poster; a barra pintada, sem o foco.
    const library = screen.getByRole('button', { name: 'Biblioteca' });
    const seasonItem = screen.getByRole('button', { name: 'Lançamentos' });
    expect(document.activeElement).toBe(tiles()[0]);

    // DURANTE: ↑ sobe para as abas, a primeira parada da tela.
    press('ArrowUp');
    await waitFor(() => expect(focusedId()).toBe('tab:current'));
    expect(document.activeElement).not.toBe(seasonItem);

    // DEPOIS: ↑ nas abas entrega o anel à barra, que abre no item da rota (run ui-v6, F1).
    press('ArrowUp');
    await waitFor(() => expect(document.activeElement).toBe(seasonItem));
    expect(document.activeElement).not.toBe(library);
    // v8 defeito 3: com a barra dona do anel, a tela não pinta nenhum controle.
    expect(focusedId()).toBeNull();

    // E ↓ devolve à mesma parada da tela.
    fireEvent.keyDown(seasonItem, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        document.querySelector<HTMLElement>('[data-card-id="tab:current"]'),
      ),
    );
    expect(focusedId()).toBe('tab:current');
  });
});

/**
 * O verde do accent saiu de /season (run anime-tracker-ui-v6, defeito 5): item, aba e botão de
 * ação vestem a marca — gradiente de 3 px para foco, `--tv-brand-grad` com a tinta da página para o
 * estado ativo. A folha é lida como escrita (jsdom não resolve `var()`), e a folha inteira não pode
 * citar o token antigo.
 */
const SEASON_CSS = ['src/tv/tvSeason.css', 'apps/web/src/tv/tvSeason.css']
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));

const seasonCss = (): string => (SEASON_CSS === undefined ? '' : readFileSync(SEASON_CSS, 'utf8'));

/** The `{ … }` of one top-level rule, the same reader the series suite uses. */
const seasonRule = (selector: string): string => {
  const source = seasonCss();
  const start = source.indexOf(`${selector} {`);
  if (start < 0) return '';
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let at = open; at < source.length; at += 1) {
    if (source[at] === '{') depth += 1;
    else if (source[at] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, at + 1);
    }
  }
  return '';
};

describe('o verde do accent saiu da temporada (run anime-tracker-ui-v6, defeito 5)', () => {
  it('nenhuma regra da folha da temporada cita o accent', () => {
    const source = seasonCss();
    expect(source.length).toBeGreaterThan(0);
    expect(source).not.toMatch(/var\(--accent\b/);
    expect(source).not.toMatch(/#00c9a7/i);
  });

  it('a aba ativa veste o gradiente da marca, com a tinta da página', () => {
    const tab = seasonRule("[data-tv-season] .tv-season-tab[data-active='true']");
    expect(tab).toMatch(/background:\s*var\(--tv-brand-grad\)/);
    expect(tab).toMatch(/color:\s*var\(--tv-night\)/);
    expect(tab).not.toMatch(/var\(--accent\b/);
  });
});

/**
 * Run anime-tracker-ui-v8, defeito 4: no card de anime o anel, o zoom e a sombra são da **imagem**
 * da capa. Isto substitui a regra do v7 (anel no card inteiro): título e meta ficam fora do anel,
 * sem escala e sem sombra no card.
 */
describe('o anel da temporada é da capa, não do card inteiro (run anime-tracker-ui-v8, defeito 4)', () => {
  it('o `.tv-tile` focado não escala nem sombreia', () => {
    const tile = seasonRule("[data-tv-season] .tv-tile[data-focused='true']");
    expect(tile).not.toMatch(/transform:\s*scale/);
    expect(tile).toMatch(/transform:\s*none/);
    expect(tile).toMatch(/box-shadow:\s*none/);
  });

  it('o anel e o zoom vivem no `.tv-tile-thumb`', () => {
    const thumb = seasonRule("[data-tv-season] .tv-tile[data-focused='true'] .tv-tile-thumb");
    expect(thumb).toMatch(/transform:\s*scale\(1\.06\)/);
    expect(thumb).not.toMatch(/rgb\(255 77 141 \/ 45%\)/);
    expect(thumb).not.toMatch(/rgb\(255 154 61 \/ 30%\)/);
  });

  it('o card não pinta anel próprio nem desliga a banda do thumb', () => {
    // As duas regras do v7 (anel em `.tv-tile::before` e banda do thumb desligada) deixaram de existir.
    expect(seasonRule("[data-tv-season] .tv-tile[data-focused='true']::before")).toBe('');
    expect(
      seasonRule(
        "[data-tv-season] .tv-season-slot .tv-tile[data-focused='true'] .tv-tile-thumb::before",
      ),
    ).toBe('');
  });

  it('não sobra nenhuma regra da pill «Adicionar» na folha da temporada', () => {
    expect(seasonCss()).not.toMatch(/\.tv-season-add/);
  });

  it('a aba focada usa o raio do próprio botão', () => {
    const ring = seasonRule("[data-tv-season] .tv-season-tab[data-focused='true']::before");
    expect(ring).toMatch(/border-radius:\s*inherit/);
    expect(ring).not.toMatch(/border-radius:\s*\d/);
  });
});

describe('spec 83 — pull-to-refresh de lançamentos', () => {
  it('refaz a primeira página da janela ativa ao soltar o gesto', async () => {
    setMobileViewportForPullRefresh();
    const { seasonRequests } = stubApi({
      pages: { '*': () => ({ entries: cour(3), hasNext: false }) },
    });
    render(
      <MemoryRouter initialEntries={['/season?tv=1']}>
        <TvRefreshProvider>
          <TvSeasonPage gridColumns={2} />
        </TvRefreshProvider>
      </MemoryRouter>,
    );

    const region = await screen.findByRole('region', { name: 'Lançamentos' });
    await waitFor(() => expect(seasonRequests).toHaveLength(1));
    await waitFor(() =>
      expect(document.querySelectorAll('[data-tv-season] [data-tv-card]').length).toBeGreaterThan(
        0,
      ),
    );
    const first = seasonRequests[0]!;

    pullToRefreshForTests(region);

    await waitFor(() => expect(seasonRequests).toHaveLength(2));
    expect(seasonRequests[1]).toMatchObject({
      season: first.season,
      year: first.year,
      page: 1,
    });
  });
});
