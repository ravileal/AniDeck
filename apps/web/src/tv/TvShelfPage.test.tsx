import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AnimeMetadataDTO,
  ConfigResponseDTO,
  EpisodeDTO,
  PlaybackDTO,
  SeriesDTO,
} from '../api/types';
import { App } from '../App';
import {
  CARD_MARGIN,
  RECENT_FUTURE_DAYS,
  RECENT_PAST_DAYS,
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
  scrollDeltaFor,
  watchedPercent,
} from './TvShelfPage';
import type { RecentHit } from './TvShelfPage';
import type { TvEpisode, TvSeriesSummary, TvWatchAnswer } from './tvSeriesApi';
import { TV_SHELF_FOCUS, tvFocusMemory } from './tvFocusMemory';
import { TvRefreshProvider } from './pullToRefresh';
import {
  pullToRefreshForTests,
  resetPullRefreshViewport,
  setMobileViewportForPullRefresh,
} from '../test/pullToRefreshGesture';

/**
 * T37/F6 acceptance for `/` (S1 — the home as three poster walls, the search in an overlay).
 *
 * The screen the viewer asked for: «Lançando recentemente», «Continue assistindo» and «Biblioteca»
 * in the *same* grid, a search that opens over the page instead of replacing it, a tile that paints
 * the poster (`coverImage`) instead of the banner, and a ring whose scrolling puts the focused card
 * whole inside the band the sticky bar leaves free. The remote path is tested as keys pressed on
 * `window` — the same events the TV sends — because the ring is the page's own code and
 * `document.activeElement` is what a viewer actually sees move.
 */

const CONFIG: ConfigResponseDTO = {
  libraryPath: '/animes',
  downloadsPath: '/downloads',
  hubUrl: 'http://127.0.0.1:8095',
  importMode: 'copy',
  version: '0.1.0',
  indexers: ['nyaa'],
};

const HOUR_MS = 3_600_000;

/**
 * The instant this file's clock is frozen at. Every fixture date is derived from it, never from the
 * wall clock: a fixture anchored on `Date.now()` drifts out of «Lançando recentemente»'s window a
 * couple of weeks after the day it was written and the test starts failing on a calendar, not a bug.
 */
const SHELF_NOW = Date.parse('2026-11-13T12:00:00.000Z');

/** An ISO instant `hours` away from `now` (negative is the past). */
const hoursFrom = (now: number, hours: number): string =>
  new Date(now + hours * HOUR_MS).toISOString();

/**
 * Freezes `Date` for the tests whose code reads the clock itself (the page takes `now` once per
 * render). Only `Date` is faked — `waitFor` keeps its real timers. `afterEach` restores it.
 */
const pinClock = (instant: number = SHELF_NOW): void => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(instant);
};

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
  genres: [],
  description: null,
  studios: [],
  averageScore: null,
  bannerImage: null,
  descriptionPt: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

/** A playable library-file answer, the shape `playbackTarget` accepts without a torrent hash. */
const playback = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: null,
  file_index: null,
  title: 'Yagate Kimi ni Naru S01E02',
  hls_url: null,
  subtitle: { state: 'none', source: 'none', translated: false, track: null },
  playerUrl: 'http://player.invalid/?local=ZmFrZQ',
  playerBaseUrl: 'http://player.invalid',
  playerToken: 'test-token',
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
  file: null,
  download: null,
  watched: false,
  aired: true,
  status: 'imported',
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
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
  config?: ConfigResponseDTO;
  /**
   * `GET /api/v1/episodes/:id/playback`, keyed by episode id; absent means the route is unexpected.
   * An array answers in sequence (the last entry repeats): the watch-and-wait reads playback again
   * and again until the episode mounts.
   */
  playback?: Readonly<Record<number, PlaybackDTO | readonly PlaybackDTO[] | number | null>>;
  /** `POST /api/v1/series/:id/episodes/:season/:number/watch`; a number answers that HTTP status. */
  watch?: (call: { seriesId: number; season: number; number: number }) => TvWatchAnswer | number;
}

/**
 * One `fetch` for the whole page: every URL the home is allowed to call is listed here, and an
 * unlisted one fails loudly — a request the screen makes by accident must not be silent.
 */
/** One playback id's stubbed answer; an absent id is the unexpected route, as the mock says it. */
const playbackFromStub = (input: {
  stub: ApiStub;
  id: number;
  readsSeen: Map<number, number>;
  url: string;
  method: string;
}): Promise<Response> => {
  const { stub, id, readsSeen, url, method } = input;
  const answer = stub.playback?.[id];
  if (answer === undefined)
    return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
  // `null` is a read that never answers: the double-press test keeps the first one in flight.
  if (answer === null) return new Promise<Response>(() => {});
  if (typeof answer === 'number') {
    return Promise.resolve(jsonResponse({ error: 'player_disabled' }, answer));
  }
  if (Array.isArray(answer)) {
    const reads = readsSeen.get(id) ?? 0;
    readsSeen.set(id, reads + 1);
    return Promise.resolve(jsonResponse(answer[Math.min(reads, answer.length - 1)]));
  }
  return Promise.resolve(jsonResponse(answer));
};

/** One watch call's stubbed answer; a number answers that HTTP status with the api's error shape. */
const watchFromStub = (input: {
  stub: ApiStub;
  seriesId: number;
  season: number;
  number: number;
  url: string;
  method: string;
}): Promise<Response> => {
  const { stub, seriesId, season, number, url, method } = input;
  const answer = stub.watch?.({ seriesId, season, number });
  if (answer === undefined)
    return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
  if (typeof answer === 'number') {
    return Promise.resolve(
      jsonResponse({ error: 'no_release', message: 'sem lançamento aprovado' }, answer),
    );
  }
  return Promise.resolve(jsonResponse(answer));
};

const stubApi = (stub: ApiStub): { calls: RequestRecord[] } => {
  const calls: RequestRecord[] = [];
  const playbackReadsSeen = new Map<number, number>();
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : null });

    if (url === '/config') return Promise.resolve(jsonResponse(stub.config ?? CONFIG));
    if (url === '/api/v1/series' && method === 'GET') {
      return Promise.resolve(jsonResponse(stub.series ?? []));
    }
    if (url === '/api/v1/series' && method === 'POST') {
      // The write answers the row it created — the id is what the previews route to, so a bare
      // `{}` was a shape the api never sends and the client now refuses.
      return Promise.resolve(stub.add?.() ?? jsonResponse({ id: 42, anilistId: 101573 }, 201));
    }
    const episodes = /^\/api\/v1\/series\/(\d+)\/episodes$/.exec(url);
    if (episodes !== null) {
      const id = Number(episodes[1]);
      return Promise.resolve(jsonResponse(stub.episodes?.[id] ?? []));
    }
    if (url.startsWith('/api/v1/metadata/search')) {
      return Promise.resolve(jsonResponse(stub.search ?? []));
    }
    const playbackRoute = /^\/api\/v1\/episodes\/(\d+)\/playback$/.exec(url);
    if (playbackRoute !== null) {
      return playbackFromStub({
        stub,
        id: Number(playbackRoute[1]),
        readsSeen: playbackReadsSeen,
        url,
        method,
      });
    }
    const watchRoute = /^\/api\/v1\/series\/(\d+)\/episodes\/(\d+)\/(\d+)\/watch$/.exec(url);
    if (watchRoute !== null && method === 'POST') {
      return watchFromStub({
        stub,
        seriesId: Number(watchRoute[1]),
        season: Number(watchRoute[2]),
        number: Number(watchRoute[3]),
        url,
        method,
      });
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

/**
 * The route state `/play` receives, flattened: the pair the player bar would paint plus the
 * playback the press decided. `«»` when the route was mounted without one.
 */
const PlayStateProbe = (): ReactElement => {
  const location = useLocation();
  const state = location.state as null | {
    seriesId?: number | null;
    episodeId?: number | null;
    playback?: { hash?: string | null };
    returnTo?: string | null;
  };
  const flat =
    state === null || state === undefined
      ? ''
      : `${String(state.seriesId)}:${String(state.episodeId)}:${state.playback?.hash ?? ''}`;
  // The play's origin (run anime-tracker-ui-v6, defeito 10): the route to return to on Esc.
  return (
    <>
      <span data-testid="play-state">{flat}</span>
      <span data-testid="play-return">{state?.returnTo ?? ''}</span>
    </>
  );
};

const renderHome = (gridColumns?: number): void => {
  render(
    <MemoryRouter initialEntries={['/?tv=1']}>
      <TvShelfPage gridColumns={gridColumns} />
      <LocationProbe />
      <PlayStateProbe />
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

/** Presses `name` and asserts the ring landed on the card whose `data-card-id` is `id`. */
const press = (name: string, id: string): void => {
  key(name);
  expect(cardId()).toBe(id);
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
  resetPullRefreshViewport();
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

/**
 * The carousel's own sheet (`shelf-screen/shelf.css`), loaded by `TvShelfPage` after `tv.css`.
 *
 * The geometry of the shelf — poster width, band height, gutter, margin — lives there, so the
 * assertions about the 1080p budget read *this* sheet and not the shared wall sheet, which the
 * season screen still owns.
 */
const SHELF_CSS_PATH = ['src/tv/shelf-screen/shelf.css', 'apps/web/src/tv/shelf-screen/shelf.css']
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));

const shelfCss = (): string =>
  SHELF_CSS_PATH === undefined ? '' : readFileSync(SHELF_CSS_PATH, 'utf8');

/** The declarations of one rule, read from whichever sheet holds it. */
const ruleIn = (source: string, selector: string): string => {
  const start = source.indexOf(`${selector} {`);
  if (start < 0) return '';
  return blockAt(source, source.indexOf('{', start));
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
  const now = SHELF_NOW;

  it('orders continue → recent → library and leaves empty sections out', () => {
    const alpha = series({ id: 1, titleRomaji: 'Zeta no Uta' });
    const beta = series({ id: 2, titleRomaji: 'Alfa' });

    const full = buildSections({
      series: [alpha, beta],
      now,
      episodesById: {
        1: [episode({ seriesId: 1, number: 3, airDate: hoursFrom(now, -24) })],
        2: [
          episode({
            seriesId: 2,
            number: 4,
            progress: { positionSeconds: 600, durationSeconds: 1440, watched: false },
          }),
        ],
      },
    });

    expect(full.map((item) => item.id)).toEqual(['continue', 'recent', 'library']);
    expect(full.map((item) => item.title)).toEqual([
      'Continue assistindo',
      'Lançando recentemente',
      'Biblioteca',
    ]);
    // The band first, the episode cards second, the posters third: the paint is chosen by this.
    expect(full.map((item) => item.kind)).toEqual(['band', 'episode', 'row']);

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

    // The describe's pinned instant, so a card that reads «há 2h» reads it on any day this runs.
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
  });

  it('formats the library submeta as score · main studio and drops missing parts', () => {
    expect(
      libraryCard(series({ averageScore: 77, studios: ['LIDENFILMS', 'Pony Canyon'] })).submeta,
    ).toBe('7.7 · LIDENFILMS');
    expect(libraryCard(series({ averageScore: null, studios: ['TROYCA'] })).submeta).toBe('TROYCA');
    expect(libraryCard(series({ averageScore: 83, studios: ['  ', ''] })).submeta).toBe('8.3');
    // Negative: an unrated entry with no studio paints no placeholder line, and out-of-range
    // scores are not a rating.
    expect(libraryCard(series({ averageScore: null, studios: [] })).submeta).toBeNull();
    expect(libraryCard(series({ averageScore: 140, studios: [' '] })).submeta).toBeNull();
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
  // The page reads `Date.now()` once per render; frozen, the seed's dates and the badges it paints
  // («há 2 dias») both speak of the same instant, today or in five years.
  beforeEach(() => {
    pinClock();
  });

  /**
   * The guard against calendar rot: with `Date` frozen at the suite's instant, a fixture that went
   * back to reaching for `Date.now()` would be read by a page pinned to a different clock and fail
   * here, today — not two weeks later when it slides out of «Lançando recentemente».
   */
  it('runs on the suite clock, so no fixture can drift with the wall calendar', () => {
    expect(Date.now()).toBe(SHELF_NOW);
    expect(seed().episodes?.[4]?.[0]?.airDate).toBe(hoursFrom(SHELF_NOW, -48));
  });

  it('renders the band, the episode row and the poster row, in that order', async () => {
    stubApi(seed());
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);

    // «Continue assistindo» is the wide band: one card, the HUD printed over the art.
    const band = section('Continue assistindo');
    expect(band.classList.contains('tv-home-band')).toBe(true);
    expect(cards('Continue assistindo')).toHaveLength(1);
    const watching = cards('Continue assistindo')[0] as HTMLElement;
    expect(watching.getAttribute('data-card-id')).toBe('continue:series:4');
    expect(watching.querySelector('.tv-continue-episode')?.textContent).toBe(
      'S01E03 · faltam 4 min',
    );
    expect(
      within(watching)
        .getByRole('progressbar', { name: 'Progresso do episódio' })
        .getAttribute('aria-valuenow'),
    ).toBe('83');
    // The band is art across the width: the series banner, never the poster.
    expect(watching.querySelector('.tv-continue-art img')?.getAttribute('src')).toBe(
      'https://img.invalid/b4.jpg',
    );

    // «Lançando recentemente» is the episode carousel: a 16:9 card, code, title and chip.
    const recent = cards('Lançando recentemente');
    expect(recent).toHaveLength(1);
    expect(recent[0]?.classList.contains('tv-episode-tile')).toBe(true);
    expect(within(recent[0] as HTMLElement).getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(within(recent[0] as HTMLElement).getByText('S01E02')).toBeTruthy();
    expect(within(recent[0] as HTMLElement).getByText('há 2 dias')).toBeTruthy();
    // No episode still in the seed, so the card falls back to the series' 16:9 art.
    expect(recent[0]?.querySelector('img')?.getAttribute('src')).toBe('https://img.invalid/b4.jpg');
    expect(recent[0]?.querySelector('.tv-episode-still')).not.toBeNull();

    // «Biblioteca» is the poster row: A–Z, every series exactly once, and the poster.
    expect(cards('Biblioteca').map((card) => card.getAttribute('data-card-id'))).toEqual([
      'library:series:9',
      'library:series:11',
      'library:series:4',
    ]);
    const cover = cards('Biblioteca')[0]?.querySelector('img');
    expect(cover?.getAttribute('src')).toBe('https://img.invalid/cover-9.jpg');
  });

  it('hides the two sections nothing feeds, so no empty heading is painted', async () => {
    stubApi({ series: [series({ id: 9, titleRomaji: 'Bloom Into You' })] });
    renderHome();
    await settled(['Biblioteca']);

    expect(screen.queryByRole('region', { name: 'Lançando recentemente' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Continue assistindo' })).toBeNull();
  });

  it('drops the title bar and the «Sua estante» heading with its subtitle', async () => {
    stubApi(seed());
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);

    expect(screen.queryByText('Sua estante')).toBeNull();
    expect(screen.queryByText(/Setas para navegar/)).toBeNull();
    // The page owns no chrome of its own: the first thing in the shelf is a section.
    expect(document.querySelector('.tv-home-search')).toBeNull();
    // Any heading the page owns is a section name, never the app's name.
    expect(screen.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
      'Continue assistindo',
      'Lançando recentemente',
      'Biblioteca',
    ]);
  });

  it('starts the ring on the band, the first card of the page', async () => {
    stubApi(seed());
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());
    expect(cardId()).toBe('continue:series:4');
    await waitFor(() => expect(document.activeElement).toBe(focusedCard()));
  });

  it('cycles the band with ←/→ without moving the ring to a neighbour card', async () => {
    stubApi(seed());
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('continue:series:4'));

    const bandCard = focusedCard() as HTMLElement;
    const title = (): string | null | undefined =>
      section('Continue assistindo').querySelector('.tv-continue-title')?.textContent;

    // One entry in this seed: ←/→ have nothing to page, and the ring stays on the same card.
    key('ArrowRight');
    expect(focusedCard()).toBe(bandCard);
    expect(cardId()).toBe('continue:series:4');
    expect(title()).toBe('Yagate Kimi ni Naru');
    // Negative: the one-entry band paints neither a pager nor a one-dot «stories» line.
    expect(section('Continue assistindo').querySelectorAll('[data-tv-band-dot]')).toHaveLength(0);
    expect(section('Continue assistindo').querySelectorAll('[data-tv-band-step]')).toHaveLength(0);

    // The negative, measured at the same instant: no card of the rows below took the ring.
    expect(section('Lançando recentemente').contains(focusedCard())).toBe(false);
    expect(section('Biblioteca').contains(focusedCard())).toBe(false);
  });

  it('pages a multi-entry band with ←/→, and ↑/↓ leave the card for the rows', async () => {
    stubApi(twoContinue());
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('continue:series:4'));

    const dots = (): string[] =>
      Array.from(
        section('Continue assistindo').querySelectorAll<HTMLElement>('[data-tv-band-dot]'),
      ).map((dot) => dot.getAttribute('data-active') ?? '');
    const title = (): string | null | undefined =>
      section('Continue assistindo').querySelector('.tv-continue-title')?.textContent;

    // BEFORE: four entries, the first on screen, the first dot lit.
    expect(dots()).toEqual(['true', 'false', 'false', 'false']);
    expect(title()).toBe('Yagate Kimi ni Naru');

    // DURING: → pages in place — the new entry is the band's card, the ring never left it.
    key('ArrowRight');
    await waitFor(() => expect(title()).toBe('Bloom Into You'));
    expect(focusedCard()?.getAttribute('data-card-id')).toMatch(/^continue:/);
    expect(dots()).toEqual(['false', 'true', 'false', 'false']);

    // The accessible count moves with the entry, not only the dots.
    expect(
      section('Continue assistindo')
        .querySelector('[data-tv-band-dots]')
        ?.getAttribute('aria-label'),
    ).toBe('Episódio 2 de 4');

    // ← wraps back to the first entry; the ring stays on the band both ways.
    key('ArrowLeft');
    await waitFor(() => expect(title()).toBe('Yagate Kimi ni Naru'));
    expect(dots()).toEqual(['true', 'false', 'false', 'false']);

    // ↓ leaves the band for «Lançando recentemente»: the pager is not a way down.
    key('ArrowDown');
    expect(section('Lançando recentemente').contains(focusedCard())).toBe(true);
    expect(section('Continue assistindo').contains(focusedCard())).toBe(false);
  });

  it('cycles the band from its icon arrows — the pointer path, never a navigation', async () => {
    stubApi(twoContinue());
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('continue:series:4'));

    const next = section('Continue assistindo').querySelector<HTMLElement>(
      '[data-tv-band-step="next"]',
    );
    const prev = section('Continue assistindo').querySelector<HTMLElement>(
      '[data-tv-band-step="prev"]',
    );
    expect(next?.getAttribute('aria-label')).toBe('Próximo episódio');
    expect(prev?.getAttribute('aria-label')).toBe('Episódio anterior');
    // Icon only: a chevron, no caption.
    expect(next?.textContent).toBe('');
    expect(next?.querySelector('svg')).not.toBeNull();

    fireEvent.click(next as HTMLElement);
    await waitFor(() =>
      expect(section('Continue assistindo').querySelector('.tv-continue-title')?.textContent).toBe(
        'Bloom Into You',
      ),
    );
    // A click on the pager is not a click on the card: no route change.
    expect(screen.getByTestId('location').textContent).toBe('/?tv=1');
  });

  it('walks the row with ←/→ and crosses sections with ↑/↓', async () => {
    stubApi(plainLibrary(8));
    renderHome();
    await settled(['Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('library:series:1'));

    // One line per section: → walks the whole row, ← walks it back, and the ends clamp.
    press('ArrowRight', 'library:series:2');
    press('ArrowRight', 'library:series:3');
    press('ArrowLeft', 'library:series:2');
    press('ArrowLeft', 'library:series:1');
    press('ArrowLeft', 'library:series:1');

    press('ArrowRight', 'library:series:2');
    // A row has no second line: ↓ from it finds nothing below (last section) and keeps the card.
    press('ArrowDown', 'library:series:2');
    press('ArrowUp', 'library:series:2');
  });

  it('crosses band → recent → library with ↓ and back with ↑, clamping at both ends', async () => {
    stubApi(seed());
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('continue:series:4'));

    press('ArrowDown', 'recent:series:4');
    press('ArrowDown', 'library:series:9');
    // Last section: ↓ has nowhere to go and the ring stays.
    press('ArrowDown', 'library:series:9');

    press('ArrowUp', 'recent:series:4');
    press('ArrowUp', 'continue:series:4');
    // ↑ from the first row of a page mounted without a shell is the top of the page.
    press('ArrowUp', 'continue:series:4');
    expect(cardId()).toBe('continue:series:4');
  });

  it('opens the player with OK on the band episode and remembers the card for the way back', async () => {
    stubApi({ ...seed(), playback: { 41: playback({ hash: 'deadbeef', file_index: 0 }) } });
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    key('Enter');

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/play'));
    expect(tvFocusMemory.recall(TV_SHELF_FOCUS)).toBe('continue:series:4');
  });

  it('a mouse click still opens the same route', async () => {
    stubApi(seed());
    renderHome();
    await waitFor(() => expect(cards('Biblioteca')).toHaveLength(3));

    fireEvent.click(within(section('Biblioteca')).getByText('Death Note'));

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/11?tv=1'));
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
      episode({ seriesId: 4, id: 40, number: 2, airDate: hoursFrom(SHELF_NOW, -48) }),
      episode({
        seriesId: 4,
        id: 41,
        number: 3,
        airDate: hoursFrom(SHELF_NOW, -24 * 30),
        progress: { positionSeconds: 1200, durationSeconds: 1440, watched: false },
      }),
    ],
  },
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
      episode({ seriesId: 4, id: 40, number: 2, airDate: hoursFrom(SHELF_NOW, -48) }),
      episode({
        seriesId: 4,
        id: 41,
        number: 3,
        airDate: hoursFrom(SHELF_NOW, -24 * 30),
        progress: { positionSeconds: 1200, durationSeconds: 1440, watched: false },
      }),
    ],
  },
});

/** Two releases from two series, so «Lançando recentemente» is a row of two cards. */
const twoRecent = (): ApiStub => ({
  series: [
    series({
      id: 4,
      titleRomaji: 'Yagate Kimi ni Naru',
      bannerImage: 'https://img.invalid/b4.jpg',
    }),
    series({ id: 9, titleRomaji: 'Bloom Into You' }),
  ],
  episodes: {
    4: [episode({ seriesId: 4, id: 40, number: 2, airDate: hoursFrom(SHELF_NOW, -24) })],
    9: [episode({ seriesId: 9, id: 90, number: 5, airDate: hoursFrom(SHELF_NOW, -48) })],
  },
});

/**
 * Four half-watched shows and one release: the band has something to page, and the three sections
 * are all painted. The progress episodes aired a month ago, so they feed the band and never
 * «Lançando recentemente».
 */
const twoContinue = (): ApiStub => {
  const watching = (seriesId: number, id: number, days: number, position: number): EpisodeDTO =>
    episode({
      seriesId,
      id,
      number: 3,
      airDate: hoursFrom(SHELF_NOW, -24 * days),
      progress: { positionSeconds: position, durationSeconds: 1440, watched: false },
    });
  return {
    series: [
      series({
        id: 4,
        titleRomaji: 'Yagate Kimi ni Naru',
        bannerImage: 'https://img.invalid/b4.jpg',
      }),
      series({ id: 9, titleRomaji: 'Bloom Into You' }),
      series({ id: 11, titleRomaji: 'Death Note' }),
      series({ id: 12, titleRomaji: 'Ergo Proxy' }),
    ],
    episodes: {
      4: [
        episode({ seriesId: 4, id: 40, number: 2, airDate: hoursFrom(SHELF_NOW, -48) }),
        watching(4, 41, 30, 1200),
      ],
      9: [watching(9, 90, 31, 600)],
      11: [watching(11, 110, 32, 300)],
      12: [watching(12, 120, 33, 120)],
    },
  };
};

describe('<TvShelfPage /> — a banda e os dois carrosséis', () => {
  beforeEach(() => {
    pinClock();
  });

  it('pinta a banda, o carrossel de episódios e a grade da biblioteca, cada um medido pelo anel', async () => {
    stubApi(threeSections());
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);

    expect(document.querySelectorAll('.tv-home-list')).toHaveLength(0);

    // Both shelves register the element the ring measures; the band is one card, not a row.
    for (const name of ['Lançando recentemente', 'Biblioteca']) {
      const live = section(name);
      expect(live.querySelector('[data-tv-grid]')).not.toBeNull();
      // No vertical list survived the rebuild.
      expect(live.querySelector('.tv-row')).toBeNull();
    }

    // «Lançando recentemente» is the carousel; «Biblioteca» is the wall, and says so on the element.
    expect(
      section('Lançando recentemente')
        .querySelector('[data-tv-grid]')
        ?.getAttribute('data-tv-layout'),
    ).toBe('row');
    const wall = section('Biblioteca').querySelector('[data-tv-grid]');
    expect(wall?.getAttribute('data-tv-layout')).toBe('grid');
    expect(wall?.classList.contains('tv-library-grid')).toBe(true);
    expect(wall?.classList.contains('tv-home-row')).toBe(false);

    // The band: art and HUD. One entry in this seed → no pager (dots and arrows are earned by a
    // second entry, measured in the paging test below).
    const band = section('Continue assistindo');
    expect(band.querySelector('.tv-continue-art img')).not.toBeNull();
    expect(band.querySelector('.tv-continue-hud')).not.toBeNull();
    expect(band.querySelectorAll('[data-tv-band-dot]')).toHaveLength(0);
    expect(band.querySelectorAll('[data-tv-band-step]')).toHaveLength(0);

    // The episode carousel: a still and three short lines, never a 2:3 poster tile.
    const recent = cards('Lançando recentemente');
    expect(recent[0]?.classList.contains('tv-episode-tile')).toBe(true);
    expect(recent[0]?.querySelector('.tv-episode-still')).not.toBeNull();
    expect(recent[0]?.querySelector('.tv-episode-series')?.textContent).toBe('Yagate Kimi ni Naru');
    // The third line is the episode's title or nothing: the series' «TV · ano · eps» belongs to the
    // band's eyebrow, not to a 180px card, and the seed's episode has no title.
    expect(recent[0]?.querySelector('.tv-tile-meta')).toBeNull();
    // Negative: the episode card is not the poster card, which has the 2:3 thumb and title.
    expect(recent[0]?.querySelector('.tv-tile-title')).toBeNull();

    // The poster wall: the library, the 2:3 tile and the title under it — and never a lateral arrow.
    for (const tile of cards('Biblioteca')) {
      expect(tile.classList.contains('tv-tile')).toBe(true);
      expect(tile.querySelector('.tv-tile-thumb')).not.toBeNull();
      expect(tile.querySelector('.tv-tile-title')).not.toBeNull();
    }
    expect(section('Biblioteca').querySelectorAll('[data-tv-row-step]')).toHaveLength(0);

    expect(cards('Lançando recentemente')[0]?.querySelector('.tv-tile-episode')?.textContent).toBe(
      'S01E02',
    );
  });

  it('declara a geometria do 10-foot no shelf.css: margem 64, poster 210 e banda cheia', () => {
    const shelf = shelfCss();

    expect(ruleIn(shelf, '.tv-shelf')).toMatch(/--tv-shelf-margin: 64px/);
    expect(ruleIn(shelf, '.tv-shelf')).toMatch(/--tv-shelf-poster-w: 210px/);
    expect(ruleIn(shelf, '.tv-shelf')).toMatch(/--tv-shelf-band-h: 380px/);

    // One line, its own horizontal scroll, the safe margin as the row's padding.
    const row = ruleIn(shelf, '.tv-shelf .tv-home-row');
    expect(row).toMatch(/display: flex/);
    expect(row).toMatch(/flex-wrap: nowrap/);
    expect(row).toMatch(/overflow-x: auto/);
    /*
     * The row keeps the shelf's safe margin sideways and carries the vertical breathing room the
     * focused glow needs (operator's correction 6, run anime-tracker-ui-v5): 44px of glow and a 3px
     * ring cannot be cut at the top or the bottom of the line.
     */
    const blockPadding = /padding: (\d+)px var\(--tv-shelf-margin\)/.exec(row);
    expect(blockPadding).not.toBeNull();
    expect(Number(blockPadding?.[1])).toBeGreaterThanOrEqual(44);
    // «Lançando recentemente» pulls its frame up by the ring room the wall does not need, so
    // heading→card reads like the library wall's (~22px measured, was 68px) while the focused
    // card keeps the full glow room inside the row's own padding above.
    expect(ruleIn(shelf, '.tv-shelf .tv-home-episodes .tv-row-frame')).toMatch(/margin-top: -46px/);

    // The band: art covering the banner, the scrim over it, the HUD on top.
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-card')).toMatch(
      /height: var\(--tv-shelf-band-h\)/,
    );
    // The band's black shadow is the light one in both states (operator): the heavy shared
    // tokens stay off this card; the brand glows of the focus ring are not shadow.
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-card')).toMatch(
      /box-shadow: 0 2px 12px rgb\(0 0 0 \/ 35%\)/,
    );
    expect(ruleIn(shelf, ".tv-shelf .tv-continue-card[data-focused='true']")).not.toMatch(
      /--ui-shadow/,
    );
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-art img')).toMatch(/object-fit: cover/);
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-scrim')).toMatch(/linear-gradient/);
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-hud')).toMatch(/position: absolute/);

    // The episode card **is** a 16:9 frame; the poster card keeps the 2:3 of the artwork.
    expect(ruleIn(shelf, '.tv-shelf .tv-episode-tile')).toMatch(/aspect-ratio: 16 \/ 9/);
    expect(ruleIn(shelf, '.tv-shelf .tv-episode-still')).toMatch(/aspect-ratio: auto/);
    expect(cssRule('.tv-tile-thumb')).toMatch(/aspect-ratio: 2 \/ 3/);
    // The title is clamped to two lines, and reserves the height of two, so the covers line up.
    expect(cssRule('.tv-tile-title')).toMatch(/-webkit-line-clamp: 2/);
    expect(cssRule('.tv-tile-title')).toMatch(/min-height/);
  });

  it('pinta o cartão do 10-foot: poster sem borda, raio 16 e sombra em repouso', () => {
    // The poster is the object: no card border, no card padding, round corners and a soft shadow.
    const tile = cssRule('.tv-tile');
    expect(tile).toMatch(/border: 0/);
    expect(tile).toMatch(/padding: 0/);
    expect(tile).not.toMatch(/border: [1-9]/);

    expect(cssRule('.tv-tile-thumb')).toMatch(/border-radius: 16px/);
    expect(cssRule('.tv-tile-thumb')).toMatch(/box-shadow: var\(--ui-shadow\)/);
  });

  it('dá 30px de título de seção com margem de 64px', () => {
    const heading = cssRule('.tv-home-heading');
    expect(heading).toMatch(/font-size: 30px/);
    expect(heading).toMatch(/font-weight: 600/);
    expect(heading).toMatch(/padding: 0 64px/);
    // The shelf's own rhythm: 18px between sections, stated by the sheet the page loads.
    expect(ruleIn(shelfCss(), '.tv-shelf')).toMatch(/gap: 18px/);
  });

  it('does not paint a per-anime backdrop: the shell fixed layer is the only background', async () => {
    stubApi({
      series: [
        series({
          id: 1,
          titleRomaji: 'Anime 01',
          coverImage: 'https://img.invalid/c1.jpg',
          bannerImage: 'https://img.invalid/b1.jpg',
        }),
        series({
          id: 2,
          titleRomaji: 'Anime 02',
          coverImage: 'https://img.invalid/c2.jpg',
          bannerImage: 'https://img.invalid/b2.jpg',
        }),
      ],
    });
    renderHome();
    await settled(['Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('library:series:1'));

    // Spec 80: the focused card's banner/cover never becomes a page-background layer.
    expect(document.querySelector('.tv-focus-backdrop, .tv-shelf-backdrop')).toBeNull();
    expect(screen.queryByTestId('tv-focus-backdrop')).toBeNull();
    expect(document.querySelector('[style*="b1.jpg"], [style*="c1.jpg"]')).toBeNull();

    // DEPOIS: o anel anda e o foco acompanha o novo card, sem criar backdrop dinâmico.
    press('ArrowRight', 'library:series:2');
    expect(document.querySelector('.tv-focus-backdrop, .tv-shelf-backdrop')).toBeNull();
    expect(document.querySelector('[style*="b2.jpg"], [style*="c2.jpg"]')).toBeNull();
  });

  it('starts the ring on the presented banner entry, not on the remembered stop', async () => {
    stubApi(threeSections());
    // A previous visit left the ring deep in the library wall…
    tvFocusMemory.remember(TV_SHELF_FOCUS, 'library:series:11');
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);

    // …but the initial stop follows the banner on screen (continue:series:4) until the
    // viewer's next selection; the dynamic backdrop was removed (spec 80).
    await waitFor(() => expect(cardId()).toBe('continue:series:4'));
    expect(document.querySelector('.tv-focus-backdrop, .tv-shelf-backdrop')).toBeNull();
  });

  it('acende a fileira do foco e apaga as irmãs dela — antes, durante e depois', async () => {
    stubApi(plainLibrary(8));
    renderHome();
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    const dimmed = (): (string | null)[] =>
      cards('Biblioteca').map((card) => card.getAttribute('data-dimmed'));

    // BEFORE: the ring is on the first card of the one line; every other poster steps back.
    expect(cardId()).toBe('library:series:1');
    expect(dimmed()).toEqual(['false', 'true', 'true', 'true', 'true', 'true', 'true', 'true']);

    // DURING: walking the line keeps one card lit and moves the dimmed siblings with it.
    press('ArrowRight', 'library:series:2');
    expect(dimmed()).toEqual(['true', 'false', 'true', 'true', 'true', 'true', 'true', 'true']);

    // AFTER: a card six places down is the only one at full weight.
    press('ArrowRight', 'library:series:3');
    press('ArrowRight', 'library:series:4');
    press('ArrowRight', 'library:series:5');
    press('ArrowRight', 'library:series:6');
    press('ArrowRight', 'library:series:7');
    expect(dimmed()).toEqual(['true', 'true', 'true', 'true', 'true', 'true', 'false', 'true']);

    // Negative: the focused card is never one of the dimmed ones, in any state measured above.
    for (const card of cards('Biblioteca')) {
      if (card.getAttribute('data-focused') !== 'true') continue;
      expect(card.getAttribute('data-dimmed')).toBe('false');
    }
  });

  it('nas bordas da fileira clampa, e ↑/↓ trocam de seção', async () => {
    stubApi(threeSections());
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    // Down the band and the episode row into the poster row.
    expect(cardId()).toBe('continue:series:4');
    press('ArrowDown', 'recent:series:4');
    press('ArrowDown', 'library:series:9');

    // ← walks back along the row; at its first card the press clamps.
    press('ArrowRight', 'library:series:11');
    press('ArrowLeft', 'library:series:9');
    press('ArrowLeft', 'library:series:9');
    // The row has no second line: ↓ from the last section has nowhere to go.
    press('ArrowDown', 'library:series:9');

    // ↑ crosses back, section by section, and clamps at the band.
    press('ArrowUp', 'recent:series:4');
    press('ArrowUp', 'continue:series:4');
    press('ArrowUp', 'continue:series:4');

    press('ArrowDown', 'recent:series:4');
    press('ArrowDown', 'library:series:9');
  });

  it('as setas do carrossel são conquistadas pelo transbordo — a grade nunca as tem', async () => {
    stubApi(twoRecent());
    renderHome();
    await settled(['Lançando recentemente', 'Biblioteca']);

    const rowOf = (name: string): HTMLElement =>
      section(name).querySelector<HTMLElement>('[data-tv-grid]') as HTMLElement;
    const steps = (name: string): number =>
      section(name).querySelectorAll('[data-tv-row-step]').length;
    const overflow = (name: string): string | null =>
      section(name).querySelector('[data-tv-row-overflow]')?.getAttribute('data-tv-row-overflow') ??
      null;

    /** jsdom has no layout: the row's own widths are stated, then a press re-measures. */
    const paintWidths = (element: HTMLElement, scrollWidth: number, clientWidth: number): void => {
      Object.defineProperty(element, 'scrollWidth', { value: scrollWidth, configurable: true });
      Object.defineProperty(element, 'clientWidth', { value: clientWidth, configurable: true });
    };

    // BEFORE: two cards in a row wide enough for them. Nothing to page, so no arrow is painted.
    expect(steps('Lançando recentemente')).toBe(0);
    expect(overflow('Lançando recentemente')).toBe('false');
    expect(focusedCard()?.getAttribute('data-card-id')).toBe('recent:series:4');

    // DURING: the row overflows its box; the next press re-measures and the two arrows appear.
    paintWidths(rowOf('Lançando recentemente'), 1400, 800);
    press('ArrowRight', 'recent:series:9');
    await waitFor(() => expect(steps('Lançando recentemente')).toBe(2));
    expect(overflow('Lançando recentemente')).toBe('true');

    const prev = section('Lançando recentemente').querySelector<HTMLElement>(
      '[data-tv-row-step="prev"]',
    );
    const next = section('Lançando recentemente').querySelector<HTMLElement>(
      '[data-tv-row-step="next"]',
    );
    expect(prev?.getAttribute('aria-label')).toBe('Ver anteriores');
    expect(next?.getAttribute('aria-label')).toBe('Ver próximos');
    // Icon only: the accessible name is the label, the visible content is the chevron.
    expect(prev?.textContent).toBe('');
    expect(prev?.querySelector('svg')).not.toBeNull();
    expect(next?.textContent).toBe('');
    expect(next?.querySelector('svg')).not.toBeNull();

    // A click on the arrow pages the row and is not a click on the card: no route change.
    fireEvent.click(next as HTMLElement);
    expect(screen.getByTestId('location').textContent).toBe('/?tv=1');

    // AFTER: the row fits again; the same press takes the arrows away with it.
    paintWidths(rowOf('Lançando recentemente'), 800, 800);
    key('ArrowLeft');
    await waitFor(() => expect(steps('Lançando recentemente')).toBe(0));
    expect(overflow('Lançando recentemente')).toBe('false');

    // The wall is not a carousel even when its content is wider than the box: no arrows, ever.
    paintWidths(rowOf('Biblioteca'), 1900, 800);
    key('ArrowLeft');
    await waitFor(() => expect(cardId()).toBe('recent:series:4'));
    expect(steps('Biblioteca')).toBe(0);
    expect(overflow('Biblioteca')).toBe('false');
    expect(rowOf('Biblioteca').getAttribute('data-tv-layout')).toBe('grid');

    // Negative at the same instant: this fixture has no band, so no pager is painted anywhere.
    expect(screen.queryByRole('region', { name: 'Continue assistindo' })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// the library, as a wall
// ---------------------------------------------------------------------------

describe('<TvShelfPage /> — a biblioteca em grade', () => {
  beforeEach(() => {
    pinClock();
  });

  it('declara a grade vertical no shelf.css: auto-fill de 210px, gap do tema e margem 64', () => {
    const wall = ruleIn(shelfCss(), '.tv-shelf .tv-library-grid');
    expect(wall).toMatch(/display: grid/);
    expect(wall).toMatch(/grid-template-columns: repeat\(auto-fill, var\(--tv-shelf-poster-w\)\)/);
    expect(wall).toMatch(/gap: 26px var\(--tv-shelf-gutter\)/);
    expect(wall).toMatch(/padding: 14px var\(--tv-shelf-margin\) 12px/);
    // The wall never creates a sideways window; the page is the only scroller.
    expect(wall).not.toMatch(/overflow-x: auto/);
    expect(wall).toMatch(/overflow: visible/);
    // Negative: the carousel rule is the one that scrolls, and it is not the wall's selector.
    expect(ruleIn(shelfCss(), '.tv-shelf .tv-home-row')).toMatch(/overflow-x: auto/);
  });

  it('desce fileira a fileira com ↓/↑ mantendo a coluna, e ←/→ param na borda da fileira', async () => {
    stubApi(plainLibrary(9));
    renderHome(4);
    await settled(['Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('library:series:1'));

    const dimmed = (): string[] =>
      cards('Biblioteca').map((card) => card.getAttribute('data-dimmed') ?? '');

    // BEFORE: four columns; the focused first card lights its line (2–4) and the rest stands back.
    expect(dimmed()).toEqual([
      'false',
      'true',
      'true',
      'true',
      'false',
      'false',
      'false',
      'false',
      'false',
    ]);

    // DURING: ↓ steps to the same column of the line below; the dimmed set follows the line.
    press('ArrowDown', 'library:series:5');
    expect(dimmed()).toEqual([
      'false',
      'false',
      'false',
      'false',
      'false',
      'true',
      'true',
      'true',
      'false',
    ]);

    // The short last line is not a slide to the left: ↓ from the last line keeps the stop.
    press('ArrowDown', 'library:series:9');
    press('ArrowDown', 'library:series:9');

    // AFTER: ↑ climbs line by line, back to the top of the wall.
    press('ArrowUp', 'library:series:5');
    press('ArrowUp', 'library:series:1');

    // ←/→ walk the line and clamp at its edges — they never leave the wall sideways.
    press('ArrowRight', 'library:series:2');
    press('ArrowRight', 'library:series:3');
    press('ArrowRight', 'library:series:4');
    press('ArrowRight', 'library:series:4');
    press('ArrowLeft', 'library:series:3');

    // The wall has no arrows at any point: it is not a carousel.
    expect(section('Biblioteca').querySelectorAll('[data-tv-row-step]')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// OK on an episode
// ---------------------------------------------------------------------------

describe('<TvShelfPage /> — OK num episódio', () => {
  beforeEach(() => {
    pinClock();
  });

  /** A torrent answer, so the route state carries the hash this suite asserts. */
  const playable = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO =>
    playback({ hash: 'deadbeef', file_index: 0, ...overrides });

  const playbackReads = (calls: RequestRecord[], id: number): number =>
    calls.filter((call) => call.url === `/api/v1/episodes/${String(id)}/playback`).length;

  it('toca o episódio de «Lançando recentemente» que o anel aponta — não a série', async () => {
    const { calls } = stubApi({ ...twoRecent(), playback: { 40: playable() } });
    renderHome();
    await settled(['Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('recent:series:4'));

    key('Enter');

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/play'));
    expect(playbackReads(calls, 40)).toBe(1);
    // The route carries the answer it just received: series 4, episode 40, the API's own file.
    expect(screen.getByTestId('play-state').textContent).toBe('4:40:deadbeef');
    // And the origin: a play born on the home returns to the home (defeito 10), never to the series.
    expect(screen.getByTestId('play-return').textContent).toBe('/');
    // The way back still remembers the exact card that was pressed.
    expect(tvFocusMemory.recall(TV_SHELF_FOCUS)).toBe('recent:series:4');
    // Negative: the press never went through the series screen.
    expect(screen.getByTestId('location').textContent).not.toMatch(/^\/series/);
  });

  it('toca o episódio da banda de «Continue assistindo» com a mesma regra', async () => {
    const { calls } = stubApi({ ...seed(), playback: { 41: playable() } });
    renderHome();
    await settled(['Continue assistindo', 'Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('continue:series:4'));

    key('Enter');

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/play'));
    expect(playbackReads(calls, 41)).toBe(1);
    expect(screen.getByTestId('play-state').textContent).toBe('4:41:deadbeef');
    expect(screen.getByTestId('play-return').textContent).toBe('/');
  });

  it('enfileira pelo watch e toca na hora quando o episódio ainda não está tocável', async () => {
    const { calls } = stubApi({
      ...twoRecent(),
      playback: { 40: playable({ mode: 'none', hash: null }) },
      watch: () => ({
        status: 202,
        queueItemId: 'q1',
        state: 'downloading',
        playback: playable(),
        timedOut: false,
      }),
    });
    renderHome();
    await settled(['Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('recent:series:4'));

    key('Enter');

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/play'));
    // The press queued the episode through the same watch the series screen uses...
    expect(
      calls.filter(
        (call) => call.url === '/api/v1/series/4/episodes/1/2/watch' && call.method === 'POST',
      ),
    ).toHaveLength(1);
    // ...and opened the player on the watch's own answer, never the series page.
    expect(screen.getByTestId('play-state').textContent).toBe('4:40:deadbeef');
    expect(screen.getByTestId('location').textContent).not.toMatch(/^\/series/);
    expect(tvFocusMemory.recall(TV_SHELF_FOCUS)).toBe('recent:series:4');
  });

  it('mostra «Preparando o player…» e toca quando o episódio monta durante a espera', async () => {
    stubApi({
      ...twoRecent(),
      playback: {
        40: [
          playable({ mode: 'none', hash: null }),
          playable({ mode: 'none', hash: null }),
          playable(),
        ],
      },
      watch: () => ({
        status: 202,
        queueItemId: 'q1',
        state: 'preparing',
        playback: null,
        timedOut: false,
      }),
    });
    renderHome();
    await settled(['Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('recent:series:4'));

    key('Enter');

    // DURANTE: the wait overlay is on screen and nothing has navigated — neither play nor series.
    await waitFor(() =>
      expect(screen.getByTestId('tv-shelf-play-pending').textContent).toContain(
        'Preparando o player…',
      ),
    );
    expect(screen.getByTestId('location').textContent).toBe('/?tv=1');

    // DEPOIS: playback mounted during the wait and the player opened on it.
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/play'), {
      timeout: 20_000,
    });
    expect(screen.getByTestId('play-state').textContent).toBe('4:40:deadbeef');
  });

  it('mostra o erro do watch sem abrir a série nem o player', async () => {
    stubApi({
      ...twoRecent(),
      playback: { 40: playable({ mode: 'none', hash: null }) },
      watch: () => 409,
    });
    renderHome();
    await settled(['Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('recent:series:4'));

    key('Enter');

    await waitFor(() =>
      expect(screen.getByTestId('tv-shelf-play-pending').textContent?.trim()).not.toBe(''),
    );
    expect(screen.getByTestId('tv-shelf-play-pending').getAttribute('role')).toBe('alert');
    expect(screen.getByTestId('location').textContent).toBe('/?tv=1');
    expect(screen.queryByTestId('play-state')?.textContent).toBe('');
  });

  it('não lê playback para um card de série da biblioteca', async () => {
    const { calls } = stubApi({ ...plainLibrary(2), playback: {} });
    renderHome();
    await settled(['Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('library:series:1'));

    key('Enter');

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/series/1?tv=1'));
    expect(calls.some((call) => call.url.includes('/playback'))).toBe(false);
  });

  it('não pede o mesmo episódio duas vezes quando OK é apertado em duplicidade', async () => {
    // `null` is a read that never answers: the second press lands while the first is in flight.
    const { calls } = stubApi({ ...twoRecent(), playback: { 40: null } });
    renderHome();
    await settled(['Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('recent:series:4'));

    key('Enter');
    key('Enter');

    await waitFor(() => expect(playbackReads(calls, 40)).toBe(1));
    // DURING: nothing was navigated while the read is pending.
    expect(screen.getByTestId('location').textContent).toBe('/?tv=1');
  });
});

// ---------------------------------------------------------------------------
// the scroll pass, wired
// ---------------------------------------------------------------------------

describe('<TvShelfPage /> — a rolagem que não corta o primeiro cartão', () => {
  it('sobe o delta medido quando o cartão focado fica acima da faixa da página', async () => {
    injectCss(tvCss());
    stubApi(plainLibrary(8));
    renderHome(3);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    const scroller = document.querySelector('.tv-home') as HTMLElement;
    // A 1080p screen: the scrollport is the whole window, the sheet pads 24 on top and 64 below.
    scroller.getBoundingClientRect = () => rect(0, 1080, 1920);
    const scrollBy = vi.fn();
    Object.defineProperty(scroller, 'scrollBy', { value: scrollBy, configurable: true });

    // The first card, after coming back up from the ninth: its top is at 10 — "visible" to every
    // `scrollIntoView`, and completely under the page's top padding.
    const first = cards('Biblioteca')[0] as HTMLElement;
    first.getBoundingClientRect = () => rect(10, 420);

    // Walk down and back: the ring move is what triggers the pass.
    key('ArrowDown');
    key('ArrowUp');

    await waitFor(() => expect(scrollBy).toHaveBeenCalled());
    expect(scrollBy).toHaveBeenLastCalledWith({
      top: 10 - (24 + CARD_MARGIN),
      behavior: 'auto',
    });
  });

  it('não rola quando o cartão já está inteiro dentro da faixa', async () => {
    injectCss(tvCss());
    stubApi(plainLibrary(8));
    renderHome(3);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    const scroller = document.querySelector('.tv-home') as HTMLElement;
    scroller.getBoundingClientRect = () => rect(0, 1080, 1920);
    const scrollBy = vi.fn();
    Object.defineProperty(scroller, 'scrollBy', { value: scrollBy, configurable: true });

    const first = cards('Biblioteca')[0] as HTMLElement;
    first.getBoundingClientRect = () => rect(120, 420);

    key('ArrowDown');
    key('ArrowUp');

    await waitFor(() => expect(cardId()).toBe('library:series:1'));
    expect(scrollBy).not.toHaveBeenCalled();
  });

  /**
   * The carousel's own pass. Reduced motion is pinned so the move is one synchronous assignment
   * (`rowScrollPlan` answers `auto`) instead of a rAF tween jsdom would never finish; the geometry is
   * stated, because jsdom has no layout to measure.
   */
  const stubReducedMotion = (): void => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
  };

  const box = (left: number, right: number): DOMRect =>
    ({
      top: 0,
      bottom: 315,
      height: 315,
      left,
      right,
      width: right - left,
      x: left,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;

  it('desliza o carrossel pelo excesso medido quando o cartão focado está cortado à direita', async () => {
    pinClock();
    stubReducedMotion();
    stubApi(twoRecent());
    renderHome();
    await settled(['Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('recent:series:4'));

    const row = document.querySelector('#tv-section-recent [data-tv-grid]') as HTMLElement;
    row.style.paddingLeft = '64px';
    row.style.paddingRight = '64px';
    row.getBoundingClientRect = () => box(0, 1920);

    // The row's visible window is 64…1856; the second card runs to 2110, 254px past the margin.
    const second = cards('Lançando recentemente')[1] as HTMLElement;
    second.getBoundingClientRect = () => box(1900, 2110);

    key('ArrowRight');
    await waitFor(() => expect(cardId()).toBe('recent:series:9'));
    await waitFor(() => expect(row.scrollLeft).toBe(254));
  });

  it('não desliza o carrossel quando o cartão focado já está inteiro entre as margens', async () => {
    pinClock();
    stubReducedMotion();
    stubApi(twoRecent());
    renderHome();
    await settled(['Lançando recentemente', 'Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('recent:series:4'));

    const row = document.querySelector('#tv-section-recent [data-tv-grid]') as HTMLElement;
    row.style.paddingLeft = '64px';
    row.style.paddingRight = '64px';
    row.getBoundingClientRect = () => box(0, 1920);

    const second = cards('Lançando recentemente')[1] as HTMLElement;
    second.getBoundingClientRect = () => box(300, 510);

    key('ArrowRight');
    await waitFor(() => expect(cardId()).toBe('recent:series:9'));
    expect(row.scrollLeft).toBe(0);
  });

  it('não desliza a grade da biblioteca, mesmo com um cartão «cortado» à direita', async () => {
    stubReducedMotion();
    stubApi(plainLibrary(8));
    renderHome();
    await settled(['Biblioteca']);
    await waitFor(() => expect(cardId()).toBe('library:series:1'));

    const wall = document.querySelector('#tv-section-library [data-tv-grid]') as HTMLElement;
    wall.style.paddingLeft = '64px';
    wall.style.paddingRight = '64px';
    wall.getBoundingClientRect = () => box(0, 1920);

    const second = cards('Biblioteca')[1] as HTMLElement;
    second.getBoundingClientRect = () => box(1900, 2110);

    key('ArrowRight');
    await waitFor(() => expect(cardId()).toBe('library:series:2'));
    // The wall has no sideways window: the pass reads its layout and leaves `scrollLeft` alone.
    expect(wall.getAttribute('data-tv-layout')).toBe('grid');
    expect(wall.scrollLeft).toBe(0);
  });

  it('a página rola de verdade, com a barra invisível, e não carrega mais barra de busca', () => {
    // `scroll-padding` is a property of a scroll container: the page has to *be* one for the native
    // path (and for `scrollIntoView` anywhere else in the bundle) to agree with the ring's pass.
    // Since the v5 corrections the vertical scroll is real (`auto`) and only the bar is invisible,
    // so the wheel and the ring's pass both move the page and nothing paints a track over the wall.
    const home = cssRule('.tv-home');
    expect(home).toMatch(/overflow-y: auto/);
    expect(home).not.toMatch(/overflow-y: hidden/);
    expect(home).toMatch(/scrollbar-width: none/);
    expect(home).toMatch(/scroll-padding-top: 112px/);
    expect(home).toMatch(/height: 100vh/);
    expect(ruleIn(tvCss(), '.tv-home::-webkit-scrollbar')).toMatch(/display: none/);
    // T51 §2: the field moved into the rail, so the sheet has no bar to be sticky.
    expect(tvCss()).not.toMatch(/\.tv-home-search/);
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

  it('o anel é o do app — gradiente da marca com glow — e o retângulo do browser fica morto', async () => {
    paintBrowserFocusRing();
    injectCss(tvCss());
    stubApi({ series: [series({ id: 9 }), series({ id: 11, titleRomaji: 'Death Note' })] });
    renderHome(2);
    await settled(['Biblioteca']);
    await waitFor(() => expect(focusedCard()).not.toBeNull());

    const card = focusedCard() as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(card));

    // The browser paints its own rectangle on a focus-visible element; the sheet's `outline: none`
    // wins, so the only ring the viewer sees is the one the sheet draws itself.
    expect(getComputedStyle(card).outline).toBe('none');
    expect(`${getComputedStyle(card).outline}${getComputedStyle(card).outlineColor}`).not.toMatch(
      /255,\s*255,\s*255|#fff|white/i,
    );

    // Since the v5 corrections the one ring of the mode is the brand gradient — the same band
    // «Lançando recentemente» draws — with its glow, and the focused card still scales up. Both are
    // painted from `data-focused`, the engine's state, and from no other selector.
    expect(cssRule(".tv-tile[data-focused='true'] .tv-tile-thumb")).toMatch(
      /0 0 28px rgb\(255 77 141/,
    );
    expect(
      cssRule(".tv-tile[data-focused='true'] .tv-tile-thumb:not(.tv-episode-still)::before"),
    ).toMatch(/background: var\(--tv-brand-grad\)/);
    expect(
      cssRule(".tv-tile[data-focused='true'] .tv-tile-thumb:not(.tv-episode-still)::before"),
    ).toMatch(/padding: 3px/);
    expect(cssRule(".tv-tile[data-focused='true']")).toMatch(/transform: scale\(1\.06\)/);
    // Negative: the resting poster has no ring and no glow; only the focused rule draws them.
    expect(cssRule('.tv-tile-thumb')).not.toMatch(/28px/);
    expect(cssRule('.tv-tile-thumb')).not.toMatch(/--tv-brand-grad/);
  });
});

// ---------------------------------------------------------------------------
// the shell
// ---------------------------------------------------------------------------

describe('<App /> in TV mode', () => {
  it('renders no title bar at all and mounts the home on /tv', async () => {
    window.history.pushState({}, '', '/?tv=1');
    stubApi({ series: [series({ id: 9 })] });

    render(<App />);

    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(document.querySelector('.ui-app-header')).toBeNull();
    expect(screen.queryByText('AniDeck')).toBeNull();
    expect(screen.queryByText('Sua estante')).toBeNull();
    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());
  });

  it('takes the mode from the route: /tv needs no ?tv=1', async () => {
    window.history.pushState({}, '', '/');
    stubApi({ series: [series({ id: 9 })] });

    render(<App />);

    // The route *is* the signal: a browser preview of /tv shows what the television shows, and the
    // desktop library keeps its bar because it lives somewhere else.
    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(document.querySelector('.ui-app-header')).toBeNull();
    expect(screen.queryByText('AniDeck')).toBeNull();
    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());
  });
});

/**
 * Defeito 4 (run anime-tracker-ui-v8): na estante e na parede de resultados o anel, o zoom e a
 * sombra pertencem **à capa**, não ao botão do card. A regra do v7 desenhava a banda na caixa do
 * `.tv-tile`, com o título e a linha de meta dentro do retângulo; o operador trocou a regra para
 * cards de anime. O card de EPISÓDIO 16:9 mantém o tratamento próprio (anel externo, abaixo no
 * arquivo de estilo) e não é o objeto destas asserções.
 *
 * Como no jsdom nada é pintado, o que este bloco lê é a folha como escrita — o mesmo pino de
 * contrato de CSS usado nas outras regras do modo. A cor e a geometria reais são medidas no
 * Chromium, em `tests/tv-nav/v8-shelf.spec.ts`.
 */
describe('/tv — o anel do card de anime veste a capa (run anime-tracker-ui-v8, defeito 4)', () => {
  const CARD = ".tv-shelf .tv-tile[data-focused='true']:not(.tv-episode-tile)";
  const THUMB = `${CARD} .tv-tile-thumb`;
  const EPISODE_THUMB = ".tv-shelf .tv-episode-tile[data-focused='true'] .tv-tile-thumb";

  it('o card não escala, não projeta sombra e não pinta banda própria', () => {
    const card = ruleIn(shelfCss(), CARD);
    expect(card).not.toBe('');
    expect(card).toMatch(/transform:\s*none/);
    expect(card).toMatch(/box-shadow:\s*none/);
    expect(card).not.toMatch(/--tv-brand-grad|--tv-brand-from/);
    expect(ruleIn(shelfCss(), `${CARD}::before`)).toMatch(/content:\s*none/);
  });

  it('a capa cresce e veste a banda/glow, no retângulo dela', () => {
    const thumb = ruleIn(shelfCss(), THUMB);
    expect(thumb).not.toBe('');
    expect(thumb).toMatch(/transform:\s*scale\(1\.06\)/);
    expect(thumb).toMatch(/0 0 28px rgb\(255 77 141 \/ 45%\)/);
    expect(thumb).toMatch(/0 0 44px rgb\(255 154 61 \/ 30%\)/);
    expect(thumb).toMatch(/var\(--ui-shadow-lg\)/);
  });

  it('o card de episódio 16:9 mantém o próprio anel, sem glow duplicado na imagem', () => {
    const still = ruleIn(shelfCss(), EPISODE_THUMB);
    expect(still).not.toBe('');
    expect(still).toMatch(/box-shadow:\s*var\(--ui-shadow\)/);
    expect(still).not.toMatch(/255 77 141|255 154 61/);
    // O anel externo do card de episódio continua escrito (não é este defeito que o remove).
    expect(ruleIn(shelfCss(), ".tv-shelf .tv-episode-tile[data-focused='true']")).toMatch(
      /0 0 0 3px var\(--tv-brand-from\)/,
    );
  });
});

describe('spec 83 — pull-to-refresh da biblioteca', () => {
  it('refaz a biblioteca e os episódios das séries ao soltar o gesto', async () => {
    setMobileViewportForPullRefresh();
    const { calls } = stubApi(seed());
    render(
      <MemoryRouter initialEntries={['/?tv=1']}>
        <TvRefreshProvider>
          <TvShelfPage gridColumns={2} />
        </TvRefreshProvider>
      </MemoryRouter>,
    );

    const shelf = await screen.findByRole('region', { name: 'Estante da TV' });
    const seriesReads = (): number =>
      calls.filter((call) => call.url === '/api/v1/series' && call.method === 'GET').length;
    const episodeReads = (): number =>
      calls.filter((call) => /^\/api\/v1\/series\/\d+\/episodes$/.test(call.url)).length;
    await waitFor(() => expect(seriesReads()).toBe(1));
    await waitFor(() => expect(episodeReads()).toBeGreaterThan(0));
    const seriesBefore = seriesReads();
    const episodesBefore = episodeReads();

    pullToRefreshForTests(shelf);

    await waitFor(() => expect(seriesReads()).toBe(seriesBefore + 1));
    await waitFor(() => expect(episodeReads()).toBeGreaterThan(episodesBefore));
    expect(screen.queryByRole('status', { name: /Atualizando/ })).toBeNull();
  });

  it('descarta o cache antigo quando o refresh de episódios responde lista vazia', async () => {
    setMobileViewportForPullRefresh();
    const stub = seed();
    const { calls } = stubApi(stub);
    const tree = () => (
      <MemoryRouter initialEntries={['/?tv=1']}>
        <TvRefreshProvider>
          <TvShelfPage gridColumns={2} />
        </TvRefreshProvider>
      </MemoryRouter>
    );
    const reads4 = (): number =>
      calls.filter((call) => call.url === '/api/v1/series/4/episodes').length;
    const first = render(tree());

    const shelf = await screen.findByRole('region', { name: 'Estante da TV' });
    await waitFor(() => expect(reads4()).toBe(1));

    stub.episodes = { 4: [] };
    pullToRefreshForTests(shelf);
    expect(document.querySelector('[data-tv-refresh-indicator]')).not.toBeNull();
    await waitFor(() => expect(document.querySelector('[data-tv-refresh-indicator]')).toBeNull());
    expect(reads4()).toBe(2);

    first.unmount();
    render(tree());
    await screen.findByRole('region', { name: 'Estante da TV' });
    await waitFor(() => expect(reads4()).toBe(3));
  });
});
