import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackDTO } from '../api/types';
import { episodeRow, seriesChips, TvSeriesPage } from './TvSeriesPage';
import {
  focusScrollDelta,
  genreChips,
  initialEpisodeIndex,
  MAX_GENRE_CHIPS,
  playerSessionUrl,
  playerSupportsTranslation,
  playerUrlWith,
  progressLabel,
  progressPercent,
  progressReportUrl,
  scoreBadge,
  seriesMetaLine,
  seriesSynopsis,
  situationFlags,
  situationOf,
  subtitlePreference,
  watchPollVerdict,
  WATCH_POLL_TIMEOUT_MS,
} from './seriesNavigation';
import type { TvDownloadSnapshot, TvEpisode, TvSeriesDetail } from './tvSeriesApi';
import { tvNavigation } from './tvNavigation';
import { tvFocusMemory, tvSeriesFocus } from './tvFocusMemory';

/**
 * T37/F5 acceptance for `/tv/series/:id` (S4).
 *
 * The screen answers four questions and this file asks them in that order: *where does the list
 * open* (the three situations of the spec), *what does a row say* (still, seal, progress, or the
 * action), *what does OK do* (player with `&report=`/`&translate=1`, or `POST …/watch` + spinner),
 * and *what does the remote do* (↑↓ in the season, ←→ to the chips, 461 back to the shelf).
 *
 * The pure half of each rule is asserted directly — it is where the bugs live — and the DOM half is
 * only asserted for what a viewer can see: the focused item, the chip that went to the api, the
 * image that was actually painted.
 */

const PLAYER_BASE = 'http://player.local:8482/watch';
const HASH = '0123456789abcdef0123456789abcdef01234567';
const ORIGIN = window.location.origin;

const episode = (overrides: Partial<TvEpisode> = {}): TvEpisode => ({
  id: 14,
  seriesId: 2,
  season: 4,
  number: 1,
  title: null,
  airDate: '2026-10-02T16:53:00.000Z',
  monitored: true,
  hasFile: true,
  aired: true,
  file: null,
  status: 'imported',
  download: null,
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
  ...overrides,
});

const detail = (overrides: Partial<TvSeriesDetail> = {}): TvSeriesDetail => ({
  id: 2,
  anilistId: 178083,
  malId: 59088,
  titleRomaji: 'Tokyo Revengers: Santen Sensou-hen',
  titleEnglish: 'Tokyo Revengers: War of the Three Titans Arc',
  titleNative: '東京リベンジャーズ 三天戦争編',
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  season: 4,
  rootFolder: '/animes/Tokyo Revengers',
  monitored: true,
  autoDownload: true,
  airingStatus: 'RELEASING',
  nextEpisodeNumber: 8,
  nextEpisodeAt: '2026-11-20T16:53:00.000Z',
  coverImage: 'http://art.local/cover.jpg',
  bannerImage: 'http://art.local/banner.jpg',
  genres: [],
  studios: [],
  averageScore: null,
  createdAt: '2026-11-07T22:28:08.956Z',
  relations: [],
  episodes: [1, 2, 3, 4].map((number) =>
    episode({
      id: 13 + number,
      number,
      thumbUrl: `http://player.local:8498/thumb/${HASH}/${number - 1}?t=144`,
      progress:
        number === 1
          ? { positionSeconds: 1224, durationSeconds: 1440, watched: true }
          : number === 2
            ? { positionSeconds: 360, durationSeconds: 1440, watched: false }
            : null,
    }),
  ),
  ...overrides,
});

const playable = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: HASH,
  file_index: 0,
  title: 'Tokyo Revengers · E01',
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
    json: async () => (body === undefined ? undefined : (JSON.parse(text) as unknown)),
  } as unknown as Response;
};

type Handler = (init: RequestInit) => Response;

/** Stubs `fetch` per `METHOD url`; an unlisted call fails loudly so a stray request is never silent. */
const stubFetch = (handlers: Record<string, Handler>): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const handler = handlers[`${method} ${url}`] ?? handlers[url];
    if (handler === undefined)
      return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
    return Promise.resolve(handler({ ...init, method }));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

/** One playback per episode that has a file, so the page's own reads are all answered. */
const playbackHandlers = (series: TvSeriesDetail): Record<string, Handler> => {
  const handlers: Record<string, Handler> = {};
  for (const row of series.episodes) {
    if (row.id === null || !row.hasFile) continue;
    handlers[`/api/v1/episodes/${row.id}/playback`] = () =>
      jsonResponse({
        body: playable({
          file_index: row.number - 1,
          subtitle: { state: row.number === 3 ? 'live' : 'ptbr', source: 'embedded' },
        }),
      });
  }
  return handlers;
};

const renderPage = (series: TvSeriesDetail = detail()): void => {
  stubFetch({
    [`/api/v1/series/${series.id}`]: () => jsonResponse({ body: series }),
    ...playbackHandlers(series),
  });
  render(
    <MemoryRouter initialEntries={[`/tv/series/${series.id}`]}>
      <Routes>
        <Route path="/tv/series/:id" element={<TvSeriesPage />} />
      </Routes>
    </MemoryRouter>,
  );
};

const focusedCardId = (): string | null | undefined =>
  document.activeElement?.getAttribute('data-card-id');

const chipId = (): string | null => document.activeElement?.getAttribute('data-chip-id') ?? null;

const CHIP_IDS = ['situation:downloading', 'situation:monitoring', 'situation:paused', 'subtitle'];

/**
 * Walks the remote to a chip, deterministically: the top of the season, then ← (which lands on the
 * first chip of the row), then → one chip at a time. No test may depend on where the list happened
 * to open — that is a different assertion, made on its own.
 */
const focusChip = async (target: string): Promise<void> => {
  for (let step = 0; step < 6 && focusedCardId() !== '4:1'; step += 1) {
    press('ArrowUp');
    await waitFor(() => expect(focusedCardId()).not.toBeNull());
  }
  press('ArrowLeft');
  await waitFor(() => expect(chipId()).toBe(CHIP_IDS[0]));
  for (const candidate of CHIP_IDS.slice(1)) {
    press('ArrowRight');
    await waitFor(() => expect(chipId()).toBe(candidate));
    if (candidate === target) return;
  }
  expect(chipId()).toBe(target);
};

const press = (key: string, keyCode?: number): void => {
  fireEvent.keyDown(window, keyCode === undefined ? { key } : { key, keyCode });
};

const episodesRegion = async (): Promise<HTMLElement> =>
  screen.findByRole('region', { name: 'Episódios' });

/**
 * jsdom in this project runs on `about:blank`, where `localStorage` is not available at all (an
 * opaque origin has no store). The screen's persistence is the thing under test, so the suite
 * installs a real `Storage`-shaped store instead of skipping the assertions.
 */
const memoryStore = new Map<string, string>();

const installLocalStorage = (): void => {
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string): string | null => memoryStore.get(key) ?? null,
      setItem: (key: string, value: string): void => {
        memoryStore.set(key, String(value));
      },
      removeItem: (key: string): void => {
        memoryStore.delete(key);
      },
      clear: (): void => {
        memoryStore.clear();
      },
      key: (index: number): string | null => [...memoryStore.keys()][index] ?? null,
      get length(): number {
        return memoryStore.size;
      },
    },
  });
};

beforeEach(() => {
  installLocalStorage();
  window.localStorage.clear();
  window.sessionStorage.clear();
  // Every test that is not about the default owns the preference explicitly.
  subtitlePreference.write(true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // A stylesheet a test injected lives in `head`, which `cleanup()` does not touch.
  for (const injected of Array.from(document.head.querySelectorAll('style[data-test-css]'))) {
    injected.remove();
  }
});

/**
 * The screen's own sheet as written, for the assertions that are about the paint and not the DOM.
 *
 * Same resolution as `TvShelfPage.test.tsx`: `import.meta.url` is the vite dev URL under jsdom, so
 * the path comes from the test's working directory (`apps/web` under vitest, the repo root when it
 * is invoked by hand) and the first candidate that exists wins.
 */
const CSS_PATH = ['src/tv/tvSeries.css', 'apps/web/src/tv/tvSeries.css']
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));

const seriesCss = (): string => (CSS_PATH === undefined ? '' : readFileSync(CSS_PATH, 'utf8'));

const THEME_PATH = ['src/theme.css', 'apps/web/src/theme.css']
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));

/** The accent the app actually ships, read from the token sheet rather than guessed here. */
const accentToken = (): string => {
  const theme = THEME_PATH === undefined ? '' : readFileSync(THEME_PATH, 'utf8');
  return /--accent:\s*([^;]+);/.exec(theme)?.[1]?.trim() ?? '';
};

/** The `{ … }` of one top-level rule: `.tv-series-chip[data-focused='true'] { … }`. */
const cssRule = (selector: string): string => {
  const source = seriesCss();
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

/** A stylesheet injected for one test, tagged so `afterEach` can take it back out. */
const injectCss = (text: string): void => {
  const style = document.createElement('style');
  style.setAttribute('data-test-css', 'true');
  style.textContent = text;
  document.head.append(style);
};

/** Any colour a viewer would call white, in the forms a computed style answers. */
const WHITE = /255,\s*255,\s*255|#fff\b|#ffffff\b|\bwhite\b/i;

/* ------------------------------------------------------------------------- */

describe('initialEpisodeIndex — the three situations of pedido 3', () => {
  const progress = (watched: boolean, position = 100) => ({
    progress: { positionSeconds: position, durationSeconds: 1440, watched },
  });

  it('opens on the last episode with progress that is not watched', () => {
    const episodes = [
      progress(true),
      progress(true),
      progress(false, 900),
      progress(false, 300),
      { progress: null },
    ];
    // The *last* started one: E04 at 300 s, not E03 at 900 s.
    expect(initialEpisodeIndex(episodes)).toBe(3);
  });

  it('opens on the episode after the last watched when the season is finished', () => {
    expect(initialEpisodeIndex([progress(true), progress(true), { progress: null }])).toBe(2);
    // All watched and nothing left: the last episode, because the ring needs a real stop.
    expect(initialEpisodeIndex([progress(true), progress(true)])).toBe(1);
    // A mid-season gap is skipped: E03 has no progress, the answer is still the next episode.
    expect(
      initialEpisodeIndex([progress(true), progress(true), { progress: null }, { progress: null }]),
    ).toBe(2);
  });

  it('opens on the first episode when nothing was ever watched', () => {
    expect(initialEpisodeIndex([{ progress: null }, { progress: null }])).toBe(0);
    expect(initialEpisodeIndex([])).toBe(0);
  });

  it('prefers the api verdict over the position: watched is not recomputed here', () => {
    // 95% played but the api did not call it watched: still the episode to resume.
    expect(initialEpisodeIndex([progress(false, 1368)])).toBe(0);
    // 10% left and the api says watched: it must be skipped, not resumed.
    expect(initialEpisodeIndex([progress(true, 1296), { progress: null }])).toBe(1);
  });
});

describe('what a still says', () => {
  it('prints the progress the api answered, in minutes left', () => {
    expect(progressLabel({ positionSeconds: 720, durationSeconds: 1440, watched: false })).toBe(
      'faltam 12 min',
    );
    expect(progressLabel({ positionSeconds: 1430, durationSeconds: 1440, watched: false })).toBe(
      'faltam segundos',
    );
    expect(progressLabel({ positionSeconds: 1440, durationSeconds: 1440, watched: true })).toBe(
      'assistido',
    );
    expect(progressLabel(null)).toBeNull();
    expect(progressPercent({ positionSeconds: 360, durationSeconds: 1440, watched: false })).toBe(
      25,
    );
    expect(progressPercent(null)).toBeNull();
  });

  it('builds a playable row with the seal and a dead row with the action', () => {
    const open = episodeRow(episode(), playable({ mode: 'live' }));
    expect(open).toMatchObject({ code: 'S04E01', title: 'Episódio 1', playable: true });
    expect(open.seal).toEqual({ label: 'PT-BR', tone: 'success' });
    expect(open.playerUrl).toContain(`hash=${HASH}`);

    const waiting = episodeRow(episode({ hasFile: false }), {
      ...playable(),
      mode: 'none',
      hash: null,
      file_index: null,
      reason: 'no_download',
    });
    expect(waiting).toMatchObject({
      playable: false,
      canWatchNow: true,
      note: 'Assistir enquanto baixa',
      seal: null,
    });

    // An episode that has not aired is not a defect and does not offer a download.
    const future = episodeRow(episode({ aired: false, hasFile: false }), null);
    expect(future).toMatchObject({
      playable: false,
      canWatchNow: false,
      note: 'ainda não foi ao ar',
    });
  });
});

describe('the player URL', () => {
  it('appends the report URL and, when the chip is on, the translation flag', () => {
    expect(
      playerUrlWith('http://p.local/?hash=abc&index=0&autoplay=1', {
        reportUrl: 'http://tracker.local/api/v1/episodes/14/progress',
        translate: true,
      }),
    ).toBe(
      'http://p.local/?hash=abc&index=0&autoplay=1&report=http%3A%2F%2Ftracker.local%2Fapi%2Fv1%2Fepisodes%2F14%2Fprogress&translate=1',
    );

    expect(playerUrlWith('http://p.local/?hash=abc', { reportUrl: null, translate: false })).toBe(
      'http://p.local/?hash=abc',
    );
  });

  it('names the episode that reports its progress, and nothing when there is no row', () => {
    expect(progressReportUrl('http://tracker.local:8481/', 14)).toBe(
      'http://tracker.local:8481/api/v1/episodes/14/progress',
    );
    expect(progressReportUrl(ORIGIN, null)).toBeNull();
  });

  it('reads the player session for the subtitle default', () => {
    expect(playerSupportsTranslation({ sub_translate: 'auto' })).toBe(true);
    expect(playerSupportsTranslation({ sub_translate: 'off' })).toBe(false);
    expect(playerSupportsTranslation({})).toBe(true);
    expect(playerSupportsTranslation(null)).toBe(true);
    expect(playerSessionUrl('http://p.local:8498?token=abc', null)).toBe(
      'http://p.local:8498/api/session?token=abc',
    );
  });
});

describe('the watch polling verdict', () => {
  const snapshot = (overrides: Partial<TvDownloadSnapshot> = {}): TvDownloadSnapshot => ({
    state: 'downloading',
    hasFile: false,
    ...overrides,
  });

  it('waits while the torrent is in flight and is ready once the file landed', () => {
    expect(watchPollVerdict(snapshot(), 4_000)).toBe('wait');
    expect(watchPollVerdict(snapshot({ state: 'imported' }), 4_000)).toBe('ready');
    expect(watchPollVerdict(snapshot({ hasFile: true }), 4_000)).toBe('ready');
  });

  it('fails on a dead row and on the 2 min budget, never on a 404 alone', () => {
    expect(watchPollVerdict(snapshot({ state: 'failed' }), 4_000)).toBe('failed');
    expect(watchPollVerdict(snapshot({ state: 'cancelled' }), 4_000)).toBe('failed');
    expect(watchPollVerdict(snapshot(), WATCH_POLL_TIMEOUT_MS)).toBe('failed');
    expect(watchPollVerdict(null, 4_000)).toBe('wait');
  });
});

describe('the left column words', () => {
  it('counts the episodes it has, with the year and the format', () => {
    expect(seriesMetaLine(detail())).toBe('2026 · TV · 4 episódios');
    expect(seriesMetaLine(detail({ year: null, episodes: [], episodesTotal: null }))).toBe(
      'ano desconhecido · TV · nenhum episódio',
    );
  });

  it('names the main studio at the end of the facts line', () => {
    // The api orders studios main-first, so `studios[0]` is the name the line prints.
    expect(seriesMetaLine(detail({ studios: ['LIDENFILMS', 'Pony Canyon'] }))).toBe(
      '2026 · TV · 4 episódios · LIDENFILMS',
    );
    // No studio is a missing fact, not a placeholder: the line keeps what it knows.
    expect(seriesMetaLine(detail({ studios: [] }))).toBe('2026 · TV · 4 episódios');
    expect(seriesMetaLine(detail({ studios: ['   '] }))).toBe('2026 · TV · 4 episódios');
  });

  it('caps the genre chips at four, in AniList order and without repeats', () => {
    expect(genreChips(['Action', 'Drama', 'Romance', 'Supernatural', 'Mystery', 'Comedy'])).toEqual(
      ['Action', 'Drama', 'Romance', 'Supernatural'],
    );
    expect(MAX_GENRE_CHIPS).toBe(4);
    expect(genreChips(['Drama', ' ', 'Drama', 'Romance'])).toEqual(['Drama', 'Romance']);
    expect(genreChips([])).toEqual([]);
    expect(genreChips(null)).toEqual([]);
  });

  it('formats the score on the 0–10 scale and paints nothing when it is unknown', () => {
    expect(scoreBadge(77)).toBe('★ 7.7');
    expect(scoreBadge(82)).toBe('★ 8.2');
    expect(scoreBadge(100)).toBe('★ 10.0');
    // Unknown is not a zero: an unrated entry wears no badge at all.
    expect(scoreBadge(null)).toBeNull();
    expect(scoreBadge(undefined)).toBeNull();
    expect(scoreBadge(Number.NaN)).toBeNull();
    // Outside 0–100 is not a score either.
    expect(scoreBadge(-3)).toBeNull();
    expect(scoreBadge(140)).toBeNull();
  });

  it('keeps a focused episode whole, with a margin, and never drifts', () => {
    const list = { top: 100, bottom: 900 };

    // Already whole: no movement at all.
    expect(focusScrollDelta({ top: 300, bottom: 426 }, list)).toBe(0);

    // Cut at the top: the list scrolls UP (negative delta) by what is missing plus the margin.
    expect(focusScrollDelta({ top: 60, bottom: 186 }, list)).toBe(-60);

    // Cut at the bottom: positive, so the list scrolls down by the overhang plus the margin.
    expect(focusScrollDelta({ top: 860, bottom: 986 }, list)).toBe(106);

    // The first episode sits 12px above the margin but is whole on screen and the list is already at
    // its start: the answer is 0, not a scroll the browser would clamp away.
    expect(
      focusScrollDelta({ top: 108, bottom: 234 }, list, { scrollTop: 0, maxScroll: 877 }),
    ).toBe(0);
    // It never asks to scroll past the list's own range either.
    expect(focusScrollDelta({ top: 60, bottom: 186 }, list, { scrollTop: 30 })).toBe(-30);

    // A list taller than the window is clipped by the panel, so the band ends at the viewport: the
    // card is 66px under the visible edge even though it is inside the list's own box.
    expect(
      focusScrollDelta(
        { top: 1000, bottom: 1126 },
        { top: 100, bottom: 1200 },
        { viewportHeight: 1080 },
      ),
    ).toBe(66);
  });

  it('describes the series from the facts it was given, never from a plot it was not', () => {
    const text = seriesSynopsis(detail());
    expect(text).toContain('Tokyo Revengers: Santen Sensou-hen é uma série de TV de 2026');
    expect(text).toContain('A temporada inteira está na biblioteca, 4 episódios');
    expect(text).toContain('O episódio 8 estreia em');

    // A season with a hole says how much is really on disk.
    const partial = detail({
      episodes: [
        episode({ id: 14, number: 1, hasFile: true }),
        episode({ id: 15, number: 2, hasFile: false }),
        episode({ id: 16, number: 3, hasFile: false }),
      ],
    });
    expect(seriesSynopsis(partial)).toContain('1 de 3 episódios está na biblioteca');

    // A description from the api wins, verbatim.
    expect(seriesSynopsis(detail({ description: 'Sinopse oficial.' }))).toBe('Sinopse oficial.');
  });

  it('maps the desktop flags to the three situations', () => {
    expect(situationOf({ monitored: true, autoDownload: true })).toBe('downloading');
    expect(situationOf({ monitored: true, autoDownload: false })).toBe('monitoring');
    expect(situationOf({ monitored: false, autoDownload: false })).toBe('paused');
    expect(situationFlags('monitoring')).toEqual({ monitored: true, autoDownload: false });

    const chips = seriesChips({ monitored: true, autoDownload: true }, true);
    expect(chips.map((chip) => chip.label)).toEqual([
      'Baixando',
      'Monitorando',
      'Pausada',
      'Legenda PT-BR automática',
    ]);
    expect(chips.filter((chip) => chip.active).map((chip) => chip.key)).toEqual([
      'situation:downloading',
      'subtitle',
    ]);
  });
});

describe('<TvSeriesPage /> — the screen', () => {
  it('paints the banner behind the facts and opens on the episode that was left', async () => {
    renderPage();

    const title = await screen.findByRole('heading', { level: 1 });
    expect(title.textContent).toBe('Tokyo Revengers: Santen Sensou-hen');

    const backdrop = document.querySelector('[data-tv-backdrop]') as HTMLImageElement | null;
    expect(backdrop?.getAttribute('src')).toBe('http://art.local/banner.jpg');
    expect(screen.getByText('2026 · TV · 4 episódios')).toBeTruthy();

    // E01 watched, E02 started at 6 min → the list opens on E02.
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    expect(tvFocusMemory.recall(tvSeriesFocus(2))).toBeNull();
  });

  it('prints the genre chips and the score badge under the facts', async () => {
    renderPage(
      detail({
        genres: ['Action', 'Drama', 'Romance', 'Supernatural', 'Mystery'],
        studios: ['LIDENFILMS', 'Pony Canyon'],
        averageScore: 77,
      }),
    );
    await screen.findByRole('heading', { level: 1 });

    // The studio joins the facts line, main studio only.
    expect(screen.getByText('2026 · TV · 4 episódios · LIDENFILMS')).toBeTruthy();

    const genres = document.querySelectorAll('[data-tv-genre]');
    expect([...genres].map((chip) => chip.textContent)).toEqual([
      'Action',
      'Drama',
      'Romance',
      'Supernatural',
    ]);
    expect(document.querySelector('[data-tv-score]')?.textContent).toBe('★ 7.7');
    expect(screen.getByLabelText('Gêneros')).toBeTruthy();
  });

  it('keeps the genre chips out of the ring: only the situation chips and the season take focus', async () => {
    renderPage(detail({ genres: ['Action', 'Drama'], averageScore: 77 }));
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    // Painted as list items, never as cards: the remote must not land on a read-only fact.
    for (const chip of document.querySelectorAll('[data-tv-genre]')) {
      expect(chip.hasAttribute('data-tv-card')).toBe(false);
      expect(chip.getAttribute('tabindex')).toBeNull();
      expect(chip.tagName).toBe('LI');
    }
    // Walking left from the season still lands on a situation chip, not on a genre: the ring's
    // column switch keeps the depth, so it lands on the chip at the season's row, whichever it is.
    press('ArrowLeft');
    await waitFor(() => expect(chipId()).toMatch(/^(situation:|subtitle)/));
    expect(document.querySelector('[data-chip-id]')?.hasAttribute('data-tv-card')).toBe(true);
  });

  it('paints no chips and no badge when the api has nothing to say', async () => {
    renderPage(detail({ genres: [], studios: [], averageScore: null }));
    await screen.findByRole('heading', { level: 1 });

    expect(document.querySelector('[data-tv-facts]')).toBeNull();
    expect(document.querySelectorAll('[data-tv-genre]')).toHaveLength(0);
    expect(document.querySelector('[data-tv-score]')).toBeNull();
    expect(screen.getByText('2026 · TV · 4 episódios')).toBeTruthy();
  });

  it('falls back to the cover when AniList has no banner', async () => {
    renderPage(detail({ bannerImage: null }));
    await screen.findByRole('heading', { level: 1 });
    const backdrop = document.querySelector('[data-tv-backdrop]') as HTMLImageElement | null;
    expect(backdrop?.getAttribute('src')).toBe('http://art.local/cover.jpg');
  });

  it('opens on the next episode when the season is finished', async () => {
    const finished = detail({
      episodes: [1, 2, 3].map((number) =>
        episode({
          id: 13 + number,
          number,
          progress: { positionSeconds: 1440, durationSeconds: 1440, watched: true },
        }),
      ),
    });
    renderPage(finished);
    await waitFor(() => expect(focusedCardId()).toBe('4:3'));
  });

  it('opens on the first episode when nothing was watched', async () => {
    const fresh = detail({
      episodes: [1, 2, 3].map((number) => episode({ id: 13 + number, number })),
    });
    renderPage(fresh);
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
  });

  it('lists the season in ascending order with stills and the api seals', async () => {
    const shuffled = detail({
      episodes: [4, 2, 1, 3].map((number) =>
        episode({
          id: 13 + number,
          number,
          thumbUrl: `http://player.local:8498/thumb/${HASH}/${number - 1}?t=144`,
        }),
      ),
    });
    renderPage(shuffled);

    const region = await episodesRegion();
    await waitFor(() => expect(within(region).getAllByText(/^S04E0\d$/)).toHaveLength(4));
    const codes = within(region)
      .getAllByText(/^S04E0\d$/)
      .map((node) => node.textContent);
    expect(codes).toEqual(['S04E01', 'S04E02', 'S04E03', 'S04E04']);

    // Thumbs are the api's absolute URLs, painted as images.
    const thumbs = region.querySelectorAll('img[data-tv-thumb]');
    expect(thumbs).toHaveLength(4);
    expect(thumbs[0]?.getAttribute('src')).toContain(`/thumb/${HASH}/0`);

    // E03 is the one the player will translate as it plays.
    await waitFor(() => expect(within(region).getByText('ao vivo')).toBeTruthy());
    expect(within(region).getAllByText('PT-BR')).toHaveLength(3);
  });

  it('uses a neutral box with the episode number when there is no still', async () => {
    renderPage(
      detail({
        episodes: [episode({ id: 14, number: 1, hasFile: false, thumbUrl: null, aired: false })],
      }),
    );

    const region = await episodesRegion();
    await waitFor(() => expect(within(region).getByText('S04E01')).toBeTruthy());
    expect(region.querySelector('img[data-tv-thumb]')).toBeNull();
    expect(region.querySelector('.tv-series-thumb-fallback')?.textContent).toBe('1');
  });

  it('opens the player with the report URL and the translation flag', async () => {
    const open = vi.spyOn(tvNavigation, 'open').mockImplementation(() => {});
    renderPage();

    const region = await episodesRegion();
    await waitFor(() => expect(within(region).getAllByText('PT-BR')).toHaveLength(3));
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    press('Enter');

    const report = encodeURIComponent(`${ORIGIN}/api/v1/episodes/15/progress`);
    expect(open).toHaveBeenCalledWith(
      `${PLAYER_BASE}?hash=${HASH}&index=1&autoplay=1&report=${report}&translate=1`,
    );
    // The trip back is a fresh document, so the stop is written before leaving.
    expect(tvFocusMemory.recall(tvSeriesFocus(2))).toBe('4:2');
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('leaves the translation flag off when the chip is off', async () => {
    subtitlePreference.write(false);
    const open = vi.spyOn(tvNavigation, 'open').mockImplementation(() => {});
    renderPage();

    await episodesRegion();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    press('Enter');

    const report = encodeURIComponent(`${ORIGIN}/api/v1/episodes/15/progress`);
    expect(open).toHaveBeenCalledWith(
      `${PLAYER_BASE}?hash=${HASH}&index=1&autoplay=1&report=${report}`,
    );
  });

  it('walks the season with ↑↓ and the chips with ←→', async () => {
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    press('ArrowDown');
    await waitFor(() => expect(focusedCardId()).toBe('4:3'));
    press('ArrowDown');
    await waitFor(() => expect(focusedCardId()).toBe('4:4'));
    // The end of the season is the end of the list: no wrap, no jump.
    press('ArrowDown');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(focusedCardId()).toBe('4:4');

    press('ArrowUp');
    await waitFor(() => expect(focusedCardId()).toBe('4:3'));

    // ← lands on the chip at the same depth; → walks the chips and leaves from the last one.
    press('ArrowLeft');
    await waitFor(() => expect(chipId()).toBe('situation:paused'));
    press('ArrowRight');
    await waitFor(() => expect(chipId()).toBe('subtitle'));
    press('ArrowRight');
    await waitFor(() => expect(focusedCardId()).toBe('4:3'));
  });

  it('writes the new situation with PATCH when a chip is pressed', async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const series = detail();
    stubFetch({
      [`/api/v1/series/2`]: () => jsonResponse({ body: series }),
      'PATCH /api/v1/series/2': (init) => {
        calls.push({
          url: '/api/v1/series/2',
          method: 'PATCH',
          body: JSON.parse(String(init.body)),
        });
        return jsonResponse({ body: { ...series, monitored: false, autoDownload: false } });
      },
      ...playbackHandlers(series),
    });

    render(
      <MemoryRouter initialEntries={['/tv/series/2']}>
        <Routes>
          <Route path="/tv/series/:id" element={<TvSeriesPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    await focusChip('situation:paused');
    press('Enter');

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toEqual({ monitored: false, autoDownload: false });
    await waitFor(() =>
      expect(
        document.querySelector('[data-chip-id="situation:paused"]')?.getAttribute('data-active'),
      ).toBe('true'),
    );
  });

  it('toggles the automatic subtitle and remembers it across visits', async () => {
    subtitlePreference.write(true);
    const open = vi.spyOn(tvNavigation, 'open').mockImplementation(() => {});
    renderPage();

    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    await focusChip('subtitle');
    press('Enter');

    await waitFor(() =>
      expect(document.querySelector('[data-chip-id="subtitle"]')?.getAttribute('data-active')).toBe(
        'false',
      ),
    );
    expect(window.localStorage.getItem('anime-tracker:tv-subtitle-auto')).toBe('off');
    expect(subtitlePreference.read()).toBe(false);

    // Off the chips row backward to the list (← from the first chip goes nowhere, → from the last
    // one returns), the player opens without the translation flag.
    press('ArrowRight');
    await waitFor(() => expect(focusedCardId()).not.toBeNull());
    press('Enter');
    expect(open.mock.calls[0]?.[0]).not.toContain('translate=1');
  });

  it('defaults the subtitle off when the player says it cannot translate', async () => {
    window.localStorage.clear();
    const series = detail();
    stubFetch({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      'http://player.local:8482/api/session': () =>
        jsonResponse({ body: { ok: true, sub_translate: 'off' } }),
      ...playbackHandlers(series),
    });

    render(
      <MemoryRouter initialEntries={['/tv/series/2']}>
        <Routes>
          <Route path="/tv/series/:id" element={<TvSeriesPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(document.querySelector('[data-chip-id="subtitle"]')?.getAttribute('data-active')).toBe(
        'false',
      ),
    );
  });

  it('queues an episode with POST /watch and opens the player when it answers playable', async () => {
    const open = vi.spyOn(tvNavigation, 'open').mockImplementation(() => {});
    const series = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
    });
    const watchCalls: string[] = [];
    stubFetch({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      'POST /api/v1/series/2/episodes/4/1/watch': () => {
        watchCalls.push('watch');
        return jsonResponse({
          status: 202,
          body: { queueItemId: '0da84a61-6b23-464d-9e56-b84fac0d9b13', playback: playable() },
        });
      },
    });

    render(
      <MemoryRouter initialEntries={['/tv/series/2']}>
        <Routes>
          <Route path="/tv/series/:id" element={<TvSeriesPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const region = await episodesRegion();
    await waitFor(() => expect(within(region).getByText('Assistir enquanto baixa')).toBeTruthy());
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    press('Enter');

    await waitFor(() => expect(watchCalls).toHaveLength(1));
    const report = encodeURIComponent(`${ORIGIN}/api/v1/episodes/14/progress`);
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith(
        `${PLAYER_BASE}?hash=${HASH}&index=0&autoplay=1&report=${report}&translate=1`,
      ),
    );
    expect(tvFocusMemory.recall(tvSeriesFocus(2))).toBe('4:1');
  });

  it('says the release is missing instead of spinning forever', async () => {
    const series = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null })],
    });
    stubFetch({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      'POST /api/v1/series/2/episodes/4/1/watch': () =>
        jsonResponse({ status: 404, body: { error: 'no_release' } }),
    });

    render(
      <MemoryRouter initialEntries={['/tv/series/2']}>
        <Routes>
          <Route path="/tv/series/:id" element={<TvSeriesPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    press('Enter');
    expect(await screen.findByText('nenhum release disponível')).toBeTruthy();
  });

  it('climbs back to the shelf on Escape and on the webOS back key', async () => {
    const back = vi.spyOn(tvNavigation, 'back').mockImplementation(() => {});
    renderPage();

    await episodesRegion();
    // The keys belong to the ring, and the ring only owns them once there is a stop to move.
    await waitFor(() => expect(focusedCardId()).not.toBeNull());
    press('Escape');
    press('Unidentified', 461);

    expect(back).toHaveBeenCalledTimes(2);
  });

  it('restores the episode the viewer left when the screen comes back from the player', async () => {
    tvFocusMemory.remember(tvSeriesFocus(2), '4:4');
    renderPage();

    await waitFor(() => expect(focusedCardId()).toBe('4:4'));
  });
});

// ---------------------------------------------------------------------------
// the focus ring
// ---------------------------------------------------------------------------

/**
 * The browser paints its own focus rectangle on any focus-visible element, and a remote focus is
 * always a script focus — Chromium counts it as focus-visible. This is that rectangle, drawn in the
 * one colour the mode must never show on a ring, so the test proves the screen's sheet wins.
 */
const paintBrowserFocusRing = (): void =>
  injectCss('button:focus, div:focus { outline: 3px solid #fff; }');

describe('<TvSeriesPage /> — o anel de foco', () => {
  it('o chip focado mostra só o anel accent: borda accent, outline none', async () => {
    paintBrowserFocusRing();
    injectCss(seriesCss());
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await focusChip('situation:monitoring');
    const chip = document.activeElement as HTMLElement;
    expect(chip.getAttribute('data-chip-id')).toBe('situation:monitoring');
    expect(chip.getAttribute('data-focused')).toBe('true');

    const style = getComputedStyle(chip);
    // No user-agent rectangle on top of the ring — the double border the viewer saw.
    expect(style.outline).toBe('none');
    expect(`${style.outline}${style.outlineColor}`).not.toMatch(WHITE);
    expect(style.boxShadow).not.toMatch(WHITE);

    // jsdom answers `border-color` as written (it does not substitute `var()`), so the ring is read
    // from the rule that paints it — and it has to be the app's accent token, not a literal white.
    const ring = cssRule(".tv-series-chip[data-focused='true']");
    expect(ring).toMatch(/border-color:\s*var\(--accent\b/);
    expect(ring).not.toMatch(WHITE);
    expect(accentToken()).toMatch(/^#[0-9a-f]{6}$/i);
    expect(style.borderColor === '' || style.borderColor.includes('--accent')).toBe(true);
  });

  it('o episódio focado tem a mesma borda accent e nenhum retângulo branco', async () => {
    paintBrowserFocusRing();
    injectCss(seriesCss());
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    const row = document.activeElement as HTMLElement;
    expect(row.classList.contains('tv-series-item')).toBe(true);
    expect(row.getAttribute('data-focused')).toBe('true');

    const style = getComputedStyle(row);
    expect(style.outline).toBe('none');
    expect(`${style.outline}${style.outlineColor}`).not.toMatch(WHITE);
    expect(style.boxShadow).not.toMatch(WHITE);

    const ring = cssRule(".tv-series-item[data-focused='true']");
    expect(ring).toMatch(/border-color:\s*var\(--accent\b/);
    expect(ring).not.toMatch(WHITE);
  });

  it('não há borda nem outline branco em nenhum foco da folha da série', () => {
    const source = seriesCss();
    expect(source.length).toBeGreaterThan(0);
    // The two ways a white frame used to reach the screen: a `border-color: #fff` on the focused
    // chip and the user-agent's outline. Neither is in the sheet any more.
    expect(source).not.toMatch(/border-color:\s*(#fff\b|#ffffff\b|white\b|rgb\(\s*255\s*,\s*255)/i);
    expect(source).not.toMatch(/outline:[^;\n]*(#fff\b|#ffffff\b|white\b|rgb\(\s*255\s*,\s*255)/i);
    // And every focus state is killed, so no state the sheet does not paint can fall back to the UA.
    expect(source).toMatch(
      /\.tv-series-chip:focus,\s*\n\.tv-series-chip:focus-visible,\s*\n\.tv-series-item:focus,\s*\n\.tv-series-item:focus-visible \{\s*\n\s*outline: none;/,
    );
  });
});
