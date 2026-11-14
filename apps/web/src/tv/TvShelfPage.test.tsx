import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnimeMetadataDTO, ConfigDTO, EpisodeDTO, SeriesDTO } from '../api/types';
import { App } from '../App';
import {
  CARD_MARGIN,
  RECENT_FUTURE_DAYS,
  RECENT_PAST_DAYS,
  RESULTS_SECTION,
  SEARCH_MIN_CHARS,
  SEARCH_DEBOUNCE_MS,
  TvShelfPage,
  buildSections,
  continueCard,
  continueEpisodeOf,
  dayDistanceLabel,
  episodeCode,
  libraryCard,
  recentCard,
  recentHitOf,
  remainingLabel,
  resultCard,
  scrollDeltaFor,
  watchedPercent,
} from './TvShelfPage';
import type { RecentHit } from './TvShelfPage';
import type { TvEpisode, TvSeriesSummary } from './tvSeriesApi';
import { TV_SHELF_FOCUS, tvFocusMemory } from './tvFocusMemory';

/**
 * T37/F6 acceptance for `/tv` (S1 — the home as three poster walls, the search in an overlay).
 *
 * The screen the viewer asked for: «Lançando recentemente», «Continuar assistindo» and «Biblioteca»
 * in the *same* grid, a search that opens over the page instead of replacing it, a tile that paints
 * the poster (`coverImage`) instead of the banner, and a ring whose scrolling puts the focused card
 * whole inside the band the sticky bar leaves free. The remote path is tested as keys pressed on
 * `window` — the same events the TV sends — because the ring is the page's own code and
 * `document.activeElement` is what a viewer actually sees move.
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
  add?: () => Response | Promise<Response>;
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

const cardId = (): string | null | undefined => focusedCard()?.getAttribute('data-card-id');

/** Waits for the page to reach its final shape — the sections arrive after the library does. */
const settled = async (names: readonly string[]): Promise<void> => {
  await waitFor(() => expect(sectionNames()).toEqual([...names]));
};

const key = (name: string): void => {
  fireEvent.keyDown(window, { key: name });
};

/** A viewport rect, for the scroll pass, which reads the paint instead of `offsetTop`. */
const rect = (top: number, height: number, width = 284): DOMRect =>
  ({
    top,
    bottom: top + height,
    height,
    width,
    left: 0,
    right: width,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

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

  it('pinta a capa (coverImage) e nunca o banner', () => {
    const withBanner = series({
      id: 1,
      bannerImage: 'https://img.invalid/banner.jpg',
      coverImage: 'https://img.invalid/cover.jpg',
    });

    // The tile is 2:3; the banner is wide art and cropping it into the tile showed a slice of the
    // middle of the picture — the «only the hair» the viewer reported.
    expect(libraryCard(withBanner).cover).toBe('https://img.invalid/cover.jpg');

    const now = Date.now();
    const hit = recentHitOf(withBanner, [episode({ number: 1, airDate: hoursFrom(now, -2) })], now);
    expect(hit).not.toBeNull();
    expect(recentCard(withBanner, hit as RecentHit, now).cover).toBe(
      'https://img.invalid/cover.jpg',
    );
    expect(
      continueCard(
        withBanner,
        episode({ progress: { positionSeconds: 1, durationSeconds: 2, watched: false } }),
      ).cover,
    ).toBe('https://img.invalid/cover.jpg');

    expect(libraryCard(series({ id: 2, bannerImage: null })).cover).toBe(
      'https://img.invalid/cover-9.jpg',
    );
    // No poster at all is `null` (the initials), never the banner stepping in.
    expect(
      libraryCard(series({ id: 3, bannerImage: 'https://img.invalid/b.jpg', coverImage: null }))
        .cover,
    ).toBeNull();

    const watching = continueCard(
      withBanner,
      episode({ progress: { positionSeconds: 720, durationSeconds: 1440, watched: false } }),
    );
    expect(watching.badge).toBe('faltam 12 min');
    expect(watching.progress).toBe(50);

    // A search answer: the poster it came with, even when the row also carries a banner.
    const answered = { ...anime(), bannerImage: 'https://img.invalid/banner-search.jpg' };
    expect(resultCard(answered as AnimeMetadataDTO, false).cover).toBe(
      'https://img.invalid/search-cover.jpg',
    );
  });
});

/** The two live cards' poster, by the same rule — kept next to the assertion that needs them. */
// ---------------------------------------------------------------------------
// the scroll pass
// ---------------------------------------------------------------------------

describe('scrollDeltaFor', () => {
  /** The band a 1080p screen leaves free: the sticky bar ends at 80, the safe margin at 1072. */
  const band = { top: 80, bottom: 1072 };

  it('does not scroll a card that already fits, wherever it is in the middle', () => {
    expect(scrollDeltaFor({ top: 200, bottom: 620 }, band)).toBe(0);
    expect(scrollDeltaFor({ top: 80, bottom: 500 }, band)).toBe(0);
    expect(scrollDeltaFor({ top: 652, bottom: 1072 }, band)).toBe(0);
  });

  it('scrolls up the exact overshoot of a card cut at the top', () => {
    // The reported bug: `rect.top >= 0` (so every `scrollIntoView` says "visible") and the card is
    // still under the bar. The pass has to lift it to the band's top, not to zero.
    expect(scrollDeltaFor({ top: 40, bottom: 460 }, band)).toBe(-40);
    expect(scrollDeltaFor({ top: -120, bottom: 300 }, band)).toBe(-200);
    expect(scrollDeltaFor({ top: 80 - CARD_MARGIN, bottom: 460 }, band)).toBe(-CARD_MARGIN);
  });

  it('scrolls down the exact overshoot of a card cut at the bottom', () => {
    expect(scrollDeltaFor({ top: 900, bottom: 1320 }, band)).toBe(1320 - 1072);
    expect(scrollDeltaFor({ top: 1060, bottom: 1480 }, band)).toBe(408);
  });

  it('aligns the top of a card taller than the band, and scrolls nothing without a band', () => {
    // A card taller than the window cannot fit: its title is the end worth keeping.
    expect(scrollDeltaFor({ top: 300, bottom: 1600 }, band)).toBe(220);
    expect(scrollDeltaFor({ top: 200, bottom: 620 }, { top: 500, bottom: 500 })).toBe(0);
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
        coverImage: 'https://img.invalid/cover-4.jpg',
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

  it('renders the three sections, in order, as three grids of the same wall', async () => {
    stubApi(seed());
    renderHome(6);
    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);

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
    // The poster wins over the banner on the card the viewer asked for.
    const cover = cards('Lançando recentemente')[0]?.querySelector('img');
    expect(cover?.getAttribute('src')).toBe('https://img.invalid/cover-4.jpg');
  });

  it('hides the two sections nothing feeds, so no empty heading is painted', async () => {
    stubApi({ series: [series({ id: 9, titleRomaji: 'Bloom Into You' })] });
    renderHome(6);

    await waitFor(() => expect(sectionNames()).toEqual(['Biblioteca']));
    expect(screen.queryByRole('region', { name: 'Lançando recentemente' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Continuar assistindo' })).toBeNull();
  });

  it('drops the title bar and the «Sua estante» heading with its subtitle', async () => {
    stubApi(seed());
    renderHome(6);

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
    renderHome(6);
    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());
    expect(cardId()).toBe('recent:series:4');
    await waitFor(() => expect(document.activeElement).toBe(focusedCard()));
  });

  it('walks the column with ↑/↓ and climbs to the search field from the first card', async () => {
    stubApi(seed());
    // One track per line: ↓ walks the shelves card by card, which is the crossing under test.
    renderHome(1);
    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    // 1 → 2 → 3 (continue) → 4,5,6 (library) and back up.
    key('ArrowDown');
    expect(focusedCard()?.querySelector('.tv-tile-episode')?.textContent).toBe('S01E03');
    key('ArrowDown');
    expect(cardId()).toBe('library:series:9');
    key('ArrowDown');
    expect(cardId()).toBe('library:series:11');
    key('ArrowUp');
    expect(cardId()).toBe('library:series:9');
    key('ArrowUp');
    key('ArrowUp');
    expect(cardId()).toBe('recent:series:4');

    // ↑ from the first card is the field — and the field is not the input (no keyboard yet).
    key('ArrowUp');
    expect(document.activeElement).toBe(document.querySelector('.tv-home-search'));
    expect(document.activeElement).not.toBe(screen.getByLabelText('Buscar anime no AniList'));
    expect(focusedCard()).toBeNull();

    // ↓ comes back down; ↑ on the field is the top of the page and does nothing.
    key('ArrowUp');
    expect(document.activeElement).toBe(document.querySelector('.tv-home-search'));
    key('ArrowDown');
    expect(cardId()).toBe('recent:series:4');
  });

  it('jumps between sections with ←/→ keeping the row, clamped to what the section holds', async () => {
    stubApi(seed());
    // One track per line: every ←/→ at a line's edge is a section move, whatever the section holds.
    tvFocusMemory.remember(TV_SHELF_FOCUS, 'library:series:4');
    renderHome(1);
    // Both halves have to be there before a crossing means anything: the library arrives first, the
    // two live sections only after their episode reads answer.
    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('library:series:4'));

    // Library row 2 → continue row 2 does not exist (one card), so it clamps onto it.
    key('ArrowLeft');
    expect(section('Continuar assistindo').contains(focusedCard())).toBe(true);
    expect(focusedCard()?.querySelector('.tv-tile-episode')?.textContent).toBe('S01E03');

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
    renderHome(6);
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
    renderHome(6);
    await waitFor(() => expect(cards('Biblioteca')).toHaveLength(3));

    fireEvent.click(within(section('Biblioteca')).getByText('Death Note'));

    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/tv/series/11?tv=1'),
    );
  });
});

// ---------------------------------------------------------------------------
// the three walls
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
      coverImage: 'https://img.invalid/cover-4.jpg',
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

describe('<TvShelfPage /> — as três seções em grade', () => {
  it('pinta as três seções como grade de capas, e nenhuma como lista', async () => {
    stubApi(threeSections());
    renderHome(6);
    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);

    expect(document.querySelectorAll('.tv-home-list')).toHaveLength(0);

    for (const name of ['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']) {
      const live = section(name);
      const grid = live.querySelector('.tv-home-grid');
      expect(grid).not.toBeNull();
      // The ring measures the tracks off this container, so every section registers one.
      expect(grid?.hasAttribute('data-tv-grid')).toBe(true);
      for (const tile of cards(name)) {
        expect(tile.classList.contains('tv-tile')).toBe(true);
        expect(tile.querySelector('.tv-tile-thumb')).not.toBeNull();
        expect(tile.querySelector('.tv-tile-title')).not.toBeNull();
        expect(tile.querySelector('.tv-row')).toBeNull();
      }
    }

    // The library is the whole shelf, the two live sections carry their episode on the tile.
    expect(cards('Biblioteca')).toHaveLength(7);
    expect(within(cards('Biblioteca')[0] as HTMLElement).getByText('Bloom Into You')).toBeTruthy();
    expect(cards('Lançando recentemente')[0]?.querySelector('.tv-tile-episode')?.textContent).toBe(
      'S01E02',
    );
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

    expect(cardId()).toBe('library:series:1');
    key('ArrowRight');
    expect(cardId()).toBe('library:series:2');
    key('ArrowRight');
    expect(cardId()).toBe('library:series:3');
    // ↓ keeps the column: 3rd of the line → 3rd of the next line.
    key('ArrowDown');
    expect(cardId()).toBe('library:series:6');
    // The last line holds two: the same column clamps onto the last tile instead of leaving.
    key('ArrowDown');
    expect(cardId()).toBe('library:series:8');
    key('ArrowUp');
    expect(cardId()).toBe('library:series:5');
    key('ArrowRight');
    expect(cardId()).toBe('library:series:6');
    key('ArrowLeft');
    expect(cardId()).toBe('library:series:5');
    // ← on the first column of a line is a *section* move, not a wrap inside the line — and the
    // library is the first section here, so there is nowhere to go.
    key('ArrowLeft');
    expect(cardId()).toBe('library:series:4');
    key('ArrowDown');
    expect(cardId()).toBe('library:series:7');
    key('ArrowUp');
    expect(cardId()).toBe('library:series:4');
  });

  it('nas bordas da linha e da grade, ←/→ e ↑/↓ trocam de seção', async () => {
    stubApi(threeSections());
    renderHome(3);
    await settled(['Lançando recentemente', 'Continuar assistindo', 'Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    // Down the two lists into the wall.
    expect(cardId()).toBe('recent:series:4');
    key('ArrowDown');
    expect(section('Continuar assistindo').contains(focusedCard())).toBe(true);
    key('ArrowDown');
    expect(cardId()).toBe('library:series:9');

    // ↓ changes line inside the grid: same column, next line (9, 11, 12 → 13, 14, 15).
    key('ArrowDown');
    expect(cardId()).toBe('library:series:13');

    // …and ← on the first column leaves for the section on the left, keeping the position clamped.
    key('ArrowLeft');
    expect(section('Continuar assistindo').contains(focusedCard())).toBe(true);

    // → comes back into the grid at the top-left, the first card of the one-card section's line.
    key('ArrowRight');
    expect(cardId()).toBe('library:series:9');

    // ↑ on the first line of the grid is the previous section, exactly like ↑ from a shallow grid.
    key('ArrowUp');
    expect(section('Continuar assistindo').contains(focusedCard())).toBe(true);
    key('ArrowUp');
    expect(cardId()).toBe('recent:series:4');
    // ↑ on the first card of the page is the field, not a section.
    key('ArrowUp');
    expect(document.activeElement).toBe(document.querySelector('.tv-home-search'));

    // ↓ walks back in and settles on the first tile.
    key('ArrowDown');
    expect(cardId()).toBe('recent:series:4');
    key('ArrowDown');
    key('ArrowDown');
    expect(cardId()).toBe('library:series:9');
  });
});

// ---------------------------------------------------------------------------
// the scroll pass, wired
// ---------------------------------------------------------------------------

describe('<TvShelfPage /> — a rolagem que não corta o primeiro cartão', () => {
  it('sobe o delta medido quando o cartão focado fica sob a barra de busca', async () => {
    stubApi(plainLibrary(8));
    renderHome(3);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    const scroller = document.querySelector('.tv-home') as HTMLElement;
    const bar = document.querySelector('.tv-home-search') as HTMLElement;
    // A 1080p screen: the scrollport is the whole window, and the sticky bar ends at 72.
    scroller.getBoundingClientRect = () => rect(0, 1080, 1920);
    bar.getBoundingClientRect = () => rect(0, 72, 1824);
    const scrollBy = vi.fn();
    Object.defineProperty(scroller, 'scrollBy', { value: scrollBy, configurable: true });

    // The first card, after coming back up from the ninth: its top is at 40 — "visible" to every
    // `scrollIntoView`, and completely under the bar. That is the cut the viewer reported.
    const first = cards('Biblioteca')[0] as HTMLElement;
    first.getBoundingClientRect = () => rect(40, 420);

    // Walk down and back: the ring move is what triggers the pass.
    key('ArrowDown');
    key('ArrowUp');

    await waitFor(() => expect(scrollBy).toHaveBeenCalled());
    expect(scrollBy).toHaveBeenLastCalledWith({
      top: 40 - (72 + CARD_MARGIN),
      behavior: 'auto',
    });
  });

  it('não rola quando o cartão já está inteiro dentro da faixa', async () => {
    stubApi(plainLibrary(8));
    renderHome(3);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    const scroller = document.querySelector('.tv-home') as HTMLElement;
    const bar = document.querySelector('.tv-home-search') as HTMLElement;
    scroller.getBoundingClientRect = () => rect(0, 1080, 1920);
    bar.getBoundingClientRect = () => rect(0, 72, 1824);
    const scrollBy = vi.fn();
    Object.defineProperty(scroller, 'scrollBy', { value: scrollBy, configurable: true });

    const first = cards('Biblioteca')[0] as HTMLElement;
    first.getBoundingClientRect = () => rect(120, 420);

    key('ArrowDown');
    key('ArrowUp');

    await waitFor(() => expect(cardId()).toBe('library:series:1'));
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it('o scroller da página declara scroll-padding e altura própria', () => {
    // `scroll-padding` is a property of a scroll container: the page has to *be* one for the native
    // path (and for `scrollIntoView` anywhere else in the bundle) to agree with the ring's pass.
    const home = cssRule('.tv-home');
    expect(home).toMatch(/overflow-y: auto/);
    expect(home).toMatch(/scroll-padding-top: 112px/);
    expect(home).toMatch(/height: 100vh/);
    expect(cssRule('.tv-home-search')).toMatch(/position: sticky/);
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

describe('<TvShelfPage /> — busca em overlay', () => {
  const input = (): HTMLInputElement =>
    screen.getByLabelText('Buscar anime no AniList') as HTMLInputElement;

  const searchCalls = (calls: readonly RequestRecord[]): RequestRecord[] =>
    calls.filter((call) => call.url.startsWith('/api/v1/metadata/search'));

  const overlay = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('.tv-search-overlay');

  /** Escape climbs to the bar, OK hands the field the focus, and `value` is typed into it. */
  const typeSearch = (value: string): void => {
    key('Escape');
    key('Enter');
    fireEvent.change(input(), { target: { value } });
  };

  it('foca o campo no OK e só pergunta ao AniList depois de 350 ms de silêncio', async () => {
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

    // The overlay opens on the second character, before any answer: the screen answers the typing.
    fireEvent.change(input(), { target: { value: 'y' } });
    expect(overlay()).toBeNull();
    fireEvent.change(input(), { target: { value: 'ya' } });
    expect(overlay()).not.toBeNull();
    expect(input().value).toBe('ya');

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

  it('mostra os resultados num painel sobre a página, com as três seções ainda montadas', async () => {
    stubApi({
      series: [series({ id: 9 })],
      search: [anime(), anime({ anilistId: 999, titleRomaji: 'Outro' })],
    });
    renderHome(6);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    typeSearch('yagate');

    const results = await screen.findByRole('region', { name: 'Resultados' });
    await waitFor(() => expect(cards('Resultados')).toHaveLength(2));

    // The panel is the overlay's child, and the shelves are still underneath it.
    const panel = overlay();
    expect(panel).not.toBeNull();
    expect(panel?.contains(results)).toBe(true);
    expect(panel?.querySelector('.tv-search-scrim')?.getAttribute('aria-hidden')).toBe('true');
    expect(section('Biblioteca')).toBeTruthy();
    expect(sectionNames()).toEqual(['Biblioteca']);
    // The results are the first stop of the ring while they exist.
    expect(cssRule('.tv-search-scrim')).toMatch(/background: rgb/);

    // ↓ from the field walks into the answers.
    key('ArrowDown');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('results:result:101573');

    // ↑ on the first answer is the field — its box, not the input: the system keyboard appears on
    // OK, never because the ring climbed here — and never the shelf behind the scrim.
    key('ArrowUp');
    expect(document.activeElement).toBe(document.querySelector('.tv-home-search'));
    expect(focusedCard()).toBeNull();
  });

  it('OK num resultado abre a série: adiciona quando precisa do id local e navega', async () => {
    const { calls } = stubApi({
      series: [series({ id: 9 })],
      search: [anime(), anime({ anilistId: 999, titleRomaji: 'Outro' })],
      // The api mints the row: `POST /api/v1/series` answers the series it created.
      add: () => jsonResponse(series({ id: 42, anilistId: 101573, titleRomaji: 'Outro' }), 201),
    });
    renderHome(6);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    typeSearch('yagate');
    const results = await screen.findByRole('region', { name: 'Resultados' });
    await waitFor(() => expect(within(results).getAllByText('Adicionar')).toHaveLength(2));

    key('ArrowDown');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('results:result:101573');
    key('Enter');

    // The route is the series page, not a card that stays saying «Adicionado».
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/tv/series/42?tv=1'),
    );
    const posted = calls.filter((call) => call.method === 'POST');
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe('/api/v1/series');
    expect(posted[0]?.body).toBe(JSON.stringify({ anilistId: 101573, mode: 'none' }));
    // The way back lands on the series' card, not on a result stop that no longer exists.
    expect(tvFocusMemory.recall(TV_SHELF_FOCUS)).toBe('series:42');
  });

  it('OK num resultado que já está na biblioteca abre sem POST', async () => {
    const { calls } = stubApi({
      // The search answers a series the library already holds (same AniList id).
      series: [series({ id: 9, anilistId: 101573 })],
      search: [anime()],
    });
    renderHome(6);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    typeSearch('yagate');
    await screen.findByRole('region', { name: 'Resultados' });
    await waitFor(() => expect(cards('Resultados')).toHaveLength(1));

    key('ArrowDown');
    key('Enter');

    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/tv/series/9?tv=1'),
    );
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('o chip do resultado adiciona sem sair da busca', async () => {
    const { calls } = stubApi({
      series: [series({ id: 9 })],
      search: [anime(), anime({ anilistId: 999, titleRomaji: 'Outro' })],
      add: () => jsonResponse(series({ id: 42, anilistId: 101573 }), 201),
    });
    renderHome(6);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    typeSearch('yagate');
    const results = await screen.findByRole('region', { name: 'Resultados' });
    await waitFor(() => expect(within(results).getAllByText('Adicionar')).toHaveLength(2));

    fireEvent.click(within(results).getAllByRole('button', { name: /^Adicionar / })[0] as Element);

    await waitFor(() => expect(within(results).getAllByText('Adicionado')).toHaveLength(1));
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    // Adding is not opening: the route did not move.
    expect(screen.getByTestId('location').textContent).toBe('/tv?tv=1');
    // The library is re-read, because the series it just added belongs in the wall below.
    expect(
      calls.filter((call) => call.url === '/api/v1/series' && call.method === 'GET').length,
    ).toBeGreaterThan(1);
  });

  it('devolve o anel ao cartão de antes quando Escape fecha o overlay', async () => {
    stubApi({ series: [series({ id: 9 })], search: [anime()] });
    renderHome(6);
    await settled(['Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('library:series:9'));

    typeSearch('yagate');
    await screen.findByRole('region', { name: 'Resultados' });
    await waitFor(() => expect(cards('Resultados')).toHaveLength(1));
    // …and down into the answer, so the ring is inside the overlay when it closes.
    key('ArrowDown');
    expect(focusedCard()?.getAttribute('data-kind')).toBe('result');

    key('Escape');

    await waitFor(() => expect(overlay()).toBeNull());
    expect(screen.queryByRole('region', { name: 'Resultados' })).toBeNull();
    expect(cardId()).toBe('library:series:9');
    expect(input().value).toBe('');
    await waitFor(() => expect(document.activeElement).toBe(focusedCard()));
    // A second Escape has nowhere left to climb: it must not throw or leave the page.
    key('Escape');
    expect(document.activeElement).toBe(document.querySelector('.tv-home-search'));
  });

  it('mantém o foco no campo enquanto os resultados chegam, e ↓ desce ao primeiro', async () => {
    stubApi({
      series: [series({ id: 9 })],
      search: [anime(), anime({ anilistId: 999, titleRomaji: 'Outro' })],
    });
    renderHome(6);
    await settled(['Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('library:series:9'));

    key('Escape');
    key('Enter');
    expect(document.activeElement).toBe(input());

    fireEvent.change(input(), { target: { value: 'yagate' } });
    await screen.findByRole('region', { name: 'Resultados' });
    await waitFor(() => expect(cards('Resultados')).toHaveLength(2));

    // The field is the top of the screen: the answers arriving do not pull the ring down.
    expect(document.activeElement).toBe(input());
    expect(focusedCard()).toBeNull();
    expect(document.querySelector('.tv-home-search')?.getAttribute('data-focused')).toBe('true');

    // ↓ is the one key that goes down, and it lands on the first answer.
    key('ArrowDown');
    const first = cards('Resultados')[0] as HTMLElement | undefined;
    expect(first?.getAttribute('data-focused')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(first));

    // ↓ past the last line of the overlay stays in the overlay — the shelves are behind a scrim.
    key('ArrowDown');
    expect(cardId()?.startsWith('results:')).toBe(true);
    expect(overlay()?.contains(focusedCard())).toBe(true);
  });

  it('um clique no campo também fica no topo, e fechar devolve ao cartão de antes', async () => {
    stubApi({ series: [series({ id: 9 })], search: [anime()] });
    renderHome(6);
    await settled(['Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('library:series:9'));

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
    await waitFor(() => expect(cardId()).toBe('library:series:9'));
    await waitFor(() => expect(document.activeElement).toBe(focusedCard()));
    expect(input().value).toBe('');
  });

  it('a overlay existe desde o segundo caractere e diz quando não há resultado', async () => {
    stubApi({ series: [series({ id: 9 })], search: [] });
    renderHome(6);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    key('Escape');
    key('Enter');
    fireEvent.change(input(), { target: { value: 'zzz' } });

    const panel = await screen.findByRole('region', { name: 'Resultados' });
    await waitFor(() =>
      expect(within(panel).getByRole('status').textContent).toContain('Nenhum resultado'),
    );
    // Nothing to walk into: ↓ on the field stays on the field.
    key('ArrowDown');
    expect(document.activeElement).toBe(input());
    expect(overlay()?.querySelector('.tv-search-scrim')).not.toBeNull();
    expect(RESULTS_SECTION).toBe('results');
    expect(SEARCH_MIN_CHARS).toBe(2);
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
