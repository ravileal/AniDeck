import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnimeMetadataDTO, SeriesDTO } from '../api/types';
import {
  TV_SEASON_LIMIT,
  TV_SEASON_PAGE_SIZE,
  TV_SEASON_STOP_ROWS,
  TvSeasonPage,
  pageOf,
  seasonEntries,
  seasonWindowFor,
  seasonWindowLabel,
  tvSeasonStopMap,
} from './TvSeasonPage';
import { moveOnStopMap } from './useTvFocus';

/**
 * T51 §3 — «Lançamentos» is the cour, not the library.
 *
 * The screen the viewer asked for: the current season's entries **whether or not** the tracker has
 * them, a toggle for the next cour, and an add verb that only the untracked entries carry. The two
 * hard rules proven here are the ones in the spec's acceptance: an entry that is not in the library
 * is painted (with "Adicionar"), and an entry that is already tracked is visually distinct and has
 * no add button at all. The list is never cut at twenty either: the route is asked for its own
 * maximum and the screen pages through it.
 */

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
  ...overrides,
});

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
  createdAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

interface RequestRecord {
  url: string;
  method: string;
  body: string | null;
}

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

interface Stub {
  season?: readonly AnimeMetadataDTO[];
  seasons?: Readonly<Record<string, readonly AnimeMetadataDTO[]>>;
  library?: readonly SeriesDTO[];
  add?: () => Response;
}

const stubApi = (stub: Stub): { calls: RequestRecord[] } => {
  const calls: RequestRecord[] = [];
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : null });

    if (url.startsWith('/api/v1/metadata/season')) {
      const season = new URL(url, 'http://tv.invalid').searchParams.get('season') ?? '';
      return Promise.resolve(jsonResponse(stub.seasons?.[season] ?? stub.season ?? []));
    }
    if (url === '/api/v1/series' && method === 'GET') {
      return Promise.resolve(jsonResponse(stub.library ?? []));
    }
    if (url === '/api/v1/series' && method === 'POST') {
      return Promise.resolve(stub.add?.() ?? jsonResponse({}, 201));
    }
    return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
  });
  vi.stubGlobal('fetch', mock);
  return { calls };
};

const LocationProbe = (): ReactElement => {
  const location = useLocation();
  return <span data-testid="tv-location">{`${location.pathname}${location.search}`}</span>;
};

const renderSeason = (props: { gridColumns?: number } = {}): void => {
  render(
    <MemoryRouter initialEntries={['/tv/season?tv=1']}>
      <TvSeasonPage {...props} />
      <LocationProbe />
    </MemoryRouter>,
  );
};

/**
 * The posters of the current page — scoped to the wall, because the header's tabs and the pager's
 * buttons are stops of the ring too (`data-tv-card` is what a stop wears on every TV screen).
 */
const tiles = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-tv-season-grid] [data-tv-card]'));

/** The stop the ring is painting right now, by card id (`null` when nothing is focused). */
const focusedId = (): string | null =>
  document
    .querySelector<HTMLElement>('[data-tv-card][data-focused="true"]')
    ?.getAttribute('data-card-id') ?? null;

/**
 * One press of the remote, delivered where a real one lands: on the element that has the focus, so
 * the event travels through the page (capture listener included) exactly as it does on a television.
 * `keyCode` is for the webOS back key, which arrives with no `key` at all.
 */
const press = (key: string, keyCode?: number): void => {
  const target = document.activeElement ?? window;
  fireEvent.keyDown(target, keyCode === undefined ? { key } : { key, keyCode });
};

/** Several presses in a row, which is what a viewer actually does. */
const pressAll = (...keys: string[]): void => {
  for (const key of keys) press(key);
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the season model', () => {
  it('keeps only what is on air in the current cour, and everything in the next one', () => {
    const entries = [
      anime({ anilistId: 1, status: 'RELEASING' }),
      anime({ anilistId: 2, status: 'FINISHED' }),
      anime({ anilistId: 3, status: 'NOT_YET_RELEASED' }),
    ];

    expect(seasonEntries('current', entries).map((entry) => entry.anilistId)).toEqual([1]);
    expect(seasonEntries('next', entries).map((entry) => entry.anilistId)).toEqual([1, 2, 3]);
  });

  it('reads the calendar, never a stored show year', () => {
    const july = new Date('2026-07-15T12:00:00-03:00');
    expect(seasonWindowFor('current', july)).toEqual({ season: 'SUMMER', year: 2026 });
    expect(seasonWindowFor('next', july)).toEqual({ season: 'FALL', year: 2026 });
    // The route's own vocabulary: Jan–Mar is WINTER, so a January visit names the winter cour.
    expect(
      seasonWindowLabel(seasonWindowFor('current', new Date('2026-01-15T12:00:00-03:00'))),
    ).toBe('Inverno de 2026');
    // FALL wraps into WINTER of the following year.
    expect(seasonWindowFor('next', new Date('2026-11-20T12:00:00-03:00'))).toEqual({
      season: 'WINTER',
      year: 2027,
    });
  });

  it('pages a long list and clamps a page that no longer exists', () => {
    const entries = Array.from({ length: 25 }, (_, index) => index);
    expect(pageOf(entries, 0)).toHaveLength(TV_SEASON_PAGE_SIZE);
    expect(pageOf(entries, 1)[0]).toBe(TV_SEASON_PAGE_SIZE);
    expect(pageOf(entries, 9)).toHaveLength(25 - 2 * TV_SEASON_PAGE_SIZE);
  });
});

describe('<TvSeasonPage /> — Lançamentos', () => {
  it('paints an entry that is not in the library, with the add verb', async () => {
    stubApi({ season: [anime()], library: [] });
    renderSeason();

    await waitFor(() => expect(tiles()).toHaveLength(1));
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();
    // The entry is not tracked, so it carries the one extra verb.
    const add = screen.getByRole('button', { name: 'Adicionar Yagate Kimi ni Naru à biblioteca' });
    expect(add.textContent).toBe('Adicionar');
    expect(document.querySelector('[data-tv-season-owned]')).toBeNull();
  });

  it('marks a tracked entry as «Na biblioteca» and offers no add button', async () => {
    stubApi({ season: [anime()], library: [series()] });
    renderSeason();

    await waitFor(() => expect(tiles()).toHaveLength(1));
    const tile = tiles()[0] as HTMLElement;
    expect(tile.getAttribute('data-owned')).toBe('true');
    expect(within(tile).getByText('Na biblioteca')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Adicionar / })).toBeNull();
  });

  it('adds with the future mode and drops the button when the api answers', async () => {
    const { calls } = stubApi({ season: [anime()], library: [] });
    renderSeason();

    await waitFor(() => expect(tiles()).toHaveLength(1));
    fireEvent.click(
      screen.getByRole('button', { name: 'Adicionar Yagate Kimi ni Naru à biblioteca' }),
    );

    await waitFor(() => expect(screen.queryByRole('button', { name: /^Adicionar / })).toBeNull());
    const posted = calls.filter((call) => call.method === 'POST');
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe('/api/v1/series');
    expect(posted[0]?.body).toContain('"mode":"future"');
    // The cover still says the entry is tracked now.
    expect(screen.getByText('Na biblioteca')).toBeTruthy();
  });

  it('asks for the route maximum and pages through the whole list', async () => {
    const season = Array.from({ length: 25 }, (_, index) =>
      anime({ anilistId: 1000 + index, titleRomaji: `Anime ${index}` }),
    );
    const { calls } = stubApi({ season, library: [] });
    renderSeason();

    await waitFor(() => expect(tiles()).toHaveLength(TV_SEASON_PAGE_SIZE));
    const url = calls.find((call) => call.url.startsWith('/api/v1/metadata/season'))?.url ?? '';
    expect(url).toContain(`limit=${TV_SEASON_LIMIT}`);
    // Not cut at twenty: the api's own ceiling is asked for, and every page is reachable.
    expect(TV_SEASON_LIMIT).toBeGreaterThan(20);

    expect(screen.getByText('Página 1 de 3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    await waitFor(() => expect(tiles()[0]?.getAttribute('data-card-id')).toBe('season:1012'));

    fireEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    await waitFor(() => expect(tiles()).toHaveLength(1));
    expect(screen.getByText('Página 3 de 3')).toBeTruthy();
  });

  it('toggles to the next cour and asks the route for that window', async () => {
    const now = new Date();
    const window = seasonWindowFor('next', now);
    const { calls } = stubApi({
      seasons: {
        [window.season]: [
          anime({ anilistId: 2001, titleRomaji: 'Next Cour Show', status: 'NOT_YET_RELEASED' }),
        ],
      },
      library: [],
    });
    renderSeason();

    await waitFor(() => expect(tiles()).toHaveLength(0));
    fireEvent.click(screen.getByRole('button', { name: 'Próxima temporada' }));

    await waitFor(() => expect(tiles()).toHaveLength(1));
    expect(screen.getByText('Next Cour Show')).toBeTruthy();
    const last = calls.filter((call) => call.url.startsWith('/api/v1/metadata/season')).pop();
    expect(last?.url).toContain(`season=${window.season}`);
    expect(last?.url).toContain(`year=${window.year}`);
  });

  it('opens the TV preview, never the desktop page', async () => {
    stubApi({ season: [anime()], library: [] });
    renderSeason();

    await waitFor(() => expect(tiles()).toHaveLength(1));
    fireEvent.click(tiles()[0] as HTMLElement);

    expect(screen.getByTestId('tv-location').textContent).toBe('/tv/anilist/101573?tv=1');
  });
});

/**
 * The remote (T51 §3 follow-up): the screen had none.
 *
 * Everything above proves the screen with a pointer and with the api; these prove it with the five
 * keys a television actually has. Each test presses real `keydown`s on whatever has the focus, so
 * the whole chain runs — the page's capture listener, the ring in `useTvFocus`, the state change —
 * and the assertion is the two things a viewer sees: `data-focused` (the accent border) and
 * `document.activeElement` (where the browser thinks the focus is).
 */
describe('<TvSeasonPage /> — the remote', () => {
  const cour = (count: number): AnimeMetadataDTO[] =>
    Array.from({ length: count }, (_, index) =>
      anime({ anilistId: 1000 + index, titleRomaji: `Anime ${index}` }),
    );

  it('opens on the first poster and walks header, wall and pager', async () => {
    stubApi({ season: cour(25), library: [] });
    renderSeason({ gridColumns: 6 });

    await waitFor(() => expect(tiles()).toHaveLength(12));
    // A remote cannot click: the screen opens with the ring already on the first entry of the cour.
    expect(focusedId()).toBe('season:1000');
    expect(document.activeElement).toBe(tiles()[0]);

    // ←/→ walk the line, and clamp at its ends instead of wrapping to the line above/below.
    press('ArrowRight');
    expect(focusedId()).toBe('season:1001');
    expect(document.activeElement).toBe(tiles()[1]);
    press('ArrowLeft');
    press('ArrowLeft');
    expect(focusedId()).toBe('season:1000');
    for (let step = 0; step < 5; step += 1) press('ArrowRight');
    expect(focusedId()).toBe('season:1005');
    // The sixth poster is the end of the line: → there steps into the tile's own action, and ←
    // puts the ring back on the poster.
    press('ArrowRight');
    expect(focusedId()).toBe('season:1005');
    expect(document.querySelector('[data-tv-season-add][data-focused="true"]')).not.toBeNull();
    press('ArrowLeft');
    expect(document.querySelector('[data-tv-season-add][data-focused="true"]')).toBeNull();
    for (let step = 0; step < 5; step += 1) press('ArrowLeft');
    expect(focusedId()).toBe('season:1000');

    // ↓ changes line by the *measured* column count (six at 1080p), ↑ comes back to the same stop.
    press('ArrowDown');
    expect(focusedId()).toBe('season:1006');
    expect(document.activeElement).toBe(tiles()[6]);
    press('ArrowUp');
    expect(focusedId()).toBe('season:1000');

    // ↑ on the first line is the tabs; they walk sideways and ↓ hands the wall back where it was.
    press('ArrowUp');
    expect(focusedId()).toBe('tab:current');
    press('ArrowRight');
    expect(focusedId()).toBe('tab:next');
    press('ArrowUp');
    expect(focusedId()).toBe('tab:next');
    press('ArrowDown');
    expect(focusedId()).toBe('season:1000');

    // ↓ on the last line is the pager — a page a remote cannot turn is a page it cannot reach.
    press('ArrowDown');
    expect(focusedId()).toBe('season:1006');
    press('ArrowDown');
    expect(focusedId()).toBe('pager:back');
    press('ArrowRight');
    expect(focusedId()).toBe('pager:forward');

    press('Enter');
    await waitFor(() => expect(screen.getByText('Página 2 de 3')).toBeTruthy());
    expect(tiles()[0]?.getAttribute('data-card-id')).toBe('season:1012');
    // The ring stays on the verb that turned the page, so a second OK turns it again.
    expect(focusedId()).toBe('pager:forward');
    press('Enter');
    await waitFor(() => expect(screen.getByText('Página 3 de 3')).toBeTruthy());
    expect(tiles()[0]?.getAttribute('data-card-id')).toBe('season:1024');
  });

  it('has no pager stop on a single page: ↓ on the last line clamps', async () => {
    stubApi({ season: cour(3), library: [] });
    renderSeason({ gridColumns: 3 });

    await waitFor(() => expect(tiles()).toHaveLength(3));
    pressAll('ArrowRight', 'ArrowRight');
    expect(focusedId()).toBe('season:1002');
    press('ArrowDown');
    // The single line is the wall's last line and the pager does not exist.
    expect(focusedId()).toBe('season:1002');
    expect(document.querySelector('[data-card-id="pager:forward"]')).toBeNull();
  });

  it('steps into the add action from the end of a line and adds with OK', async () => {
    const { calls } = stubApi({ season: cour(2), library: [] });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(tiles()).toHaveLength(2));
    press('ArrowRight');
    expect(focusedId()).toBe('season:1001');

    // The line is over: the next press enters the verb that lives inside the tile.
    press('ArrowRight');
    expect(focusedId()).toBe('season:1001');
    const action = document.querySelector<HTMLElement>('[data-tv-season-add][data-focused="true"]');
    expect(action).not.toBeNull();
    expect(action?.getAttribute('aria-label')).toBe('Adicionar Anime 1 à biblioteca');

    press('Enter');
    // The tile that was added loses its verb; the other one keeps it. Nothing navigated.
    await waitFor(() => expect(document.querySelector('[data-tv-season-add="1001"]')).toBeNull());
    expect(document.querySelector('[data-tv-season-add="1000"]')).not.toBeNull();
    expect(screen.getByTestId('tv-location').textContent).toBe('/tv/season?tv=1');
    const posted = calls.filter((call) => call.method === 'POST');
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe('/api/v1/series');
    expect(posted[0]?.body).toContain('"mode":"future"');
    // The badge is back on the cover, and the poster kept the ring — OK never opened the preview.
    expect(screen.getByText('Na biblioteca')).toBeTruthy();
    expect(focusedId()).toBe('season:1001');
  });

  it('comes back out of the add action with ←, without adding anything', async () => {
    const { calls } = stubApi({ season: cour(2), library: [] });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(tiles()).toHaveLength(2));
    pressAll('ArrowRight', 'ArrowRight');
    expect(document.querySelector('[data-tv-season-add][data-focused="true"]')).not.toBeNull();

    press('ArrowLeft');
    expect(document.querySelector('[data-tv-season-add][data-focused="true"]')).toBeNull();
    expect(focusedId()).toBe('season:1001');
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('offers no add stop on a tracked entry, so → stays on the line', async () => {
    stubApi({
      season: cour(2),
      library: [series({ id: 9, anilistId: 1000 }), series({ id: 10, anilistId: 1001 })],
    });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(tiles()).toHaveLength(2));
    pressAll('ArrowRight', 'ArrowRight');
    // Both entries are in the library: there is no action to step into, and the line ends here.
    expect(focusedId()).toBe('season:1001');
    expect(document.querySelector('[data-tv-season-add]')).toBeNull();
  });

  it('switches the cour with OK on the header and asks for that window', async () => {
    const next = seasonWindowFor('next', new Date());
    const { calls } = stubApi({
      seasons: { [next.season]: [anime({ anilistId: 2001, titleRomaji: 'Next Cour Show' })] },
      library: [],
    });
    renderSeason();

    await waitFor(() => expect(tiles()).toHaveLength(0));
    // No poster yet: the ring parks on the tab the viewer is on, so the header is still usable.
    expect(focusedId()).toBe('tab:current');
    press('ArrowRight');
    expect(focusedId()).toBe('tab:next');
    press('Enter');

    await waitFor(() => expect(tiles()).toHaveLength(1));
    expect(screen.getByText('Next Cour Show')).toBeTruthy();
    const last = calls.filter((call) => call.url.startsWith('/api/v1/metadata/season')).pop();
    expect(last?.url).toContain(`season=${next.season}`);
    expect(last?.url).toContain(`year=${next.year}`);
  });

  it('opens the preview with OK on a poster', async () => {
    stubApi({ season: cour(2), library: [] });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(tiles()).toHaveLength(2));
    press('Enter');
    expect(screen.getByTestId('tv-location').textContent).toBe('/tv/anilist/1000?tv=1');
  });

  it('leaves for the shelf on Escape', async () => {
    stubApi({ season: cour(2), library: [] });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(tiles()).toHaveLength(2));
    press('Escape');
    expect(screen.getByTestId('tv-location').textContent).toBe('/tv?tv=1');
  });

  it('reads the same route for the back key, which arrives as keyCode 461', async () => {
    stubApi({ season: cour(2), library: [] });
    renderSeason({ gridColumns: 2 });

    await waitFor(() => expect(tiles()).toHaveLength(2));
    press('Unidentified', 461);
    expect(screen.getByTestId('tv-location').textContent).toBe('/tv?tv=1');
  });
});

describe('the stop map of the season', () => {
  const { tabs, grid, pager } = TV_SEASON_STOP_ROWS;

  it('walks the wall in lines and hands ↓ to the pager only when the cour has one', () => {
    const single = tvSeasonStopMap(4, 0);
    expect(moveOnStopMap({ row: grid, index: 0 }, 'ArrowRight', single, new Map(), 4)).toEqual({
      row: grid,
      index: 1,
    });
    // The end of the line is the end of the wall: nothing wraps, nothing falls off.
    expect(moveOnStopMap({ row: grid, index: 3 }, 'ArrowRight', single, new Map(), 4)).toBeNull();
    expect(moveOnStopMap({ row: grid, index: 3 }, 'ArrowDown', single, new Map(), 4)).toBeNull();
    expect(moveOnStopMap({ row: grid, index: 0 }, 'ArrowUp', single, new Map(), 4)).toEqual({
      row: tabs,
      index: 0,
    });

    const paged = tvSeasonStopMap(12, 2);
    // ↓ on the last line is the pager, at the depth the viewer was (clamped to its two stops).
    expect(moveOnStopMap({ row: grid, index: 6 }, 'ArrowDown', paged, new Map(), 6)).toEqual({
      row: pager,
      index: 0,
    });
    expect(moveOnStopMap({ row: grid, index: 11 }, 'ArrowDown', paged, new Map(), 6)).toEqual({
      row: pager,
      index: 1,
    });
    expect(moveOnStopMap({ row: grid, index: 4 }, 'ArrowUp', paged, new Map(), 6)).toEqual({
      row: tabs,
      index: 1,
    });
    expect(moveOnStopMap({ row: pager, index: 1 }, 'ArrowUp', paged, new Map(), 6)?.row).toBe(grid);
    expect(moveOnStopMap({ row: pager, index: 1 }, 'ArrowDown', paged, new Map(), 6)).toBeNull();
  });
});
