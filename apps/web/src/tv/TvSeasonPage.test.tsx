import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnimeMetadataDTO, SeriesDTO } from '../api/types';
import {
  TV_SEASON_LIMIT,
  TV_SEASON_PAGE_SIZE,
  TvSeasonPage,
  pageOf,
  seasonEntries,
  seasonWindowFor,
  seasonWindowLabel,
} from './TvSeasonPage';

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

const renderSeason = (): void => {
  render(
    <MemoryRouter initialEntries={['/tv/season?tv=1']}>
      <TvSeasonPage />
      <LocationProbe />
    </MemoryRouter>,
  );
};

const tiles = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-tv-card]'));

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
