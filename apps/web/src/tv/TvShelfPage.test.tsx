import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnimeMetadataDTO, ConfigDTO, EpisodeDTO, SeriesDTO } from '../api/types';
import { App } from '../App';
import {
  RECENT_FUTURE_DAYS,
  RECENT_PAST_DAYS,
  SEARCH_DEBOUNCE_MS,
  TvShelfPage,
  buildSections,
  continueCard,
  continueEpisodeOf,
  dayDistanceLabel,
  episodeCode,
  libraryCard,
  recentHitOf,
  remainingLabel,
  watchedPercent,
} from './TvShelfPage';
import type { TvEpisode, TvSeriesSummary } from './tvSeriesApi';
import { TV_SHELF_FOCUS, tvFocusMemory } from './tvFocusMemory';

/**
 * T37/F5 acceptance for `/tv` (S3 — the home as a vertical list).
 *
 * The screen the viewer asked for: a column of cards, «Lançando recentemente» above «Continuar
 * assistindo» above the whole library, a search field on top that adds through the api's own
 * `POST /api/v1/series`, and no app title bar nor «Sua estante» heading. The remote path is tested
 * as keys pressed on `window` — the same events the TV sends — because the ring is the page's own
 * code and `document.activeElement` is what a viewer actually sees move.
 */

const CONFIG: ConfigDTO = {
  libraryPath: '/animes',
  downloadsPath: '/downloads',
  hubUrl: 'http://127.0.0.1:8095',
  importMode: 'copy',
  version: '0.1.0',
  indexers: ['nyaa'],
};

const HOUR_MS = 3_600_000;

/** An ISO instant `hours` away from now (negative is the past). */
const hoursFromNow = (hours: number): string =>
  new Date(Date.now() + hours * HOUR_MS).toISOString();

/** The same, anchored on an explicit instant: the pure tests state their own clock. */
const hoursFrom = (now: number, hours: number): string =>
  new Date(now + hours * HOUR_MS).toISOString();

const series = (overrides: Partial<TvSeriesSummary> = {}): TvSeriesSummary => ({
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
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: 'https://img.invalid/cover-9.jpg',
  bannerImage: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

const episode = (overrides: Partial<TvEpisode> = {}): TvEpisode => ({
  id: 100,
  seriesId: 9,
  season: 1,
  number: 1,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: true,
  aired: true,
  status: 'imported',
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
  ...overrides,
});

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
  status: 'FINISHED',
  coverImage: 'https://img.invalid/search-cover.jpg',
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
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }) as unknown as Response;

interface ApiStub {
  series?: SeriesDTO[] | TvSeriesSummary[];
  episodes?: Readonly<Record<number, readonly EpisodeDTO[]>>;
  search?: readonly AnimeMetadataDTO[];
  add?: () => Response;
  config?: ConfigDTO;
}

/**
 * One `fetch` for the whole page: every URL the home is allowed to call is listed here, and an
 * unlisted one fails loudly — a request the screen makes by accident must not be silent.
 */
const stubApi = (stub: ApiStub): { calls: RequestRecord[] } => {
  const calls: RequestRecord[] = [];
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : null });

    if (url === '/config') return Promise.resolve(jsonResponse(stub.config ?? CONFIG));
    if (url === '/api/v1/series' && method === 'GET') {
      return Promise.resolve(jsonResponse(stub.series ?? []));
    }
    if (url === '/api/v1/series' && method === 'POST') {
      return Promise.resolve(stub.add?.() ?? jsonResponse({}, 201));
    }
    const episodes = /^\/api\/v1\/series\/(\d+)\/episodes$/.exec(url);
    if (episodes !== null) {
      const id = Number(episodes[1]);
      return Promise.resolve(jsonResponse(stub.episodes?.[id] ?? []));
    }
    if (url.startsWith('/api/v1/metadata/search')) {
      return Promise.resolve(jsonResponse(stub.search ?? []));
    }
    return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
  });
  vi.stubGlobal('fetch', mock);
  return { calls };
};

const LocationProbe = (): ReactElement => {
  const location = useLocation();
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>;
};

const renderHome = (gridColumns?: number): void => {
  render(
    <MemoryRouter initialEntries={['/tv?tv=1']}>
      <TvShelfPage gridColumns={gridColumns} />
      <LocationProbe />
    </MemoryRouter>,
  );
};

/** The section names in the order the page painted them. */
const sectionNames = (): string[] =>
  Array.from(document.querySelectorAll<HTMLElement>('.tv-home-section')).map(
    (element) => element.getAttribute('aria-label') ?? '',
  );

const section = (name: string): HTMLElement => screen.getByRole('region', { name });

const cards = (name: string): HTMLElement[] =>
  Array.from(section(name).querySelectorAll<HTMLElement>('[data-tv-card]'));

const focusedCard = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]');

/** Waits for the page to reach its final shape — the sections arrive after the library does. */
const settled = async (names: readonly string[]): Promise<void> => {
  await waitFor(() => expect(sectionNames()).toEqual([...names]));
};

const key = (name: string): void => {
  fireEvent.keyDown(window, { key: name });
};

beforeEach(() => {
  try {
    window.sessionStorage.clear();
  } catch {
    // Storage off: nothing to clear and nothing the screen depends on.
  }
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // A stylesheet a test injected lives in `head`, which `cleanup()` does not touch.
  for (const injected of Array.from(document.head.querySelectorAll('style[data-test-css]'))) {
    injected.remove();
  }
});

/**
 * The 10-foot sheet as written, for the assertions that are about the paint, not about the DOM.
 *
 * `import.meta.url` is the vite dev URL under jsdom, not a `file:` one, so the path is resolved from
 * the test's working directory (`apps/web` when vitest runs, or the repo root if it is invoked by
 * hand) and the first one that exists wins.
 */
const CSS_PATH = ['src/tv/tv.css', 'apps/web/src/tv/tv.css']
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));

const tvCss = (): string => (CSS_PATH === undefined ? '' : readFileSync(CSS_PATH, 'utf8'));

/** One CSS block starting at the `{` at `open`, braces balanced. */
const blockAt = (source: string, open: number): string => {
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

/** The declarations of one top-level rule: `.tv-home-grid { … }`. */
const cssRule = (selector: string): string => {
  const source = tvCss();
  const start = source.indexOf(`${selector} {`);
  if (start < 0) return '';
  return blockAt(source, source.indexOf('{', start));
};

/** The `@media (max-width: Npx)` block that carries `selector` — the sheet has more than one. */
const mediaBlockFor = (width: number, selector: string): string => {
  const source = tvCss();
  const needle = `@media (max-width: ${width}px)`;
  for (let from = source.indexOf(needle); from >= 0; from = source.indexOf(needle, from + 1)) {
    const block = blockAt(source, source.indexOf('{', from));
    if (block.includes(selector)) return block;
  }
  return '';
};

/** A stylesheet injected for one test, tagged so `afterEach` can take it back out. */
const injectCss = (text: string): void => {
  const style = document.createElement('style');
  style.setAttribute('data-test-css', 'true');
  style.textContent = text;
  document.head.append(style);
};

// ---------------------------------------------------------------------------
// the pure model
// ---------------------------------------------------------------------------

describe('episodeCode / labels', () => {
  it('writes the code the card prints and the two numbers a card is worth', () => {
    expect(episodeCode(1, 7)).toBe('S01E07');
    expect(episodeCode(12, 3)).toBe('S12E03');

    expect(remainingLabel({ positionSeconds: 300, durationSeconds: 1440, watched: false })).toBe(
      'faltam 19 min',
    );
    expect(remainingLabel({ positionSeconds: 1439, durationSeconds: 1440, watched: false })).toBe(
      'faltam segundos',
    );
    expect(watchedPercent({ positionSeconds: 720, durationSeconds: 1440, watched: false })).toBe(
      50,
    );
    // A duration nobody reported is 0%, never NaN painted as a broken bar.
    expect(watchedPercent({ positionSeconds: 30, durationSeconds: 0, watched: false })).toBe(0);
  });

  it('says how far an airdate is from now', () => {
    const now = Date.parse('2026-11-13T12:00:00.000Z');
    expect(dayDistanceLabel(now, now)).toBe('hoje');
    expect(dayDistanceLabel(now - 24 * HOUR_MS, now)).toBe('ontem');
    expect(dayDistanceLabel(now - 5 * 24 * HOUR_MS, now)).toBe('há 5 dias');
    expect(dayDistanceLabel(now + 24 * HOUR_MS, now)).toBe('amanhã');
    expect(dayDistanceLabel(now + 6 * 24 * HOUR_MS, now)).toBe('em 6 dias');
  });
});

describe('recentHitOf', () => {
  const now = Date.parse('2026-11-13T12:00:00.000Z');
  const subject = series({ id: 2 });

  it('takes the last episode that aired inside the past window', () => {
    const hit = recentHitOf(
      subject,
      [
        episode({ id: 1, number: 1, airDate: hoursFrom(now, -24 * 20) }),
        episode({ id: 2, number: 2, airDate: hoursFrom(now, -24 * 2) }),
        episode({ id: 3, number: 3, airDate: hoursFrom(now, -24 * 4) }),
      ],
      now,
    );
    expect(hit?.number).toBe(2);
    expect(hit?.upcoming).toBe(false);
  });

  it('ignores an episode older than the window and falls forward to the schedule', () => {
    const stale = recentHitOf(
      series({ id: 3 }),
      [episode({ number: 1, airDate: hoursFrom(now, -24 * (RECENT_PAST_DAYS + 1)) })],
      now,
    );
    expect(stale).toBeNull();

    const scheduled = recentHitOf(
      series({ id: 3, nextEpisodeNumber: 8, nextEpisodeAt: hoursFrom(now, 24 * 6) }),
      [],
      now,
    );
    expect(scheduled?.number).toBe(8);
    expect(scheduled?.upcoming).toBe(true);
  });

  it('does not reach past the future window', () => {
    expect(
      recentHitOf(
        series({
          id: 4,
          nextEpisodeNumber: 8,
          nextEpisodeAt: hoursFrom(now, 24 * (RECENT_FUTURE_DAYS + 1)),
        }),
        [],
        now,
      ),
    ).toBeNull();
  });
});

describe('continueEpisodeOf', () => {
  it('resumes the last episode with progress that is not watched yet', () => {
    const watching = continueEpisodeOf([
      episode({
        id: 1,
        number: 1,
        progress: { positionSeconds: 900, durationSeconds: 1440, watched: false },
      }),
      episode({
        id: 2,
        number: 2,
        progress: { positionSeconds: 1400, durationSeconds: 1440, watched: true },
      }),
      episode({
        id: 3,
        number: 3,
        progress: { positionSeconds: 120, durationSeconds: 1440, watched: false },
      }),
      episode({ id: 4, number: 4 }),
    ]);
    expect(watching?.number).toBe(3);
    expect(continueEpisodeOf([episode({ number: 1 })])).toBeNull();
  });
});

describe('buildSections', () => {
  const now = Date.parse('2026-11-13T12:00:00.000Z');

  it('orders recent → continue → library and leaves empty sections out', () => {
    const alpha = series({ id: 1, titleRomaji: 'Zeta no Uta' });
    const beta = series({ id: 2, titleRomaji: 'Alfa' });

    const full = buildSections({
      series: [alpha, beta],
      now,
      episodesById: {
        1: [episode({ seriesId: 1, number: 3, airDate: hoursFromNow(-24) })],
        2: [
          episode({
            seriesId: 2,
            number: 4,
            progress: { positionSeconds: 600, durationSeconds: 1440, watched: false },
          }),
        ],
      },
    });

    expect(full.map((item) => item.id)).toEqual(['recent', 'continue', 'library']);
    expect(full.map((item) => item.title)).toEqual([
      'Lançando recentemente',
      'Continuar assistindo',
      'Biblioteca',
    ]);

    // Nothing recent and nothing half-watched: only the library, which is never duplicated.
    const bare = buildSections({ series: [alpha, beta], episodesById: {}, now });
    expect(bare.map((item) => item.id)).toEqual(['library']);

    expect(buildSections({ series: [], episodesById: {}, now })).toEqual([]);
  });

  it('alphabetises the library and keeps a series only once per section', () => {
    const sections = buildSections({
      series: [
        series({ id: 1, titleRomaji: 'Zeta' }),
        series({ id: 2, titleRomaji: 'alfa' }),
        series({ id: 3, titleRomaji: 'Beta' }),
      ],
      episodesById: {},
      now,
    });

    expect(sections).toHaveLength(1);
    expect(sections[0]?.cards.map((card) => card.title)).toEqual(['alfa', 'Beta', 'Zeta']);
    expect(sections[0]?.cards).toHaveLength(3);
  });

  it('puts the aired episode above the one that is still to come', () => {
    const sections = buildSections({
      series: [
        series({
          id: 1,
          titleRomaji: 'Ainda vem',
          nextEpisodeNumber: 2,
          nextEpisodeAt: hoursFrom(now, 24 * 3),
        }),
        series({ id: 2, titleRomaji: 'Saiu ontem' }),
      ],
      episodesById: { 2: [episode({ seriesId: 2, number: 5, airDate: hoursFrom(now, -20) })] },
      now,
    });

    const recent = sections.find((item) => item.id === 'recent');
    expect(recent?.cards.map((card) => card.title)).toEqual(['Saiu ontem', 'Ainda vem']);
    expect(recent?.cards[0]?.episode).toBe('S01E05');
    expect(recent?.cards[1]?.badge).toBe('em 3 dias');
  });

  it('prefers the banner and falls back to the cover', () => {
    const withBanner = series({
      id: 1,
      bannerImage: 'https://img.invalid/banner.jpg',
      coverImage: 'https://img.invalid/cover.jpg',
    });
    expect(libraryCard(withBanner).cover).toBe('https://img.invalid/banner.jpg');
    expect(libraryCard(series({ id: 2, bannerImage: null })).cover).toBe(
      'https://img.invalid/cover-9.jpg',
    );

    const watching = continueCard(
      withBanner,
      episode({
        progress: { positionSeconds: 720, durationSeconds: 1440, watched: false },
      }),
    );
    expect(watching.badge).toBe('faltam 12 min');
    expect(watching.progress).toBe(50);
  });
});

// ---------------------------------------------------------------------------
// the screen
// ---------------------------------------------------------------------------

describe('<TvShelfPage /> — the vertical home', () => {
  /** Two sections with cards, plus a library: the shape of a real library. */
  const seed = (): ApiStub => ({
    series: [
      series({
        id: 4,
        titleRomaji: 'Yagate Kimi ni Naru',
        bannerImage: 'https://img.invalid/b4.jpg',
      }),
      series({ id: 9, titleRomaji: 'Bloom Into You' }),
      series({ id: 11, titleRomaji: 'Death Note' }),
    ],
    episodes: {
      4: [
        episode({ seriesId: 4, id: 40, number: 2, airDate: hoursFromNow(-48) }),
        episode({
          seriesId: 4,
          id: 41,
          number: 3,
          airDate: hoursFromNow(-24 * 30),
          progress: { positionSeconds: 1200, durationSeconds: 1440, watched: false },
        }),
      ],
    },
  });

  it('renders the three sections, in order, as one card under the other', async () => {
    stubApi(seed());
    renderHome();

    await waitFor(() =>
      expect(sectionNames()).toEqual([
        'Lançando recentemente',
        'Continuar assistindo',
        'Biblioteca',
      ]),
    );

    const recent = cards('Lançando recentemente');
    expect(recent).toHaveLength(1);
    expect(within(recent[0] as HTMLElement).getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(within(recent[0] as HTMLElement).getByText('S01E02')).toBeTruthy();
    expect(within(recent[0] as HTMLElement).getByText('há 2 dias')).toBeTruthy();

    const watching = cards('Continuar assistindo');
    expect(within(watching[0] as HTMLElement).getByText('S01E03')).toBeTruthy();
    expect(within(watching[0] as HTMLElement).getByText('faltam 4 min')).toBeTruthy();
    expect(
      within(watching[0] as HTMLElement)
        .getByRole('progressbar', { name: 'Progresso do episódio' })
        .getAttribute('aria-valuenow'),
    ).toBe('83');

    // A–Z, and every series exactly once.
    expect(cards('Biblioteca').map((card) => card.getAttribute('data-card-id'))).toEqual([
      'library:series:9',
      'library:series:11',
      'library:series:4',
    ]);
    // The banner wins over the cover on the card the viewer asked for.
    const cover = cards('Lançando recentemente')[0]?.querySelector('img');
    expect(cover?.getAttribute('src')).toBe('https://img.invalid/b4.jpg');
  });

  it('hides the two sections nothing feeds, so no empty heading is painted', async () => {
    stubApi({ series: [series({ id: 9, titleRomaji: 'Bloom Into You' })] });
    renderHome();

    await waitFor(() => expect(sectionNames()).toEqual(['Biblioteca']));
    expect(screen.queryByRole('region', { name: 'Lançando recentemente' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Continuar assistindo' })).toBeNull();
  });

  it('drops the title bar and the «Sua estante» heading with its subtitle', async () => {
    stubApi(seed());
    renderHome();

    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);

    expect(screen.queryByText('Sua estante')).toBeNull();
    expect(screen.queryByText(/Setas para navegar/)).toBeNull();
    // The search field is the whole of the chrome: it is the first thing in the page.
    const firstChild = document.querySelector('.tv-home')?.firstElementChild;
    expect(firstChild?.classList.contains('tv-home-search')).toBe(true);
    // Any heading the page owns is a section name, never the app's name.
    expect(screen.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
      'Lançando recentemente',
      'Continuar assistindo',
      'Biblioteca',
    ]);
  });

  it('starts the ring on the first card of «Lançando recentemente»', async () => {
    stubApi(seed());
    renderHome();

    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('recent:series:4');
    await waitFor(() => expect(document.activeElement).toBe(focusedCard()));
  });

  it('walks the column with ↑/↓ and climbs to the search field from the first card', async () => {
    stubApi(seed());
    renderHome();
    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    // 1 → 2 → 3 (continue) → 4,5,6 (library) and back up.
    key('ArrowDown');
    expect(focusedCard()?.querySelector('.tv-row-episode')?.textContent).toBe('S01E03');
    key('ArrowDown');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:9');
    key('ArrowDown');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:11');
    key('ArrowUp');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:9');
    key('ArrowUp');
    key('ArrowUp');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('recent:series:4');

    // ↑ from the first card is the field — and the field is not the input (no keyboard yet).
    key('ArrowUp');
    expect(document.activeElement).toBe(document.querySelector('.tv-home-search'));
    expect(document.activeElement).not.toBe(screen.getByLabelText('Buscar anime no AniList'));
    expect(focusedCard()).toBeNull();

    // ↓ comes back down; ↑ on the field is the top of the page and does nothing.
    key('ArrowUp');
    expect(document.activeElement).toBe(document.querySelector('.tv-home-search'));
    key('ArrowDown');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('recent:series:4');
  });

  it('jumps between sections with ←/→ keeping the row, clamped to what the section holds', async () => {
    stubApi(seed());
    // The third library card: the ring comes back on it, so ←/→ starts from a known row.
    tvFocusMemory.remember(TV_SHELF_FOCUS, 'library:series:4');
    renderHome();
    await waitFor(() =>
      expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:4'),
    );

    // Library row 2 → continue row 2 does not exist (one card), so it clamps onto it.
    key('ArrowLeft');
    expect(section('Continuar assistindo').contains(focusedCard())).toBe(true);
    expect(focusedCard()?.querySelector('.tv-row-episode')?.textContent).toBe('S01E03');

    // Continue → recent (one card): clamps again.
    key('ArrowLeft');
    expect(section('Lançando recentemente').contains(focusedCard())).toBe(true);

    // Nothing to the left of the first section: the ring stays where it was.
    const before = focusedCard();
    key('ArrowLeft');
    expect(focusedCard()).toBe(before);

    key('ArrowRight');
    expect(section('Continuar assistindo').contains(focusedCard())).toBe(true);
    key('ArrowRight');
    expect(section('Biblioteca').contains(focusedCard())).toBe(true);
    key('ArrowRight');
    expect(section('Biblioteca').contains(focusedCard())).toBe(true);
  });

  it('opens the series with OK and remembers the card for the way back', async () => {
    stubApi(seed());
    renderHome();
    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    key('Enter');

    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/tv/series/4?tv=1'),
    );
    expect(tvFocusMemory.recall(TV_SHELF_FOCUS)).toBe('recent:series:4');
  });

  it('a mouse click still opens the same route', async () => {
    stubApi(seed());
    renderHome();
    await waitFor(() => expect(cards('Biblioteca')).toHaveLength(3));

    fireEvent.click(within(section('Biblioteca')).getByText('Death Note'));

    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/tv/series/11?tv=1'),
    );
  });
});

// ---------------------------------------------------------------------------
// the library grid
// ---------------------------------------------------------------------------

/** `N` plain series, already in A–Z order, so card `library:series:k` is the k-th tile. */
const plainLibrary = (count: number): ApiStub => ({
  series: Array.from({ length: count }, (_, index) =>
    series({ id: index + 1, titleRomaji: `Anime ${String(index + 1).padStart(2, '0')}` }),
  ),
});

/** The shape of a real library: one release, one half-watched, then the poster wall. */
const threeSections = (): ApiStub => ({
  series: [
    series({
      id: 4,
      titleRomaji: 'Yagate Kimi ni Naru',
      bannerImage: 'https://img.invalid/b4.jpg',
    }),
    series({ id: 9, titleRomaji: 'Bloom Into You' }),
    series({ id: 11, titleRomaji: 'Death Note' }),
    series({ id: 12, titleRomaji: 'Ergo Proxy' }),
    series({ id: 13, titleRomaji: 'Flip Flappers' }),
    series({ id: 14, titleRomaji: 'Ghost Hound' }),
    series({ id: 15, titleRomaji: 'Haibane Renmei' }),
  ],
  episodes: {
    4: [
      episode({ seriesId: 4, id: 40, number: 2, airDate: hoursFromNow(-48) }),
      episode({
        seriesId: 4,
        id: 41,
        number: 3,
        airDate: hoursFromNow(-24 * 30),
        progress: { positionSeconds: 1200, durationSeconds: 1440, watched: false },
      }),
    ],
  },
});

describe('<TvShelfPage /> — a Biblioteca em grade', () => {
  it('pinta a Biblioteca como grade de capas e mantém as duas seções vivas em lista', async () => {
    stubApi(threeSections());
    renderHome(6);
    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);

    const library = section('Biblioteca');
    const grid = library.querySelector('.tv-home-grid');
    expect(grid).not.toBeNull();
    expect(library.querySelector('.tv-home-list')).toBeNull();

    const tiles = cards('Biblioteca');
    expect(tiles).toHaveLength(7);
    for (const tile of tiles) {
      expect(tile.classList.contains('tv-tile')).toBe(true);
      // The cover is the tile's first box and the title its second: the list's body is gone.
      expect(tile.querySelector('.tv-tile-thumb')).not.toBeNull();
      expect(tile.querySelector('.tv-tile-title')).not.toBeNull();
      expect(tile.querySelector('.tv-row')).toBeNull();
    }
    expect(within(tiles[0] as HTMLElement).getByText('Bloom Into You')).toBeTruthy();

    // The two live sections are still one card per line.
    for (const name of ['Lançando recentemente', 'Continuar assistindo']) {
      const live = section(name);
      expect(live.querySelector('.tv-home-list')).not.toBeNull();
      expect(live.querySelector('.tv-home-grid')).toBeNull();
      for (const row of cards(name)) expect(row.classList.contains('tv-row')).toBe(true);
    }
  });

  it('declara 6 colunas a 1920, 4 a 1280 e 3 a 900, com calha de 24 px e capa 2:3', () => {
    // The ring reads the count back out of `grid-template-columns`, so the breakpoints live here
    // and nowhere else — this is the test that says which numbers the wall was specified with.
    const base = cssRule('.tv-home-grid');
    expect(base).toMatch(/grid-template-columns: repeat\(6,/);
    expect(base).toMatch(/gap: 24px/);
    expect(mediaBlockFor(1280, '.tv-home-grid')).toMatch(/grid-template-columns: repeat\(4,/);
    expect(mediaBlockFor(900, '.tv-home-grid')).toMatch(/grid-template-columns: repeat\(3,/);

    expect(cssRule('.tv-tile-thumb')).toMatch(/aspect-ratio: 2 \/ 3/);
    // The title is clamped to two lines, and reserves the height of two, so the covers line up.
    expect(cssRule('.tv-tile-title')).toMatch(/-webkit-line-clamp: 2/);
    expect(cssRule('.tv-tile-title')).toMatch(/min-height/);
  });

  it('walka a linha com ←/→ e troca de linha com ↑/↓, na contagem de colunas medida', async () => {
    stubApi(plainLibrary(8));
    // jsdom has no layout, so the count is stated: three tracks, eight covers → 3 + 3 + 2.
    renderHome(3);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());
    const id = (): string | null | undefined => focusedCard()?.getAttribute('data-card-id');

    expect(id()).toBe('library:series:1');
    key('ArrowRight');
    expect(id()).toBe('library:series:2');
    key('ArrowRight');
    expect(id()).toBe('library:series:3');
    // ↓ keeps the column: 3rd of the line → 3rd of the next line.
    key('ArrowDown');
    expect(id()).toBe('library:series:6');
    // The last line holds two: the same column clamps onto the last tile instead of leaving.
    key('ArrowDown');
    expect(id()).toBe('library:series:8');
    key('ArrowUp');
    expect(id()).toBe('library:series:5');
    key('ArrowRight');
    expect(id()).toBe('library:series:6');
    key('ArrowLeft');
    expect(id()).toBe('library:series:5');
    // ← on the first column of a line is a *section* move, not a wrap inside the line.
    key('ArrowLeft');
    expect(id()).toBe('library:series:4');
    key('ArrowDown');
    expect(id()).toBe('library:series:7');
    key('ArrowUp');
    expect(id()).toBe('library:series:4');
  });

  it('nas bordas da linha e da grade, ←/→ e ↑/↓ trocam de seção', async () => {
    stubApi(threeSections());
    renderHome(3);
    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    // Down the two lists into the wall.
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('recent:series:4');
    key('ArrowDown');
    expect(section('Continuar assistindo').contains(focusedCard())).toBe(true);
    key('ArrowDown');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:9');

    // ↓ changes line inside the grid: same column, next line (9, 11, 12 → 13, 14, 15).
    key('ArrowDown');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:13');

    // …and ← on the first column leaves for the section on the left, keeping the position clamped.
    key('ArrowLeft');
    expect(section('Continuar assistindo').contains(focusedCard())).toBe(true);

    // → comes back into the grid at the top-left, the only card of a one-card list's row.
    key('ArrowRight');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:9');

    // ↑ on the first line of the grid is the previous section, exactly like ↑ from a list.
    key('ArrowUp');
    expect(section('Continuar assistindo').contains(focusedCard())).toBe(true);
    key('ArrowUp');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('recent:series:4');
    // ↑ on the first card of the page is the field, not a section.
    key('ArrowUp');
    expect(document.activeElement).toBe(document.querySelector('.tv-home-search'));

    // ↓ walks back in and settles on the first tile.
    key('ArrowDown');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('recent:series:4');
    key('ArrowDown');
    key('ArrowDown');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:9');
  });
});

// ---------------------------------------------------------------------------
// the focus ring
// ---------------------------------------------------------------------------

describe('<TvShelfPage /> — o anel de foco', () => {
  /**
   * The browser paints its own focus rectangle on any focus-visible element, and a remote focus is
   * always a script focus — Chromium counts it as focus-visible. This is that rectangle, drawn in
   * the only colour the mode must never show on a card, so the test can prove the sheet wins.
   */
  const paintBrowserFocusRing = (): void =>
    injectCss('button:focus, div:focus { outline: 3px solid #fff; }');

  it('o cartão focado não tem outline branco: só o anel verde do app', async () => {
    paintBrowserFocusRing();
    injectCss(tvCss());
    stubApi({ series: [series({ id: 9 }), series({ id: 11, titleRomaji: 'Death Note' })] });
    renderHome(2);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    const card = focusedCard() as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(card));

    const style = getComputedStyle(card);
    // Computed, not "the file says so": the browser's white rectangle loses against the sheet.
    // (jsdom expands no `outline` shorthand, so the shorthand is what it answers.)
    expect(style.outline).toBe('none');
    expect(`${style.outline}${style.outlineColor}`).not.toMatch(/255,\s*255,\s*255|#fff|white/i);
    expect(style.boxShadow).not.toMatch(/255,\s*255,\s*255|#fff|white/i);
  });

  it('a barra de busca foca sem retângulo branco e mantém o anel verde', async () => {
    paintBrowserFocusRing();
    injectCss(tvCss());
    stubApi({ series: [series({ id: 9 })] });
    renderHome();
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    key('Escape');
    const bar = document.querySelector('.tv-home-search') as HTMLElement;
    expect(document.activeElement).toBe(bar);

    const style = getComputedStyle(bar);
    expect(style.outline).toBe('none');
    expect(`${style.outline}${style.outlineColor}`).not.toMatch(/255,\s*255,\s*255|#fff|white/i);
    // Nothing in the sheet asks for a white frame on anything.
    expect(tvCss()).not.toMatch(/outline:[^;\n]*(#fff|white|255,\s*255,\s*255)/i);
    // The ring itself is still the app's: `data-focused` is what paints the accent border.
    expect(bar.getAttribute('data-focused')).toBe('true');
    expect(cssRule(".tv-home-search[data-focused='true']")).toMatch(
      /border-color: var\(--accent\)/,
    );
  });
});

// ---------------------------------------------------------------------------
// the search
// ---------------------------------------------------------------------------

describe('<TvShelfPage /> — search and add', () => {
  const input = (): HTMLInputElement =>
    screen.getByLabelText('Buscar anime no AniList') as HTMLInputElement;

  const searchCalls = (calls: readonly RequestRecord[]): RequestRecord[] =>
    calls.filter((call) => call.url.startsWith('/api/v1/metadata/search'));

  it('focuses the field on OK and only asks AniList after 350 ms of silence', async () => {
    const { calls } = stubApi({
      series: [series({ id: 9 })],
      search: [anime()],
    });
    renderHome();
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    // Escape climbs to the bar, OK hands the field the focus — the system keyboard's trigger.
    key('Escape');
    expect(document.activeElement).toBe(document.querySelector('.tv-home-search'));
    key('Enter');
    expect(document.activeElement).toBe(input());

    vi.useFakeTimers();
    fireEvent.change(input(), { target: { value: 'yagate' } });
    expect(searchCalls(calls)).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 1);
    });
    expect(searchCalls(calls)).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(searchCalls(calls)).toHaveLength(1);
    expect(searchCalls(calls)[0]?.url).toBe('/api/v1/metadata/search?q=yagate');
  });

  it('shows the results as cards below the field and adds the series with OK', async () => {
    const { calls } = stubApi({
      series: [series({ id: 9 })],
      search: [anime(), anime({ anilistId: 999, titleRomaji: 'Outro' })],
    });
    renderHome();
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    key('Escape');
    key('Enter');
    fireEvent.change(input(), { target: { value: 'yagate' } });

    const results = await screen.findByRole('region', { name: 'Resultados' });
    await waitFor(() => expect(within(results).getAllByText('Adicionar')).toHaveLength(2));
    // The results are the first section while they exist: ↓ from the field walks straight in.
    expect(sectionNames()[0]).toBe('Resultados');

    key('ArrowDown');
    expect(within(results).getAllByRole('button')[0]?.getAttribute('data-focused')).toBe('true');

    key('Enter');

    await waitFor(() => expect(within(results).getByText('Adicionado')).toBeTruthy());
    const posted = calls.filter((call) => call.method === 'POST');
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe('/api/v1/series');
    expect(posted[0]?.body).toBe(JSON.stringify({ anilistId: 101573, mode: 'none' }));
    // The library is re-read, because the series it just added belongs in the column below.
    expect(
      calls.filter((call) => call.url === '/api/v1/series' && call.method === 'GET').length,
    ).toBeGreaterThan(1);
  });

  it('hands the ring back to the card it came from when Escape closes the results', async () => {
    stubApi({ series: [series({ id: 9 })], search: [anime()] });
    renderHome();
    await settled(['Biblioteca']);
    await waitFor(() =>
      expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:9'),
    );

    key('Escape');
    key('Enter');
    fireEvent.change(input(), { target: { value: 'yagate' } });
    await screen.findByRole('region', { name: 'Resultados' });

    key('Escape');

    await waitFor(() => expect(screen.queryByRole('region', { name: 'Resultados' })).toBeNull());
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:9');
    expect(input().value).toBe('');
    // A second Escape has nowhere left to climb: it must not throw or leave the page.
    key('Escape');
    expect(document.activeElement).toBe(document.querySelector('.tv-home-search'));
  });

  it('mantém o foco no campo enquanto os resultados chegam, e ↓ desce ao primeiro', async () => {
    stubApi({
      series: [series({ id: 9 })],
      search: [anime(), anime({ anilistId: 999, titleRomaji: 'Outro' })],
    });
    renderHome();
    await settled(['Biblioteca']);
    await waitFor(() =>
      expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:9'),
    );

    key('Escape');
    key('Enter');
    expect(document.activeElement).toBe(input());

    fireEvent.change(input(), { target: { value: 'yagate' } });
    const results = await screen.findByRole('region', { name: 'Resultados' });
    await waitFor(() => expect(within(results).getAllByRole('button')).toHaveLength(2));

    // The field is the top of the screen: the answers arriving do not pull the ring down.
    expect(document.activeElement).toBe(input());
    expect(focusedCard()).toBeNull();
    expect(document.querySelector('.tv-home-search')?.getAttribute('data-focused')).toBe('true');

    // ↓ is the one key that goes down, and it lands on the first answer.
    key('ArrowDown');
    const first = within(results).getAllByRole('button')[0] as HTMLElement | undefined;
    expect(first?.getAttribute('data-focused')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(first));
  });

  it('um clique no campo também fica no topo, e fechar devolve ao cartão de antes', async () => {
    stubApi({ series: [series({ id: 9 })], search: [anime()] });
    renderHome();
    await settled(['Biblioteca']);
    await waitFor(() =>
      expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:9'),
    );

    // A laptop preview reaches the field with the mouse, so no key ever "steered" the screen: the
    // answers used to arrive and take the ring with them.
    fireEvent.click(document.querySelector('.tv-home-search') as HTMLElement);
    expect(document.activeElement).toBe(input());

    fireEvent.change(input(), { target: { value: 'yagate' } });
    await screen.findByRole('region', { name: 'Resultados' });
    expect(document.activeElement).toBe(input());
    expect(focusedCard()).toBeNull();

    // Closing the search hands the ring — and the browser focus — back to where it came from.
    key('Escape');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Resultados' })).toBeNull());
    await waitFor(() =>
      expect(focusedCard()?.getAttribute('data-card-id')).toBe('library:series:9'),
    );
    await waitFor(() => expect(document.activeElement).toBe(focusedCard()));
    expect(input().value).toBe('');
  });
});

// ---------------------------------------------------------------------------
// the shell
// ---------------------------------------------------------------------------

describe('<App /> in TV mode', () => {
  it('renders no title bar at all and mounts the home on /tv', async () => {
    window.history.pushState({}, '', '/tv?tv=1');
    stubApi({ series: [series({ id: 9 })] });

    render(<App />);

    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(document.querySelector('.ui-app-header')).toBeNull();
    expect(screen.queryByText('anime-tracker')).toBeNull();
    expect(screen.queryByText('Sua estante')).toBeNull();
    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());
  });

  it('takes the mode from the route: /tv needs no ?tv=1', async () => {
    window.history.pushState({}, '', '/tv');
    stubApi({ series: [series({ id: 9 })] });

    render(<App />);

    // The route *is* the signal: a browser preview of /tv shows what the television shows, and the
    // desktop library keeps its bar because it lives somewhere else.
    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(document.querySelector('.ui-app-header')).toBeNull();
    expect(screen.queryByText('anime-tracker')).toBeNull();
    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());
  });
});
