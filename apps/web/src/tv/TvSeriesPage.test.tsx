import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PlaybackDTO,
  ProgressEnvelopeDTO,
  QueueItemDTO,
  QueuePhase,
  QueueSnapshotDTO,
  QueueState,
} from '../api/types';
import { REMOVAL_NOTICE_MS } from '../components/undo';
import { DELETE_ARM_MS, episodeRow, seriesChips, TvSeriesPage } from './TvSeriesPage';
import { TvTopNav } from './components/TvTopNav';
import { NO_STAGE, TvStageContext } from './tvStage';
import { TvStageProvider } from './tvStageProvider';
import { TvPageHistoryProvider } from './tvPageHistory';
import { TvRefreshProvider } from './pullToRefresh';
import {
  pullToRefreshForTests,
  resetPullRefreshViewport,
  setMobileViewportForPullRefresh,
} from '../test/pullToRefreshGesture';
import { upcomingNote } from './episode/copy';
import {
  episodeOrb,
  EPISODE_ACTION_LEGEND,
  focusScrollDelta,
  followSubfocus,
  genreChips,
  initialEpisodeIndex,
  isUpcoming,
  MAX_GENRE_CHIPS,
  nextEpisodeLabel,
  playerUrlWith,
  progressLabel,
  progressPercent,
  progressReportUrl,
  scoreBadge,
  seriesMetaLine,
  seriesSynopsis,
  subfocusVerbs,
  watchFailureReason,
  watchPollVerdict,
  watchStartNotice,
  WATCH_FALLBACK_POLL_MS,
  WATCH_POLL_TIMEOUT_MS,
  WATCH_STALL_MESSAGE,
  WATCH_TIMEOUT_MESSAGE,
} from './seriesNavigation';
import type { TvDownloadSnapshot, TvEpisode, TvSeriesDetail } from './tvSeriesApi';
import { tvFocusMemory, tvSeriesFocus } from './tvFocusMemory';
import { readTvPlayState, tvPlayState } from './tvPlayState';
import type { TvPlayState } from './tvPlayState';

/**
 * T37/F5+S2 acceptance for `/series/:id` (S4).
 *
 * The screen answers five questions and this file asks them in that order: *where does the list
 * open* (the three situations of the spec), *what does a row say* (still, seal, circle, or the
 * action), *what does OK do* (player route with the answer it already has, or `POST …/watch` + spinner),
 * *what does the remote do* (↑↓ in the season, ←→ to the chips, → into the `Baixar` icon, Escape/461
 * and the round button back to the shelf) and *what did S2 take off the screen* (the help texts, the
 * state words, the "Baixando" label).
 *
 * The pure half of each rule is asserted directly — it is where the bugs live — and the DOM half is
 * only asserted for what a viewer can see: the focused item, the circle with the right ring, the
 * chip that went to the api, the image that was actually painted.
 */

/** The phase the api derives from a row's state (`queuePhaseOf`): `published` still waits as `queued`. */
const PHASE_OF: Readonly<Record<QueueState, QueuePhase>> = {
  queued: 'queued',
  published: 'queued',
  downloading: 'downloading',
  importing: 'importing',
  imported: 'imported',
  failed: 'failed',
  cancelled: 'cancelled',
  swapped: 'swapped',
};

/** The phase the api derives from a row's state: `published` still waits as `queued`. */
const phaseOf = (state: QueueState | undefined): QueuePhase => PHASE_OF[state ?? 'downloading'];

const PLAYER_BASE = 'http://player.local:8482/watch';
const HASH = '0123456789abcdef0123456789abcdef01234567';
const ORIGIN = window.location.origin;

/**
 * The instant this file's clock is frozen at (`beforeEach` pins `Date` to it). A relative date is
 * only meaningful against the clock that will read it — anchoring it on the wall clock made «Em
 * breve» rot out of its window a week after the fixture was written.
 */
const TEST_NOW = Date.parse('2026-11-14T12:00:00.000Z');

/** A whole number of days from the suite's pinned instant: `Em breve`/`Próximo` cannot drift. */
const inDays = (days: number): string => new Date(TEST_NOW + days * 86_400_000).toISOString();

const episode = (overrides: Partial<TvEpisode> = {}): TvEpisode => {
  const hasFile = overrides.hasFile ?? true;
  return {
    id: 14,
    seriesId: 2,
    season: 4,
    number: 1,
    title: null,
    airDate: '2026-10-02T16:53:00.000Z',
    monitored: true,
    hasFile,
    watched: false,
    aired: true,
    file: null,
    status: 'imported',
    download: null,
    pack: null,
    synthetic: false,
    progress: null,
    thumbUrl: null,
    playback: hasFile ? { state: 'ready', reason: null } : { state: 'no_file', reason: null },
    ...overrides,
  };
};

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
  nextEpisodeAt: inDays(7),
  coverImage: 'http://art.local/cover.jpg',
  description: null,
  bannerImage: 'http://art.local/banner.jpg',
  descriptionPt: null,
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
  playerBaseUrl: '',
  playerToken: '',
  subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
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

type Handler = (init: RequestInit) => Response | Promise<Response>;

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
          subtitle: {
            state: row.number === 3 ? 'live' : 'ptbr',
            source: 'embedded',
            translated: false,
            track: null,
          },
        }),
      });
  }
  return handlers;
};

/**
 * A probe for `/play` (T38). The player route is *another* route of this app now, so "OK opened
 * the player" is observable as a navigation — and what matters is the state it received: the target
 * the mount will use, the episode that reports progress and the api's subtitle verdict.
 */
function PlayProbe(): ReactElement {
  const location = useLocation();
  const state = location.state as TvPlayState | null;
  return (
    <div data-testid="play-route" data-state={JSON.stringify(state)}>
      player
    </div>
  );
}

/** The state `/play` received, or `null` while the series screen is still up. */
const playState = (): TvPlayState | null => {
  const node = screen.queryByTestId('play-route');
  if (node === null) return null;
  const raw = node.getAttribute('data-state');
  return raw === null ? null : (JSON.parse(raw) as TvPlayState);
};

const renderPage = (series: TvSeriesDetail = detail()): void => {
  stubFetch({
    [`/api/v1/series/${series.id}`]: () => jsonResponse({ body: series }),
    ...playbackHandlers(series),
  });
  render(
    <MemoryRouter initialEntries={[`/series/${series.id}`]}>
      <Routes>
        <Route path="/series/:id" element={<TvSeriesPage />} />
        {/* T38: the player is a route of this app, so "it opened the player" is a navigation. */}
        <Route path="/play" element={<PlayProbe />} />
      </Routes>
    </MemoryRouter>,
  );
};

/** The screen inside a router that *has* a shelf, so "back to `/`" can be observed as a route. */
const renderWithShelf = (
  series: TvSeriesDetail = detail(),
  extraHandlers: Record<string, Handler> = {},
): void => {
  stubFetch({
    [`/api/v1/series/${series.id}`]: () => jsonResponse({ body: series }),
    ...playbackHandlers(series),
    ...extraHandlers,
  });
  render(
    <MemoryRouter initialEntries={[`/series/${series.id}`]}>
      <Routes>
        <Route path="/" element={<p>estante</p>} />
        <Route path="/series/:id" element={<TvSeriesPage />} />
        {/* T38: the player is a route of this app, so "it opened the player" is a navigation. */}
        <Route path="/play" element={<PlayProbe />} />
      </Routes>
    </MemoryRouter>,
  );
};

/** The screen with the bar owning the ring (`ringOwner === 'bar'`), as the shell states it. */
const renderPageWithBar = (series: TvSeriesDetail = detail()): void => {
  stubFetch({
    [`/api/v1/series/${series.id}`]: () => jsonResponse({ body: series }),
    ...playbackHandlers(series),
  });
  render(
    <MemoryRouter initialEntries={[`/series/${series.id}`]}>
      <TvStageContext.Provider value={{ ...NO_STAGE, hasRail: true, ringOwner: 'bar' }}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
        </Routes>
      </TvStageContext.Provider>
    </MemoryRouter>,
  );
};

const focusedCardId = (): string | null | undefined =>
  document.activeElement?.getAttribute('data-card-id');

const chipId = (): string | null => document.activeElement?.getAttribute('data-chip-id') ?? null;

/** The ring is on the series' removal stop (T44) — the last control of the left column. */
const removeSeriesFocused = (): boolean =>
  document.activeElement?.hasAttribute('data-tv-remove-series') === true;

const CHIP_IDS = ['situation:monitor'];

/**
 * Walks the remote to a chip, deterministically: the top of the season, then ← (which switches to
 * the chips column at the same depth, 0), then → one chip at a time. No test may depend on where the
 * list happened to open — that is a different assertion, made on its own.
 */
const focusChip = async (target: string): Promise<void> => {
  for (let step = 0; step < 8 && focusedCardId() !== '4:1'; step += 1) {
    press('ArrowUp');
    await waitFor(() => expect(focusedCardId()).not.toBeNull());
  }
  expect(focusedCardId()).toBe('4:1');
  press('ArrowLeft');
  await waitFor(() => expect(chipId()).toBe(CHIP_IDS[0]));
  if (target === CHIP_IDS[0]) return;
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

/**
 * Walks the remote to the series' removal stop, deterministically: top of the season, ← into the
 * first line (the chips), then ↓ — the only path to "Remover da biblioteca" after T46 §1. Its stop
 * is a row below the chips, not the chips' last item.
 */
const focusRemoveSeries = async (): Promise<void> => {
  for (let step = 0; step < 8 && focusedCardId() !== '4:1'; step += 1) {
    press('ArrowUp');
    await waitFor(() => expect(focusedCardId()).not.toBeNull());
  }
  expect(focusedCardId()).toBe('4:1');
  press('ArrowLeft');
  await waitFor(() => expect(chipId()).not.toBeNull());
  press('ArrowDown');
  await waitFor(() => expect(removeSeriesFocused()).toBe(true));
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
  // Only `Date` is faked: the page reads the clock, the tests keep their real timers. `afterEach`
  // restores it before the next test decides whether it wants fake timers of its own.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(TEST_NOW);
});

afterEach(() => {
  resetPullRefreshViewport();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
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

/** A TV token as shipped by the theme: the paint is asserted at its single source of truth. */
const themeToken = (name: string): string => {
  const theme = THEME_PATH === undefined ? '' : readFileSync(THEME_PATH, 'utf8');
  return new RegExp(`${name}:\\s*([^;]+);`).exec(theme)?.[1]?.trim() ?? '';
};

/**
 * WCAG 2.1 relative luminance and contrast, so a colour choice is proven by the number and not by
 * the eye. The chip's ink is chosen against the gradient's two stops, not against a blend of them.
 * Accepts the two forms the theme ships: `#rrggbb` and `rgb(r g b)` (the CSS Color 4 space form).
 */
const channelsOf = (colour: string): [number, number, number] => {
  const hex = /^#([0-9a-f]{6})$/i.exec(colour.trim());
  const rgb = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\)$/i.exec(colour.trim());
  if (hex !== null) {
    const at = hex[1] ?? '';
    return [0, 2, 4].map((index) => parseInt(at.slice(index, index + 2), 16)) as [
      number,
      number,
      number,
    ];
  }
  if (rgb !== null) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  throw new Error(`cor não reconhecida: ${colour}`);
};

const luminance = (colour: string): number => {
  const [r = 0, g = 0, b = 0] = channelsOf(colour).map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (first: string, second: string): number => {
  const [high = 0, low = 0] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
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
  it('keeps the api progress words in the label, out of the screen', () => {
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

  it('builds a playable row with the library seal and a dead row with the action', () => {
    const open = episodeRow(episode(), playable({ mode: 'live' }));
    expect(open).toMatchObject({ code: 'S04E01', title: 'Episódio 1', playable: true });
    // T46 §2: a downloaded episode says what it is on disk; "ao vivo" belongs to the stream-only case.
    expect(open.seal).toEqual({ label: 'pronto para assistir', tone: 'success' });
    expect(open.playerUrl).toContain(`hash=${HASH}`);

    const streaming = episodeRow(
      // A `live` answer only exists for a torrent the player accepted: the queue row is behind it,
      // and that row is what makes an episode with no file playable ("assistir enquanto baixa").
      episode({
        hasFile: false,
        download: {
          queueItemId: 'q-live',
          state: 'downloading',
          infoHash: null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
      playable({
        mode: 'live',
        subtitle: { state: 'live', source: 'none', translated: false, track: null },
      }),
    );
    expect(streaming.hasFile).toBe(false);
    expect(streaming.playable).toBe(true);
    expect(streaming.seal).toEqual({ label: 'ao vivo', tone: 'warning' });

    const waiting = episodeRow(episode({ hasFile: false }), {
      ...playable(),
      mode: 'none',
      hash: null,
      file_index: null,
      reason: 'no_download',
    });
    // Nothing is in flight: the row says there is no file. "Assistir enquanto baixa" was the lie
    // this suite used to pin — it promised a download nobody started.
    expect(waiting).toMatchObject({
      playable: false,
      canWatchNow: true,
      downloadable: true,
      note: 'Nada está baixando este episódio.',
      seal: null,
    });

    // An episode that has not aired is not a defect and does not offer a download.
    const future = episodeRow(episode({ aired: false, hasFile: false }), null);
    expect(future).toMatchObject({
      playable: false,
      canWatchNow: false,
      downloadable: false,
      note: 'ainda não foi ao ar',
    });
  });

  /**
   * T53: the row must say what the api says. An in-flight download is `Baixando…` and earns the
   * cancel action; the `imported` row that outlived its deleted file is settled, so the row goes
   * back to offering the action instead of pretending a download is still coming.
   */
  it('paints an in-flight download from the client verdict, and a settled row as its action', () => {
    const noPlayback = {
      ...playable(),
      mode: 'none' as const,
      hash: null,
      file_index: null,
      reason: 'no_download',
    };

    const downloading = episodeRow(
      episode({
        hasFile: false,
        download: {
          queueItemId: 'queue-1',
          state: 'downloading',
          infoHash: null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
      noPlayback,
      undefined,
      // The client's sample: `0 → 42 %` with a read rate. The state alone proves nothing.
      { downloadPercent: 42, transfer: { kind: 'moving', percent: 42 } },
    );
    expect(downloading.note).toBe('Baixando 42%');
    expect(downloading.cancelItemId).toBe('queue-1');
    expect(downloading.downloadable).toBe(true);

    const settled = episodeRow(
      episode({
        hasFile: false,
        download: {
          queueItemId: 'queue-old',
          state: 'imported',
          infoHash: null,
          phase: 'imported',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
      noPlayback,
    );
    // Settled, fileless and no live stream: the api's own reason, in words — never `no_download`.
    expect(settled.note).toBe('Nada está baixando este episódio.');
    expect(settled.cancelItemId).toBeNull();
    expect(settled.downloadable).toBe(true);
  });

  it('calls an episode whose airDate is ahead "Em breve", and offers no download', () => {
    const far = episodeRow(episode({ aired: false, hasFile: false, airDate: inDays(3) }), {
      ...playable(),
      mode: 'none',
      hash: null,
      file_index: null,
      reason: 'no_download',
    });
    expect(far.upcoming).toBe(true);
    // T83 §2: the date travels with the sentence, and the row still offers nothing.
    expect(far).toMatchObject({ canWatchNow: false, downloadable: false });
    expect(far.note).toMatch(/^Em breve · \d{2}\/\d{2}$/);
    expect(far.note).toBe(upcomingNote(inDays(3)));
    expect(far.orb).toMatchObject({ variant: 'soon', percent: 0, label: 'Em breve' });
    // `airDate` is the calendar, not the api's `aired` flag (pedido 4).
    expect(isUpcoming(inDays(1))).toBe(true);
    expect(isUpcoming('2026-10-02T16:53:00.000Z')).toBe(false);
    expect(isUpcoming(null)).toBe(false);
  });
});

describe('the circle of a still (pedido 5)', () => {
  const now = Date.parse('2026-11-14T12:00:00.000Z');
  const aired = '2026-11-13T12:00:00.000Z';
  const soon = '2026-11-20T12:00:00.000Z';

  it('is a full ring with a check when the api says watched', () => {
    const orb = episodeOrb({
      airDate: aired,
      progress: { positionSeconds: 1440, durationSeconds: 1440, watched: true },
      now,
    });
    expect(orb).toEqual({
      variant: 'watched',
      percent: 100,
      minutes: null,
      partial: false,
      label: 'assistido',
    });
  });

  it('fills the ring at the watched share and prints the minutes watched', () => {
    // 25 of 30 minutes → 83% of the ring, `25` on the face.
    const orb = episodeOrb({
      airDate: aired,
      progress: { positionSeconds: 1500, durationSeconds: 1800, watched: false },
      now,
    });
    expect(orb).toMatchObject({ variant: 'progress', percent: 83, minutes: 25, partial: false });
    expect(orb.label).toBe('25 de 30 min assistidos');

    // Two and a half seconds is not `0` on screen: it is `<1`.
    const just = episodeOrb({
      airDate: aired,
      progress: { positionSeconds: 2.5, durationSeconds: 1440, watched: false },
      now,
    });
    expect(just).toMatchObject({ variant: 'progress', percent: 0, minutes: 0, partial: true });
  });

  it('is an empty ring with the total minutes when nothing was started', () => {
    const orb = episodeOrb({
      airDate: aired,
      progress: { positionSeconds: 0, durationSeconds: 1440, watched: false },
      now,
    });
    expect(orb).toMatchObject({ variant: 'pending', percent: 0, minutes: 24, partial: false });
    expect(orb.label).toBe('não iniciado · 24 min');

    // No progress row at all: the ring is empty and the face has no number to print.
    expect(episodeOrb({ airDate: aired, progress: null, now })).toMatchObject({
      variant: 'pending',
      percent: 0,
      minutes: null,
      label: 'não iniciado',
    });
  });

  it('is an empty ring with a stopwatch before the air date', () => {
    expect(episodeOrb({ airDate: soon, progress: null, now })).toMatchObject({
      variant: 'soon',
      percent: 0,
      minutes: null,
      label: 'Em breve',
    });
  });
});

describe('the player URL', () => {
  it('appends the report URL and never a translation flag', () => {
    const url = playerUrlWith('http://p.local/?hash=abc&index=0&autoplay=1', {
      reportUrl: 'http://tracker.local/api/v1/episodes/14/progress',
    });
    expect(url).toBe(
      'http://p.local/?hash=abc&index=0&autoplay=1&report=http%3A%2F%2Ftracker.local%2Fapi%2Fv1%2Fepisodes%2F14%2Fprogress',
    );
    // 0.3.12 derives the subtitle from the file: a deep link has nothing to switch on.
    expect(url).not.toContain('translate');

    expect(playerUrlWith('http://p.local/?hash=abc', { reportUrl: null })).toBe(
      'http://p.local/?hash=abc',
    );
  });

  it('names the episode that reports its progress, and nothing when there is no row', () => {
    expect(progressReportUrl('http://tracker.local:8481/', 14)).toBe(
      'http://tracker.local:8481/api/v1/episodes/14/progress',
    );
    expect(progressReportUrl(ORIGIN, null)).toBeNull();
  });
});

describe('the watch polling verdict', () => {
  const snapshot = (overrides: Partial<TvDownloadSnapshot> = {}): TvDownloadSnapshot => ({
    state: 'downloading',
    // T71: no phase means "read the state", which is exactly what the older assertions pin.
    phase: null,
    hasFile: false,
    lastError: null,
    prepareError: null,
    ...overrides,
  });

  it('waits while the torrent is in flight and is ready once the file landed', () => {
    expect(watchPollVerdict(snapshot(), 4_000)).toBe('wait');
    expect(watchPollVerdict(snapshot({ hasFile: true }), 4_000)).toBe('ready');
    // T53: `imported` is ready only with the file. The row that imported the episode stays behind
    // after the user deletes the file, and reading it as ready opened a player on nothing.
    expect(watchPollVerdict(snapshot({ state: 'imported', hasFile: true }), 4_000)).toBe('ready');
    expect(watchPollVerdict(snapshot({ state: 'imported' }), 4_000)).toBe('failed');
  });

  it('says the settled row without a file ended the wait, not that it timed out (T53)', () => {
    const settled = snapshot({ state: 'imported', hasFile: false });

    expect(watchPollVerdict(settled, 4_000)).toBe('failed');
    expect(watchFailureReason(settled)).toBe('o download terminou sem arquivo');
    expect(watchFailureReason(settled)).not.toBe(WATCH_TIMEOUT_MESSAGE);
  });

  it('waits on a queued grab, which is a download in flight even before the hub answers', () => {
    // T40 §6: the api reads `queued` as in flight, and so does the screen — otherwise an old failed
    // row behind the same episode says the wait is over before it began.
    expect(watchPollVerdict(snapshot({ state: 'queued' }), 4_000)).toBe('wait');
    expect(watchPollVerdict(snapshot({ state: 'queued' }), WATCH_POLL_TIMEOUT_MS - 1)).toBe('wait');
  });

  it('keeps waiting while the watchdog swaps the torrent: the chain is still trying', () => {
    // T40 §6: `swapped` is the tracker doing its job, never the player's failure.
    expect(watchPollVerdict(snapshot({ state: 'swapped' }), 4_000)).toBe('wait');
    expect(
      watchPollVerdict(
        snapshot({ state: 'swapped', lastError: 'torrent_swapped:no_peers' }),
        4_000,
      ),
    ).toBe('wait');
    // Only the budget finally ends it.
    expect(watchPollVerdict(snapshot({ state: 'swapped' }), WATCH_POLL_TIMEOUT_MS)).toBe('failed');
  });

  it('fails on a dead row and on the 2 min budget, never on a 404 alone', () => {
    expect(watchPollVerdict(snapshot({ state: 'failed' }), 4_000)).toBe('failed');
    expect(watchPollVerdict(snapshot({ state: 'cancelled' }), 4_000)).toBe('failed');
    expect(watchPollVerdict(snapshot(), WATCH_POLL_TIMEOUT_MS)).toBe('failed');
    expect(watchPollVerdict(null, 4_000)).toBe('wait');
  });
});

describe('why "assistir enquanto baixa" ended (T40 §6)', () => {
  const snapshot = (overrides: Partial<TvDownloadSnapshot> = {}): TvDownloadSnapshot => ({
    state: 'failed',
    phase: null,
    hasFile: false,
    lastError: null,
    prepareError: null,
    ...overrides,
  });

  it('names a cancellation the viewer caused, not "the player did not release in time"', () => {
    expect(watchFailureReason(snapshot({ state: 'cancelled' }))).toBe('download cancelado');
    expect(watchFailureReason(snapshot({ lastError: 'cancelled_by_user' }))).toBe(
      'download cancelado',
    );
  });

  it('names the importer, the missing peers and the exhausted budget separately', () => {
    expect(watchFailureReason(snapshot({ lastError: 'import_failed' }))).toBe(
      'erro ao importar o arquivo',
    );
    expect(watchFailureReason(snapshot({ lastError: 'torrent_swapped:no_peers' }))).toBe(
      'release sem peers',
    );
    expect(watchFailureReason(snapshot({ lastError: 'hub_unavailable' }))).toBe(
      'o download falhou: hub_unavailable',
    );
    // No row to blame: the clock is the only reason.
    expect(watchFailureReason(null)).toBe(WATCH_TIMEOUT_MESSAGE);
    expect(watchFailureReason(snapshot({ state: 'downloading' }))).toBe(WATCH_TIMEOUT_MESSAGE);
  });

  it('separates a missing release from the preparation errors of the POST', () => {
    // T53: the TV reads the *shared* table, so every reason the library names has the same words
    // here — and no 409 is ever collapsed into "a fila já tem este download" again.
    expect(watchStartNotice(404, 'no_release').title).toBe('Nenhum lançamento aprovado');
    expect(watchStartNotice(409, 'already_active', 'episode 1 is already downloading').title).toBe(
      'Este episódio já está baixando',
    );
    expect(
      watchStartNotice(409, 'release_blocked', 'release_blocked: no_video_files'),
    ).toMatchObject({ title: 'Release bloqueado', description: 'release_blocked: no_video_files' });
    expect(watchStartNotice(409, 'not_monitored').title).toBe('Episódio desmarcado');
    expect(watchStartNotice(502, 'indexers_unavailable').title).toBe(
      'Os indexadores não responderam',
    );
    expect(watchStartNotice(503, 'player_disabled').title).toBe('O player está fora do ar');
    expect(watchStartNotice(0, 'network').title).toBe('Sem conexão com o tracker');
    expect(watchStartNotice(500, 'internal_error', 'banco fora').title).toBe(
      'O download não começou',
    );
  });
});

describe('the subtitle verdict is data on the route, not a host preference (T40 §7)', () => {
  const playback = (state: 'ptbr' | 'live' | 'none'): PlaybackDTO => ({
    ...playable(),
    subtitle: {
      state,
      source: state === 'ptbr' ? 'embedded' : 'none',
      translated: false,
      track: null,
    },
  });

  it("carries the file's PT-BR verdict and adds no translate boolean", () => {
    const route = tvPlayState({ playback: playback('ptbr'), seriesId: 2, episodeId: 15 });
    expect(route.playback.subtitle?.state).toBe('ptbr');
    expect('translate' in route).toBe(false);

    // A file without a track keeps its `live` verdict: the library translates it while it downloads.
    const live = tvPlayState({ playback: playback('live'), seriesId: 2, episodeId: 16 });
    expect(live.playback.subtitle?.state).toBe('live');
    expect('translate' in live).toBe(false);
  });

  it('drops a translate boolean left in a router state by an older build', () => {
    const legacy = {
      ...tvPlayState({ playback: playback('live'), seriesId: 2, episodeId: 16 }),
      translate: true,
    };
    const route = readTvPlayState(legacy);
    expect(route).not.toBeNull();
    expect(route?.playback.subtitle?.state).toBe('live');
    expect(route !== null && 'translate' in route).toBe(false);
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

  it('centres the focused episode in the band and lands on the list’s ends (T40 §3)', () => {
    const list = { top: 100, bottom: 900 };
    // The band's middle is 500: a card that is already there does not move the list.
    expect(focusScrollDelta({ top: 437, bottom: 563 }, list)).toBe(0);

    // A card above the centre takes the list up by the distance to the centre — not "enough to be
    // whole": at 300..426 it *is* whole and the old rule answered 0.
    expect(focusScrollDelta({ top: 300, bottom: 426 }, list)).toBe(-137);

    // And a card below it takes the list down, even when it is only a little past the middle.
    expect(focusScrollDelta({ top: 520, bottom: 646 }, list)).toBe(83);
    expect(focusScrollDelta({ top: 860, bottom: 986 }, list)).toBe(423);

    // The first episode at the top of the list: the centre is the scroller's own limit, so the
    // answer is 0, not a scroll the browser would clamp away.
    expect(
      focusScrollDelta({ top: 108, bottom: 234 }, list, { scrollTop: 0, maxScroll: 877 }),
    ).toBe(0);
    // The last one: the list goes as far as it has, and the card is as centred as it can be.
    expect(
      focusScrollDelta({ top: 1400, bottom: 1526 }, list, { scrollTop: 600, maxScroll: 700 }),
    ).toBe(100);
    // It never asks to scroll past the list's own range either.
    expect(focusScrollDelta({ top: 60, bottom: 186 }, list, { scrollTop: 30 })).toBe(-30);

    // A list taller than the window is clipped by the panel, so the band ends at the viewport: the
    // card is 473px below the centre of what the viewer can see (band 120..1060).
    expect(
      focusScrollDelta(
        { top: 1000, bottom: 1126 },
        { top: 100, bottom: 1200 },
        { viewportHeight: 1080 },
      ),
    ).toBe(473);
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

  it('maps the desktop flags to the single monitor toggle, with no old labels', () => {
    const on = seriesChips({ monitored: true, autoDownload: true });
    expect(on).toHaveLength(1);
    expect(on[0]).toMatchObject({
      key: 'situation:monitor',
      label: 'Monitorando',
      active: true,
      description: 'para de monitorar os novos episódios',
    });
    const off = seriesChips({ monitored: false, autoDownload: false });
    expect(off).toHaveLength(1);
    expect(off[0]).toMatchObject({
      key: 'situation:monitor',
      label: 'Monitorar',
      active: false,
      description: 'monitora os novos episódios e baixa sozinho',
    });
    // There is no subtitle chip either: the player derives the track from the file (0.3.12).
    const labels = [...on, ...off].map((chip) => chip.label);
    expect(labels).not.toContain('Automático');
    expect(labels).not.toContain('Pausada');
    expect(labels).not.toContain('Monitorando ');
  });

  it('formats the next episode in the device calendar, and says nothing without a date', () => {
    const at = inDays(7);
    const expected = new Intl.DateTimeFormat('pt-BR', {
      weekday: 'long',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .format(new Date(at))
      .replace('-feira', '');
    expect(nextEpisodeLabel({ nextEpisodeAt: at, nextEpisodeNumber: 8 })).toBe(
      `Próximo: EP 8 · ${expected}`,
    );
    expect(expected).not.toContain('feira');
    // A series with no next airing paints no line; a stale date is not a next airing.
    expect(nextEpisodeLabel({ nextEpisodeAt: null, nextEpisodeNumber: null })).toBeNull();
    expect(
      nextEpisodeLabel({ nextEpisodeAt: '2020-01-01T00:00:00.000Z', nextEpisodeNumber: 3 }),
    ).toBeNull();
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

  it('prints the next airing in the device calendar, and nothing when there is none', async () => {
    const series = detail();
    renderPage(series);
    await screen.findByRole('heading', { level: 1 });

    const expected = new Intl.DateTimeFormat('pt-BR', {
      weekday: 'long',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .format(new Date(series.nextEpisodeAt as string))
      .replace('-feira', '');
    expect(document.querySelector('[data-tv-next]')?.textContent).toBe(
      `Próximo: EP 8 · ${expected}`,
    );
  });

  it('paints no next-episode line when the api has no next airing', async () => {
    renderPage(detail({ nextEpisodeAt: null, nextEpisodeNumber: null }));
    await screen.findByRole('heading', { level: 1 });
    expect(document.querySelector('[data-tv-next]')).toBeNull();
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

  it('spec 81: prints the same anchors the phone contract measures, with no duplicate bar in the pane', async () => {
    renderPage(detail({ genres: ['Action', 'Drama'], averageScore: 77 }));
    await screen.findByRole('heading', { level: 1 });

    expect(document.querySelectorAll('.tv-series-back')).toHaveLength(1);
    expect(document.querySelector('.tv-series-back')?.getAttribute('aria-label')).toBe(
      'Ir para a biblioteca',
    );
    expect(document.querySelector('.tv-series-eyebrow')?.textContent).toBe('TV · em exibição');
    expect(document.querySelectorAll('.tv-series-info .tv-series-genre')).toHaveLength(2);
    expect(document.querySelector('.tv-series-info .tv-series-score')?.textContent).toBe('★ 7.7');

    const rows = document.querySelectorAll('.tv-series-item');
    expect(rows.length).toBe(4);
    for (const row of rows) {
      expect(row.querySelector('.tv-series-thumb')).not.toBeNull();
      expect(row.querySelector('.tv-series-item-body .tv-series-item-code')).not.toBeNull();
      expect(row.querySelector('.tv-series-item-body .tv-series-item-title')).not.toBeNull();
      expect(row.querySelector('.tv-series-item-body .tv-series-status-tag')).not.toBeNull();
      expect(row.querySelector('.tv-series-orb .tv-series-orb-ring')).not.toBeNull();
      expect(row.querySelector('button[aria-label]')).not.toBeNull();
    }
    // Negative: the gear belongs to the shell bar, never to the series pane.
    expect(document.querySelector('.tv-series .tv-topnav-settings')).toBeNull();
  });

  it('keeps the genre chips out of the ring: only the monitor toggle and the season take focus', async () => {
    renderPage(detail({ genres: ['Action', 'Drama'], averageScore: 77 }));
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    // Painted as list items, never as cards: the remote must not land on a read-only fact.
    for (const chip of document.querySelectorAll('[data-tv-genre]')) {
      expect(chip.hasAttribute('data-tv-card')).toBe(false);
      expect(chip.getAttribute('tabindex')).toBeNull();
      expect(chip.tagName).toBe('LI');
    }
    // Walking left from the season still lands on the monitor toggle, not on a genre: the ring's
    // column switch keeps the depth, so it lands on the chip at the season's row.
    press('ArrowLeft');
    await waitFor(() => expect(chipId()).toBe('situation:monitor'));
    expect(document.querySelector('[data-chip-id]')?.hasAttribute('data-tv-card')).toBe(true);
  });

  it('paints exactly one monitor toggle and the removal, with no old situation labels', async () => {
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    const chips = [...document.querySelectorAll('[data-chip-id]')];
    expect(chips).toHaveLength(1);
    expect(chips[0]?.getAttribute('data-chip-id')).toBe('situation:monitor');
    expect(chips[0]?.getAttribute('aria-label')).toBe('Monitorando');
    expect(chips[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(chips[0]?.getAttribute('data-active')).toBe('true');
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('Automático');
    expect(text).not.toContain('Pausada');
    expect(screen.getByRole('button', { name: 'Remover da biblioteca' })).toBeTruthy();
  });

  it('hides the monitor toggle for a finished series', async () => {
    renderPage(detail({ airingStatus: 'FINISHED' }));
    await screen.findByRole('heading', { level: 1 });

    expect(document.querySelectorAll('[data-chip-id]')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Monitorando' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Monitorar' })).toBeNull();
    expect(
      screen.getByText('série finalizada; novos episódios não serão monitorados'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remover da biblioteca' })).toBeTruthy();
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

    // T46 §2 + spec 58: every still has a file and the player answered enabled:true, so after the
    // reads land every still says the library state — even E03, whose subtitle verdict is `live`;
    // a downloaded episode is not "ao vivo". T87: spoken, not painted.
    await waitFor(() =>
      expect(
        [...region.querySelectorAll<HTMLElement>('[data-card-id]')]
          .map((card) => card.getAttribute('aria-label'))
          .filter((label) => label?.includes('pronto para assistir')),
      ).toHaveLength(4),
    );
    const labels = [...region.querySelectorAll<HTMLElement>('[data-card-id]')].map((card) =>
      card.getAttribute('aria-label'),
    );
    expect(labels.filter((label) => label?.includes('pronto para assistir'))).toHaveLength(4);
    expect(region.textContent ?? '').not.toContain('pronto para assistir');
    expect(region.textContent ?? '').not.toContain('ao vivo');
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

  it('wears the four circles, with the ring at each episode’s own share', async () => {
    const series = detail({
      episodes: [
        episode({
          id: 14,
          number: 1,
          progress: { positionSeconds: 1440, durationSeconds: 1440, watched: true },
        }),
        episode({
          id: 15,
          number: 2,
          progress: { positionSeconds: 1500, durationSeconds: 1800, watched: false },
        }),
        episode({ id: 16, number: 3, progress: null }),
        episode({ id: 17, number: 4, hasFile: false, aired: false, airDate: inDays(3) }),
      ],
    });
    renderPage(series);

    const region = await episodesRegion();
    await waitFor(() => expect(region.querySelectorAll('[data-tv-orb]')).toHaveLength(4));
    await waitFor(() =>
      expect(
        [...region.querySelectorAll<HTMLElement>('[data-tv-orb]')].map((orb) =>
          orb.getAttribute('data-tv-orb'),
        ),
      ).toEqual(['watched', 'progress', 'pending', 'soon']),
    );

    const orbs = [...region.querySelectorAll<HTMLElement>('[data-tv-orb]')];
    expect(orbs.map((orb) => orb.getAttribute('data-tv-orb'))).toEqual([
      'watched',
      'progress',
      'pending',
      'soon',
    ]);
    // The ring is the api's percentage, painted through the CSS custom property.
    expect(orbs.map((orb) => orb.getAttribute('data-ring-percent'))).toEqual([
      '100',
      '83',
      '0',
      '0',
    ]);
    expect(orbs.map((orb) => orb.style.getPropertyValue('--tv-ring'))).toEqual([
      '100',
      '83',
      '0',
      '0',
    ]);

    // The face: a check, `25 m`, no number, a stopwatch.
    expect(orbs[0]?.querySelector('svg')).toBeTruthy();
    expect(orbs[1]?.querySelector('.tv-series-orb-minutes')?.textContent).toBe('25');
    expect(orbs[1]?.querySelector('.tv-series-orb-unit')?.textContent).toBe('m');
    expect(orbs[2]?.querySelector('.tv-series-orb-minutes')).toBeNull();
    expect(orbs[3]?.querySelector('svg')).toBeTruthy();

    // The words left the screen and went to `title`/`aria-label`.
    expect(orbs[0]?.getAttribute('title')).toBe('assistido');
    expect(orbs[1]?.getAttribute('title')).toBe('25 de 30 min assistidos');
    expect(orbs[3]?.getAttribute('title')).toBe('Em breve');
    const labels = [...region.querySelectorAll<HTMLElement>('[data-card-id]')].map((card) =>
      card.getAttribute('aria-label'),
    );
    expect(labels[0]).toContain('assistido');
    expect(labels[1]).toContain('25 de 30 min assistidos');

    // The old state sentences are gone from the screen, top to bottom.
    const text = region.textContent ?? '';
    expect(text).not.toContain('assistido');
    expect(text).not.toContain('faltam');
    expect(text).not.toContain('não iniciado');
    // The future episode says why, in a word — and once, with its date (T83 §2, spoken since T87).
    const soonCard = nodeOf('[data-card-id="4:4"]');
    expect(soonCard.getAttribute('aria-label')).toMatch(/Em breve · \d{2}\/\d{2}/);
    expect(soonCard.getAttribute('aria-label')?.match(/Em breve/g)).toHaveLength(1);
    expect(region.textContent ?? '').not.toContain('Em breve');
  });

  it('prints the two actions as one legend, separated by a bullet', async () => {
    renderPage();
    await screen.findByRole('heading', { level: 1 });

    const legend = document.querySelector('[data-tv-legend]');
    expect(legend?.textContent).toBe(EPISODE_ACTION_LEGEND);
    expect(legend?.textContent).toContain('•');
    expect(legend?.textContent?.split('•').map((part) => part.trim())).toEqual([
      'Baixar',
      'Assistir enquanto baixa',
    ]);
  });

  it('has no help footer left: Informações, OK assistir and voltar para estante are gone', async () => {
    renderPage();
    await screen.findByRole('heading', { level: 1 });

    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/informações/i);
    expect(text).not.toMatch(/ok assistir/i);
    expect(text).not.toMatch(/voltar para estante/i);
    expect(document.querySelector('.tv-series-hint')).toBeNull();
  });

  it('offers a round back button that leads to the shelf', async () => {
    renderWithShelf();
    await screen.findByRole('heading', { level: 1 });

    const back = document.querySelector<HTMLElement>('[data-tv-back]');
    expect(back).toBeTruthy();
    expect(back?.tagName).toBe('BUTTON');
    expect(back?.getAttribute('aria-label')).toBe('Ir para a biblioteca');
    expect(back?.querySelector('svg')).toBeTruthy();

    fireEvent.click(back as HTMLElement);
    expect(await screen.findByText('estante')).toBeTruthy();
  });

  it('reaches the back button with the ring, and OK there leaves for the shelf', async () => {
    renderWithShelf();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await focusChip('situation:monitor');
    press('ArrowUp');
    await waitFor(() => expect(focusedCardId()).toBe('back'));
    // ← off the only chip lands on the same stop, because it is the row above it.
    press('ArrowDown');
    await waitFor(() => expect(chipId()).toBe('situation:monitor'));
    press('ArrowUp');
    await waitFor(() => expect(focusedCardId()).toBe('back'));

    press('Enter');
    expect(await screen.findByText('estante')).toBeTruthy();
  });

  it('leaves for the shelf on Escape and on the webOS back key too', async () => {
    renderWithShelf();
    await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(focusedCardId()).not.toBeNull());

    press('Escape');
    expect(await screen.findByText('estante')).toBeTruthy();
  });

  it('leaves for the shelf on keyCode 461, the webOS back key', async () => {
    renderWithShelf();
    await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(focusedCardId()).not.toBeNull());

    press('Unidentified', 461);
    expect(await screen.findByText('estante')).toBeTruthy();
  });

  /*
   * S57 (run anideck-busca-voltar, Frente D): Voltar unwinds the pages actually visited in
   * this session. The series screen reached from «Lançamentos» returns there — never the
   * fixed shelf — while one reached from the shelf still returns to the shelf.
   */
  it('S57: Escape devolve a série à temporada quando ela foi acessada da temporada', async () => {
    const series = detail();
    stubFetch({
      [`/api/v1/series/${series.id}`]: () => jsonResponse({ body: series }),
      ...playbackHandlers(series),
    });
    function IrParaSerie(): ReactElement {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate(`/series/${series.id}`)}>
          ir à série
        </button>
      );
    }
    render(
      <MemoryRouter initialEntries={['/season?tv=1']}>
        <TvPageHistoryProvider>
          <Routes>
            <Route
              path="/"
              element={
                <p>
                  estante <IrParaSerie />
                </p>
              }
            />
            <Route
              path="/season"
              element={
                <p>
                  temporada <IrParaSerie />
                </p>
              }
            />
            <Route path="/series/:id" element={<TvSeriesPage />} />
            <Route path="/play" element={<PlayProbe />} />
          </Routes>
        </TvPageHistoryProvider>
      </MemoryRouter>,
    );

    // ANTES: na temporada; DURANTE: abre a série; o Escape é o voltar do controle.
    fireEvent.click(screen.getByRole('button', { name: 'ir à série' }));
    await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(focusedCardId()).not.toBeNull());
    press('Escape');

    // DEPOIS: a temporada acessada, não a estante fixa.
    expect(await screen.findByText(/temporada/)).toBeTruthy();
    expect(screen.queryByText(/estante/)).toBeNull();
  });

  it('S57: Escape devolve a série à estante quando ela foi acessada da estante', async () => {
    const series = detail();
    stubFetch({
      [`/api/v1/series/${series.id}`]: () => jsonResponse({ body: series }),
      ...playbackHandlers(series),
    });
    function IrParaSerie(): ReactElement {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate(`/series/${series.id}`)}>
          ir à série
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
                <p>
                  estante <IrParaSerie />
                </p>
              }
            />
            <Route
              path="/season"
              element={
                <p>
                  temporada <IrParaSerie />
                </p>
              }
            />
            <Route path="/series/:id" element={<TvSeriesPage />} />
            <Route path="/play" element={<PlayProbe />} />
          </Routes>
        </TvPageHistoryProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'ir à série' }));
    await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(focusedCardId()).not.toBeNull());
    press('Unidentified', 461);

    expect(await screen.findByText(/estante/)).toBeTruthy();
    expect(screen.queryByText(/temporada/)).toBeNull();
  });

  it('opens /play inside the app with the torrent target and the PT-BR verdict, with no translate flag', async () => {
    renderPage();

    const region = await episodesRegion();
    await waitFor(() =>
      expect(
        [...region.querySelectorAll('[data-card-id]')].filter((card) =>
          card.getAttribute('aria-label')?.includes('pronto para assistir'),
        ),
      ).toHaveLength(4),
    );
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    press('Enter');

    const state = await waitFor(() => {
      const received = playState();
      expect(received).not.toBeNull();
      return received as TvPlayState;
    });
    // The answer the screen already had travels as route state: nothing is re-read on the way in.
    expect(state.playback.hash).toBe(HASH);
    expect(state.playback.file_index).toBe(1);
    expect(state.episodeId).toBe(15);
    expect(state.seriesId).toBe(2);
    // T46 §7: the player leads with "T4 · EP02", the series after it — as the pair the bar paints.
    expect(state.title).toEqual({
      episode: 'T4 · EP02',
      series: 'Tokyo Revengers: Santen Sensou-hen',
    });
    // T40 §7: the api says this file carries PT-BR (`ptbr/embedded`). That verdict is what the
    // route carries; the library then plays the track the file already has, unasked.
    expect(state.playback.subtitle.state).toBe('ptbr');
    expect('translate' in state).toBe(false);
    // The stop is written before leaving: the return is the series route re-entered.
    expect(tvFocusMemory.recall(tvSeriesFocus(2))).toBe('4:2');
    // No frame, and no trip to another origin: the player is this app's route.
    expect(document.querySelector('iframe')).toBeNull();
    expect(window.location.href).not.toContain('player.local');
  });

  it('carries a live verdict for a file without a PT-BR track, and still passes no translate flag', async () => {
    renderPage();

    const region = await episodesRegion();
    await waitFor(() =>
      expect(
        [...region.querySelectorAll('[data-card-id]')].filter((card) =>
          card.getAttribute('aria-label')?.includes('pronto para assistir'),
        ),
      ).toHaveLength(4),
    );
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    // E03 is the one without a track of its own: the library translates it while it downloads.
    press('ArrowDown');
    await waitFor(() => expect(focusedCardId()).toBe('4:3'));
    press('Enter');

    const state = await waitFor(() => {
      const received = playState();
      expect(received).not.toBeNull();
      return received as TvPlayState;
    });
    expect(state.playback.subtitle.state).toBe('live');
    expect(state.episodeId).toBe(16);
    expect('translate' in state).toBe(false);
  });

  it('ignores a subtitle preference stored by the old chip and never rewrites it', async () => {
    // A viewer who had turned the automatic subtitle off under 0.3.11 has this key on the device.
    window.localStorage.setItem('anideck:tv-subtitle-auto', 'off');
    renderPage();

    const region = await episodesRegion();
    await waitFor(() =>
      expect(
        [...region.querySelectorAll('[data-card-id]')].filter((card) =>
          card.getAttribute('aria-label')?.includes('pronto para assistir'),
        ),
      ).toHaveLength(4),
    );
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    press('ArrowDown');
    await waitFor(() => expect(focusedCardId()).toBe('4:3'));
    press('Enter');

    const state = await waitFor(() => {
      const received = playState();
      expect(received).not.toBeNull();
      return received as TvPlayState;
    });
    // The file has no PT-BR track, so the library translates it: the stored preference does not
    // decide anything any more, and the host does not touch the key.
    expect(state.playback.subtitle.state).toBe('live');
    expect(state.playback.hash).toBe(HASH);
    expect('translate' in state).toBe(false);
    expect(window.localStorage.getItem('anideck:tv-subtitle-auto')).toBe('off');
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

    // ← lands on the only chip at the same depth; → hands over to the season straight away.
    // Removal is a row of its own below the first line (T46 §1), so ↓ is how the viewer reaches it
    // and ↑ returns to the toggle.
    press('ArrowLeft');
    await waitFor(() => expect(chipId()).toBe('situation:monitor'));
    press('ArrowRight');
    await waitFor(() => expect(focusedCardId()).toBe('4:3'));
    press('ArrowLeft');
    await waitFor(() => expect(chipId()).toBe('situation:monitor'));
    press('ArrowDown');
    await waitFor(() => expect(removeSeriesFocused()).toBe(true));
    expect(chipId()).toBeNull();
    press('ArrowUp');
    await waitFor(() => expect(chipId()).toBe('situation:monitor'));
    press('ArrowRight');
    await waitFor(() => expect(focusedCardId()).toBe('4:3'));
  });

  it('from the season, ← is the first line, ↓ from there is removal, ↑ returns (T46 §1)', async () => {
    const long = detail({
      episodes: Array.from({ length: 8 }, (_, index) =>
        episode({ id: 14 + index, number: index + 1 }),
      ),
    });
    renderPage(long);
    const region = await episodesRegion();
    await waitFor(() => expect(within(region).getAllByText(/^S04E0\d$/)).toHaveLength(8));
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    // Deep in the season, where the old clamp walked past the chips and landed on removal.
    for (let step = 0; step < 7; step += 1) press('ArrowDown');
    await waitFor(() => expect(focusedCardId()).toBe('4:8'));

    // lista → esquerda → primeira linha (never the removal stop).
    press('ArrowLeft');
    await waitFor(() => expect(chipId()).toBe('situation:monitor'));
    expect(removeSeriesFocused()).toBe(false);

    // lista (primeira linha) → baixo → remover da biblioteca.
    press('ArrowDown');
    await waitFor(() => expect(removeSeriesFocused()).toBe(true));

    // remover → cima → primeira linha, never an episode's `Excluir`.
    press('ArrowUp');
    await waitFor(() => expect(chipId()).toBe('situation:monitor'));
    expect(removeSeriesFocused()).toBe(false);
    expect(focusedCardId()).toBeNull();
    expect(document.activeElement?.hasAttribute('data-delete-id')).toBe(false);
  });

  it('toggles monitoring with PATCH, optimistic and confirmed in both directions', async () => {
    const calls: unknown[] = [];
    const pending: Array<() => void> = [];
    const series = detail();
    stubFetch({
      [`/api/v1/series/2`]: () => jsonResponse({ body: series }),
      'PATCH /api/v1/series/2': (init) => {
        const body = JSON.parse(String(init.body)) as { monitored: boolean; autoDownload: boolean };
        calls.push(body);
        return new Promise<Response>((resolve) => {
          pending.push(() => resolve(jsonResponse({ body: { ...series, ...body } })));
        });
      },
      ...playbackHandlers(series),
    });

    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          {/* T38: the player is a route of this app, so "it opened the player" is a navigation. */}
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    await focusChip('situation:monitor');
    const state = () => {
      const node = document.querySelector<HTMLElement>('[data-chip-id="situation:monitor"]');
      return {
        text: node?.textContent,
        label: node?.getAttribute('aria-label'),
        pressed: node?.getAttribute('aria-pressed'),
        active: node?.getAttribute('data-active'),
      };
    };

    // ANTES: ligado, Monitorando, nenhum PATCH, sem os rótulos antigos.
    expect({
      state: state(),
      calls,
      old: /Automático|Pausada/.test(document.body.textContent ?? ''),
    }).toEqual({
      state: { text: 'Monitorando', label: 'Monitorando', pressed: 'true', active: 'true' },
      calls: [],
      old: false,
    });

    // DURANTE (ligado → desligado): otimista Monitorar, PATCH canônico uma vez.
    press('Enter');
    await waitFor(() => expect(calls).toHaveLength(1));
    expect({ state: state(), calls, pending: pending.length }).toEqual({
      state: { text: 'Monitorar', label: 'Monitorar', pressed: 'false', active: 'false' },
      calls: [{ monitored: false, autoDownload: false }],
      pending: 1,
    });

    // DEPOIS: resposta confirma desligado, sem segunda chamada.
    await act(async () => pending.shift()?.());
    await waitFor(() => expect(state().pressed).toBe('false'));
    expect({ state: state(), calls, pending: pending.length }).toEqual({
      state: { text: 'Monitorar', label: 'Monitorar', pressed: 'false', active: 'false' },
      calls: [{ monitored: false, autoDownload: false }],
      pending: 0,
    });

    // DURANTE (desligado → ligado): otimista Monitorando, PATCH canônico uma vez.
    press('Enter');
    await waitFor(() => expect(calls).toHaveLength(2));
    expect({ state: state(), calls, pending: pending.length }).toEqual({
      state: { text: 'Monitorando', label: 'Monitorando', pressed: 'true', active: 'true' },
      calls: [
        { monitored: false, autoDownload: false },
        { monitored: true, autoDownload: true },
      ],
      pending: 1,
    });

    // DEPOIS: resposta confirma ligado, sem terceira chamada.
    await act(async () => pending.shift()?.());
    await waitFor(() => expect(state().pressed).toBe('true'));
    expect({ state: state(), calls, pending: pending.length }).toEqual({
      state: { text: 'Monitorando', label: 'Monitorando', pressed: 'true', active: 'true' },
      calls: [
        { monitored: false, autoDownload: false },
        { monitored: true, autoDownload: true },
      ],
      pending: 0,
    });
  });

  it('puts the toggle back to Monitorando and paints the alert when the API refuses', async () => {
    const series = detail();
    stubFetch({
      [`/api/v1/series/2`]: () => jsonResponse({ body: series }),
      'PATCH /api/v1/series/2': () =>
        jsonResponse({ status: 500, body: { error: 'internal_error', message: 'api fora do ar' } }),
      ...playbackHandlers(series),
    });

    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    await focusChip('situation:monitor');
    press('Enter');

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Não foi possível mudar a situação: api fora do ar');
    const toggle = document.querySelector<HTMLElement>('[data-chip-id="situation:monitor"]');
    expect(toggle?.textContent).toBe('Monitorando');
    expect(toggle?.getAttribute('aria-label')).toBe('Monitorando');
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');
    expect(toggle?.getAttribute('data-active')).toBe('true');
  });

  it('paints only the single monitor toggle, with no subtitle preference to toggle or store', async () => {
    renderPage();

    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    expect(
      [...document.querySelectorAll('[data-chip-id]')].map((chip) =>
        chip.getAttribute('data-chip-id'),
      ),
    ).toEqual(['situation:monitor']);
    // The chip that toggled the automatic subtitle is gone with the preference it stored.
    expect(document.querySelector('[data-chip-id="subtitle"]')).toBeNull();
    expect(window.localStorage.getItem('anideck:tv-subtitle-auto')).toBeNull();

    // The toggle still hands the ring over to the season, and the player opens with the
    // answer's own verdict and no subtitle option.
    await focusChip('situation:monitor');
    press('ArrowRight');
    await waitFor(() => expect(focusedCardId()).not.toBeNull());
    await waitFor(() => expect(document.querySelectorAll('[data-tv-orb]').length).toBe(4));
    press('Enter');
    const state = await waitFor(() => {
      const received = playState();
      expect(received).not.toBeNull();
      return received as TvPlayState;
    });
    expect('translate' in state).toBe(false);
    expect(window.localStorage.getItem('anideck:tv-subtitle-auto')).toBeNull();
  });

  it("never reads the player's session: the subtitle is the file's, not a capability toggle", async () => {
    const series = detail();
    const mock = stubFetch({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      ...playbackHandlers(series),
    });

    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          {/* T38: the player is a route of this app, so "it opened the player" is a navigation. */}
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    expect(mock.mock.calls.some(([input]) => String(input).includes('/api/session'))).toBe(false);
  });

  it('queues an episode with POST /watch and opens the player when it answers playable', async () => {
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
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          {/* T38: the player is a route of this app, so "it opened the player" is a navigation. */}
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    await episodesRegion();
    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('aria-label')).toContain('sem arquivo'),
    );
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    press('Enter');

    await waitFor(() => expect(watchCalls).toHaveLength(1));
    const state = await waitFor(() => {
      const received = playState();
      expect(received).not.toBeNull();
      return received as TvPlayState;
    });
    // The fresh answer of `POST …/watch` is what travels: index 0 of the new torrent.
    expect(state.playback.hash).toBe(HASH);
    expect(state.playback.file_index).toBe(0);
    expect(state.episodeId).toBe(14);
    expect(tvFocusMemory.recall(tvSeriesFocus(2))).toBe('4:1');
  });

  it('enters the download icon with → and downloads with Enter, without leaving the screen', async () => {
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
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          {/* T38: the player is a route of this app, so "it opened the player" is a navigation. */}
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    const icon = document.querySelector<HTMLElement>('[data-download-id="4:1"]');
    expect(icon).toBeTruthy();
    expect(icon?.getAttribute('aria-label')).toBe('Baixar S04E01');
    expect(icon?.getAttribute('data-download-focused')).toBe('false');

    const here = window.location.href;
    press('ArrowRight');
    await waitFor(() =>
      expect(
        document.querySelector('[data-download-id="4:1"]')?.getAttribute('data-download-focused'),
      ).toBe('true'),
    );
    // The still says it handed the emphasis over.
    expect(document.querySelector('[data-card-id="4:1"]')?.getAttribute('data-subfocus')).toBe(
      'true',
    );

    press('Enter');
    await waitFor(() => expect(watchCalls).toHaveLength(1));
    expect(playState()).toBeNull();
    expect(window.location.href).toBe(here);
    // A download is not a visit: nothing was written for the way back.
    expect(tvFocusMemory.recall(tvSeriesFocus(2))).toBeNull();

    // ← goes back to the still, which is still the focused card.
    press('ArrowLeft');
    await waitFor(() =>
      expect(
        document.querySelector('[data-download-id="4:1"]')?.getAttribute('data-download-focused'),
      ).toBe('false'),
    );
    expect(focusedCardId()).toBe('4:1');
  });

  it('re-reads the season after Baixar so the row shows the download it just queued (T53)', async () => {
    const idle = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
    });
    const queued = detail({
      episodes: [
        episode({
          id: 14,
          number: 1,
          hasFile: false,
          thumbUrl: null,
          download: {
            queueItemId: '0da84a61-6b23-464d-9e56-b84fac0d9b13',
            state: 'downloading',
            infoHash: null,
            phase: 'downloading',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    });
    let reads = 0;
    let answer = idle;
    stubFetch({
      '/api/v1/series/2': () => {
        reads += 1;
        return jsonResponse({ body: answer });
      },
      'POST /api/v1/series/2/episodes/4/1/watch': () => {
        answer = queued;
        return jsonResponse({
          status: 202,
          body: {
            queueItemId: '0da84a61-6b23-464d-9e56-b84fac0d9b13',
            // The player is not serving it yet: "Baixar" must not open anything.
            playback: { ...playable(), mode: 'none', hash: null, file_index: null },
          },
        });
      },
    });

    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    expect(reads).toBe(1);
    press('ArrowRight');
    await waitFor(() =>
      expect(
        document.querySelector('[data-download-id="4:1"]')?.getAttribute('data-download-focused'),
      ).toBe('true'),
    );
    press('Enter');

    // The season is read again: the row must say what the api says, not what it guessed.
    await waitFor(() => expect(reads).toBe(2));
    const row = await waitFor(() => nodeOf('[data-card-id="4:1"]'));
    // The row it just queued has no sample yet: it says nobody confirmed the transfer, instead of
    // claiming bytes that are not moving. T87: the sentence is spoken, not painted.
    expect(row.getAttribute('aria-label')).toContain('Sem confirmação do cliente de download');
    expect(row.textContent).not.toContain('Sem confirmação do cliente de download');
    // And the download it just queued is the one the viewer can cancel.
    expect(document.querySelector('[data-cancel-id="4:1"]')).toBeTruthy();
    expect(playState()).toBeNull();
  });

  /**
   * T86 A7 — the journey, measured at the three points the viewer sees:
   *
   * ANTES: the plain `Baixar`, no busy marker, no ring, `data-pending="none"`.
   * DURANTE: the `POST …/watch` is on the wire, the row sits at `data-pending="queuing"` and the
   * corner that took the OK carries the ring.
   * DEPOIS: the api answered, the season was re-read, the corner is the `Cancelar` of the row now in
   * the queue: no busy attribute, no ring, `data-pending="none"`.
   */
  it('spins the Baixar corner only while the queued POST is pending (T86)', async () => {
    const idle = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
    });
    const queued = detail({
      episodes: [
        episode({
          id: 14,
          number: 1,
          hasFile: false,
          thumbUrl: null,
          download: {
            queueItemId: '0da84a61-6b23-464d-9e56-b84fac0d9b13',
            state: 'downloading',
            infoHash: null,
            phase: 'downloading',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    });
    let answer = idle;
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stubFetch({
      '/api/v1/series/2': () => jsonResponse({ body: answer }),
      'POST /api/v1/series/2/episodes/4/1/watch': async () => {
        await gate;
        answer = queued;
        return jsonResponse({
          status: 202,
          body: {
            queueItemId: '0da84a61-6b23-464d-9e56-b84fac0d9b13',
            playback: { ...playable(), mode: 'none', hash: null, file_index: null },
          },
        });
      },
    });

    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    // ANTES: the row has no wait anywhere, and the corner is a plain download.
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-pending')).toBe('none');
    const before = nodeOf('[data-download-id="4:1"]');
    expect(before.hasAttribute('data-download-busy')).toBe(false);
    expect(before.hasAttribute('aria-busy')).toBe(false);
    expect(before.querySelector('.tv-series-download-ring')).toBeNull();

    press('ArrowRight');
    await waitFor(() =>
      expect(
        document.querySelector('[data-download-id="4:1"]')?.getAttribute('data-download-focused'),
      ).toBe('true'),
    );
    press('Enter');

    // DURANTE: the POST is held open; the row and its corner both say "waiting for the queue".
    await waitFor(() => expect(document.querySelector('[data-pending="queuing"]')).toBeTruthy());
    const duringCard = nodeOf('[data-card-id="4:1"]');
    expect(duringCard.getAttribute('data-pending')).toBe('queuing');
    const during = nodeOf('[data-download-id="4:1"]');
    expect(during.getAttribute('data-download-busy')).toBe('true');
    expect(during.getAttribute('aria-busy')).toBe('true');
    expect(during.querySelector('.tv-series-download-ring')).toBeTruthy();
    expect(during.querySelector('svg')).toBeTruthy();

    // DEPOIS: the answer landed and the row paints the download it just queued — the wait is gone.
    release();
    await waitFor(() =>
      expect(document.querySelector('[data-card-id="4:1"]')?.getAttribute('data-pending')).toBe(
        'none',
      ),
    );
    expect(document.querySelector('.tv-series-download-ring')).toBeNull();
    expect(document.querySelector('[data-download-id="4:1"]')).toBeNull();
    // The corner gave way to the row's own cancel: the download really exists now.
    expect(document.querySelector('[data-cancel-id="4:1"]')).toBeTruthy();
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
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          {/* T38: the player is a route of this app, so "it opened the player" is a navigation. */}
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    press('Enter');
    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('aria-label')).toContain(
        'Nenhum lançamento aprovado',
      ),
    );
  });

  it('restores the episode the viewer left when the screen comes back from the player', async () => {
    tvFocusMemory.remember(tvSeriesFocus(2), '4:4');
    renderPage();

    await waitFor(() => expect(focusedCardId()).toBe('4:4'));
  });
});

// ---------------------------------------------------------------------------
// um clique basta: pointer, banner and the press made during the fetch (T40 §1)
// ---------------------------------------------------------------------------

const nodeOf = (selector: string): HTMLElement => {
  const node = document.querySelector<HTMLElement>(selector);
  if (node === null) throw new Error(`not on screen: ${selector}`);
  return node;
};

/**
 * T68: the removal state lives on the row's wrapper — the element the stylesheet collapses — so a
 * test that asks about it starts from the card the viewer sees and walks out to the `li`.
 */
const wrapOf = (key: string): HTMLElement => {
  const wrap = document
    .querySelector<HTMLElement>(`[data-card-id="${key}"]`)
    ?.closest('.tv-series-item-wrap');
  if (!(wrap instanceof HTMLElement)) throw new Error(`the row ${key} has no wrapper`);
  return wrap;
};

/** Re-renders the series screen over a handler map, so a test can own every request. */
const renderScreen = (handlers: Record<string, Handler>): void => {
  stubFetch(handlers);
  render(
    <MemoryRouter initialEntries={['/series/2']}>
      <Routes>
        <Route path="/series/:id" element={<TvSeriesPage />} />
        <Route path="/play" element={<PlayProbe />} />
      </Routes>
    </MemoryRouter>,
  );
};

/** The series read plus the playback of every episode that has a file. */
const screenHandlers = (series: TvSeriesDetail): Record<string, Handler> => ({
  '/api/v1/series/2': () => jsonResponse({ body: series }),
  ...playbackHandlers(series),
});

const playedState = async (): Promise<TvPlayState> =>
  waitFor(() => {
    const received = playState();
    expect(received).not.toBeNull();
    return received as TvPlayState;
  });

describe('<TvSeriesPage /> — one click is enough (T40 §1)', () => {
  it('activates the still under the pointer with a single click', async () => {
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    // E04, not the stop the ring was on: the click is a target, and it decides both the ring and OK.
    fireEvent.click(nodeOf('[data-card-id="4:4"]'));

    const state = await playedState();
    expect(state.episodeId).toBe(17);
    expect(tvFocusMemory.recall(tvSeriesFocus(2))).toBe('4:4');
  });

  it('plays with one click on the still after the Baixar icon took the emphasis', async () => {
    // The measured bug: `→`, OK on the icon, then a click on the still downloaded *again* instead of
    // playing, because `inDownload` was still set and a click never moved the ring.
    const series = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
    });
    const watchCalls: string[] = [];
    renderScreen({
      ...screenHandlers(series),
      'POST /api/v1/series/2/episodes/4/1/watch': () => {
        watchCalls.push('watch');
        return jsonResponse({
          status: 202,
          body: { queueItemId: '0da84a61-6b23-464d-9e56-b84fac0d9b13', playback: playable() },
        });
      },
    });

    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-download-id="4:1"]').getAttribute('data-download-focused')).toBe('true'),
    );
    press('Enter');
    await waitFor(() => expect(watchCalls).toHaveLength(1));
    // The icon downloaded and stayed: the player was not opened, the emphasis is still on the icon.
    expect(playState()).toBeNull();

    // One click on the still now plays. It does not inherit the icon's state, and it does not need a
    // second click to "get out of" it.
    fireEvent.click(nodeOf('[data-card-id="4:1"]'));
    const state = await playedState();
    expect(state.episodeId).toBe(14);
  });

  it('does not move the selection when the Baixar icon receives focus on its own', async () => {
    // E01 can only be downloaded, E02 has its file: the ring stands on E02 and the icon of E01 takes
    // the DOM focus by itself (the browser, a pointer, an assistive device).
    const series = detail({
      episodes: [
        episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null }),
        episode({ id: 15, number: 2, hasFile: true, progress: null }),
      ],
    });
    renderScreen(screenHandlers(series));
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    press('ArrowDown');
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    fireEvent.focus(nodeOf('[data-download-id="4:1"]'));
    // The selection stayed where the viewer put it; the icon did not steal it.
    expect(nodeOf('[data-download-id="4:1"]').getAttribute('data-download-focused')).toBe('false');
    expect(focusedCardId()).toBe('4:2');

    press('Enter');
    const state = await playedState();
    expect(state.episodeId).toBe(15);
  });

  it('focuses the toggle and writes its situation with a single click', async () => {
    const calls: unknown[] = [];
    const series = detail();
    renderScreen({
      ...screenHandlers(series),
      'PATCH /api/v1/series/2': (init) => {
        calls.push(JSON.parse(String(init.body)));
        return jsonResponse({ body: { ...series, monitored: false, autoDownload: false } });
      },
    });
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    fireEvent.click(nodeOf('[data-chip-id="situation:monitor"]'));

    await waitFor(() => expect(chipId()).toBe('situation:monitor'));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ monitored: false, autoDownload: false });
    await waitFor(() =>
      expect(
        document.querySelector('[data-chip-id="situation:monitor"]')?.getAttribute('aria-pressed'),
      ).toBe('false'),
    );
  });

  it('opens the still it belongs to with one click on the banner art', async () => {
    renderPage();
    // The list opens on E02 (E01 watched, E02 started): that is the still the banner leads to.
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    fireEvent.click(nodeOf('[data-tv-backdrop]'));

    const state = await playedState();
    expect(state.episodeId).toBe(15);
    expect(tvFocusMemory.recall(tvSeriesFocus(2))).toBe('4:2');
  });

  it('keeps a press made while the season is still loading, and applies it when the rows arrive', async () => {
    const series = detail();
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const handlers = screenHandlers(series);
    const mock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url === '/api/v1/series/2') return gate.then(() => jsonResponse({ body: series }));
      const handler = handlers[`${(init.method ?? 'GET').toUpperCase()} ${url}`] ?? handlers[url];
      if (handler === undefined) return Promise.reject(new Error(`unexpected request: ${url}`));
      return Promise.resolve(handler(init));
    });
    vi.stubGlobal('fetch', mock);

    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    // The fetch is in flight: no season, no rows, no ring stop — and the remote still works.
    expect(document.querySelector('[data-tv-shelf] [data-card-id]')).toBeNull();
    press('ArrowDown');
    press('ArrowDown');
    press('Enter');

    // The answer arrives: the ring opens on E02 and the two presses move it to E04, where OK lands.
    act(() => release?.());
    const state = await playedState();
    expect(state.episodeId).toBe(17);
  });

  it('keeps a way out with Escape when the series read failed', async () => {
    stubFetch({
      '/api/v1/series/2': () => jsonResponse({ status: 500, body: { error: 'internal_error' } }),
    });
    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/" element={<p>estante</p>} />
          <Route path="/series/:id" element={<TvSeriesPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('alert')).toBeTruthy();
    // Nothing to focus, and the remote still has the one way out the screen owes the viewer.
    press('Escape');
    expect(await screen.findByText('estante')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// ponteiro não centraliza a lista; setas/teclado/TV continuam centralizando (spec 76)
// ---------------------------------------------------------------------------

const listRect = (top: number, bottom: number): DOMRect =>
  ({
    top,
    bottom,
    left: 0,
    right: 800,
    width: 800,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

/** jsdom has no layout: stand in for the scroller's geometry and record each scroll write. */
const mockListLayout = (
  initialScroll = 200,
): { scroll: () => number; sets: () => number; set: (value: number) => void } => {
  const list = nodeOf('[data-tv-shelf]');
  let scroll = initialScroll;
  let writes = 0;
  Object.defineProperty(list, 'scrollTop', {
    configurable: true,
    get: () => scroll,
    set: (next: number) => {
      writes += 1;
      scroll = next;
    },
  });
  Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 2000 });
  Object.defineProperty(list, 'clientHeight', { configurable: true, value: 800 });
  list.getBoundingClientRect = () => listRect(100, 900);
  for (const card of Array.from(
    document.querySelectorAll<HTMLElement>('[data-tv-shelf] [data-tv-card]'),
  )) {
    // Every card sits below the band's centre (434 px): ±131 px of centring when the focus moves.
    card.getBoundingClientRect = () => listRect(500, 630);
  }
  return {
    scroll: () => scroll,
    sets: () => writes,
    set: (value: number) => {
      scroll = value;
      writes = 0;
    },
  };
};

describe('<TvSeriesPage /> — ponteiro não centraliza a lista (spec 76)', () => {
  it('clique no botão de ação de EP não focado executa só a ação, sem mover foco/scroll nem abrir o card', async () => {
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    const layout = mockListLayout(200);

    const trash = nodeOf('[data-delete-id="4:4"]');
    fireEvent.pointerDown(trash);
    fireEvent.click(trash);

    // Positivo: a ação do próprio botão rodou (a lixeira pediu a confirmação).
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:4"]').getAttribute('data-delete-armed')).toBe('true'),
    );
    // Negativo: o ring ficou no EP anterior, a lista não rolou e o card inteiro não ativou o player.
    expect(focusedCardId()).toBe('4:2');
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-focused')).toBe('true');
    expect(nodeOf('[data-card-id="4:4"]').getAttribute('data-focused')).toBe('false');
    expect(layout.scroll()).toBe(200);
    expect(layout.sets()).toBe(0);
    expect(playState()).toBeNull();
  });

  it('pointerdown no card inteiro foca o EP sem centralizar a lista', async () => {
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    const layout = mockListLayout(200);

    fireEvent.pointerDown(nodeOf('[data-card-id="4:4"]'));

    // Positivo: o ring seguiu o ponteiro.
    await waitFor(() => expect(focusedCardId()).toBe('4:4'));
    expect(nodeOf('[data-card-id="4:4"]').getAttribute('data-focused')).toBe('true');
    // Negativo: a lista ficou onde estava e o pointerdown sozinho não ativou o card.
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-focused')).toBe('false');
    expect(layout.scroll()).toBe(200);
    expect(layout.sets()).toBe(0);
    expect(playState()).toBeNull();
  });

  it('clique no card inteiro em viewport estreito ativa o EP sem centralizar (modalidade, não tela)', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      renderPage();
      await waitFor(() => expect(focusedCardId()).toBe('4:2'));
      const layout = mockListLayout(200);

      const card = nodeOf('[data-card-id="4:4"]');
      fireEvent.pointerDown(card);
      fireEvent.click(card);

      const state = await playedState();
      expect(state.episodeId).toBe(17);
      expect(layout.scroll()).toBe(200);
      expect(layout.sets()).toBe(0);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('seta continua centralizando o EP focado e Enter ativa o card (regressão T40/T83)', async () => {
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    const layout = mockListLayout(200);

    press('ArrowDown');

    await waitFor(() => expect(focusedCardId()).toBe('4:3'));
    expect(layout.scroll()).toBe(331);
    expect(layout.sets()).toBe(1);

    press('Enter');
    const state = await playedState();
    expect(state.episodeId).toBe(16);
  });

  it('resize e pageshow continuam re-centralizando o EP focado depois de um foco por ponteiro', async () => {
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    const layout = mockListLayout(200);

    fireEvent.pointerDown(nodeOf('[data-card-id="4:4"]'));
    await waitFor(() => expect(focusedCardId()).toBe('4:4'));
    expect(layout.scroll()).toBe(200);

    fireEvent(window, new Event('resize'));
    expect(layout.scroll()).toBe(331);

    layout.set(200);
    fireEvent(window, new Event('pageshow'));
    expect(layout.scroll()).toBe(331);
  });
});

// ---------------------------------------------------------------------------
// cancelar o download pela tela da série (T40 §5)
// ---------------------------------------------------------------------------

/** One aired episode with a download in flight and no file yet. */
const inFlightSeries = (state: QueueItemDTO['state'] = 'downloading'): TvSeriesDetail =>
  detail({
    episodes: [
      episode({
        id: 14,
        number: 1,
        hasFile: false,
        progress: null,
        download: {
          queueItemId: 'q-1',
          state,
          infoHash: null,
          phase: phaseOf(state),
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    ],
  });

const cancelHandlers = (series: TvSeriesDetail, cancels: string[]): Record<string, Handler> => ({
  ...screenHandlers(series),
  'POST /api/v1/queue/q-1/cancel': () => {
    cancels.push('cancel');
    return jsonResponse({ body: { id: 'q-1', state: 'cancelled' } });
  },
});

describe('<TvSeriesPage /> — cancelar o download (T40 §5)', () => {
  it('offers Cancelar on the in-flight row, asks first and then cancels it', async () => {
    const cancels: string[] = [];
    renderScreen(cancelHandlers(inFlightSeries(), cancels));

    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('aria-label')).toBe(
      'Cancelar o download de S04E01',
    );

    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('data-cancel-focused')).toBe('true'),
    );

    // First OK is the question: the api's cancel is destructive (it drops the torrent and its data).
    press('Enter');
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('data-cancel-confirm')).toBe('true'),
    );
    expect(cancels).toHaveLength(0);

    // The second OK is the answer.
    press('Enter');
    await waitFor(() => expect(cancels).toHaveLength(1), { timeout: 5000 });
    expect(await screen.findByText('Download cancelado', {}, { timeout: 5000 })).toBeTruthy();
    expect(document.querySelector('[data-cancel-confirm="true"]')).toBeNull();
  });

  /**
   * A3 — the wait lives on the corner that started it, measured at the three points of the press:
   *
   * ANTES: the corner asks (`data-cancel-confirm`), nothing is on the wire.
   * DURANTE: the `POST …/queue/:id/cancel` is held open; the corner is busy with the turning ring
   * and blocked at button level, and a second OK sends nothing.
   * DEPOIS: the api answered `cancelled`; the ring is gone and the screen says so.
   */
  it('spins the Cancelar corner until the api answers, and one confirmation is one POST', async () => {
    const cancels: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stubFetch({
      ...screenHandlers(inFlightSeries()),
      'POST /api/v1/queue/q-1/cancel': async () => {
        cancels.push('cancel');
        await gate;
        return jsonResponse({ body: { id: 'q-1', state: 'cancelled' } });
      },
    });
    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(focusedCardId()).toBe('4:1'), { timeout: 5000 });
    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('data-cancel-focused')).toBe('true'),
    );

    // ANTES: the question is up, no request yet.
    press('Enter');
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('data-cancel-confirm')).toBe('true'),
    );
    expect(cancels).toHaveLength(0);

    // DURANTE: the request is held; the corner carries the wait and is blocked at button level.
    press('Enter');
    await waitFor(() => expect(cancels).toHaveLength(1), { timeout: 5000 });
    const during = nodeOf('[data-cancel-id="4:1"]');
    expect(during.getAttribute('data-cancel-busy')).toBe('true');
    expect(during.getAttribute('aria-busy')).toBe('true');
    expect(during.querySelector('.tv-series-cancel-ring')).not.toBeNull();
    expect(during.hasAttribute('disabled')).toBe(true);
    expect(during.getAttribute('tabindex')).toBe('-1');
    // The sub-focus does not leave the corner while the DELETE is on the wire.
    expect(during.getAttribute('data-cancel-focused')).toBe('true');
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-subfocus')).toBe('true');

    // A second OK while the first is in flight is no second DELETE.
    press('Enter');
    await act(async () => {
      await Promise.resolve();
    });
    expect(cancels).toHaveLength(1);

    // DEPOIS: the signal landed, the ring goes away, the screen says what happened.
    release();
    await waitFor(() => expect(screen.getByText('Download cancelado')).toBeTruthy(), {
      timeout: 5000,
    });
    await waitFor(
      () => {
        const after = nodeOf('[data-cancel-id="4:1"]');
        expect(after.hasAttribute('data-cancel-busy')).toBe(false);
      },
      { timeout: 5000 },
    );
    expect(cancels).toHaveLength(1);
  });

  it('backs out of the confirmation with ← and leaves the download alone', async () => {
    const cancels: string[] = [];
    renderScreen(cancelHandlers(inFlightSeries(), cancels));

    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('data-cancel-focused')).toBe('true'),
    );
    press('Enter');
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('data-cancel-confirm')).toBe('true'),
    );

    press('ArrowLeft');
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('data-cancel-focused')).toBe('false'),
    );
    expect(document.querySelector('[data-cancel-confirm="true"]')).toBeNull();
    expect(cancels).toHaveLength(0);
    // The ring is back on the still, which is still the focused card.
    expect(focusedCardId()).toBe('4:1');
  });

  it('cancels with the pointer in the same two steps', async () => {
    const cancels: string[] = [];
    renderScreen(cancelHandlers(inFlightSeries(), cancels));

    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    fireEvent.click(nodeOf('[data-cancel-id="4:1"]'));
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('data-cancel-confirm')).toBe('true'),
    );
    expect(cancels).toHaveLength(0);

    fireEvent.click(nodeOf('[data-cancel-id="4:1"]'));
    await waitFor(() => expect(cancels).toHaveLength(1), { timeout: 5000 });
    expect(await screen.findByText('Download cancelado', {}, { timeout: 5000 })).toBeTruthy();
  });

  it('shows a blocked cancel for a download the queue would refuse (importing), and none for a playable episode', async () => {
    renderScreen(cancelHandlers(inFlightSeries('importing'), []));
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    const cancel = document.querySelector<HTMLButtonElement>('[data-cancel-id]');
    expect(cancel).not.toBeNull();
    expect(cancel?.disabled).toBe(true);

    cleanup();
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    // Every episode of the fixture has its file: nothing is in flight.
    expect(document.querySelector('[data-cancel-id]')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// A5 — the future episode's monitoring toggle (PATCH 1×)
// ---------------------------------------------------------------------------

describe('<TvSeriesPage /> — monitorar um EP futuro (A5)', () => {
  /** A future episode (no file, not aired) whose stored monitoring flag the test owns. */
  const futureSeries = (monitored: boolean): TvSeriesDetail =>
    detail({
      episodes: [
        episode({
          id: 20,
          number: 5,
          hasFile: false,
          aired: false,
          airDate: inDays(7),
          monitored,
          download: null,
          thumbUrl: null,
        }),
      ],
    });

  const renderFuture = (
    monitored: boolean,
  ): { patches: { url: string; body: unknown }[]; answer: { current: TvSeriesDetail } } => {
    const patches: { url: string; body: unknown }[] = [];
    const answer = { current: futureSeries(monitored) };
    stubFetch({
      '/api/v1/series/2': () => jsonResponse({ body: answer.current }),
      'PATCH /api/v1/series/2/episodes/4/5': (init) => {
        const body = JSON.parse(String(init.body)) as { monitored?: boolean };
        patches.push({ url: '/api/v1/series/2/episodes/4/5', body });
        answer.current = futureSeries(body.monitored === true);
        return jsonResponse({ body: answer.current.episodes[0] });
      },
      ...playbackHandlers(answer.current),
    });
    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    return { patches, answer };
  };

  it('paints two distinct faces: add when unmonitored, remove when monitored', async () => {
    renderFuture(false);
    await waitFor(() => expect(focusedCardId()).toBe('4:5'));
    const card = nodeOf('[data-card-id="4:5"]');
    expect(card.getAttribute('data-episode-state')).toBe('upcoming');
    // The future row has no play and no download: one corner, the monitor toggle.
    expect(card.getAttribute('data-playable')).toBe('false');
    expect(document.querySelector('[data-download-id="4:5"]')).toBeNull();
    expect(document.querySelector('[data-delete-id="4:5"]')).toBeNull();
    const add = nodeOf('[data-monitor-id="4:5"]');
    expect(add.getAttribute('data-monitor-value')).toBe('off');
    expect(add.getAttribute('aria-label')).toBe('Monitorar S04E05');
    expect(add.querySelector('.tv-series-monitor-glyph')).not.toBeNull();

    cleanup();
    renderFuture(true);
    await waitFor(() => expect(focusedCardId()).toBe('4:5'));
    const remove = nodeOf('[data-monitor-id="4:5"]');
    expect(remove.getAttribute('data-monitor-value')).toBe('on');
    expect(remove.getAttribute('aria-label')).toBe('Parar de monitorar S04E05');
    // The two faces are different drawings, not one glyph with a different label.
    expect(remove.innerHTML).not.toBe(add.innerHTML);
  });

  it('writes exactly one PATCH with the opposite flag and flips the icon after the read', async () => {
    const { patches } = renderFuture(false);
    await waitFor(() => expect(focusedCardId()).toBe('4:5'));

    fireEvent.click(nodeOf('[data-monitor-id="4:5"]'));
    await waitFor(() => expect(patches).toHaveLength(1), { timeout: 5000 });
    expect(patches[0]).toEqual({
      url: '/api/v1/series/2/episodes/4/5',
      body: { monitored: true },
    });
    await waitFor(
      () => expect(nodeOf('[data-monitor-id="4:5"]').getAttribute('data-monitor-value')).toBe('on'),
      {
        timeout: 5000,
      },
    );
    expect(nodeOf('[data-monitor-id="4:5"]').getAttribute('aria-label')).toBe(
      'Parar de monitorar S04E05',
    );
  });

  it('reaches the toggle with → and Enter, and a double OK is one PATCH', async () => {
    const { patches } = renderFuture(true);
    await waitFor(() => expect(focusedCardId()).toBe('4:5'));

    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-monitor-id="4:5"]').getAttribute('data-monitor-focused')).toBe('true'),
    );
    press('Enter');
    press('Enter');

    await waitFor(() => expect(patches).toHaveLength(1), { timeout: 5000 });
    expect(patches[0]?.body).toEqual({ monitored: false });
    await waitFor(
      () =>
        expect(nodeOf('[data-monitor-id="4:5"]').getAttribute('data-monitor-value')).toBe('off'),
      {
        timeout: 5000,
      },
    );
    expect(patches).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// assistir enquanto baixa, driven by the queue stream (T38.1)
// ---------------------------------------------------------------------------

type StreamListener = (event: Event) => void;

/**
 * jsdom has no `EventSource`, so the test owns one.
 *
 * The wait opens exactly one subscription, to `/api/v1/queue/stream`, and every frame of this suite
 * is a frame the api relay really writes: `hub` for the upstream's state, `queue` for the rows.
 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];

  readonly url: string;
  closed = false;
  private readonly listeners = new Map<string, StreamListener[]>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, listener: StreamListener): void {
    const current = this.listeners.get(name) ?? [];
    this.listeners.set(name, [...current, listener]);
  }

  close(): void {
    this.closed = true;
  }

  /** One `event: …` frame, `data` becoming the JSON body the browser would parse. */
  emit(name: string, data: unknown): void {
    const event = { data: JSON.stringify(data) } as MessageEvent<string>;
    for (const listener of this.listeners.get(name) ?? []) listener(event as unknown as Event);
  }
}

const onlyStream = (): FakeEventSource => {
  // Since spec 14 the series screen keeps its own transfer subscription from mount, so a wait opens
  // a second EventSource when OK starts it. These wait tests mean the one `useWatchWait` just opened,
  // which is always the last; the screen's transfer stream is the first and must not receive these
  // frames (the two consumers judge different things).
  const source = FakeEventSource.instances[FakeEventSource.instances.length - 1];
  if (source === undefined) throw new Error('the wait did not open the queue stream');
  return source;
};

/** One imported library file of a row, as `QueueItemDTO.files` carries it. */
const queueFile = (episode: number): QueueItemDTO['files'][number] => ({
  episode,
  name: `Tokyo Revengers S04E0${episode}.mkv`,
  size: 1_400_000_000,
  path: `/animes/Tokyo Revengers/E0${episode}.mkv`,
});

/** One queue row of the series on screen, season 4. */
const queueRow = (overrides: Partial<QueueItemDTO> = {}): QueueItemDTO => ({
  id: '0da84a61-6b23-464d-9e56-b84fac0d9b13',
  seriesId: 2,
  releaseId: 41,
  season: 4,
  episodes: [1],
  state: 'downloading',
  attempts: 0,
  lastError: null,
  createdAt: '2026-11-14T12:00:00.000Z',
  updatedAt: '2026-11-14T12:00:00.000Z',
  series: { id: 2, title: 'Tokyo Revengers: Santen Sensou-hen' },
  source: null,
  timeline: [],
  files: [],
  removedEpisodes: [],
  translation: null,
  prepareError: null,
  downloadRemovedAt: null,
  pausedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  chainId: '0da84a61-6b23-464d-9e56-b84fac0d9b13',
  swap: null,
  phase: phaseOf(overrides.state),
  ...overrides,
  // The api derives the phase from the state; a case that overrides one must move the other too.
});

const queueFrame = (items: QueueItemDTO[], revision = 1): QueueSnapshotDTO => ({
  revision,
  generatedAt: '2026-11-14T12:00:00.000Z',
  count: items.length,
  items,
});

/** A row the wait can sit on for a long time: handed to the client, the player still preparing. */
const waitingRow = (overrides: Partial<QueueItemDTO> = {}): QueueItemDTO =>
  queueRow({
    state: 'published',
    phase: 'queued',
    source: {
      indexer: 'nyaa',
      title: 'Tokyo Revengers S04E01',
      pageUrl: null,
      infoHash: HASH.toLowerCase(),
      size: 1_400_000_000,
      category: null,
    },
    ...overrides,
  });

/** One `download.progress` sample of the waited row: the client's own percent and bytes. */
const progressFrame = (percent: number, downloadedBytes: number, seq = 1): ProgressEnvelopeDTO => ({
  topic: 'download.progress',
  seq,
  receivedAt: '2026-11-14T12:00:00.000Z',
  payload: {
    source: 'hub',
    sampledAt: '2026-11-14T12:00:00.000Z',
    count: 1,
    torrents: [
      {
        infoHash: HASH.toLowerCase(),
        name: 'Tokyo Revengers S04E01',
        percent,
        rateDownload: 2_000_000,
        rateUpload: 0,
        etaSeconds: 30,
        status: 4,
        leftBytes: 1_400 - downloadedBytes,
        totalBytes: 1_400,
        downloadedBytes,
        downloadDir: '/downloads/anime',
        error: 0,
        errorString: '',
      },
    ],
  },
});

/**
 * The screen with one aired episode that is not on disk: the state `POST …/watch` answers `202`
 * for, and the wait the queue stream then has to end.
 *
 * `downloads` counts the fallback reads of `GET …/download` — the request the 4 s poll used to make
 * — so every test can say how many of them the wait really needed.
 */
const renderWaiting = (): { downloads: string[] } => {
  const series = detail({
    episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
  });
  const downloads: string[] = [];
  stubFetch({
    '/api/v1/series/2': () => jsonResponse({ body: series }),
    'POST /api/v1/series/2/episodes/4/1/watch': () =>
      jsonResponse({
        status: 202,
        body: {
          queueItemId: '0da84a61-6b23-464d-9e56-b84fac0d9b13',
          playback: {
            ...playable(),
            mode: 'none',
            hash: null,
            file_index: null,
            reason: 'no_download',
          },
        },
      }),
    '/api/v1/series/2/episodes/4/1/download': () => {
      downloads.push('download');
      return jsonResponse({ status: 404, body: { error: 'no_download' } });
    },
    '/api/v1/episodes/14/playback': () => jsonResponse({ body: playable() }),
  });

  render(
    <MemoryRouter initialEntries={['/series/2']}>
      <Routes>
        <Route path="/series/:id" element={<TvSeriesPage />} />
        <Route path="/play" element={<PlayProbe />} />
      </Routes>
    </MemoryRouter>,
  );

  return { downloads };
};

/** OK on the only episode, then the spinner: the wait is open and the initial read has answered. */
const startWaiting = async (): Promise<void> => {
  await waitFor(() => expect(focusedCardId()).toBe('4:1'));
  press('Enter');
  await waitFor(() => expect(document.querySelector('[data-pending="waiting"]')).toBeTruthy());
};

describe('<TvSeriesPage /> — assistir enquanto baixa pelo stream (T38.1)', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });

  it('opens the player on a pushed snapshot, without asking the download route again', async () => {
    const { downloads } = renderWaiting();
    await startWaiting();
    // One read, before the first frame: the spinner has a state to paint.
    await waitFor(() => expect(downloads).toHaveLength(1));

    const stream = onlyStream();
    expect(stream.url).toBe('/api/v1/queue/stream');

    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      stream.emit('queue', queueFrame([queueRow({ state: 'imported', files: [queueFile(1)] })]));
    });

    const state = await waitFor(() => {
      const received = playState();
      expect(received).not.toBeNull();
      return received as TvPlayState;
    });
    expect(state.playback.hash).toBe(HASH);
    expect(state.episodeId).toBe(14);
    expect(state.seriesId).toBe(2);
    // The push carried the readiness: no poll ran between the frame and the player.
    expect(downloads).toHaveLength(1);
    // The wait is over, so the subscription is closed.
    expect(stream.closed).toBe(true);
  });

  it.each([
    ['failed', null, 'o download falhou'],
    ['failed', 'import_failed', 'erro ao importar o arquivo'],
    ['failed', 'torrent_swapped:no_peers', 'release sem peers'],
    ['cancelled', 'cancelled_by_user', 'download cancelado'],
  ] as const)(
    'stops the spinner on a %s row and says why (%s)',
    async (terminal, lastError, message) => {
      const { downloads } = renderWaiting();
      await startWaiting();
      await waitFor(() => expect(downloads).toHaveLength(1));

      const stream = onlyStream();
      await act(async () => {
        stream.emit('hub', { state: 'live', attempts: 0 });
        stream.emit('queue', queueFrame([queueRow({ state: terminal, lastError })]));
      });

      await waitFor(() =>
        expect(nodeOf('[data-card-id="4:1"]').getAttribute('aria-label')).toContain(message),
      );
      // The blanket sentence is gone: a reason the api gave is never replaced by "tempo esgotado".
      expect(nodeOf('[data-card-id="4:1"]').textContent).not.toContain(WATCH_TIMEOUT_MESSAGE);
      expect(downloads).toHaveLength(1);
      expect(stream.closed).toBe(true);
    },
  );

  it('keeps waiting when the stream pushes a swapped row: the chain is still trying', async () => {
    const { downloads } = renderWaiting();
    await startWaiting();
    await waitFor(() => expect(downloads).toHaveLength(1));

    const stream = onlyStream();
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      stream.emit(
        'queue',
        queueFrame([queueRow({ state: 'swapped', lastError: 'torrent_swapped:no_peers' })]),
      );
    });

    // The watchdog changed torrents, not verdicts: the spinner stays and the subscription is open.
    expect(screen.queryByText(WATCH_TIMEOUT_MESSAGE)).toBeNull();
    expect(document.querySelector('[data-pending="waiting"]')).toBeTruthy();
    expect(stream.closed).toBe(false);
    expect(downloads).toHaveLength(1);

    // The chain's next torrent lands: the same wait opens the player.
    await act(async () => {
      stream.emit('queue', queueFrame([queueRow({ state: 'imported', files: [queueFile(1)] })], 2));
    });
    const state = await playedState();
    expect(state.episodeId).toBe(14);
  });

  it('tells one refusal reason from another and never blames the queue for all of them (T53)', async () => {
    const series = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
    });
    const cases: { name: string; answer: () => Response; title: string }[] = [
      {
        name: 'no_release',
        answer: () => jsonResponse({ status: 404, body: { error: 'no_release' } }),
        title: 'Nenhum lançamento aprovado',
      },
      {
        name: 'indexers',
        answer: () => jsonResponse({ status: 502, body: { error: 'indexers_unavailable' } }),
        title: 'Os indexadores não responderam',
      },
      {
        name: 'player',
        answer: () => jsonResponse({ status: 503, body: { error: 'player_disabled' } }),
        title: 'O player está fora do ar',
      },
      {
        name: 'busy',
        answer: () =>
          jsonResponse({
            status: 409,
            body: { error: 'already_active', message: 'episode 1 is already downloading' },
          }),
        title: 'Este episódio já está baixando',
      },
      {
        name: 'blocked',
        answer: () =>
          jsonResponse({
            status: 409,
            body: { error: 'release_blocked', message: 'release_blocked: no_video_files' },
          }),
        title: 'Release bloqueado',
      },
    ];

    for (const entry of cases) {
      cleanup();
      renderScreen({
        ...screenHandlers(series),
        'POST /api/v1/series/2/episodes/4/1/watch': entry.answer,
      });
      await waitFor(() => expect(focusedCardId()).toBe('4:1'));
      press('Enter');
      await waitFor(() =>
        expect(nodeOf('[data-card-id="4:1"]').getAttribute('aria-label')).toContain(entry.title),
      );
      // The generic sentences do not exist on this screen any more.
      expect(screen.queryByText('não foi possível baixar')).toBeNull();
      expect(screen.queryByText('a fila já tem este download')).toBeNull();
      // The blocklist reason is the whole point of that 409: it is spoken with the title.
      if (entry.name === 'blocked') {
        expect(nodeOf('[data-card-id="4:1"]').getAttribute('aria-label')).toContain(
          'release_blocked: no_video_files',
        );
      }
    }
  });

  it('keeps waiting beyond 2 min while the client sample advances (A1)', async () => {
    const { downloads } = renderWaiting();
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    vi.useFakeTimers();
    press('Enter');
    await act(async () => {});
    const stream = onlyStream();
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      stream.emit('queue', queueFrame([waitingRow()]));
      stream.emit('progress', progressFrame(10, 140, 1));
    });
    expect(downloads).toHaveLength(1);
    expect(document.querySelector('[data-pending="waiting"]')).toBeTruthy();

    // Four samples 50 s apart: the wait crosses 2 min total, but never 2 min without movement.
    for (let step = 1; step <= 4; step += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50_000);
        stream.emit('progress', progressFrame(10 + step * 5, 140 + step * 140, step + 1));
      });
    }

    // 200 s on the screen, 50 s since the last sample: still a wait, nothing said, nothing closed.
    expect(screen.queryByText(WATCH_STALL_MESSAGE)).toBeNull();
    expect(document.querySelector('[data-pending="waiting"]')).toBeTruthy();
    expect(document.querySelector('[data-pending="error"]')).toBeNull();
    expect(stream.closed).toBe(false);
    expect(downloads).toHaveLength(1);
  });

  it('fails a download stuck for 2 min with the stall sentence (A2)', async () => {
    const { downloads } = renderWaiting();
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    vi.useFakeTimers();
    press('Enter');
    await act(async () => {});
    const stream = onlyStream();
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      stream.emit('queue', queueFrame([waitingRow()]));
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_POLL_TIMEOUT_MS - 1);
    });
    expect(screen.queryByText(WATCH_STALL_MESSAGE)).toBeNull();
    expect(document.querySelector('[data-pending="waiting"]')).toBeTruthy();
    expect(document.querySelector('[data-pending="error"]')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('aria-label')).toContain(
      WATCH_STALL_MESSAGE,
    );
    expect(document.querySelector('[data-pending="waiting"]')).toBeNull();
    expect(document.querySelector('[data-pending="error"]')).toBeTruthy();
    expect(stream.closed).toBe(true);
    // The clock only ends the wait: it issued no extra read of the download route.
    expect(downloads).toHaveLength(1);
  });

  it('resets the clock on every advancing sample, at the boundary (A3)', async () => {
    const { downloads } = renderWaiting();
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    vi.useFakeTimers();
    press('Enter');
    await act(async () => {});
    const stream = onlyStream();
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      stream.emit('queue', queueFrame([waitingRow()]));
      stream.emit('progress', progressFrame(20, 280, 1));
    });

    // 90 s of silence, then a sample: the 2 min window restarts there, not at the wait's start.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
      stream.emit('progress', progressFrame(30, 420, 2));
    });
    // 119 s since the sample — 209 s total — is still a wait.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_POLL_TIMEOUT_MS - 1);
    });
    expect(screen.queryByText(WATCH_STALL_MESSAGE)).toBeNull();
    expect(document.querySelector('[data-pending="waiting"]')).toBeTruthy();

    // One second past the sample's window is the stall.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('aria-label')).toContain(
      WATCH_STALL_MESSAGE,
    );
    expect(downloads).toHaveLength(1);
  });

  it('resets the clock when the row changes phase, and a queued row stalled fails (A3/A4)', async () => {
    const { downloads } = renderWaiting();
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    vi.useFakeTimers();
    press('Enter');
    await act(async () => {});
    const stream = onlyStream();
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      // A queued row that never starts: no sample ever names its torrent.
      stream.emit('queue', queueFrame([waitingRow({ state: 'queued', phase: 'queued' })]));
    });

    // 90 s in, the phase moves `queued → preparing`: that is progress too and restarts the clock.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
      stream.emit('queue', queueFrame([waitingRow({ state: 'published', phase: 'preparing' })], 2));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_POLL_TIMEOUT_MS - 1);
    });
    expect(screen.queryByText(WATCH_STALL_MESSAGE)).toBeNull();
    expect(document.querySelector('[data-pending="waiting"]')).toBeTruthy();

    // The phase stops moving: from here the queue says nothing for 2 min, and the wait fails.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('aria-label')).toContain(
      WATCH_STALL_MESSAGE,
    );
    expect(stream.closed).toBe(true);
    expect(downloads).toHaveLength(1);
  });

  it('ends a wait with no row at all on the stall clock, and it issues no request', async () => {
    const { downloads } = renderWaiting();
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    // The clock is the wait's, so it is owned from before the wait opens.
    vi.useFakeTimers();
    press('Enter');
    await act(async () => {});
    const stream = onlyStream();
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
    });
    expect(downloads).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_POLL_TIMEOUT_MS - 1);
    });
    expect(screen.queryByText(WATCH_STALL_MESSAGE)).toBeNull();
    expect(downloads).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('aria-label')).toContain(
      WATCH_STALL_MESSAGE,
    );
    // One last read, not one per tick: the clock only ends the wait.
    expect(downloads).toHaveLength(1);
  });

  it('falls back to a slow download poll while the stream is down, and stops when it is live', async () => {
    const { downloads } = renderWaiting();
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    vi.useFakeTimers();
    press('Enter');
    await act(async () => {});
    expect(WATCH_FALLBACK_POLL_MS).toBe(15_000);
    const stream = onlyStream();

    // Not live: the relay says the hub is down, so the screen reads the download on the slow clock.
    await act(async () => {
      stream.emit('hub', { state: 'down', attempts: 2 });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_FALLBACK_POLL_MS - 1);
    });
    expect(downloads).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(downloads).toHaveLength(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_FALLBACK_POLL_MS);
    });
    expect(downloads).toHaveLength(3);

    // Back to live: the fallback stops, whatever the clock does next.
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_FALLBACK_POLL_MS * 2);
    });
    expect(downloads).toHaveLength(3);

    // A dropped connection to the api is the other way the stream stops delivering.
    await act(async () => {
      stream.emit('error', undefined);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_FALLBACK_POLL_MS);
    });
    expect(downloads).toHaveLength(4);
  });

  it('keeps waiting when the stream has no row for the episode', async () => {
    const { downloads } = renderWaiting();
    await startWaiting();
    await waitFor(() => expect(downloads).toHaveLength(1));

    const stream = onlyStream();
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      // An empty queue, then a row that belongs to another series: neither is this episode.
      stream.emit('queue', queueFrame([]));
      stream.emit('queue', queueFrame([queueRow({ series: { id: 7, title: 'NANA' } })], 2));
    });

    // `null` is "nothing downloading yet", exactly like the REST 404: the spinner stays.
    expect(screen.queryByText('o player não liberou a tempo')).toBeNull();
    expect(document.querySelector('[data-pending="waiting"]')).toBeTruthy();
    expect(downloads).toHaveLength(1);
    expect(stream.closed).toBe(false);
  });

  it('a season reread during the wait does not overwrite the pending play line (spec 03 item 7)', async () => {
    const { downloads } = renderWaiting();
    await startWaiting();
    await waitFor(() => expect(downloads).toHaveLength(1));
    const stream = onlyStream();

    // ANTES: the row is waiting, the stream is open and no player route was reached.
    expect(document.querySelector('[data-pending="waiting"]')).toBeTruthy();
    expect(document.querySelector('[data-pending="error"]')).toBeNull();
    expect(stream.closed).toBe(false);
    expect(playState()).toBeNull();

    // DURANTE: the first `pageshow` is the document's arrival guard; the second re-reads the season.
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('pageshow'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelector('[data-pending="waiting"]')).toBeTruthy();
    expect(document.querySelector('[data-pending="error"]')).toBeNull();
    expect(stream.closed).toBe(false);
    expect(playState()).toBeNull();

    // DEPOIS: the wait still owns the row, so the pushed file opens the player exactly once.
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      stream.emit('queue', queueFrame([queueRow({ state: 'imported', files: [queueFile(1)] })]));
    });
    const opened = await waitFor(() => {
      const received = playState();
      expect(received).not.toBeNull();
      return received as TvPlayState;
    });
    expect(opened.episodeId).toBe(14);
    expect(stream.closed).toBe(true);
    expect(document.querySelector('[data-pending="waiting"]')).toBeNull();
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
  /**
   * Run anime-tracker-ui-v6, defeito 1: o anel dos itens da série é o da marca (banda de 3 px
   * `--tv-brand-grad` + glow rosa/âmbar), o mesmo da home e da temporada. O accent (teal) sai de
   * todo anel/borda de item focado — é o "verde fora do AniDeck" que o operador mediu na tela.
   */
  it('o chip focado usa o anel da marca, não o accent', async () => {
    paintBrowserFocusRing();
    injectCss(seriesCss());
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await focusChip('situation:monitor');
    const chip = document.activeElement as HTMLElement;
    expect(chip.getAttribute('data-chip-id')).toBe('situation:monitor');
    expect(chip.getAttribute('data-focused')).toBe('true');

    const style = getComputedStyle(chip);
    // No user-agent rectangle on top of the ring — the double border the viewer saw.
    expect(style.outline).toBe('none');
    expect(`${style.outline}${style.outlineColor}`).not.toMatch(WHITE);
    expect(style.boxShadow).not.toMatch(WHITE);

    // jsdom answers `border-color` as written (it does not substitute `var()`), so the ring is read
    // from the rule that paints it: the reserved 3 px box stays transparent and the brand band and
    // the glow do the painting.
    const ring = cssRule(".tv-series-chip[data-focused='true']");
    expect(ring).not.toMatch(/var\(--accent\b/);
    expect(ring).toMatch(/border-color:\s*transparent/);
    expect(ring).toMatch(/box-shadow:\s*none/);

    const band = cssRule(".tv-series-chip[data-focused='true']::before");
    expect(band).toMatch(/background:\s*var\(--tv-brand-grad\)/);
    expect(band).toMatch(/mask-composite:\s*exclude/);
    expect(style.borderColor === '' || style.borderColor.includes('transparent')).toBe(true);
  });

  it('o episódio focado usa o anel da marca, não o accent', async () => {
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
    expect(ring).not.toMatch(/var\(--accent\b/);
    expect(ring).toMatch(/border-color:\s*transparent/);
    expect(ring).toMatch(/box-shadow:\s*none/);

    const band = cssRule(".tv-series-item[data-focused='true']::before");
    expect(band).toMatch(/background:\s*var\(--tv-brand-grad\)/);
    expect(band).toMatch(/mask-composite:\s*exclude/);
  });

  it('voltar, baixar, falha, monitor e excluir: anel da marca, nunca accent', () => {
    const band = (selector: string): string => cssRule(selector);

    // A seta redonda: a mesma banda de 3 px do chip e do episódio.
    expect(band(".tv-series-back[data-focused='true']")).not.toMatch(/var\(--accent\b/);
    expect(band(".tv-series-back[data-focused='true']")).toMatch(/border-color:\s*transparent/);
    expect(band(".tv-series-back[data-focused='true']::before")).toMatch(
      /background:\s*var\(--tv-brand-grad\)/,
    );

    // Os cantos redondos de 46 px: borda `--tv-brand-from` (o padrão dos botões do modo, o mesmo
    // do «Adicionar» da temporada) e o glow da marca.
    for (const selector of [
      ".tv-series-download[data-download-focused='true']",
      ".tv-series-info-button[data-info-focused='true']",
      ".tv-series-monitor[data-monitor-focused='true']",
      ".tv-series-delete[data-delete-focused='true']",
    ]) {
      const rule = band(selector);
      expect(rule).not.toMatch(/var\(--accent\b/);
      expect(rule).toMatch(/border-color:\s*var\(--tv-brand-from\)/);
      expect(rule).not.toMatch(/rgb\(255 77 141 \/ 45%\)/);
    }
  });

  it('nenhum estado focado da folha pinta borda ou anel com o accent', () => {
    const source = seriesCss();
    const focusedRules: string[] = [];
    for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const [, selector = '', body = ''] = match;
      if (!/focused/.test(selector)) continue;
      focusedRules.push(`${selector.trim()} {${body}}`);
    }
    expect(focusedRules.length).toBeGreaterThan(5);
    // A regressão que o operador viu: um anel/borda accent em qualquer item focado.
    for (const rule of focusedRules) {
      expect(rule).not.toMatch(/(?:border|outline)[a-z-]*:[^;]*--accent\b/);
    }
    // E nenhuma cor literal de teal escondida na folha (o token é a única fonte).
    expect(source).not.toMatch(/#00c9a7/i);
  });

  /**
   * Revisão do F2 (run anime-tracker-ui-v6): o estado **ativo** de um item também deixou o accent —
   * o chip da situação ativa veste o gradiente da marca com a tinta da página. O contraste é medido
   * nos dois stops do gradiente, com a fórmula do WCAG 2.1, para a tinta não ser escolhida no olho.
   */
  it('o chip ativo do toggle usa o gradiente da marca, com contraste medido', async () => {
    injectCss(seriesCss());
    renderPage();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    const active = document.querySelector<HTMLElement>('.tv-series-chip[data-active="true"]');
    expect(active).not.toBeNull();
    expect(active?.getAttribute('data-chip-id')).toBe('situation:monitor');
    expect(document.querySelectorAll('.tv-series-chip[data-active="true"]')).toHaveLength(1);

    const rule = cssRule(".tv-series-chip[data-active='true']");
    expect(rule).not.toMatch(/var\(--accent\b/);
    expect(rule).toMatch(/background:\s*var\(--tv-brand-grad\)/);

    const ink = themeToken('--tv-night');
    expect(ink).not.toBe('');
    for (const stop of [themeToken('--tv-brand-from'), themeToken('--tv-brand-to')]) {
      expect(contrast(ink, stop)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('não há borda nem outline branco em nenhum foco da folha da série', () => {
    const source = seriesCss();
    expect(source.length).toBeGreaterThan(0);
    // The two ways a white frame used to reach the screen: a `border-color: #fff` on the focused
    // chip and the user-agent's outline. Neither is in the sheet any more.
    expect(source).not.toMatch(/border-color:\s*(#fff\b|#ffffff\b|white\b|rgb\(\s*255\s*,\s*255)/i);
    expect(source).not.toMatch(/outline:[^;\n]*(#fff\b|#ffffff\b|white\b|rgb\(\s*255\s*,\s*255)/i);
    // And every focus state is killed, so no state the sheet does not paint can fall back to the UA.
    expect(source).toMatch(/\.tv-series-download:focus-visible \{\s*\n\s*outline: none;/);
    expect(source).toMatch(/\.tv-series-back:focus-visible,/);
    expect(source).toMatch(/\.tv-series-item:focus-visible,/);
  });
});

/**
 * Run anime-tracker-ui-v7, defeito 1: the operator still saw teal on this screen — text, seals, the
 * primary action's dial and the wait rings. The accent left the whole sheet, so no state (focused,
 * busy, active, hover) can paint it; every one of them is the brand's pink→amber.
 */
describe('<TvSeriesPage /> — o teal saiu da página da série (run anime-tracker-ui-v7, defeito 1)', () => {
  it('a folha da série não cita o accent em lugar nenhum', () => {
    const source = seriesCss();
    expect(source.length).toBeGreaterThan(0);
    expect(source).not.toMatch(/var\(--accent\b/);
    expect(source).not.toMatch(/#00c9a7/i);
  });

  it('textos e selos vestem a marca: eyebrow, nota, próximo EP e flash', () => {
    expect(cssRule('.tv-series-eyebrow')).toMatch(/color:\s*var\(--tv-brand-from\)/);
    expect(cssRule('.tv-series-score')).toMatch(/background:\s*var\(--tv-brand-grad\)/);
    expect(cssRule('.tv-series-score')).toMatch(/color:\s*var\(--tv-night\)/);
    expect(cssRule('.tv-series-flash')).toMatch(/color:\s*var\(--tv-brand-from\)/);
    expect(cssRule('.tv-series-next')).toMatch(/color:\s*var\(--tv-brand-from\)/);
    expect(cssRule('.tv-dialog-eyebrow')).toMatch(/color:\s*var\(--tv-brand-from\)/);
  });

  it('a ação primária (o dial do episódio) é da marca, nunca do accent', () => {
    const ring = cssRule('.tv-series-orb-ring');
    expect(ring).toMatch(/var\(--tv-brand-from\b/);
    expect(ring).toMatch(/var\(--tv-brand-to\b/);
    expect(ring).not.toMatch(/var\(--accent\b/);
    expect(cssRule('.tv-series-orb-glyph')).toMatch(/color:\s*var\(--tv-brand-from\)/);
    expect(cssRule('.tv-series-orb-busy')).toMatch(/var\(--tv-brand-from\b/);
    expect(cssRule('.tv-series-thumb-bar')).toMatch(/background:\s*var\(--tv-brand-grad\)/);
  });

  it('os selos de estado e a linha de ação são da marca', () => {
    for (const tone of ['progress', 'success']) {
      const rule = cssRule(`.tv-series-status-tag[data-tone='${tone}']`);
      expect(rule).toMatch(/border-color:\s*var\(--tv-brand-from\)/);
      expect(rule).toMatch(/color:\s*var\(--tv-brand-from\)/);
      expect(rule).not.toMatch(/var\(--accent\b/);
    }
    expect(cssRule(".tv-series-item-state[data-tone='action']")).toMatch(
      /color:\s*var\(--tv-brand-from\)/,
    );
    expect(cssRule('.tv-series-spinner')).toMatch(/border-top-color:\s*var\(--tv-brand-from\)/);
  });
});

/**
 * Run anime-tracker-ui-v7, defeito 5: the 3 px band had `border-radius` guessed instead of the
 * button's own, and at every corner a sliver of the card's fill showed between the band and the page.
 * The invariant is the one the operator asked for: the ring's radius is the button's radius.
 */
describe('<TvSeriesPage /> — o anel fecha no raio do botão (run anime-tracker-ui-v7, defeito 5)', () => {
  it.each([
    ".tv-series-item[data-focused='true']::before",
    ".tv-series-chip[data-focused='true']::before",
    ".tv-series-back[data-focused='true']::before",
  ])('%s usa border-radius: inherit, sem raio numérico', (selector) => {
    const band = cssRule(selector);
    expect(band).toMatch(/border-radius:\s*inherit/);
    expect(band).not.toMatch(/border-radius:\s*\d/);
    expect(band).toMatch(/mask-composite:\s*exclude/);
  });
});

/**
 * Run anime-tracker-ui-v7, defeito 8: `/series/:id` painted no surface behind the bar (the shell
 * already does not), but the art started *below* it, so the viewer read a flat strip of `--bg` as
 * "the bar has a background". The art is fixed to the viewport, like the preview's, and reaches the
 * first pixel; the bar itself stays transparent.
 */
describe('<TvSeriesPage /> — a arte cobre a barra (run anime-tracker-ui-v7, defeito 8)', () => {
  it('o backdrop é fixo na viewport, não preso à área abaixo da barra', () => {
    const backdrop = cssRule('.tv-series-backdrop');
    expect(backdrop).toMatch(/position:\s*fixed/);
    expect(backdrop).toMatch(/inset:\s*0/);
    expect(backdrop).not.toMatch(/position:\s*absolute/);
  });
});

// ---------------------------------------------------------------------------
// the paint of S2: art, ring and the scrim
// ---------------------------------------------------------------------------

describe('<TvSeriesPage /> — a arte e os ícones (S2)', () => {
  it('clareia a arte do fundo em relação ao F5 (blur 8, brightness .85)', () => {
    const rule = cssRule('.tv-series-backdrop-image');
    // The declaration, not the prose: the comment above it quotes the old filter.
    const filter = /filter:\s*([^;]+);/.exec(rule)?.[1]?.trim() ?? '';
    expect(filter).toMatch(/blur\(8px\)/);
    expect(filter).toMatch(/brightness\(0?\.85\)/);
    // The old, screen-erasing filter is gone from what the browser is told to paint.
    expect(filter).not.toMatch(/blur\(18px\)/);
    expect(filter).not.toMatch(/brightness\(0?\.45\)/);
  });

  it('mantém o scrim em gradiente, mais escuro só onde fica o texto', () => {
    const scrim = cssRule('.tv-series-scrim');
    // Two layers, both gradients: no flat black panel over the art.
    expect((scrim.match(/linear-gradient/g) ?? []).length).toBe(2);
    // The left edge is the dark side (the title and the paragraph), the right one is nearly clear.
    // The old literals now live in theme.css; assert both the consumer and the shipped value.
    expect(scrim).toMatch(/var\(--tv-ink-9[0-9]\)/);
    expect(scrim).toMatch(/var\(--tv-ink-6\)/);
    expect(themeToken('--tv-ink-92')).toBe('rgb(5 7 11 / 92%)');
    expect(themeToken('--tv-ink-6')).toBe('rgb(5 7 11 / 6%)');
  });

  /** T86 A6: the queue's ring is the trash ring's technique, and it stops on reduced motion. */
  it('define o anel de download girando em 900ms e o desliga em movimento reduzido', () => {
    // The frame is shared with the trash's ring (T74); only the gradient and the spin are its own.
    const shared = cssRule(
      '.tv-series-download-ring,\n.tv-series-delete-ring,\n.tv-series-cancel-ring,\n.tv-series-cancel-progress,\n.tv-series-monitor-ring',
    );
    expect(shared).toMatch(/position:\s*absolute/);
    expect(shared).toMatch(/inset:\s*0/);
    expect(shared).toMatch(/mask-composite:\s*exclude/);
    const ring = cssRule('.tv-series-download-ring');
    expect(ring).toMatch(/conic-gradient\(/);
    expect(ring).toMatch(/var\(--tv-brand-from\b/);
    expect(ring).toMatch(/var\(--tv-brand-to\b/);
    expect(ring).not.toMatch(/var\(--accent\b/);
    expect(ring).toMatch(/animation:\s*tv-series-ring-spin 900ms linear infinite/);

    const source = seriesCss();
    expect(source).toMatch(
      /@keyframes tv-series-ring-spin \{\s*to \{\s*transform: rotate\(1turn\)/,
    );
    expect(source).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.tv-series-download-ring \{\s*animation: none;/,
    );
  });

  /** A7: every wait ring this lane paints stops on reduced motion, not only the download's. */
  it('desliga os anéis de download, cancelar e monitorar em movimento reduzido', () => {
    const source = seriesCss();
    for (const ring of ['download', 'monitor']) {
      expect(source).toMatch(
        new RegExp(
          `@media \\(prefers-reduced-motion: reduce\\) \\{\\s*\\.tv-series-${ring}-ring \\{\\s*animation: none;`,
        ),
      );
    }
    expect(source).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.tv-series-cancel-ring,\s*\.tv-series-cancel-progress \{\s*animation: none;/,
    );
  });

  it('desenha o anel do ícone com conic-gradient na porcentagem recebida', () => {
    const ring = cssRule('.tv-series-orb-ring');
    expect(ring).toMatch(/conic-gradient\(/);
    expect(ring).toMatch(/var\(--tv-ring\)/);
    // A ring, not a pie: the middle is masked out.
    expect(ring).toMatch(/mask:\s*radial-gradient/);

    const orb = cssRule('.tv-series-orb');
    // Semi-transparent, and opaque on the focused item (pedido 5).
    expect(orb).toMatch(/opacity:\s*0\.75/);
    expect(cssRule(".tv-series-item[data-focused='true'] .tv-series-orb")).toMatch(/opacity:\s*1/);
  });
});

// ---------------------------------------------------------------------------
// excluir o episódio: two-stage confirm, ring progress, leave on server proof (T64)
// ---------------------------------------------------------------------------

/**
 * The screen with a removal whose server answer the test owns.
 *
 * `holdDelete` keeps the `DELETE` promise open, so the test can look at the screen *while* the write
 * runs; `holdConfirm` does the same for the season read that follows it, which is the only thing
 * allowed to open the undo window; `holdSettle` lets the api confirm the removal and holds only the
 * read that *paints* it (T67), which is the window the card must stay in removal state; `keepFile`
 * makes the api keep reporting the file, the state a server bug would leave behind.
 */
interface RemovalScreen {
  deletes: string[];
  watch: string[];
  /** Reads of `GET /api/v1/series/2` seen after the `DELETE` was sent. */
  seasonReads: () => number;
  releaseDelete: () => void;
  releaseConfirm: () => void;
  releaseSettle: () => void;
}

const renderRemovalScreen = (
  series: TvSeriesDetail,
  {
    holdDelete = false,
    holdConfirm = false,
    holdSettle = false,
    keepFile = false,
    failPlaybacks = false,
  }: {
    holdDelete?: boolean;
    holdConfirm?: boolean;
    holdSettle?: boolean;
    keepFile?: boolean;
    /** T74: the playback reads of the stills that keep their file fail after the DELETE. */
    failPlaybacks?: boolean;
  } = {},
): RemovalScreen => {
  const deletes: string[] = [];
  const watch: string[] = [];
  let sent = false;
  let postDeleteReads = 0;
  let releaseDelete: () => void = () => {};
  let releaseConfirm: () => void = () => {};
  let releaseSettle: () => void = () => {};
  const deleteGate = new Promise<void>((resolve) => {
    releaseDelete = resolve;
  });
  const confirmGate = new Promise<void>((resolve) => {
    releaseConfirm = resolve;
  });
  const settleGate = new Promise<void>((resolve) => {
    releaseSettle = resolve;
  });

  /** The season once the file is gone: no file, no progress, the settled download row still there. */
  const removedSeason = (): TvSeriesDetail => ({
    ...series,
    episodes: series.episodes.map((row) =>
      row.number === 2
        ? { ...row, hasFile: false, file: null, progress: null, status: 'ready' }
        : row,
    ),
  });

  const answer = (): Response => {
    if (!sent) return jsonResponse({ body: series });
    if (keepFile) return jsonResponse({ body: series });
    return jsonResponse({ body: removedSeason() });
  };

  const handlers: Record<string, Handler> = {
    ...screenHandlers(series),
    'GET /api/v1/series/2': () => {
      if (!sent) return answer();
      // Every season read the screen makes *after* the DELETE is one attempt at the proof.
      postDeleteReads += 1;
      if (holdConfirm) {
        return confirmGate.then(() => answer()) as unknown as Response;
      }
      // The proof itself is the first read; `holdSettle` holds the read that paints the answer.
      if (holdSettle && postDeleteReads > 1) {
        return settleGate.then(() => answer()) as unknown as Response;
      }
      return answer();
    },
    // The player's own verdict once the file is gone: nothing to play, whatever it cached before.
    '/api/v1/episodes/15/playback': () =>
      jsonResponse({
        body: sent
          ? { ...playable(), mode: 'none', hash: null, file_index: null, reason: 'no_file' }
          : playable({ file_index: 1 }),
      }),
    'DELETE /api/v1/series/2/episodes/4/2/file': () => {
      deletes.push('/api/v1/series/2/episodes/4/2/file');
      sent = true;
      if (!holdDelete) return jsonResponse({ status: 204 });
      return deleteGate.then(() => jsonResponse({ status: 204 })) as unknown as Response;
    },
    'DELETE /api/v1/series/2/episodes/4/1/file': () => {
      deletes.push('/api/v1/series/2/episodes/4/1/file');
      return jsonResponse({ status: 204 });
    },
    'DELETE /api/v1/series/2?deleteFiles=false': () => {
      deletes.push('/api/v1/series/2?deleteFiles=false');
      return jsonResponse({ status: 200, body: { deletedFiles: 0 } });
    },
    // T54: "Desfazer" is a download, so the undo speaks the same `POST …/watch` the row does.
    'POST /api/v1/series/2/episodes/4/2/watch': () => {
      watch.push('/api/v1/series/2/episodes/4/2/watch');
      return jsonResponse({ status: 202, body: { queueItemId: '0da84a61', playback: null } });
    },
  };

  /*
   * T74: the removal changes the season, so the screen re-reads every still's playback. This is the
   * failure that made "todos aparecem sem download" possible: the stills that keep their file answer
   * nothing, and the screen must keep what it already knew instead of blanking them.
   */
  if (failPlaybacks) {
    for (const row of series.episodes) {
      if (row.id === null || !row.hasFile || row.number === 2) continue;
      const answered = handlers[`/api/v1/episodes/${row.id}/playback`];
      if (answered === undefined) continue;
      handlers[`/api/v1/episodes/${row.id}/playback`] = (init) =>
        sent
          ? (Promise.reject(new Error('playback read failed')) as unknown as Response)
          : answered(init);
    }
  }

  stubFetch(handlers);

  render(
    <MemoryRouter initialEntries={['/series/2']}>
      <Routes>
        <Route path="/" element={<p>estante</p>} />
        <Route path="/series/:id" element={<TvSeriesPage />} />
        <Route path="/play" element={<PlayProbe />} />
      </Routes>
    </MemoryRouter>,
  );

  return {
    deletes,
    watch,
    seasonReads: () => postDeleteReads,
    releaseDelete: () => releaseDelete(),
    releaseConfirm: () => releaseConfirm(),
    releaseSettle: () => releaseSettle(),
  };
};

/** Two presses on the same still's trash: the arm, then the decision. */
const armAndDelete = async (): Promise<void> => {
  const button = nodeOf('[data-delete-id="4:2"]');
  fireEvent.click(button);
  fireEvent.click(nodeOf('[data-delete-id="4:2"]'));
};

// ---------------------------------------------------------------------------
// spec 76 P1 — teclado só age no subfoco do EP focado pelo anel
// ---------------------------------------------------------------------------

/** Focused row E01 is upcoming (its OK is inert); non-focused E02 has a cancelable download. */
const upcomingAndInFlight = (): TvSeriesDetail =>
  detail({
    episodes: [
      episode({
        id: 14,
        number: 1,
        hasFile: false,
        airDate: inDays(7),
        aired: false,
        progress: null,
      }),
      episode({
        id: 15,
        number: 2,
        hasFile: false,
        progress: null,
        download: {
          queueItemId: 'q-2',
          state: 'downloading',
          infoHash: null,
          phase: phaseOf('downloading'),
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    ],
  });

const cancelOfQ2 = (cancels: string[]): Record<string, Handler> => ({
  ...screenHandlers(upcomingAndInFlight()),
  'POST /api/v1/queue/q-2/cancel': () => {
    cancels.push('q-2');
    return jsonResponse({ body: { id: 'q-2', state: 'cancelled' } });
  },
});

describe('<TvSeriesPage /> — teclado só age no subfoco do EP focado (spec 76 P1)', () => {
  it('Excluir em EP não focado arma o botão, mas Enter não exclui e segue o anel', async () => {
    const { deletes } = renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    fireEvent.click(nodeOf('[data-delete-id="4:1"]'));
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:1"]').getAttribute('data-delete-armed')).toBe('true'),
    );
    expect(focusedCardId()).toBe('4:2');

    press('Enter');
    const state = await playedState();
    expect(state.episodeId).toBe(15);
    expect(deletes).toHaveLength(0);
  });

  it('Enter depois do Excluir escondido não exclui e não deixa o botão armado', async () => {
    const series = detail({
      episodes: [
        episode({
          id: 14,
          number: 1,
          hasFile: false,
          airDate: inDays(7),
          aired: false,
          progress: null,
        }),
        episode({ id: 15, number: 2, hasFile: true, progress: null }),
      ],
    });
    const { deletes } = renderRemovalScreen(series);
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    fireEvent.click(nodeOf('[data-delete-id="4:2"]'));
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('true'),
    );

    press('Enter');
    await act(async () => {
      await Promise.resolve();
    });

    expect(deletes).toHaveLength(0);
    expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('false');
  });

  it('Cancelar em EP não focado confirma no botão, mas Enter ignora o subfoco escondido', async () => {
    const cancels: string[] = [];
    renderScreen(cancelOfQ2(cancels));
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    fireEvent.click(nodeOf('[data-cancel-id="4:2"]'));
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:2"]').getAttribute('data-cancel-confirm')).toBe('true'),
    );
    expect(focusedCardId()).toBe('4:1');

    press('Enter');
    await act(async () => {
      await Promise.resolve();
    });

    expect(cancels).toHaveLength(0);
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:2"]').getAttribute('data-cancel-confirm')).toBe('false'),
    );
  });

  it('ArrowRight ignora o canto escondido e entra no canto do EP focado', async () => {
    const cancels: string[] = [];
    renderScreen(cancelOfQ2(cancels));
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    fireEvent.click(nodeOf('[data-cancel-id="4:2"]'));
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:2"]').getAttribute('data-cancel-confirm')).toBe('true'),
    );

    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-monitor-id="4:1"]').getAttribute('data-monitor-focused')).toBe('true'),
    );
    expect(nodeOf('[data-cancel-id="4:2"]').getAttribute('data-cancel-confirm')).toBe('false');
    expect(nodeOf('[data-cancel-id="4:2"]').getAttribute('data-cancel-focused')).toBe('false');
    expect(cancels).toHaveLength(0);
  });

  it('segundo clique de ponteiro no Excluir de EP não focado confirma a exclusão daquela linha', async () => {
    const { deletes } = renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    fireEvent.click(nodeOf('[data-delete-id="4:1"]'));
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:1"]').getAttribute('data-delete-armed')).toBe('true'),
    );
    fireEvent.click(nodeOf('[data-delete-id="4:1"]'));
    await waitFor(() => expect(deletes).toEqual(['/api/v1/series/2/episodes/4/1/file']));
    expect(focusedCardId()).toBe('4:2');
  });

  it('segundo clique de ponteiro no Cancelar de EP não focado cancela a linha', async () => {
    const cancels: string[] = [];
    renderScreen(cancelOfQ2(cancels));
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    fireEvent.click(nodeOf('[data-cancel-id="4:2"]'));
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:2"]').getAttribute('data-cancel-confirm')).toBe('true'),
    );
    fireEvent.click(nodeOf('[data-cancel-id="4:2"]'));
    await waitFor(() => expect(cancels).toEqual(['q-2']), { timeout: 5000 });
    expect(focusedCardId()).toBe('4:1');
  });

  it('teclado no EP focado continua entrando no canto e armando o Excluir', async () => {
    const { deletes } = renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-focused')).toBe('true'),
    );
    press('Enter');
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('true'),
    );
    expect(deletes).toHaveLength(0);
    press('Enter');
    await waitFor(() => expect(deletes).toEqual(['/api/v1/series/2/episodes/4/2/file']));
  });
});

// ---------------------------------------------------------------------------
// spec 76 P2 — estado escondido não engole Escape/voltar/↑ no mesmo evento
// ---------------------------------------------------------------------------

describe('<TvSeriesPage /> — estado escondido não engole Escape/voltar/↑ (spec 76 P2)', () => {
  const renderBarScreen = (
    series: TvSeriesDetail,
    extraHandlers: Record<string, Handler> = {},
  ): void => {
    stubFetch({
      [`/api/v1/series/${series.id}`]: () => jsonResponse({ body: series }),
      ...playbackHandlers(series),
      ...extraHandlers,
    });
    render(
      <MemoryRouter initialEntries={[`/series/${series.id}`]}>
        <TvStageProvider>
          <TvTopNav onPick={() => undefined} />
          <Routes>
            <Route path="/series/:id" element={<TvSeriesPage />} />
          </Routes>
        </TvStageProvider>
      </MemoryRouter>,
    );
  };

  it('Excluir escondido em EP não focado não engole Escape: a primeira pressão sai para a estante sem excluir', async () => {
    const deletes: string[] = [];
    renderWithShelf(detail(), {
      'DELETE /api/v1/series/2/episodes/4/1/file': () => {
        deletes.push('4:1');
        return jsonResponse({ status: 204 });
      },
    });
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    fireEvent.click(nodeOf('[data-delete-id="4:1"]'));
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:1"]').getAttribute('data-delete-armed')).toBe('true'),
    );
    expect(focusedCardId()).toBe('4:2');

    press('Escape');

    expect(await screen.findByText('estante')).toBeTruthy();
    expect(deletes).toHaveLength(0);
  });

  it('Cancelar escondido em EP não focado não engole a tecla de voltar: a primeira pressão sai sem cancelar', async () => {
    const cancels: string[] = [];
    renderWithShelf(upcomingAndInFlight(), {
      'POST /api/v1/queue/q-2/cancel': () => {
        cancels.push('q-2');
        return jsonResponse({ body: { id: 'q-2', state: 'cancelled' } });
      },
    });
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    fireEvent.click(nodeOf('[data-cancel-id="4:2"]'));
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:2"]').getAttribute('data-cancel-confirm')).toBe('true'),
    );

    press('Unidentified', 461);

    expect(await screen.findByText('estante')).toBeTruthy();
    expect(cancels).toHaveLength(0);
  });

  it('↑ no EP1 com ação escondida em EP não focado entrega o anel à barra na primeira pressão', async () => {
    const cancels: string[] = [];
    renderBarScreen(upcomingAndInFlight(), {
      'POST /api/v1/queue/q-2/cancel': () => {
        cancels.push('q-2');
        return jsonResponse({ body: { id: 'q-2', state: 'cancelled' } });
      },
    });
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    const library = screen.getByRole('button', { name: 'Biblioteca' });

    fireEvent.click(nodeOf('[data-cancel-id="4:2"]'));
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:2"]').getAttribute('data-cancel-confirm')).toBe('true'),
    );

    press('ArrowUp');

    await waitFor(() => expect(document.activeElement).toBe(library));
    expect(document.activeElement?.getAttribute('data-tv-topnav-item')).toBe('true');
    expect(cancels).toHaveLength(0);
  });

  it('com subfoco visível no EP focado, Escape continua voltando ao card antes de sair', async () => {
    renderWithShelf();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-focused')).toBe('true'),
    );
    press('Enter');
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('true'),
    );

    press('Escape');

    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('false'),
    );
    expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-focused')).toBe('false');
    expect(screen.queryByText('estante')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
  });

  it('com subfoco visível no EP1, ↑ não entrega o anel à barra', async () => {
    renderBarScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    press('ArrowUp');
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:1"]').getAttribute('data-delete-focused')).toBe('true'),
    );
    const library = screen.getByRole('button', { name: 'Biblioteca' });

    press('ArrowUp');
    await act(async () => {
      await Promise.resolve();
    });

    expect(document.activeElement).not.toBe(library);
    expect(document.activeElement?.getAttribute('data-card-id')).toBe('4:1');
    expect(nodeOf('[data-delete-id="4:1"]').getAttribute('data-delete-focused')).toBe('true');
  });
});

describe('<TvSeriesPage /> — excluir o episódio (T64)', () => {
  it('arms on the first OK without sending anything, and deletes on the second', async () => {
    const { deletes } = renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-focused')).toBe('true'),
    );

    // The first OK is the question, on the control itself: the same button changes face.
    press('Enter');
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('true'),
    );
    expect(deletes).toHaveLength(0);
    const armed = nodeOf('[data-delete-id="4:2"]');
    expect(armed.textContent).toBe('');
    expect(armed.getAttribute('aria-label')).toBe(
      'Confirmar a exclusão do arquivo de S04E02 · Episódio 2 · Tokyo Revengers: Santen Sensou-hen',
    );
    // A glyph change is the whole confirmation: no sentence on the row.
    expect(armed.querySelectorAll('svg')).toHaveLength(1);

    press('Enter');
    await waitFor(() => expect(deletes).toEqual(['/api/v1/series/2/episodes/4/2/file']));
  });

  it('disarms itself after 3 s without a second OK', async () => {
    const { deletes } = renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    vi.useFakeTimers();
    fireEvent.click(nodeOf('[data-delete-id="4:2"]'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('true');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DELETE_ARM_MS - 1);
    });
    expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('true');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    // Back to the plain trash: the next press asks again instead of deleting.
    expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('false');
    fireEvent.click(nodeOf('[data-delete-id="4:2"]'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(deletes).toHaveLength(0);
    expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('true');
  });

  it('disarms when the ring moves to another still', async () => {
    const { deletes } = renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    fireEvent.click(nodeOf('[data-delete-id="4:2"]'));
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('true'),
    );

    // Moving to another item is the answer "not this one": the armed window closes with it.
    press('ArrowDown');
    await waitFor(() => expect(focusedCardId()).toBe('4:3'));
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('false'),
    );
    expect(deletes).toHaveLength(0);
  });

  it('keeps the card in place with data-removing while the write runs, and blocks the player', async () => {
    const view = renderRemovalScreen(detail(), { holdDelete: true });
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await armAndDelete();
    await waitFor(() => expect(view.deletes).toHaveLength(1));

    // The wrapper is the row: still on screen — the complaint about the card vanishing and coming
    // back — and it is the element that owns the removal state (T68).
    const card = wrapOf('4:2');
    expect(card.isConnected).toBe(true);
    expect(card.getAttribute('data-removing')).toBe('true');
    // Nothing left yet: the undo window only opens on the api's confirmation.
    expect(card.getAttribute('data-removal')).toBe('false');
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
    // The control shows the removal running, and it takes no second command.
    expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-busy')).toBe('true');
    expect(nodeOf('[data-delete-id="4:2"]').hasAttribute('disabled')).toBe(true);

    // Play is dead while the removal is in flight, by pointer and by remote.
    fireEvent.click(nodeOf('[data-card-id="4:2"]'));
    press('Enter');
    await act(async () => {
      await Promise.resolve();
    });
    expect(playState()).toBeNull();

    view.releaseDelete();
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));
    // T70: the window is not a way out of the flow — the card is *still* the removal's card, in
    // its place, wearing the ring, and it offers the undo instead of hiding itself.
    expect(wrapOf('4:2').isConnected).toBe(true);
    expect(wrapOf('4:2').getAttribute('data-removing')).toBe('true');
    expect(wrapOf('4:2').hasAttribute('aria-hidden')).toBe(false);
    // And the player is still shut once it left: no stale answer survives the removal.
    fireEvent.click(nodeOf('[data-card-id="4:2"]'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(playState()).toBeNull();
  });

  /**
   * The invariant the whole rule rests on (T70/T74): the removal state and the `Baixar` verb never
   * disagree — the loading is on the trash exactly while the verb is off, and the verb is back, on
   * and pressable, exactly when the loading is gone. Sampled from the live DOM, not from a flag the
   * screen keeps for itself.
   */
  /** T87: the removed row's state is spoken, never painted as a band. */
  const expectRemovalSpoken = (key: string): void => {
    expect(document.querySelector('[data-tv-removal-band]')).toBeNull();
    const label = nodeOf(`[data-card-id="${key}"]`).getAttribute('aria-label') ?? '';
    expect(label).toContain('removido');
    expect(label.toLowerCase()).not.toContain('desfazer');
  };

  const expectRemovalGovernsDownload = (key: string): void => {
    const wrap = wrapOf(key);
    const removal = wrap.getAttribute('data-removing') === 'true';
    const download = document.querySelector<HTMLButtonElement>(`[data-download-id="${key}"]`);
    const trash = document.querySelector(`[data-delete-id="${key}"]`);
    const ring = trash?.querySelector('.tv-series-delete-ring') ?? null;
    expect(download === null).toBe(removal);
    expect(trash === null).toBe(!removal);
    expect(ring === null).toBe(!removal);
    expect(wrap.getAttribute('aria-busy')).toBe(removal ? 'true' : 'false');
  };

  /*
   * T70, and the correction of T54/T68 on the television: the undo window used to **collapse** the
   * row — `max-height: 0`, `opacity: 0`, `aria-hidden` — which on the live TV was a five-second hole
   * where the episode the viewer had just deleted vanished and came back. The rule now is the one
   * the viewer asked for in words: the card does not leave the flow, it stays in place in removal
   * (ring up, dead to play/download) until the episode is downloadable again, and the undo is an
   * affordance on the card that never hides it.
   */
  it('keeps the row in the flow through the undo window, with the removal ring in place of a collapse (T70)', async () => {
    const view = renderRemovalScreen(detail(), { holdDelete: true });
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await armAndDelete();
    await waitFor(() => expect(view.deletes).toHaveLength(1));

    // In flight: the wrapper is the removing element, busy, and not open for undo yet.
    expect(wrapOf('4:2').getAttribute('data-removing')).toBe('true');
    expect(wrapOf('4:2').getAttribute('data-removal')).toBe('false');
    expect(wrapOf('4:2').getAttribute('aria-busy')).toBe('true');
    expectRemovalGovernsDownload('4:2');
    // T2: the wrapper no longer takes the pointer away — blocking lives on the buttons.
    expect(cssRule(".tv-series-item-wrap[data-removing='true']")).not.toMatch(
      /pointer-events:\s*none/,
    );

    view.releaseDelete();
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));

    // The window is the removal still running: the same row, the same ring, still busy.
    expect(wrapOf('4:2').isConnected).toBe(true);
    expect(wrapOf('4:2').getAttribute('data-removing')).toBe('true');
    expect(wrapOf('4:2').getAttribute('aria-busy')).toBe('true');
    expectRemovalGovernsDownload('4:2');

    // No collapse, no fade, no hiding of the row: not in the DOM and not in the sheet.
    expect(wrapOf('4:2').hasAttribute('aria-hidden')).toBe(false);
    expect(nodeOf('[data-card-id="4:2"]').hasAttribute('aria-hidden')).toBe(false);
    const windowRule = cssRule(".tv-series-item-wrap[data-removal='true']");
    expect(windowRule).not.toMatch(/max-height:\s*0/);
    expect(windowRule).not.toMatch(/opacity:\s*0(\.0*)?\s*;/);
    expect(seriesCss()).not.toMatch(/data-removal='true'\][^{]*\{[^}]*max-height:\s*0/);

    // It is still the ring's stop: the card the viewer removed does not jump out from under the
    // selection, and it stays the row the viewer is looking at.
    expect(focusedCardId()).toBe('4:2');

    // The loading is legible on the trash itself, which keeps its place even though the file is
    // already gone from the read (T74: one indicator, on the button, never on the card).
    expect(document.querySelector('[data-tv-removal-ring]')).toBeNull();
    expect(nodeOf('[data-delete-id="4:2"] .tv-series-delete-ring')).toBeTruthy();

    // T87: the removed state is spoken and nothing else — no `desfazer`, no band.
    expectRemovalSpoken('4:2');

    // The `Baixar` icon of a removed row is not offered while the loading runs — the trash holds
    // that corner until the episode is downloadable again (T74).
    expect(document.querySelector('[data-download-id="4:2"]')).toBeNull();

    // T85: the OK on a removed card does **nothing** — no play, and no undo either. The notice is
    // the end of the interaction, not a second decision.
    press('Enter');
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.watch).toEqual([]);
    expect(playState()).toBeNull();
    expect(screen.queryByText(/de novo na fila/)).toBeNull();
  });

  it('ends the removal exactly when the window closes and Baixar turns on (T70)', async () => {
    renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await armAndDelete();
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));
    // During the window the verb is gone and the loading is on the trash — the two travel together.
    expectRemovalGovernsDownload('4:2');
    expect(document.querySelector('[data-download-id="4:2"]')).toBeNull();

    // The window is the shared 5 s; when it runs out the card is a normal card again.
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('false'), {
      timeout: REMOVAL_NOTICE_MS + 2000,
    });
    expect(wrapOf('4:2').getAttribute('data-removing')).toBe('false');
    expectRemovalGovernsDownload('4:2');
    // Baixar is on, in the very frame the loading ended — one state, not two.
    const download = nodeOf('[data-download-id="4:2"]') as HTMLButtonElement;
    expect(download.disabled).toBe(false);
    expect(document.querySelector('[data-tv-removal-ring]')).toBeNull();
    expect(document.querySelector('[data-tv-removal-band]')).toBeNull();
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
  }, 15000);

  /*
   * T70 replaces T68's rule on the television. The state still lives on the wrapper — that is the
   * element the stylesheet draws — but the sheet no longer collapses it: the row keeps its place
   * and its height while the removal runs, and what changes is the ring, the busy state and the
   * verbs, none of which answers. `data-undo` is now an *addition* inside the removal window, never
   * a second, hiding state.
   */
  it('draws the removal on the wrapper without collapsing it, and keeps every verb dead (T70)', async () => {
    const view = renderRemovalScreen(detail(), { holdDelete: true });
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await armAndDelete();
    await waitFor(() => expect(view.deletes).toHaveLength(1));

    expect(document.querySelector('.tv-series-item-wrap[data-removing="true"]')).toBe(
      wrapOf('4:2'),
    );
    const rule = cssRule(".tv-series-item-wrap[data-removing='true']");
    expect(rule).not.toMatch(/pointer-events:\s*none/);
    expect(rule).not.toMatch(/max-height/);
    expect(rule).not.toMatch(/(^|[^-])opacity:\s*0(\.0*)?\s*;/);

    view.releaseDelete();
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));

    // The window keeps the row where it was: no height, no margin, no visibility change.
    expect(document.querySelector('.tv-series-item-wrap[data-removal="true"]')).toBe(wrapOf('4:2'));
    const windowRule = cssRule(".tv-series-item-wrap[data-removal='true']");
    expect(windowRule).not.toMatch(/max-height/);
    expect(windowRule).not.toMatch(/margin/);
    expect(windowRule).not.toMatch(/(^|[^-])opacity/);

    // No verb inside the removed row answers, and there is no `Baixar` to press at all while the
    // removal owns it (T74): the only control in that corner is the busy trash. A click anywhere on
    // that card is the undo (the wrapper is deaf, the card's one live decision is `Desfazer`), and
    // the removal keeps its own card — it does not open a player.
    expect(document.querySelector('[data-download-id="4:2"]')).toBeNull();
    fireEvent.click(nodeOf('[data-delete-id="4:2"]'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.deletes).toHaveLength(1);
    expect(playState()).toBeNull();
  });

  it('opens the undo window only after the api says the file, the progress and the player are gone', async () => {
    const view = renderRemovalScreen(detail(), { holdConfirm: true });
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await armAndDelete();
    await waitFor(() => expect(view.deletes).toHaveLength(1));
    // The `204` is not the proof: the card stays in removal until the season read confirms it.
    await waitFor(() => expect(view.seasonReads()).toBeGreaterThan(0));
    expect(wrapOf('4:2').getAttribute('data-removal')).toBe('false');
    expect(document.querySelector('[data-removal-toast]')).toBeNull();

    view.releaseConfirm();
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));
    // T85: the sofa prints **no toast** — the card's own spoken state carries the whole fact, and
    // there is no countdown because there is nothing to press.
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
    expect(document.querySelector('[data-tv-removal-band]')).toBeNull();
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('aria-label')).toContain('removido');
    expect(document.querySelector('.undo-toast-timer')).toBeNull();
    // T70: the card does not leave the ring — it is the row the viewer is still looking at.
    expect(focusedCardId()).toBe('4:2');
    // The player answer the screen held before the delete is gone with the removal.
    expect(playState()).toBeNull();
  });

  it('keeps the removal state until the read that paints the answer lands (T67)', async () => {
    const view = renderRemovalScreen(detail(), { holdSettle: true });
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await armAndDelete();
    await waitFor(() => expect(view.deletes).toHaveLength(1));
    // The api's proof is read #1; read #2 is the one that paints the card, and it is still out.
    await waitFor(() => expect(view.seasonReads()).toBe(2));
    await act(async () => {
      await Promise.resolve();
    });

    const card = wrapOf('4:2');
    // Still the removal's card: ring up, busy, and nothing painted as removed yet.
    expect(card.getAttribute('data-removing')).toBe('true');
    expect(card.getAttribute('aria-busy')).toBe('true');
    expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-busy')).toBe('true');
    expect(card.getAttribute('data-removal')).toBe('false');
    expect(document.querySelector('[data-removal-toast]')).toBeNull();

    // And it answers no OK in that state — neither the player nor a download.
    fireEvent.click(card);
    press('Enter');
    await act(async () => {
      await Promise.resolve();
    });
    expect(playState()).toBeNull();
    expect(view.watch).toHaveLength(0);

    view.releaseSettle();
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));
    // T70: the window is the same removal, so the ring does not blink off between the read and it.
    expect(wrapOf('4:2').getAttribute('data-removing')).toBe('true');
    expect(wrapOf('4:2').getAttribute('aria-busy')).toBe('true');
  });

  it('paints the re-grabbable episode only when the window closes, not on the read (T67/T70/T74)', async () => {
    const view = renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await armAndDelete();
    await waitFor(() => expect(view.deletes).toHaveLength(1));
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));

    // The read landed — the episode is `hasFile: false` now — but the window still owns it: the
    // trash keeps the corner with the ring, and `Baixar` is not offered over a dead verb (T74).
    expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-busy')).toBe('true');
    expect(document.querySelector('[data-download-id="4:2"]')).toBeNull();
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('aria-busy')).toBe('true');
    expect(document.querySelector('[data-tv-removal-ring]')).toBeNull();

    // The window closes: the trash gives way to a live `Baixar` in that same commit.
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removing')).toBe('false'), {
      timeout: REMOVAL_NOTICE_MS + 2000,
    });
    expect(document.querySelector('[data-delete-id="4:2"]')).toBeNull();
    const download = nodeOf('[data-download-id="4:2"]') as HTMLButtonElement;
    expect(download.disabled).toBe(false);
  }, 15000);

  /**
   * T80, the defect the reviewer reproduced three times on the live TV: the window closes, the trash
   * unmounts, and the sub-focus stays on the control that is no longer there. `data-subfocus` stays
   * `true` with `data-download-focused="false"`, `→` is swallowed by the capture handler and OK calls
   * `deleteRow` on a row without a file (a no-op), so the `Baixar` that just came back is unreachable
   * from the remote until the viewer presses `←` and then `→`.
   */
  it('lands the sub-focus on the Baixar that took the trash’s place when the window closes (T80)', async () => {
    const view = renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    // The remote's own path into the trash: →, then the two Oks.
    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-focused')).toBe('true'),
    );
    press('Enter');
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('true'),
    );
    press('Enter');
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));

    // While the removal is in flight the sub-focus stays on the trash with its ring: T80 changes
    // the ending, not the wait.
    expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-focused')).toBe('true');
    expect(document.querySelector('[data-download-id="4:2"]')).toBeNull();

    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removing')).toBe('false'), {
      timeout: REMOVAL_NOTICE_MS + 2000,
    });

    // The trash is gone; the sub-focus must not be pointing at it any more.
    expect(document.querySelector('[data-delete-id="4:2"]')).toBeNull();
    expect(nodeOf('[data-download-id="4:2"]').getAttribute('data-download-focused')).toBe('true');
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-subfocus')).toBe('true');

    // One OK downloads from here — no `←` and no `→` in between, and the screen stays.
    press('Enter');
    await waitFor(() => expect(view.watch).toEqual(['/api/v1/series/2/episodes/4/2/watch']));
    expect(playState()).toBeNull();
    expect(focusedCardId()).toBe('4:2');
  }, 20000);

  /** T80 keeps the normal navigation: the returned sub-focus is a `Baixar` like any other. */
  it('still lets ← take the sub-focus off the returned Baixar, and → bring it back (T80)', async () => {
    renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-focused')).toBe('true'),
    );
    press('Enter');
    await waitFor(() =>
      expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-armed')).toBe('true'),
    );
    press('Enter');
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removing')).toBe('false'), {
      timeout: REMOVAL_NOTICE_MS + 2000,
    });

    press('ArrowLeft');
    await waitFor(() =>
      expect(
        document.querySelector('[data-download-id="4:2"]')?.getAttribute('data-download-focused'),
      ).toBe('false'),
    );
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-subfocus')).toBe('false');
    expect(focusedCardId()).toBe('4:2');

    press('ArrowRight');
    await waitFor(() =>
      expect(
        document.querySelector('[data-download-id="4:2"]')?.getAttribute('data-download-focused'),
      ).toBe('true'),
    );
  }, 20000);

  it('keeps the card and says why when the api still reports the file', async () => {
    const view = renderRemovalScreen(detail(), { keepFile: true });
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await armAndDelete();
    await waitFor(() => expect(view.deletes).toHaveLength(1));

    expect(await screen.findByText(/ainda reporta o arquivo deste episódio/)).toBeTruthy();
    // The card never left: a failed removal is never a silent one.
    expect(wrapOf('4:2').getAttribute('data-removal')).toBe('false');
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
    // And it is not left looking like the deletion is still running.
    expect(wrapOf('4:2').getAttribute('data-removing')).toBe('false');
  });

  it('fills the play ring with the download percent pushed by the queue stream', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    const series = detail({
      episodes: [
        episode({
          id: 14,
          number: 1,
          hasFile: false,
          download: {
            queueItemId: 'q-1',
            state: 'downloading',
            infoHash: null,
            phase: 'downloading',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    });
    renderScreen(screenHandlers(series));
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    const stream = FakeEventSource.instances[0];
    if (stream === undefined) throw new Error('the screen did not listen to the queue stream');
    await act(async () => {
      stream.emit(
        'queue',
        queueFrame([
          queueRow({
            state: 'downloading',
            source: {
              indexer: 'nyaa',
              title: 'Tokyo Revengers S04E01',
              pageUrl: null,
              infoHash: HASH.toLowerCase(),
              size: 1_400_000_000,
              category: null,
            },
          }),
        ]),
      );
      stream.emit('progress', {
        topic: 'download.progress',
        seq: 1,
        receivedAt: '2026-11-14T12:00:00.000Z',
        payload: {
          source: 'hub',
          sampledAt: '2026-11-14T12:00:00.000Z',
          count: 1,
          torrents: [
            {
              infoHash: HASH.toLowerCase(),
              name: 'Tokyo Revengers S04E01',
              percent: 42.6,
              rateDownload: 2_000_000,
              rateUpload: 0,
              etaSeconds: 30,
              status: 4,
              leftBytes: 800,
              totalBytes: 1_400,
              downloadedBytes: 600,
              downloadDir: '/downloads/anime',
              error: 0,
              errorString: '',
            },
          ],
        },
      });
    });

    const orb = nodeOf('[data-card-id="4:1"] [data-tv-orb]');
    // The play glyph with the download share as its border — not the state circle it wore before.
    expect(orb.getAttribute('data-tv-orb')).toBe('download');
    expect(orb.getAttribute('data-ring-percent')).toBe('43');
    expect(orb.style.getPropertyValue('--tv-ring')).toBe('43');
    expect(orb.getAttribute('aria-label') ?? orb.getAttribute('title')).toContain('43');
    // The card still opens the player: watching while it downloads is the whole point.
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-playable')).toBe('false');
  });

  it('draws Cancelar as an icon in the same box as Excluir, with its whole sentence as the name', async () => {
    renderScreen(cancelHandlers(inFlightSeries(), []));
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    const cancel = nodeOf('[data-cancel-id="4:1"]');
    expect(cancel.tagName).toBe('BUTTON');
    expect(cancel.textContent).toBe('');
    expect(cancel.getAttribute('aria-label')).toBe('Cancelar o download de S04E01');
    const deleteBox = cssRule('.tv-series-delete');
    const cancelBox = cssRule('.tv-series-cancel');
    for (const rule of [deleteBox, cancelBox]) {
      expect(rule).toMatch(/width:\s*46px/);
      expect(rule).toMatch(/height:\s*46px/);
    }
  });

  it('offers no Excluir on an episode without a file', async () => {
    renderScreen(screenHandlers(inFlightSeries()));
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    expect(document.querySelector('[data-delete-id]')).toBeNull();
    expect(
      within(nodeOf('[data-card-id="4:1"]')).queryByRole('button', {
        name: /Excluir o arquivo de S04E01/,
      }),
    ).toBeNull();
  });
});

describe('<TvSeriesPage /> — o loading da remoção é no botão (T74)', () => {
  /**
   * T74, first complaint: "o ícone de remoção tá girando o próprio card". The card is not the
   * surface of the wait — the trash is, and it keeps its place while the episode is not downloadable
   * again. The card itself is untouched: no card ring, no card spin, no dimming.
   */
  it('leaves the card untouched and draws the wait on the trash’s own border (T74)', async () => {
    const view = renderRemovalScreen(detail(), { holdDelete: true });
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await armAndDelete();
    await waitFor(() => expect(view.deletes).toHaveLength(1));

    const card = nodeOf('[data-card-id="4:2"]');
    // The card is exactly the card: still the removal's row, nowhere decorated by it.
    expect(wrapOf('4:2').getAttribute('data-removing')).toBe('true');
    expect(card.isConnected).toBe(true);
    expect(card.getBoundingClientRect().height).toBeGreaterThanOrEqual(0);
    expect(document.querySelector('[data-tv-removal-ring]')).toBeNull();
    // Nothing in the sheet paints the card for a removal either: no ring element, no dim, no spin.
    expect(seriesCss()).not.toMatch(/tv-series-removal-ring/);
    expect(cssRule(".tv-series-item-wrap[data-removing='true'] .tv-series-item")).toBe('');
    expect(cssRule(".tv-series-item-wrap[data-removing='true'] .tv-series-item-body")).toBe('');
    expect(seriesCss()).not.toMatch(/data-removing='true'\][^{]*\{[^}]*(animation|rotate)/);

    // The trash stays where it was, non-interactive, with the ring on its own border.
    const trash = nodeOf('[data-delete-id="4:2"]');
    expect(trash.getAttribute('data-delete-busy')).toBe('true');
    expect(trash.getAttribute('aria-busy')).toBe('true');
    expect(trash.hasAttribute('disabled')).toBe(true);
    expect(trash.querySelector('.tv-series-delete-ring')).not.toBeNull();
    expect(
      cssRule(
        '.tv-series-download-ring,\n.tv-series-delete-ring,\n.tv-series-cancel-ring,\n.tv-series-cancel-progress,\n.tv-series-monitor-ring',
      ),
    ).toMatch(/position:\s*absolute/);
    // One control on the right, one indicator: `Baixar` only takes the place over when the
    // episode is downloadable again.
    expect(document.querySelector('[data-download-id="4:2"]')).toBeNull();

    view.releaseDelete();
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));
    // The undo window is the same wait on the television: still the trash, still no card ring.
    expect(nodeOf('[data-delete-id="4:2"]').getAttribute('data-delete-busy')).toBe('true');
    expect(document.querySelector('[data-tv-removal-ring]')).toBeNull();
    expect(document.querySelector('[data-download-id="4:2"]')).toBeNull();

    // The window closes: the trash gives way to `Baixar`, on and pressable, in that same commit.
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removing')).toBe('false'), {
      timeout: REMOVAL_NOTICE_MS + 2000,
    });
    expect(document.querySelector('[data-delete-id="4:2"]')).toBeNull();
    const download = nodeOf('[data-download-id="4:2"]') as HTMLButtonElement;
    expect(download.disabled).toBe(false);
  }, 15000);

  /**
   * T83 §3 — the intermittent removal, reproduced deterministically.
   *
   * The reviewer measured, on two of six removals of `/series/10`: the ring left the row 375 ms
   * after the press and appeared on **another** one, and the `Baixar` that came back never took the
   * focus. The cause is the screen's own "on deck" heuristic: the ring follows the episode the api
   * says the viewer stopped on until the first interaction, and a press on a *control* moves nothing
   * — so it did not count. The season read that paints the removal changes which episode is on deck
   * (the removed one had the progress), and the ring was carried there.
   *
   * The fixture is exactly that shape: E01 and E02 are both in progress, so the list opens on E02,
   * and removing E02 makes E01 the on-deck episode. The trash is pressed with the pointer, and every
   * 25 ms the suite records which row carries the ring and whether the undo band is painted.
   */
  it('keeps the ring on the removed row, and the undo band, for the whole removal (T83 §3)', async () => {
    const inProgress = (positionSeconds: number): TvEpisode['progress'] => ({
      positionSeconds,
      durationSeconds: 1440,
      watched: false,
    });
    const series = detail({
      episodes: detail().episodes.map((row) =>
        row.number === 1 ? { ...row, progress: inProgress(60) } : row,
      ),
    });
    const view = renderRemovalScreen(series);
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    /** Which row the ring is on: the browser's focus, which is what the viewer sees. */
    const ring = (): string | null => document.activeElement?.getAttribute('data-card-id') ?? null;
    const samples: Array<{ at: number; ring: string | null; undo: boolean }> = [];
    const sample = (): void => {
      samples.push({
        at: performance.now(),
        ring: ring(),
        undo:
          document
            .querySelector('[data-card-id="4:2"]')
            ?.getAttribute('aria-label')
            ?.includes('removido') === true,
      });
    };
    sample();
    const timer = window.setInterval(sample, 25);

    // Two pointer presses on the trash: the arm, then the decision. Neither moves the ring.
    fireEvent.click(nodeOf('[data-delete-id="4:2"]'));
    fireEvent.click(nodeOf('[data-delete-id="4:2"]'));
    await waitFor(() => expect(view.deletes).toHaveLength(1));
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removing')).toBe('false'), {
      timeout: REMOVAL_NOTICE_MS + 2000,
    });
    window.clearInterval(timer);
    sample();

    // The removal really happened, and it is the shape that used to move the ring.
    expect(view.deletes).toEqual(['/api/v1/series/2/episodes/4/2/file']);
    expect(samples.length).toBeGreaterThan(40);
    // Not one sample of the window found the ring on another row.
    expect(samples.filter((frame) => frame.ring !== '4:2')).toEqual([]);
    // The band was painted in every sample taken while the window was open.
    const open = samples.filter((frame) => frame.undo);
    expect(open.length).toBeGreaterThan(1);
    // And the `Baixar` that came back took the sub-focus (T81), not the focus of another row.
    expect(focusedCardId()).toBe('4:2');
    expect(nodeOf('[data-download-id="4:2"]').getAttribute('data-download-focused')).toBe('true');
  }, 20000);

  /**
   * T74, second complaint: "ao remover, todos os itens aparecem como se não tivessem baixados."
   * It could not be reproduced 174 times on the live TV, so the guarantee is nailed here instead of
   * argued about: sampled on **every** DOM mutation of the removal, from the press to the end, no
   * still other than the removed one loses `data-playable` or grows a `Baixar` icon.
   */
  it('keeps every other still playable and without a Baixar from the press to the end (T74)', async () => {
    const view = renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    const others = ['4:1', '4:3', '4:4'];
    const playableOf = (key: string): string =>
      document.querySelector(`[data-card-id="${key}"]`)?.getAttribute('data-playable') ?? 'gone';
    expect(others.map(playableOf)).toEqual(['true', 'true', 'true']);
    expect(others.map((key) => document.querySelector(`[data-download-id="${key}"]`))).toEqual([
      null,
      null,
      null,
    ]);

    // One sample per commit: a row that lost its state or grew a verb is recorded, not reasoned.
    const samples: Array<{ playable: string[]; baixar: string[] }> = [];
    const sample = (): void => {
      samples.push({
        playable: others.map(playableOf),
        baixar: others.filter(
          (key) => document.querySelector(`[data-download-id="${key}"]`) !== null,
        ),
      });
    };
    sample();
    const observer = new MutationObserver(sample);
    observer.observe(nodeOf('[data-tv-shelf]'), {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-playable'],
    });

    await armAndDelete();
    await waitFor(() => expect(view.deletes).toHaveLength(1));
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removing')).toBe('false'), {
      timeout: REMOVAL_NOTICE_MS + 2000,
    });
    observer.disconnect();
    sample();

    // The removal really happened — otherwise "nothing changed" would be an empty victory.
    expect(view.deletes).toEqual(['/api/v1/series/2/episodes/4/2/file']);
    expect(playableOf('4:2')).toBe('false');
    // And no frame in between touched the other rows.
    expect(samples.length).toBeGreaterThan(3);
    expect(samples.filter((frame) => frame.playable.some((value) => value !== 'true'))).toEqual([]);
    expect(samples.filter((frame) => frame.baixar.length > 0)).toEqual([]);
  }, 15000);

  /**
   * The one code path that *could* blank the whole list: the playback answers are re-read after the
   * removal (the season changed), and a failed read used to replace the whole map with the entries
   * that answered — every still left over looked undownloaded at once. The screen keeps the last
   * known answer instead, and the removed still's own answer is dropped by the delete, explicitly.
   */
  it('keeps the last known answer of the other stills when the playback read fails (T74)', async () => {
    const view = renderRemovalScreen(detail(), { failPlaybacks: true });
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    await armAndDelete();
    await waitFor(() => expect(view.deletes).toHaveLength(1));
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));
    // Let the failed playback read settle into the screen.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    for (const key of ['4:1', '4:3', '4:4']) {
      expect(nodeOf(`[data-card-id="${key}"]`).getAttribute('data-playable')).toBe('true');
      expect(document.querySelector(`[data-download-id="${key}"]`)).toBeNull();
    }
  });
});

describe('<TvSeriesPage /> — remover a série (T54)', () => {
  it('removes on one OK, animates the section and leaves for the shelf', async () => {
    const { deletes } = renderRemovalScreen(detail());
    await focusRemoveSeries();

    const button = nodeOf('[data-tv-remove-series]');
    expect(button.textContent).toBe('Remover da biblioteca');
    expect(button.hasAttribute('data-remove-confirm')).toBe(false);
    // The data decision lives on the hint line — the files stay — instead of in a second question.
    expect(document.querySelector('[data-tv-chip-hint]')?.textContent).toBe(
      'tira a série da biblioteca; os arquivos ficam no disco',
    );

    press('Enter');
    await waitFor(() =>
      expect(nodeOf('[data-tv-series]').getAttribute('data-removing')).toBe('true'),
    );
    // The DELETE is already in flight while the exit animation plays.
    expect(deletes).toEqual(['/api/v1/series/2?deleteFiles=false']);
    expect(await screen.findByText('estante')).toBeTruthy();
  });

  it('removes with one click, with no second step in between', async () => {
    const { deletes } = renderRemovalScreen(detail());
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    fireEvent.click(nodeOf('[data-tv-remove-series]'));
    await waitFor(() => expect(deletes).toEqual(['/api/v1/series/2?deleteFiles=false']));
    expect(await screen.findByText('estante')).toBeTruthy();
  });

  it('leaves the screen on Escape, with no question in the way', async () => {
    const { deletes } = renderRemovalScreen(detail());
    await focusRemoveSeries();

    press('Escape');
    expect(await screen.findByText('estante')).toBeTruthy();
    expect(deletes).toHaveLength(0);
  });

  it('keeps the series and says why when the api refuses the removal', async () => {
    const series = detail();
    stubFetch({
      ...screenHandlers(series),
      'DELETE /api/v1/series/2?deleteFiles=false': () =>
        jsonResponse({
          status: 500,
          body: { statusCode: 500, error: 'internal_error', message: 'banco fora' },
        }),
    });
    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/" element={<p>estante</p>} />
          <Route path="/series/:id" element={<TvSeriesPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await focusRemoveSeries();
    press('Enter');

    expect(await screen.findByText(/Não foi possível remover a série: banco fora/)).toBeTruthy();
    // Still on the series, and back to its normal face: a failed removal is never a silent one.
    expect(screen.queryByText('estante')).toBeNull();
    expect(nodeOf('[data-tv-series]').getAttribute('data-removing')).toBe('false');
  });
});

/**
 * T71 — the screen while the api is preparing the player.
 *
 * The complaint these tests pin: pressing "baixar / assistir" showed a spinner, then "Sem conexão
 * com o tracker" with the raw DOM abort text, and playback worked afterwards — because the api had
 * finished the add while the client gave up. Now the submission answers `202 preparing`, the screen
 * keeps its loading on that phase, and the only error it can ever print is the queue's own reason.
 */
describe('<TvSeriesPage /> — the preparing phase holds the loading (T71)', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });

  /**
   * The same screen as `renderWaiting`, with the answer T71 made normal: the 202 names the row and
   * says `preparing`, and carries **no** playback — nobody waited for the player.
   */
  const renderPreparing = (): { downloads: string[] } => {
    const series = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
    });
    const downloads: string[] = [];
    stubFetch({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      'POST /api/v1/series/2/episodes/4/1/watch': () =>
        jsonResponse({
          status: 202,
          body: {
            queueItemId: '0da84a61-6b23-464d-9e56-b84fac0d9b13',
            state: 'preparing',
            playback: null,
            reason: null,
          },
        }),
      '/api/v1/series/2/episodes/4/1/download': () => {
        downloads.push('download');
        return jsonResponse({ status: 404, body: { error: 'no_download' } });
      },
      '/api/v1/episodes/14/playback': () => jsonResponse({ body: playable() }),
    });

    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    return { downloads };
  };

  it('keeps the loading while preparing, with no error and never the abort message', async () => {
    renderPreparing();
    await startWaiting();

    // Still on the series screen, still waiting: the 202 is a success, not a failure.
    expect(playState()).toBeNull();
    expect(document.querySelector('[data-pending="error"]')).toBeNull();
    expect(screen.queryByText(/Sem conexão com o tracker/)).toBeNull();
    expect(document.body.textContent ?? '').not.toContain('aborted');

    // A pushed frame that is still preparing keeps the spinner exactly where it was.
    const stream = onlyStream();
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      stream.emit('queue', queueFrame([queueRow({ state: 'published', phase: 'preparing' })]));
    });

    expect(document.querySelector('[data-pending="waiting"]')).toBeTruthy();
    expect(document.querySelector('[data-pending="error"]')).toBeNull();
    expect(playState()).toBeNull();
  });

  it('opens the player as soon as the phase turns downloading', async () => {
    renderPreparing();
    await startWaiting();

    const stream = onlyStream();
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      stream.emit('queue', queueFrame([queueRow({ state: 'downloading', phase: 'downloading' })]));
    });

    const state = await waitFor(() => {
      const received = playState();
      expect(received).not.toBeNull();
      return received as TvPlayState;
    });
    expect(state.playback.hash).toBe(HASH);
    expect(state.episodeId).toBe(14);
    // No error was painted on the way: `preparing → downloading` is the happy path.
    expect(screen.queryByText(/Sem conexão com o tracker/)).toBeNull();
  });

  it("ends with the queue's reason when the player refuses the torrent", async () => {
    renderPreparing();
    await startWaiting();

    const stream = onlyStream();
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      stream.emit(
        'queue',
        queueFrame([
          queueRow({
            state: 'published',
            phase: 'failed',
            prepareError: 'player_unavailable',
          }),
        ]),
      );
    });

    // The api's own sentence, not a timeout and not the transport's words.
    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('aria-label')).toContain(
        'o player não aceitou o torrent',
      ),
    );
    expect(document.querySelector('[data-pending="error"]')).toBeTruthy();
    expect(document.body.textContent ?? '').not.toContain('aborted');
  });
});

// ---------------------------------------------------------------------------
// onda 0 — the card follows the episode's real state (fix/episode-card-truth)
// ---------------------------------------------------------------------------

/**
 * The bug measured on the live TV (`/series/4`, 13 episodes): the screen had been open for hours,
 * the files of several episodes were deleted by another client, and every row still answered
 * `data-playable="true"` — the playback map only ever grew, so the answer an episode had *before* the
 * delete kept being painted. On the rows whose `hasFile` the api had already dropped that left a card
 * with no `Baixar` (not downloadable, it was "playable"), no `Excluir` (no file) and no reason: the
 * "botão que nem aparece mais" the user reported.
 */
describe('<TvSeriesPage /> — o card segue o estado real do episódio (Onda 0)', () => {
  /** A season whose files the test can take away between reads, like a delete hours later. */
  const seasonWith = (hasFileFor: (number: number) => boolean): TvSeriesDetail => ({
    ...detail(),
    episodes: [1, 2, 3, 4].map((number) =>
      episode({
        id: 13 + number,
        number,
        hasFile: hasFileFor(number),
        status: hasFileFor(number) ? 'imported' : 'ready',
      }),
    ),
  });

  const renderSeries = (): void => {
    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );
  };

  it('drops the playback of an episode that lost its file, with no reload of the screen', async () => {
    let deleted = false;
    const season = (): TvSeriesDetail => seasonWith((number) => !(deleted && number <= 2));
    stubFetch({
      '/api/v1/series/2': () => jsonResponse({ body: season() }),
      // The answers read while the files were still there: they are what the screen held on to.
      ...playbackHandlers(seasonWith(() => true)),
    });
    renderSeries();

    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-playable')).toBe('true'),
    );

    // The screen never left: the season is read again (the TV's own `pageshow`), and the two files
    // were deleted hours ago. The first `pageshow` is the effect's arrival guard, the second reads.
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
      deleted = true;
      window.dispatchEvent(new Event('pageshow'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-playable')).toBe('false'),
    );
    // The action its state allows is `Baixar`, and there is no file left to delete.
    expect(nodeOf('[data-download-id="4:1"]').getAttribute('aria-label')).toBe('Baixar S04E01');
    expect(document.querySelector('[data-delete-id="4:1"]')).toBeNull();
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-playable')).toBe('false');
    expect(document.querySelector('[data-download-id="4:2"]')).not.toBeNull();

    // T74: the stills that kept their file are untouched — and they grew no `Baixar` either.
    for (const key of ['4:3', '4:4']) {
      expect(nodeOf(`[data-card-id="${key}"]`).getAttribute('data-playable')).toBe('true');
      expect(document.querySelector(`[data-download-id="${key}"]`)).toBeNull();
    }
  });

  it('never paints an episode without a file as playable, whatever the api answered', async () => {
    // The library lost the file but the queue still names the row that imported it: the api's
    // playback answer is the stale one, and the card must not believe it.
    const series: TvSeriesDetail = {
      ...seasonWith((number) => number !== 2),
      episodes: seasonWith((number) => number !== 2).episodes.map((row) =>
        row.number === 2
          ? {
              ...row,
              download: {
                queueItemId: 'q-4-2',
                state: 'imported',
                infoHash: null,
                phase: 'imported',
                prepareError: null,
                lastError: null,
              } as never,
            }
          : row,
      ),
    };
    const fetchMock = stubFetch({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      ...playbackHandlers(series),
      '/api/v1/episodes/15/playback': () => jsonResponse({ body: playable({ file_index: 1 }) }),
    });
    renderSeries();

    // The api answered `playable` for an episode the same read says has no file: wait for that
    // answer to be in the screen before judging the card, or the assertion is about a pending fetch.
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).endsWith('/episodes/15/playback')),
      ).toBe(true),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const card = nodeOf('[data-card-id="4:2"]');
    expect(card.getAttribute('data-playable')).toBe('false');
    // And it offers the only action this state allows.
    expect(nodeOf('[data-download-id="4:2"]').getAttribute('aria-label')).toBe('Baixar S04E02');
    expect(document.querySelector('[data-delete-id="4:2"]')).toBeNull();
  });

  it('gives every card a control or a reason — no silent row', async () => {
    const rows: TvEpisode[] = [
      // with a file: play + Excluir
      episode({ id: 14, number: 1, hasFile: true, status: 'imported' }),
      // no file, nothing queued: Baixar
      episode({ id: 15, number: 2, hasFile: false, status: 'ready' }),
      // a download in flight: Cancelar
      episode({
        id: 16,
        number: 3,
        hasFile: false,
        status: 'downloading',
        download: {
          queueItemId: 'q-3',
          state: 'downloading',
          phase: 'downloading',
          infoHash: null,
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
      // not aired yet: Em breve
      episode({ id: 17, number: 4, hasFile: false, airDate: inDays(7), aired: false }),
      // derived from releases, read-only, and nothing to grab: the reason alone
      episode({ id: null, number: 5, hasFile: false, synthetic: true, status: 'upcoming' }),
      // the file is gone while the queue row that imported it stays settled: the measured case
      episode({
        id: 19,
        number: 6,
        hasFile: false,
        status: 'ready',
        download: {
          queueItemId: 'q-6',
          state: 'imported',
          infoHash: null,
          phase: 'imported',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    ];
    const series: TvSeriesDetail = { ...detail(), episodes: rows };
    stubFetch({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      ...playbackHandlers(series),
      '/api/v1/episodes/19/playback': () => jsonResponse({ body: playable({ file_index: 5 }) }),
    });
    renderSeries();

    const cards = (): NodeListOf<HTMLElement> =>
      document.querySelectorAll<HTMLElement>('[data-tv-shelf] .tv-series-item[data-tv-card]');
    await waitFor(() => expect(cards()).toHaveLength(6));
    // Let every playback answer land before judging the cards.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const silent = Array.from(cards()).filter((card) => {
      const buttons = card.querySelectorAll('button').length;
      // T87: the reason lives in the accessible name now, so that is the row's voice.
      const voice = card.getAttribute('aria-label')?.trim() ?? '';
      return buttons === 0 && voice === '';
    });
    expect(silent.map((card) => card.getAttribute('data-card-id'))).toEqual([]);
  });
});

/**
 * The row's contract, without a DOM: every combination of the api's facts has to leave the card with
 * a verb or a reason. The four independent booleans this replaces are exactly how the measured card
 * ended up with none of them: `playable` (from a stale answer) took `Baixar` away, `hasFile` took
 * `Excluir` away, and the note was suppressed *because* the row was "playable".
 */
describe('episodeRow — a voz do card (Onda 0)', () => {
  const withFile = episode({ id: 14, number: 1, hasFile: true, status: 'imported' });
  const lostFile = episode({ id: 15, number: 2, hasFile: false, status: 'ready' });

  it('does not let a stale playback answer make a fileless episode playable', () => {
    const row = episodeRow(lostFile, playable());
    expect(row.playable).toBe(false);
    expect(row.playerUrl).toBeNull();
    expect(row.controls).toEqual(['download']);
    expect(row.note).toBe('sem arquivo');
  });

  it('offers play and delete for a file, play and cancel for a download in flight', () => {
    expect(episodeRow(withFile, playable()).controls).toEqual(['play', 'delete']);
    const inFlight = episode({
      hasFile: false,
      download: {
        queueItemId: 'q',
        state: 'downloading',
        infoHash: null,
        phase: 'downloading',
        prepareError: null,
        lastError: null,
        jumpedAt: null,
      },
    });
    // Nothing to play yet: the queue can still be cancelled.
    expect(episodeRow(inFlight, null).controls).toEqual(['cancel']);
    // Streaming while it lands — the six rows measured on the live TV, which answered `mode:"live"`
    // (translation pending import): play on the still, and the cancel stays reachable. The old rule
    // took both away, because a playable row also had to be fileless to reach this state.
    expect(episodeRow(inFlight, playable({ mode: 'live' })).controls).toEqual(['play', 'cancel']);
  });

  it('leaves no combination silent: every row offers a verb or says why not', () => {
    const rows = [
      episodeRow(withFile, playable()),
      episodeRow(withFile, null),
      episodeRow(lostFile, playable()),
      episodeRow(lostFile, null),
      episodeRow(
        episode({
          hasFile: false,
          download: {
            queueItemId: 'q',
            state: 'downloading',
            infoHash: null,
            phase: 'downloading',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
        null,
      ),
      episodeRow(
        episode({
          hasFile: false,
          download: {
            queueItemId: 'q',
            state: 'imported',
            infoHash: null,
            phase: 'imported',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
        playable(),
      ),
      episodeRow(episode({ hasFile: false, aired: false }), null),
      episodeRow(episode({ hasFile: false, id: null, synthetic: true }), null),
      episodeRow(episode({ hasFile: false, airDate: inDays(7) }), null),
    ];
    const silent = rows.filter(
      (row) => row.controls.length === 0 && row.note === null && !row.upcoming,
    );
    expect(silent.map((row) => row.code)).toEqual([]);
    // And the reason a card without any verb gives is a sentence the viewer can read.
    for (const row of rows) {
      if (row.controls.length > 0) continue;
      expect(row.note ?? (row.upcoming ? 'Em breve' : '')).not.toBe('');
    }
  });
});

// ---------------------------------------------------------------------------
// o sub-foco segue o controle, qualquer que seja a troca (T81)
// ---------------------------------------------------------------------------

/**
 * T81: T80 fixed one transition (the trash unmounting after a removal) with a rule about the trash.
 * The same shape survives in the other two swaps of the same slot — `Baixar` turning into `Cancelar`
 * when the queue accepts the download, and `Cancelar` turning back into `Baixar` when it is dropped —
 * and out of those three a rule about `Excluir` is the special case, not the rule.
 *
 * What is asserted here is the invariant, not the transition: the sub-focus is only ever painted on
 * a control that the row is really drawing, it follows the control that takes the place of the one
 * it was on, and one OK then does that control's own thing.
 */
describe('followSubfocus — uma regra para toda troca de controle (T81)', () => {
  it('keeps the sub-focus while its control is still painted', () => {
    expect(followSubfocus('download', ['download', 'delete'])).toBe('download');
    expect(followSubfocus('cancel', ['cancel', 'delete'])).toBe('cancel');
    expect(followSubfocus('delete', ['download', 'delete'])).toBe('delete');
  });

  it('walks the shared corner: Baixar ⇄ Cancelar, in both directions', () => {
    expect(followSubfocus('download', ['cancel'])).toBe('cancel');
    expect(followSubfocus('cancel', ['download'])).toBe('download');
  });

  it('gives the trash’s place to Baixar only — never to a cancellation', () => {
    expect(followSubfocus('delete', ['download'])).toBe('download');
    expect(followSubfocus('delete', ['cancel'])).toBeNull();
    expect(followSubfocus('delete', ['cancel', 'delete'])).toBe('delete');
  });

  it('sends the sub-focus back to the row when the slot empties, in either corner', () => {
    expect(followSubfocus('download', [])).toBeNull();
    expect(followSubfocus('cancel', [])).toBeNull();
    expect(followSubfocus('delete', [])).toBeNull();
    // The slot is not the neighbourhood: a `Cancelar` going away never hands the focus to the
    // trash that may have appeared on the same row.
    expect(followSubfocus('cancel', ['delete'])).toBeNull();
    expect(followSubfocus('download', ['delete'])).toBeNull();
  });

  it('reads the painted verbs from the row, with the removal owning both corners', () => {
    expect(subfocusVerbs({ controls: ['play', 'download'], hasFile: false }, false)).toEqual([
      'download',
    ]);
    expect(subfocusVerbs({ controls: ['play', 'cancel'], hasFile: false }, false)).toEqual([
      'cancel',
    ]);
    // A6: downloaded rows expose an explicit Play corner plus the trash.
    expect(subfocusVerbs({ controls: ['play', 'delete'], hasFile: true }, false)).toEqual([
      'play',
      'delete',
    ]);
    // The failure paints exactly one corner: the info. The retry is the card's own OK, not a corner.
    expect(subfocusVerbs({ controls: ['info'], hasFile: false }, false)).toEqual(['info']);
    // The raw `retry` verb is not a painted corner any more.
    expect(subfocusVerbs({ controls: ['retry', 'info'], hasFile: false }, false)).toEqual(['info']);
    // A file alone never grows a trash: the verb comes from the action table, not from `hasFile`.
    expect(subfocusVerbs({ controls: ['info'], hasFile: true }, false)).toEqual(['info']);
    expect(
      subfocusVerbs({ controls: ['download', 'info', 'delete'], hasFile: true }, false),
    ).toEqual(['download', 'info', 'delete']);
    // T74: while the removal runs, the busy trash is the only control the row draws.
    expect(subfocusVerbs({ controls: ['play', 'download'], hasFile: true }, true)).toEqual([
      'delete',
    ]);
    // The row left the season: there is no control to hold a focus.
    expect(subfocusVerbs(undefined, false)).toEqual([]);
  });
});

describe('<TvSeriesPage /> — o sub-foco segue o controle (T81)', () => {
  const idleRow = (): TvSeriesDetail =>
    detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
    });
  const queuedRow = (): TvSeriesDetail =>
    detail({
      episodes: [
        episode({
          id: 14,
          number: 1,
          hasFile: false,
          thumbUrl: null,
          download: {
            queueItemId: 'q-1',
            state: 'downloading',
            infoHash: null,
            phase: 'downloading',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    });

  it('follows Baixar as it turns into Cancelar, and one OK asks to cancel (T81)', async () => {
    let season = idleRow();
    const watch: string[] = [];
    const cancels: string[] = [];
    renderScreen({
      '/api/v1/series/2': () => jsonResponse({ body: season }),
      'POST /api/v1/series/2/episodes/4/1/watch': () => {
        watch.push('POST /api/v1/series/2/episodes/4/1/watch');
        // The queue accepted: the same corner now holds `Cancelar`.
        season = queuedRow();
        return jsonResponse({
          status: 202,
          body: {
            queueItemId: 'q-1',
            playback: { ...playable(), mode: 'none', hash: null, file_index: null },
          },
        });
      },
      'POST /api/v1/queue/q-1/cancel': () => {
        cancels.push('POST /api/v1/queue/q-1/cancel');
        return jsonResponse({ body: { id: 'q-1', state: 'cancelled' } });
      },
    });

    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-download-id="4:1"]').getAttribute('data-download-focused')).toBe('true'),
    );

    press('Enter');
    await waitFor(() => expect(watch).toHaveLength(1));
    await waitFor(() => expect(document.querySelector('[data-cancel-id="4:1"]')).not.toBeNull());
    expect(document.querySelector('[data-download-id="4:1"]')).toBeNull();

    // The sub-focus followed the control that took the place, in the same frame as the swap.
    expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('data-cancel-focused')).toBe('true');
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-subfocus')).toBe('true');

    // One OK is the new control's own press — the question, not a second download.
    press('Enter');
    expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('data-cancel-confirm')).toBe('true');
    expect(watch).toHaveLength(1);
    press('Enter');
    await waitFor(() => expect(cancels).toHaveLength(1));
    expect(watch).toHaveLength(1);
  });

  it('follows Cancelar as it turns back into Baixar, and one OK downloads (T81)', async () => {
    let season = queuedRow();
    const watch: string[] = [];
    const cancels: string[] = [];
    renderScreen({
      '/api/v1/series/2': () => jsonResponse({ body: season }),
      'POST /api/v1/queue/q-1/cancel': () => {
        cancels.push('POST /api/v1/queue/q-1/cancel');
        // Cancelled: no download, still no file, so the corner is `Baixar` again.
        season = idleRow();
        return jsonResponse({ body: { id: 'q-1', state: 'cancelled' } });
      },
      'POST /api/v1/series/2/episodes/4/1/watch': () => {
        watch.push('POST /api/v1/series/2/episodes/4/1/watch');
        return jsonResponse({
          status: 202,
          body: {
            queueItemId: 'q-2',
            playback: { ...playable(), mode: 'none', hash: null, file_index: null },
          },
        });
      },
    });

    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-cancel-id="4:1"]').getAttribute('data-cancel-focused')).toBe('true'),
    );
    press('Enter');
    press('Enter');
    await waitFor(() => expect(cancels).toHaveLength(1));

    await waitFor(() => expect(document.querySelector('[data-download-id="4:1"]')).not.toBeNull());
    expect(nodeOf('[data-download-id="4:1"]').getAttribute('data-download-focused')).toBe('true');
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-subfocus')).toBe('true');

    // One OK downloads from here; the card does not open a player and does not need `→` again.
    press('Enter');
    await waitFor(() => expect(watch).toHaveLength(1));
    expect(playState()).toBeNull();
  });
});

/**
 * T83 — the four things the reviewer read on the sofa, asserted on the screen itself.
 *
 * The pure suites own the decisions (`state`, `copy`, `display`, `EpisodeCard`); these assert what
 * the painted screen says, because that is what was measured: a failure that never happened, a
 * date that never arrived, and a code the viewer could read.
 */
describe('<TvSeriesPage /> — what the viewer reads (T83)', () => {
  /** A season whose playback reads never answer: nobody told the screen anything. */
  const silent = (): Response => new Promise<Response>(() => {}) as unknown as Response;

  it('never paints a player failure for a read that has not answered (T83 §1)', async () => {
    const series = detail({
      episodes: [
        episode({ id: 14, number: 1, hasFile: true }),
        episode({ id: 15, number: 2, hasFile: true }),
      ],
    });
    renderScreen({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      '/api/v1/episodes/14/playback': silent,
      '/api/v1/episodes/15/playback': silent,
    });

    await waitFor(() =>
      expect(document.querySelectorAll('[data-tv-shelf] [data-card-id]')).toHaveLength(2),
    );
    // Sampled while the answers are on the wire: not one frame may call this a refusal.
    const seen: string[] = [];
    const sample = (): void => {
      const shelf = document.querySelector('[data-tv-shelf]');
      if (shelf === null) return;
      seen.push(shelf.textContent ?? '');
    };
    sample();
    const timer = window.setInterval(sample, 25);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    window.clearInterval(timer);
    sample();

    const rows = [...document.querySelectorAll<HTMLElement>('[data-tv-shelf] [data-card-id]')];
    expect(rows.map((row) => row.getAttribute('data-episode-state'))).toEqual([
      'unanswered',
      'unanswered',
    ]);
    // Spec 58: a read that has not answered is neutral — no play, no success badge/selo.
    expect(rows.every((row) => row.getAttribute('data-playable') === 'false')).toBe(true);
    expect(
      rows.every(
        (row) =>
          row.querySelector('[data-status-tag]')?.getAttribute('data-status-tag') ===
          'não verificado',
      ),
    ).toBe(true);
    expect(rows.some((row) => (row.getAttribute('aria-label') ?? '').includes('baixado'))).toBe(
      false,
    );
    expect(
      rows.some((row) => (row.getAttribute('aria-label') ?? '').includes('pronto para assistir')),
    ).toBe(false);
    // The file's own verbs (retry + delete) are still there, and no sentence accuses the player.
    expect(nodeOf('[data-delete-id="4:1"]')).not.toBeNull();
    expect(
      seen.filter((text) => /Falhou|player_unavailable|não conseguiu abrir/.test(text)),
    ).toEqual([]);
  });

  it('prints a failure in Portuguese, and keeps the code in the attribute (T83 §4)', async () => {
    const series = detail({
      episodes: [
        episode({
          id: 14,
          number: 1,
          hasFile: false,
          download: {
            queueItemId: 'q-1',
            state: 'failed',
            infoHash: null,
            phase: 'failed',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    });
    renderScreen({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      '/api/v1/episodes/14/playback': () => jsonResponse({ body: playable() }),
    });

    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-episode-state')).toBe('failed'),
    );
    const row = nodeOf('[data-card-id="4:1"]');
    // The viewer hears a sentence; the code is there for the log, in an attribute.
    expect(row.getAttribute('aria-label')).toContain('O download deste episódio falhou.');
    expect(row.textContent).not.toContain('O download deste episódio falhou.');
    expect(row.textContent).not.toMatch(/download_failed|player_unavailable/);
    expect(row.getAttribute('data-reason')).toBe('download_failed');
    // And nothing else on the screen leaks the vocabulary.
    expect(document.body.textContent ?? '').not.toMatch(/download_failed|player_unavailable/);
  });

  it('says Baixando… on a row in flight even when play is offered (T83 §5)', async () => {
    const series = detail({
      episodes: [
        episode({
          id: 14,
          number: 1,
          hasFile: false,
          download: {
            queueItemId: 'q-1',
            state: 'downloading',
            infoHash: null,
            phase: 'downloading',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
      ],
    });
    renderScreen({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      '/api/v1/episodes/14/playback': () =>
        jsonResponse({
          body: playable({
            mode: 'live',
            subtitle: { state: 'live', source: 'none', translated: false, track: null },
          }),
        }),
    });

    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-episode-state')).toBe('downloading'),
    );
    const row = nodeOf('[data-card-id="4:1"]');
    // Play is additional: the row still says what is happening, in the accessible name (T87).
    expect(row.getAttribute('data-playable')).toBe('true');
    expect(row.textContent).not.toContain('Sem confirmação do cliente de download');
    expect(row.getAttribute('aria-label')).toContain('Sem confirmação do cliente de download');
  });
});

// ---------------------------------------------------------------------------
// T87 — the feedback round of the TV card (C1–C5, A1/A4/A5/A8/A11)
// ---------------------------------------------------------------------------

const failedDownload = {
  queueItemId: 'q-failed',
  state: 'failed' as const,
  infoHash: null,
  phase: 'failed' as const,
  prepareError: null,
  lastError: 'download_failed',
  jumpedAt: null,
};

const watchingDownload = {
  queueItemId: 'q-1',
  state: 'downloading' as const,
  infoHash: null,
  phase: 'downloading' as const,
  prepareError: null,
  lastError: null,
  jumpedAt: null,
};

describe('<TvSeriesPage /> — a failure is the retry and the info (A1/A2)', () => {
  const failedSeries = (): TvSeriesDetail =>
    detail({
      episodes: [
        episode({ id: 14, number: 1, hasFile: false, download: failedDownload, thumbUrl: null }),
      ],
    });

  const renderFailed = (hold = false): { watch: string[]; release: () => void } => {
    const watch: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const series = failedSeries();
    renderScreen({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      ...playbackHandlers(series),
      'POST /api/v1/series/2/episodes/4/1/watch': async () => {
        watch.push('watch');
        if (hold) await gate;
        return jsonResponse({
          status: 202,
          body: { queueItemId: 'q-2' },
        });
      },
    });
    return { watch, release };
  };

  it('paints exactly two controls: the big circle is the retry, the only corner is the info', async () => {
    renderFailed();
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    const card = nodeOf('[data-card-id="4:1"]');
    expect(card.getAttribute('data-episode-state')).toBe('failed');
    expect(card.getAttribute('data-playable')).toBe('false');
    // The big control is the card itself, wearing the retry arrow — not the info it used to wear.
    const orb = card.querySelector('[data-tv-orb]');
    expect(orb?.getAttribute('data-tv-orb')).toBe('retry');
    expect(orb?.querySelector('.tv-series-retry-glyph')).not.toBeNull();
    expect(orb?.querySelector('.tv-series-info-glyph')).toBeNull();
    // Exactly one small button: the info. No play, no trash, no second action corner.
    expect(card.querySelectorAll('button')).toHaveLength(1);
    expect(document.querySelector('[data-info-id="4:1"]')).not.toBeNull();
    expect(document.querySelector('[data-download-id="4:1"]')).toBeNull();
    expect(document.querySelector('[data-delete-id="4:1"]')).toBeNull();
    expect(document.querySelector('[data-cancel-id="4:1"]')).toBeNull();
    // The card speaks the retry, the corner speaks the question.
    expect(card.getAttribute('aria-label')).toContain('Tentar de novo S04E01');
    expect(card.getAttribute('aria-label')).not.toContain('Por que S04E01 falhou');
    expect(document.querySelector('[data-info-id="4:1"]')?.getAttribute('aria-label')).toBe(
      'Por que S04E01 falhou',
    );
  });

  it('OK on the big circle sends one POST/watch and does not open the dialog', async () => {
    const { watch, release } = renderFailed(true);
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    press('Enter');
    await waitFor(() => expect(watch).toHaveLength(1));
    expect(document.querySelector('[data-tv-dialog]')).toBeNull();
    expect(playState()).toBeNull();
    // The wait lives on the card while the write is on the wire.
    const card = nodeOf('[data-card-id="4:1"]');
    expect(card.getAttribute('data-pending')).toBe('queuing');
    expect(card.getAttribute('aria-busy')).toBe('true');

    release();
    await waitFor(() => expect(card.getAttribute('data-pending')).toBe('none'));
    expect(watch).toHaveLength(1);
  });

  it('o mesmo retry escreve sob StrictMode (o efeito de montagem não deixa o signal abortado)', async () => {
    // Run anime-tracker-ui-v4: `useEpisodeActions` aborted its one AbortController in the effect
    // cleanup, and StrictMode's mount → cleanup → mount left it aborted for the life of the screen:
    // OK on a failed row became a silent no-op (0 POST) in every dev build and in the browser
    // contract. The controller is now created by the effect itself.
    const series = failedSeries();
    const watch: string[] = [];
    stubFetch({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      ...playbackHandlers(series),
      'POST /api/v1/series/2/episodes/4/1/watch': () => {
        watch.push('watch');
        return jsonResponse({ status: 202, body: { queueItemId: 'q-strict' } });
      },
    });
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/series/2']}>
          <Routes>
            <Route path="/series/:id" element={<TvSeriesPage />} />
            <Route path="/play" element={<PlayProbe />} />
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    );
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    press('Enter');

    await waitFor(() => expect(watch).toHaveLength(1));
    expect(document.querySelector('[data-tv-dialog]')).toBeNull();
    expect(playState()).toBeNull();
  });

  it('a second OK while the retry is on the wire is no second POST, and a new OK after it writes', async () => {
    const { watch, release } = renderFailed(true);
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    const card = nodeOf('[data-card-id="4:1"]');

    // ANTES: nothing on the wire, the card is not busy.
    expect(card.getAttribute('data-pending')).toBe('none');
    expect(watch).toHaveLength(0);

    press('Enter');
    await waitFor(() => expect(watch).toHaveLength(1), { timeout: 5000 });

    // DURANTE: the first POST is held; the card says it is waiting and a second OK is refused.
    expect(card.getAttribute('data-pending')).toBe('queuing');
    expect(card.getAttribute('aria-busy')).toBe('true');
    press('Enter');
    await act(async () => {
      await Promise.resolve();
    });
    expect(watch).toHaveLength(1);

    // DEPOIS: the signal landed and no extra POST appeared; one fresh OK writes again.
    release();
    await waitFor(() => expect(card.getAttribute('data-pending')).toBe('none'), { timeout: 5000 });
    expect(watch).toHaveLength(1);
    await waitFor(
      () => {
        press('Enter');
        expect(watch).toHaveLength(2);
      },
      { timeout: 5000 },
    );
  });

  it('a click on the big circle is the same retry, and still no dialog', async () => {
    const { watch } = renderFailed();
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    fireEvent.click(nodeOf('[data-card-id="4:1"]'));
    await waitFor(() => expect(watch).toHaveLength(1));
    expect(document.querySelector('[data-tv-dialog]')).toBeNull();
    expect(playState()).toBeNull();
  });

  it('→ reaches the info corner and Enter opens the dialog without a watch', async () => {
    const { watch } = renderFailed();
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-info-id="4:1"]').getAttribute('data-info-focused')).toBe('true'),
    );
    press('Enter');

    await waitFor(() => expect(document.querySelector('[data-tv-dialog]')).not.toBeNull());
    expect(watch).toHaveLength(0);
    expect(playState()).toBeNull();

    // Escape closes it and gives the focus back to the card it belongs to.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(document.querySelector('[data-tv-dialog]')).toBeNull());
    expect(focusedCardId()).toBe('4:1');
  });

  it('a refused file retries without a watch: it re-reads the answer instead (B1)', async () => {
    const series = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: true, status: 'imported' })],
    });
    const watch: string[] = [];
    const playbacks: string[] = [];
    renderScreen({
      '/api/v1/series/2': () => jsonResponse({ body: series }),
      '/api/v1/episodes/14/playback': () => {
        playbacks.push('playback');
        return jsonResponse({
          body: playable({
            enabled: false,
            mode: 'none',
            hash: null,
            file_index: null,
            reason: 'player_refused',
          }),
        });
      },
      'POST /api/v1/series/2/episodes/4/1/watch': () => {
        watch.push('watch');
        return jsonResponse({ status: 202, body: { queueItemId: 'q-2', playback: playable() } });
      },
    });

    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-episode-state')).toBe('failed'),
    );
    const before = playbacks.length;
    fireEvent.click(nodeOf('[data-card-id="4:1"]'));

    await waitFor(() => expect(playbacks.length).toBeGreaterThan(before));
    expect(watch).toHaveLength(0);
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-episode-state')).toBe('failed');
  });

  /**
   * S8.1 — the same refused episode, but now the file on disk is the source of the trash. The
   * fileless failure above keeps its retry orb and its info corner; this one grows a delete corner
   * and never a download one. Both sides of each assertion are pinned.
   */
  it('a refused file paints the delete corner and no download; the fileless failure does not (S8.1)', async () => {
    const withFile = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: true, status: 'imported' })],
    });
    renderScreen({
      '/api/v1/series/2': () => jsonResponse({ body: withFile }),
      '/api/v1/episodes/14/playback': () =>
        jsonResponse({
          body: playable({
            enabled: false,
            mode: 'none',
            hash: null,
            file_index: null,
            reason: 'player_refused',
          }),
        }),
    });

    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-episode-state')).toBe('failed'),
    );
    expect(document.querySelector('[data-delete-id="4:1"]')).not.toBeNull();
    expect(document.querySelector('[data-download-id="4:1"]')).toBeNull();
    expect(document.querySelector('[data-cancel-id="4:1"]')).toBeNull();

    cleanup();

    // A queue failure carries no file: the old two controls, and no trash.
    renderFailed();
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    expect(document.querySelector('[data-delete-id="4:1"]')).toBeNull();
    expect(document.querySelector('[data-info-id="4:1"]')).not.toBeNull();
    const retryOrb = nodeOf('[data-card-id="4:1"]').querySelector('[data-tv-orb]');
    expect(retryOrb?.getAttribute('data-tv-orb')).toBe('retry');
  });
});

/** The api's queue row behind a download that just started, as `GET /series/:id` carries it. */
const startedDownload = (
  state: 'queued' | 'downloading',
  phase: 'preparing' | 'downloading',
): NonNullable<TvEpisode['download']> => ({
  queueItemId: 'q-1',
  state,
  infoHash: state === 'downloading' ? HASH : null,
  phase,
  prepareError: null,
  lastError: null,
  jumpedAt: null,
});

/**
 * Spec 35 — a series screen whose read after `POST …/watch` is held, so the test owns the moment
 * the queue row lands: `reads` counts the season reads, `land` paints the late answer.
 */
const renderLateQueue = (
  idle: TvSeriesDetail,
  late: TvSeriesDetail,
): { reads: () => number; land: () => void } => {
  let answer = idle;
  let reads = 0;
  let releaseRead = (): void => {};
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  renderScreen({
    '/api/v1/series/2': async () => {
      reads += 1;
      if (reads > 1) await readGate;
      return jsonResponse({ body: answer });
    },
    'POST /api/v1/series/2/episodes/4/1/watch': () =>
      jsonResponse({
        status: 202,
        body: {
          queueItemId: 'q-1',
          playback: { ...playable(), mode: 'none', hash: null, file_index: null },
        },
      }),
  });
  return {
    reads: () => reads,
    land: () => {
      answer = late;
      releaseRead();
    },
  };
};

describe('<TvSeriesPage /> — the waits live on their controls (T87 A4/A5)', () => {
  it('play pending: the circle spins, the download corner stays idle, and the player ends it (A4)', async () => {
    const series = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
    });
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderScreen({
      ...screenHandlers(series),
      'POST /api/v1/series/2/episodes/4/1/watch': async () => {
        await gate;
        return jsonResponse({
          status: 202,
          body: { queueItemId: 'q-1', playback: playable() },
        });
      },
    });

    // ANTES: no wait anywhere.
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    expect(document.querySelector('[data-play-busy="true"]')).toBeNull();
    // ANTES: no wait, so the download corner is quiet.
    expect(nodeOf('[data-download-id="4:1"]').hasAttribute('data-download-busy')).toBe(false);

    press('Enter');

    // DURANTE: the POST is on the wire and the wait is the circle's.
    await waitFor(() => expect(document.querySelector('[data-play-busy="true"]')).not.toBeNull());
    const orb = nodeOf('[data-tv-orb]');
    expect(orb.getAttribute('aria-busy')).toBe('true');
    expect(orb.querySelector('.tv-series-orb-busy')).toBeTruthy();
    // A4/bug 3: play wait must not animate the download corner.
    expect(nodeOf('[data-download-id="4:1"]').getAttribute('data-download-busy')).not.toBe('true');
    expect(nodeOf('[data-download-id="4:1"]').querySelector('.tv-series-download-ring')).toBeNull();
    expect(document.querySelector('[data-card-id="4:1"]')?.textContent).not.toContain('Preparando');

    // DEPOIS: the player opened, and the border left with the card.
    release();
    const state = await playedState();
    expect(state.episodeId).toBe(14);
    expect(document.querySelector('[data-play-busy="true"]')).toBeNull();
    expect(document.querySelector('[data-card-id="4:1"]')).toBeNull();
  });

  it('download pending: the Baixar corner spins, the circle does not', async () => {
    const idle = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
    });
    const queued = detail({
      episodes: [
        episode({ id: 14, number: 1, hasFile: false, download: watchingDownload, thumbUrl: null }),
      ],
    });
    let answer = idle;
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderScreen({
      '/api/v1/series/2': () => jsonResponse({ body: answer }),
      ...playbackHandlers(queued),
      'POST /api/v1/series/2/episodes/4/1/watch': async () => {
        await gate;
        answer = queued;
        return jsonResponse({
          status: 202,
          body: {
            queueItemId: 'q-1',
            playback: { ...playable(), mode: 'none', hash: null, file_index: null },
          },
        });
      },
    });

    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    press('ArrowRight');
    await waitFor(() =>
      expect(nodeOf('[data-download-id="4:1"]').getAttribute('data-download-focused')).toBe('true'),
    );
    press('Enter');

    // DURANTE: the corner that took the OK owns the wait; the circle is quiet.
    await waitFor(() =>
      expect(nodeOf('[data-download-id="4:1"]').getAttribute('data-download-busy')).toBe('true'),
    );
    expect(
      nodeOf('[data-download-id="4:1"]').querySelector('.tv-series-download-ring'),
    ).toBeTruthy();
    expect(nodeOf('[data-tv-orb]').hasAttribute('data-play-busy')).toBe(false);

    // DEPOIS: the queue accepted it and the corner no longer carries the wait.
    release();
    await waitFor(() =>
      expect(document.querySelector('[data-card-id="4:1"]')?.getAttribute('data-pending')).toBe(
        'none',
      ),
    );
    await waitFor(() => expect(document.querySelector('[data-download-id="4:1"]')).toBeNull());
    expect(document.querySelector('[data-cancel-id="4:1"]')).toBeTruthy();
    expect(nodeOf('[data-tv-orb]').hasAttribute('data-play-busy')).toBe(false);
  });

  /**
   * Spec 35 — the measured live gap: the `202` of `POST …/watch` is acceptance, not proof, and the
   * season read that follows it lands only once the queue row exists. The start feedback must hold
   * from the click until that read paints the row's real state — never a window of `missing` with
   * "pronto para baixar" while the download is already on its way.
   */
  it('holds the start feedback through a queue that lands after the POST (spec 35)', async () => {
    const idle = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
    });
    const preparing = detail({
      episodes: [
        episode({
          id: 14,
          number: 1,
          hasFile: false,
          thumbUrl: null,
          download: startedDownload('queued', 'preparing'),
        }),
      ],
    });
    const screen = renderLateQueue(idle, preparing);
    const cardOf = (): HTMLElement => nodeOf('[data-card-id="4:1"]');
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));

    // ANTES: nothing in flight — the row is missing, the corner quiet, the tag the ready one.
    expect(cardOf().getAttribute('data-episode-state')).toBe('missing');
    expect(cardOf().getAttribute('data-pending')).toBe('none');
    expect(cardOf().getAttribute('aria-busy')).toBeNull();
    expect(nodeOf('[data-status-tag]').getAttribute('data-status-tag')).toBe('pronto para baixar');

    // Records every state the row paints, so a flicker back to `missing` cannot pass unnoticed.
    const states: string[] = [cardOf().getAttribute('data-episode-state') ?? ''];
    const observer = new MutationObserver(() => {
      const next = cardOf().getAttribute('data-episode-state') ?? '';
      if (states[states.length - 1] !== next) states.push(next);
    });
    observer.observe(cardOf(), { attributes: true, attributeFilter: ['data-episode-state'] });

    fireEvent.click(nodeOf('[data-download-id="4:1"]'));

    // DURANTE: the POST was accepted (the read is on the wire) and the queue row is not there yet.
    await waitFor(() => expect(screen.reads()).toBeGreaterThanOrEqual(2));
    expect(cardOf().getAttribute('data-episode-state')).toBe('missing');
    expect(cardOf().getAttribute('data-pending')).toBe('queuing');
    expect(cardOf().getAttribute('aria-busy')).toBe('true');
    const during = nodeOf('[data-download-id="4:1"]');
    expect(during.getAttribute('data-download-busy')).toBe('true');
    expect(during.querySelector('.tv-series-download-ring')).toBeTruthy();
    expect(nodeOf('[data-status-tag]').getAttribute('data-status-tag')).toBe('Iniciando download');
    expect(cardOf().textContent).not.toContain('pronto para baixar');

    // DEPOIS: the queue row landed; the row paints the download it really has, one ring, no blink.
    screen.land();
    await waitFor(() => expect(cardOf().getAttribute('data-episode-state')).toBe('preparing'));
    await waitFor(() => expect(cardOf().getAttribute('data-pending')).toBe('none'));
    observer.disconnect();
    expect(document.querySelector('[data-download-id="4:1"]')).toBeNull();
    expect(nodeOf('[data-cancel-id="4:1"]').querySelector('.tv-series-cancel-ring')).toBeTruthy();
    expect(
      document.querySelectorAll('.tv-series-download-ring, .tv-series-cancel-ring'),
    ).toHaveLength(1);
    expect(nodeOf('[data-status-tag]').getAttribute('data-status-tag')).toBe('Iniciando download');
    expect(cardOf().textContent).not.toContain('pronto para baixar');
    // The row went missing → preparing in one step; it never fell back to ready after the click.
    expect(states).toEqual(['missing', 'preparing']);
  });

  it('hands the start feedback to the transfer sample, with no regression to ready (spec 35)', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    const idle = detail({
      episodes: [episode({ id: 14, number: 1, hasFile: false, download: null, thumbUrl: null })],
    });
    const downloading = detail({
      episodes: [
        episode({
          id: 14,
          number: 1,
          hasFile: false,
          thumbUrl: null,
          status: 'downloading',
          download: startedDownload('downloading', 'downloading'),
        }),
      ],
    });
    const screen = renderLateQueue(idle, downloading);
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    expect(nodeOf('[data-status-tag]').getAttribute('data-status-tag')).toBe('pronto para baixar');

    fireEvent.click(nodeOf('[data-download-id="4:1"]'));

    // DURANTE: the POST landed and the season read is still the old one.
    await waitFor(() => expect(screen.reads()).toBeGreaterThanOrEqual(2));
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-pending')).toBe('queuing');
    expect(nodeOf('[data-status-tag]').getAttribute('data-status-tag')).toBe('Iniciando download');
    expect(nodeOf('[data-card-id="4:1"]').textContent).not.toContain('pronto para baixar');

    // DEPOIS: the read paints the download; the line is released and the badge never says ready.
    screen.land();
    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-episode-state')).toBe('downloading'),
    );
    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-pending')).toBe('none'),
    );
    expect(document.querySelector('[data-download-id="4:1"]')).toBeNull();
    expect(nodeOf('[data-status-tag]').getAttribute('data-status-tag')).toBe('Iniciando download');

    // The first real sample replaces the start copy with the measured share.
    await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
    const stream = FakeEventSource.instances[0] as FakeEventSource;
    await act(async () => {
      stream.emit(
        'queue',
        queueFrame([
          queueRow({
            id: 'q-1',
            episodes: [1],
            state: 'downloading',
            phase: 'downloading',
            source: { infoHash: HASH.toLowerCase() } as QueueItemDTO['source'],
          }),
        ]),
      );
      stream.emit('progress', progressFrame(42, 588));
    });
    await waitFor(() =>
      expect(nodeOf('[data-status-tag]').getAttribute('data-status-tag')).toBe('baixando 42%'),
    );
    expect(nodeOf('[data-card-id="4:1"]').textContent).not.toContain('Iniciando download');
  });
});

describe('<TvSeriesPage /> — cancelling in flight (T87 A8)', () => {
  it('shows the wait on the button and ignores a second OK until the answer lands', async () => {
    let cancelled = false;
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const series = (): TvSeriesDetail =>
      detail({
        episodes: [
          episode({
            id: 14,
            number: 1,
            hasFile: false,
            download: cancelled ? null : watchingDownload,
            thumbUrl: null,
          }),
        ],
      });
    const deletes: string[] = [];
    renderScreen({
      '/api/v1/series/2': () => jsonResponse({ body: series() }),
      'POST /api/v1/queue/q-1/cancel': async () => {
        deletes.push('cancel');
        await gate;
        cancelled = true;
        return jsonResponse({ body: { id: 'q-1', state: 'cancelled' } });
      },
    });

    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-episode-state')).toBe('downloading'),
    );
    // ANTES: the ring must already stand on the row. Its settle is a real ring move, and a real ring
    // move clears the corners (`useRowSubfocus`): arming before it lands loses the question to that
    // effect — the CI flake was a click made while `data-focused` was still `false`.
    await waitFor(
      () => expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-focused')).toBe('true'),
      { timeout: 5_000 },
    );
    const card = (): HTMLElement => nodeOf('[data-card-id="4:1"]');
    const cancel = (): HTMLElement => nodeOf('[data-cancel-id="4:1"]');
    expect(card().getAttribute('data-subfocus')).toBe('false');
    expect(cancel().getAttribute('data-cancel-confirm')).toBe('false');
    expect(cancel().hasAttribute('data-cancel-busy')).toBe(false);
    expect(card().getAttribute('data-card-cancel-busy')).toBe('false');
    expect(card().hasAttribute('aria-disabled')).toBe(false);
    expect(deletes).toHaveLength(0);

    // The first press arms the question; the second sends the DELETE, which the test holds open.
    fireEvent.click(cancel());
    await waitFor(() => expect(cancel().getAttribute('data-cancel-confirm')).toBe('true'));
    expect(deletes).toHaveLength(0);
    fireEvent.click(cancel());

    // The write is the ground truth: wait for it before reading the wait it paints on the button.
    await waitFor(() => expect(deletes).toHaveLength(1), { timeout: 5_000 });

    // DURANTE: the button carries the wait and is blocked at button level, like the removal marker.
    await waitFor(() => expect(cancel().getAttribute('data-cancel-busy')).toBe('true'));
    expect(cancel().getAttribute('aria-busy')).toBe('true');
    expect(cancel().querySelector('.tv-series-cancel-ring')).toBeTruthy();
    expect((cancel() as HTMLButtonElement).disabled).toBe(true);
    expect(cancel().getAttribute('tabindex')).toBe('-1');
    expect(card().getAttribute('data-card-cancel-busy')).toBe('true');
    expect(card().getAttribute('aria-disabled')).toBe('true');

    // A second OK while the DELETE is on the wire writes nothing.
    fireEvent.click(cancel());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(deletes).toHaveLength(1);
    expect(cancel().getAttribute('data-cancel-busy')).toBe('true');

    // DEPOIS: the row left the queue, the button is gone and no wait remains.
    release();
    await waitFor(() => expect(card().getAttribute('data-episode-state')).toBe('missing'));
    expect(document.querySelector('[data-cancel-id="4:1"]')).toBeNull();
    expect(document.querySelector('[data-cancel-busy="true"]')).toBeNull();
    expect(document.querySelector('[data-card-cancel-busy="true"]')).toBeNull();
  });

  /**
   * S30 — the badge is the row's state until the viewer confirms. The POST is held open so the
   * confirmed state (`pending {action:'cancel'}`) can be read before the season settles.
   *
   * ANTES: the download badge and its accessible name; DURANTE: the question is open but the badge
   * and the name still name the download; DEPOIS: the second press paints `cancelando`, sends one
   * POST and a third press writes nothing.
   */
  it('S30: o badge só vira cancelando depois da confirmação, não ao abrir a pergunta', async () => {
    let cancelled = false;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const series = (): TvSeriesDetail =>
      detail({
        episodes: [
          episode({
            id: 14,
            number: 1,
            hasFile: false,
            download: cancelled ? null : watchingDownload,
            thumbUrl: null,
          }),
        ],
      });
    const cancels: string[] = [];
    renderScreen({
      '/api/v1/series/2': () => jsonResponse({ body: series() }),
      'POST /api/v1/queue/q-1/cancel': async () => {
        cancels.push('cancel');
        await gate;
        cancelled = true;
        return jsonResponse({ body: { id: 'q-1', state: 'cancelled' } });
      },
    });

    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-episode-state')).toBe('downloading'),
    );
    await waitFor(
      () => expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-focused')).toBe('true'),
      { timeout: 5_000 },
    );
    const card = (): HTMLElement => nodeOf('[data-card-id="4:1"]');
    const badge = (): string | null =>
      card().querySelector('.tv-series-status-tag')?.textContent ?? null;
    const label = (): string => (card().getAttribute('aria-label') ?? '').toLowerCase();
    const cancel = (): HTMLElement => nodeOf('[data-cancel-id="4:1"]');

    // ANTES: download sem amostra, nome acessível coerente e nada na wire.
    expect(badge()).toBe('Iniciando download');
    expect(label()).toContain('iniciando download');
    expect(label()).not.toContain('cancelando');
    expect(cancels).toHaveLength(0);
    expect(cancel().getAttribute('data-cancel-confirm')).toBe('false');

    // DURANTE: o 1º clique só abre a pergunta; o botão segue em confirmação normal.
    fireEvent.click(cancel());
    await waitFor(() => expect(cancel().getAttribute('data-cancel-confirm')).toBe('true'));
    expect(badge()).toBe('Iniciando download');
    expect(badge()).not.toBe('cancelando');
    expect(label()).not.toContain('cancelando');
    expect(cancels).toHaveLength(0);
    expect(cancel().hasAttribute('data-cancel-busy')).toBe(false);
    expect((cancel() as HTMLButtonElement).disabled).toBe(false);

    // DEPOIS: o 2º clique confirma; `pending {action:'cancel'}` pinta cancelando e bloqueia o botão.
    fireEvent.click(cancel());
    await waitFor(() => expect(cancels).toHaveLength(1), { timeout: 5_000 });
    expect(badge()).toBe('cancelando');
    expect(label()).toContain('cancelando');
    expect(cancel().getAttribute('data-cancel-busy')).toBe('true');

    // Um OK extra enquanto a escrita está na wire não gera outro POST.
    fireEvent.click(cancel());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(cancels).toHaveLength(1);

    release();
    await waitFor(() => expect(card().getAttribute('data-episode-state')).toBe('missing'));
    expect(document.querySelector('[data-cancel-id="4:1"]')).toBeNull();
  });

  it('sem pointer-events residual do cancel: nem o bloqueio do card nem a exceção do botão', () => {
    expect(cssRule(".tv-series-item[data-card-cancel-busy='true']")).toBe('');
    expect(cssRule(".tv-series-item[data-card-cancel-confirming='true']")).toBe('');
    expect(cssRule(".tv-series-item[data-card-cancel-confirming='true'] .tv-series-cancel")).toBe(
      '',
    );
    expect(seriesCss()).not.toMatch(
      /\[data-card-cancel-(?:busy|confirming)='true'\][^{]*\{[^}]*pointer-events/,
    );
  });
});

describe('<TvSeriesPage /> — os três anéis novos (T87 A11)', () => {
  it('o anel do play gira e para em movimento reduzido', () => {
    expect(cssRule('.tv-series-orb-busy')).toMatch(
      /animation:\s*tv-series-orb-busy-spin 900ms linear infinite/,
    );
    expect(seriesCss()).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.tv-series-orb-busy \{\s*animation: none;/,
    );
  });

  it('o anel do cancelar gira e para em movimento reduzido', () => {
    expect(cssRule('.tv-series-cancel-ring')).toMatch(
      /animation:\s*tv-series-ring-spin 900ms linear infinite/,
    );
    expect(seriesCss()).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.tv-series-cancel-ring,\s*\.tv-series-cancel-progress \{\s*animation: none;/,
    );
  });

  it('o aro determinado do progresso lê a custom property e continua girando', () => {
    const blocks = [...seriesCss().matchAll(/\.tv-series-cancel-progress \{([^}]*)\}/g)].map(
      (match) => match[1] ?? '',
    );
    const progress = blocks.find((block) => block.includes('--download-progress')) ?? '';
    expect(progress).toMatch(/conic-gradient\(/);
    expect(progress).toMatch(/var\(--download-progress\)/);
    expect(progress).toMatch(/var\(--tv-brand-from\b/);
    expect(progress).not.toMatch(/var\(--accent\b/);
    expect(progress).toMatch(/animation:\s*tv-series-ring-spin 900ms linear infinite/);
  });
});

describe('<TvSeriesPage /> — borda do download preenchida (frente 12)', () => {
  it('pinta a borda do cancelar com o mesmo progresso do anel, em volta arredondada', () => {
    const border = cssRule('.tv-series-cancel[data-download-progress]::before');
    expect(border).toMatch(/content:\s*''/);
    expect(border).toMatch(/position:\s*absolute/);
    expect(border).toMatch(/inset:\s*0/);
    expect(border).toMatch(/border-radius:\s*inherit/);
    expect(border).toMatch(/conic-gradient\(/);
    expect(border).toMatch(/var\(--tv-brand-from\b/);
    expect(border).not.toMatch(/var\(--accent\b/);
    expect(border).toMatch(/var\(--download-progress\)/);
    expect(border).toMatch(/mask:\s*radial-gradient/);
    // `border-image` não arredonda: a moldura é um elemento pseudo com máscara, nunca uma imagem.
    expect(seriesCss()).not.toMatch(/border-image\s*:/);
  });

  it('mantém o anel girando, o movimento reduzido e a borda única sob foco', () => {
    expect(cssRule('.tv-series-cancel-progress')).toMatch(
      /animation:\s*tv-series-ring-spin 900ms linear infinite/,
    );
    expect(seriesCss()).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.tv-series-cancel-ring,\s*\.tv-series-cancel-progress \{\s*animation: none;/,
    );
    const focused = cssRule(
      ".tv-series-cancel[data-cancel-focused='true'][data-download-progress],\n.tv-series-cancel[data-cancel-focused='true'][data-download-busy='true'],\n.tv-series-cancel[data-cancel-focused='true'][data-cancel-busy='true']",
    );
    expect(focused).toMatch(/transform:\s*scale\(1\.06\)/);
    expect(focused).toMatch(/box-shadow:\s*none/);
    expect(focused).toMatch(/outline:\s*none/);
    // A moldura é decorativa: nunca rouba o clique do próprio botão.
    expect(cssRule('.tv-series-cancel[data-download-progress]::before')).toMatch(
      /pointer-events:\s*none/,
    );
  });

  it('troca a borda para danger ao armar ou colocar o cancelamento em voo', () => {
    const danger = cssRule(
      ".tv-series-cancel[data-cancel-confirm='true'][data-download-progress]::before,\n.tv-series-cancel[data-cancel-busy='true'][data-download-progress]::before",
    );
    expect(danger).toMatch(/conic-gradient\(/);
    expect(danger).toMatch(/var\(--danger\b/);
    expect(danger).not.toMatch(/var\(--accent\b/);
  });
});

// ---------------------------------------------------------------------------
// o badge de status e o dado fresco depois de excluir (lane tv-status-tags)
// ---------------------------------------------------------------------------

describe('<TvSeriesPage /> — badge de status e dado fresco (lane tv-status-tags)', () => {
  const tagText = (): string | null =>
    nodeOf('[data-card-id="4:2"]').querySelector('.tv-series-status-tag')?.textContent ?? null;

  /**
   * The screen before and after a real delete: E02 answers playable and keeps its 25 % progress
   * until the `DELETE` is sent, and the same episode answers `no_file` with no progress afterwards.
   * The `DELETE` itself is held open so the test can look at the row *during* the write.
   */
  const renderBadgeScreen = (): { deletes: string[]; release: () => void } => {
    const series = detail();
    const deletes: string[] = [];
    let sent = false;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const removed = (): TvSeriesDetail => ({
      ...series,
      episodes: series.episodes.map((row) =>
        row.number === 2
          ? { ...row, hasFile: false, file: null, progress: null, status: 'ready' }
          : row,
      ),
    });
    stubFetch({
      ...screenHandlers(series),
      'GET /api/v1/series/2': () => jsonResponse({ body: sent ? removed() : series }),
      '/api/v1/episodes/15/playback': () =>
        jsonResponse({
          body: sent
            ? { ...playable(), mode: 'none', hash: null, file_index: null, reason: 'no_file' }
            : playable(),
        }),
      'DELETE /api/v1/series/2/episodes/4/2/file': () => {
        deletes.push('/api/v1/series/2/episodes/4/2/file');
        sent = true;
        return gate.then(() => jsonResponse({ status: 204 })) as unknown as Response;
      },
      'DELETE /api/v1/series/2/episodes/4/1/file': () => jsonResponse({ status: 204 }),
      'DELETE /api/v1/series/2?deleteFiles=false': () =>
        jsonResponse({ status: 200, body: { deletedFiles: 0 } }),
    });
    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    return { deletes, release: () => release() };
  };

  it('A5: excluir limpa progresso, playback e assistido, e o card cai para pronto para baixar', async () => {
    const view = renderBadgeScreen();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    // The playback answer lands after the card mounts: wait for the row the viewer really sees.
    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-playable')).toBe('true'),
    );

    // ANTES: E02 tem 25% assistido, é playable e o badge diz baixado.
    const watched = nodeOf('[data-card-id="4:2"]').querySelector<HTMLElement>('[data-tv-progress]');
    expect(watched?.style.width).toBe('25%');
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('aria-label')).toContain(
      '6 de 24 min assistidos',
    );
    expect(tagText()).toBe('baixado');

    // DURANTE: o delete em voo é o único estado; nada de progresso ou playback antigos.
    await armAndDelete();
    await waitFor(() => expect(view.deletes).toHaveLength(1));
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-episode-state')).toBe('removing');
    expect(tagText()).toBe('removendo');
    expect(nodeOf('[data-card-id="4:2"]').querySelector('[data-tv-progress]')).toBeNull();
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-playable')).toBe('false');
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('aria-label')).not.toContain('assistido');

    // A janela da remoção mantém o removendo; só o fechamento pinta o estado novo.
    view.release();
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));
    expect(tagText()).toBe('removendo');

    // DEPOIS: o card está pronto para baixar, sem barra, sem 18 min e sem player.
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removing')).toBe('false'), {
      timeout: REMOVAL_NOTICE_MS + 2000,
    });
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-episode-state')).toBe('missing');
    expect(tagText()).toBe('pronto para baixar');
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('aria-label')).toContain(
      'pronto para baixar',
    );
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('aria-label')).not.toMatch(
      /assistid|faltam/,
    );
    expect(nodeOf('[data-card-id="4:2"]').querySelector('[data-tv-progress]')).toBeNull();
    // No stale playback survives the delete: the row no longer offers play.
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-playable')).toBe('false');
  }, 20000);

  it('A6: o redownload depois do delete começa em 0 e não herda o percentual antigo', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    const NEW_HASH = 'fedcba9876543210fedcba9876543210fedcba98';
    const series = detail();
    let deleted = false;
    let downloading = false;
    const watches: string[] = [];

    const fresh = (): TvSeriesDetail => ({
      ...series,
      episodes: series.episodes.map((row) =>
        row.number !== 2
          ? row
          : {
              ...row,
              hasFile: false,
              file: null,
              progress: null,
              status: downloading ? 'downloading' : 'ready',
              download: downloading
                ? {
                    queueItemId: 'new-q',
                    state: 'downloading',
                    phase: 'downloading',
                    infoHash: NEW_HASH,
                    prepareError: null,
                    lastError: null,
                    jumpedAt: null,
                  }
                : null,
            },
      ),
    });

    stubFetch({
      ...screenHandlers(series),
      'GET /api/v1/series/2': () => jsonResponse({ body: deleted ? fresh() : series }),
      '/api/v1/episodes/15/playback': () =>
        jsonResponse({
          body: deleted
            ? { ...playable(), mode: 'none', hash: null, file_index: null, reason: 'no_file' }
            : playable(),
        }),
      'DELETE /api/v1/series/2/episodes/4/2/file': () => {
        deleted = true;
        return jsonResponse({ status: 204 });
      },
      'POST /api/v1/series/2/episodes/4/2/watch': () => {
        downloading = true;
        watches.push('watch');
        return jsonResponse({ status: 202, body: { queueItemId: 'new-q', playback: null } });
      },
    });

    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(focusedCardId()).toBe('4:2'));
    await armAndDelete();
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removal')).toBe('true'));
    await waitFor(() => expect(wrapOf('4:2').getAttribute('data-removing')).toBe('false'), {
      timeout: REMOVAL_NOTICE_MS + 2000,
    });
    expect(tagText()).toBe('pronto para baixar');
    expect(nodeOf('[data-card-id="4:2"]').querySelector('[data-tv-progress]')).toBeNull();

    // O novo download: sem amostra ainda, o card diz Iniciando download — nada do 25%/42% antigo.
    fireEvent.click(nodeOf('[data-download-id="4:2"]'));
    await waitFor(() => expect(watches).toHaveLength(1));
    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:2"]').getAttribute('data-episode-state')).toBe('downloading'),
    );
    expect(tagText()).toBe('Iniciando download');
    expect(tagText()).not.toBe('processando');
    expect(nodeOf('[data-card-id="4:2"]').getAttribute('aria-label')).not.toMatch(/42%|baixado/);

    // O primeiro sample do torrent novo é 0%: o badge começa em 0.
    await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
    const stream = FakeEventSource.instances[0] as FakeEventSource;
    const row = queueRow({
      id: 'new-q',
      episodes: [2],
      state: 'downloading',
      phase: 'downloading',
      source: { infoHash: NEW_HASH } as QueueItemDTO['source'],
    });
    stream.emit('queue', queueFrame([row]));
    stream.emit('progress', {
      topic: 'download.progress',
      seq: 1,
      receivedAt: '2026-11-14T12:00:00.000Z',
      payload: {
        source: 'transmission',
        sampledAt: '2026-11-14T12:00:00.000Z',
        count: 1,
        torrents: [
          {
            infoHash: NEW_HASH,
            name: 'Tokyo Revengers S04E02.mkv',
            percent: 0,
            rateDownload: 1000,
            rateUpload: 0,
            etaSeconds: null,
            status: 4,
            leftBytes: 1000,
            totalBytes: 1000,
            downloadedBytes: 0,
            downloadDir: '/animes/Tokyo Revengers',
            error: 0,
            errorString: '',
          },
        ],
      },
    });
    await waitFor(() => expect(tagText()).toBe('baixando 0%'));
    expect(
      (nodeOf('[data-card-id="4:2"]').getAttribute('aria-label') ?? '').toLowerCase(),
    ).toContain('baixando 0%');
    expect(nodeOf('[data-card-id="4:2"]').querySelector('[data-tv-progress]')).toBeNull();
  }, 20000);

  it('A7: o badge pinta só tokens do tema e para o movimento em reduced motion', () => {
    const rule = cssRule('.tv-series-status-tag');
    expect(rule).toMatch(/background:\s*var\(--/);
    expect(rule).toMatch(/color:\s*var\(--/);
    expect(rule).toMatch(/font-size:\s*1[4-9]px/);
    for (const tone of ['danger', 'progress', 'soon', 'success', 'neutral']) {
      expect(cssRule(`.tv-series-status-tag[data-tone='${tone}']`)).toMatch(/var\(--/);
    }
    expect(seriesCss()).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.tv-series-status-tag \{\s*transition: none;/,
    );
  });
});

// ---------------------------------------------------------------------------
// spec 10 — a temporada é re-lida no frame terminal, sem pageshow e sem polling
// ---------------------------------------------------------------------------

describe('<TvSeriesPage /> — re-leitura da temporada no fim do download', () => {
  it('rele a temporada uma vez por transição terminal, sem pageshow nem visibilitychange', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);

    const downloading = detail({
      episodes: [
        episode({
          id: 14,
          number: 1,
          hasFile: false,
          progress: null,
          thumbUrl: null,
          status: 'downloading',
          download: {
            queueItemId: 'q-1',
            state: 'downloading',
            phase: 'downloading',
            infoHash: HASH.toLowerCase(),
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        }),
        episode({
          id: 15,
          number: 2,
          hasFile: false,
          progress: null,
          thumbUrl: null,
          download: null,
        }),
      ],
    });
    const imported = (): TvSeriesDetail => ({
      ...downloading,
      episodes: downloading.episodes.map((row) =>
        row.number !== 1
          ? row
          : {
              ...row,
              hasFile: true,
              status: 'imported',
              // Spec 58: the api's fresh DTO carries the persisted verdict ready.
              playback: { state: 'ready', reason: null },
              download: {
                ...(row.download as NonNullable<TvEpisode['download']>),
                state: 'imported',
                phase: 'imported',
              },
            },
      ),
    });

    let reads = 0;
    let watches = 0;
    let switched = false;
    let resolveRead: (() => void) | null = null;
    stubFetch({
      '/api/v1/series/2': () => {
        reads += 1;
        if (switched)
          return new Promise<Response>((resolve) => {
            resolveRead = () => resolve(jsonResponse({ body: imported() }));
          });
        return Promise.resolve(jsonResponse({ body: downloading }));
      },
      '/api/v1/episodes/14/playback': () =>
        jsonResponse({
          body: switched
            ? playable()
            : { ...playable(), mode: 'none', hash: null, file_index: null, reason: 'no_download' },
        }),
      'POST /api/v1/series/2/episodes/4/2/watch': () => {
        watches += 1;
        return jsonResponse({ status: 202, body: { queueItemId: 'q-2', playback: null } });
      },
      '/api/v1/series/2/episodes/4/2/download': () =>
        jsonResponse({ status: 404, body: { error: 'no_download' } }),
    });

    render(
      <MemoryRouter initialEntries={['/series/2']}>
        <Routes>
          <Route path="/series/:id" element={<TvSeriesPage />} />
          <Route path="/play" element={<PlayProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    // ANTES: the first read is the stale one, and the card really shows a cancelable download.
    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-episode-state')).toBe('downloading'),
    );
    await waitFor(() => expect(reads).toBe(1));
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-playable')).toBe('false');
    expect(document.querySelector('[data-cancel-id="4:1"]')).not.toBeNull();

    // The POST is accepted; the screen's own sync list re-read happens before we switch the answer.
    fireEvent.click(nodeOf('[data-download-id="4:2"]'));
    await waitFor(() => expect(watches).toBe(1));
    await waitFor(() => expect(reads).toBe(2));
    switched = true;

    const stream = onlyStream();
    expect(stream.url).toBe('/api/v1/queue/stream');
    await act(async () => {
      stream.emit('hub', { state: 'live', attempts: 0 });
      stream.emit('progress', progressFrame(42, 600));
      stream.emit(
        'queue',
        queueFrame([
          queueRow({
            id: 'q-1',
            state: 'downloading',
            source: { infoHash: HASH.toLowerCase() } as QueueItemDTO['source'],
          }),
        ]),
      );
    });
    // DURANTE: the ring is really up, and the api would already answer `imported` — but nothing has
    // asked it again, and no page event has been dispatched.
    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"] [data-tv-orb]').getAttribute('data-ring-percent')).toBe(
        '42',
      ),
    );
    expect(reads).toBe(2);
    expect(document.querySelector('[data-cancel-id="4:1"]')).not.toBeNull();

    const terminalFrame = (revision: number) =>
      queueFrame(
        [
          queueRow({
            id: 'q-1',
            state: 'imported',
            files: [queueFile(1)],
            source: { infoHash: HASH.toLowerCase() } as QueueItemDTO['source'],
          }),
        ],
        revision,
      );

    await act(async () => {
      stream.emit('queue', terminalFrame(2));
    });
    await waitFor(() => expect(reads).toBe(3));

    // Repeating the same transition (and a stale revision) must not become a poll: the extra read is
    // owed once per id+state, not once per frame. The deferred read keeps the stream mounted so the
    // assertion measures dedupe, not an unsubscription.
    await act(async () => {
      stream.emit('queue', terminalFrame(2));
      stream.emit('queue', terminalFrame(3));
      stream.emit('queue', terminalFrame(4));
      stream.emit('queue', terminalFrame(1));
    });
    expect(reads).toBe(3);
    expect(document.querySelector('[data-cancel-id="4:1"]')).not.toBeNull();

    await act(async () => {
      resolveRead?.();
    });
    // DEPOIS: the fresh DTO paints the card; the cancel corner and the percent ring are gone.
    await waitFor(() =>
      expect(nodeOf('[data-card-id="4:1"]').getAttribute('data-playable')).toBe('true'),
    );
    expect(document.querySelector('[data-cancel-id="4:1"]')).toBeNull();
    // No download orb and no 42% share: a plain progress orb may still paint the watched ring.
    const afterOrb = nodeOf('[data-card-id="4:1"] [data-tv-orb]');
    expect(afterOrb.getAttribute('data-tv-orb')).not.toBe('download');
    expect(afterOrb.getAttribute('data-ring-percent')).not.toBe('42');
    expect(nodeOf('[data-card-id="4:1"]').getAttribute('aria-label') ?? '').not.toMatch(
      /baixando 42%/,
    );
    expect(reads).toBe(3);
    expect(watches).toBe(1);
  }, 20000);
});

// ---------------------------------------------------------------------------
// a barra acima da tela (run anime-tracker-ui-v3)
// ---------------------------------------------------------------------------

/**
 * O contrato novo do run: a barra superior é a última linha da tela, não uma decoração.
 *
 * Antes disto o mapa de stops da série tinha `up: null` na linha da seta de voltar, e o anel
 * clampava ali: um controle remoto não tinha caminho nenhum até «Biblioteca»/«Lançamentos»/«Buscar».
 * O teste monta a barra de verdade ao lado da tela — o mesmo par que o `TvDetailShell` monta — e
 * mede os três pontos da transição.
 */
describe('<TvSeriesPage /> — a barra superior', () => {
  const renderWithBar = (): void => {
    const series = detail();
    stubFetch({
      [`/api/v1/series/${series.id}`]: () => jsonResponse({ body: series }),
      ...playbackHandlers(series),
    });
    render(
      <MemoryRouter initialEntries={[`/series/${series.id}`]}>
        <TvStageProvider>
          <TvTopNav onPick={() => undefined} />
          <Routes>
            <Route path="/series/:id" element={<TvSeriesPage />} />
          </Routes>
        </TvStageProvider>
      </MemoryRouter>,
    );
  };

  const backButton = (): HTMLElement => {
    const node = document.querySelector<HTMLElement>('[data-card-id="back"]');
    if (node === null) throw new Error('a seta de voltar não foi pintada');
    return node;
  };

  /** O stop que a tela mantém pintado (`data-focused`), mesmo com o foco do browser na barra. */
  const ringCardId = (): string | null =>
    document.querySelector('[data-card-id][data-focused="true"]')?.getAttribute('data-card-id') ??
    null;

  it('↑ na seta de voltar entrega o anel à barra; ↓ devolve à mesma linha', async () => {
    renderWithBar();
    await waitFor(() => expect(focusedCardId()).not.toBeNull());

    const library = screen.getByRole('button', { name: 'Biblioteca' });

    // O caminho até a seta de voltar: topo da temporada, ← para as fichas, ↑ para a seta.
    await focusChip('situation:monitor');
    press('ArrowUp');
    await waitFor(() => expect(focusedCardId()).toBe('back'));

    // ANTES: o anel está na seta de voltar e a barra está pintada, sem o foco.
    expect(document.activeElement).toBe(backButton());
    expect(library.getAttribute('data-item-id')).toBe('library');
    expect(document.activeElement).not.toBe(library);

    // DURANTE: a seta de voltar não é um controle que age — ↑ só entrega o anel.
    press('ArrowUp');
    await waitFor(() => expect(document.activeElement).toBe(library));

    // DEPOIS: a barra tem o foco (primeiro item) e a tela guarda o stop de onde veio — sem pintar
    // nenhum controle da tela enquanto a barra é dona do anel (run anime-tracker-ui-v8, defeito 3).
    expect(screen.getByRole('button', { name: 'Buscar' })).toBeTruthy();
    expect(ringCardId()).toBeNull();
    expect(document.querySelector('[data-tv-series]')?.contains(document.activeElement)).toBe(
      false,
    );

    // E ↓ devolve o anel à mesma linha da tela, não à temporada. A tecla nasce no item da barra,
    // que é quem tem o foco do browser (um keydown no window seria do anel, não da barra).
    fireEvent.keyDown(library, { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement).toBe(backButton()));
    expect(ringCardId()).toBe('back');
  });

  it('↑ não é capturado quando a barra já tem o foco (cada navegação responde pelo seu)', async () => {
    renderWithBar();
    await waitFor(() => expect(focusedCardId()).not.toBeNull());

    const library = screen.getByRole('button', { name: 'Biblioteca' });
    library.focus();
    fireEvent.keyDown(library, { key: 'ArrowUp' });

    // A barra não tem linha acima: a tecla morre nela, e a tela não rouba o foco de volta.
    await waitFor(() => expect(document.activeElement).toBe(library));
    expect(ringCardId()).toBe('4:2');
  });

  /**
   * O seam da temporada (run anime-tracker-ui-v6, defeito 4): no EP1 — a primeira linha da lista —
   * `↑` entrega o anel à barra, como a home faz na primeira fileira. Antes disto o mapa de stops
   * não tinha `up` na linha dos episódios e a tecla clampava no primeiro still; o controle remoto
   * só alcançava a barra pela seta de voltar.
   *
   * Medido nos três pontos, com asserção positiva e negativa:
   * ANTES   — EP1 pintado como focado e segurando o foco do browser; barra clara.
   * DURANTE — a tecla no EP1 solta o foco do episódio (nenhum episódio é `document.activeElement`).
   * DEPOIS  — «Biblioteca» (primeiro item) com o foco, e o handler da barra ativo (`→` anda nela);
   *           `↓` devolve o anel ao EP1, o stop que a tela guardou.
   */
  it('EP1 + ↑ entrega o anel à barra; ↓ devolve ao EP1', async () => {
    renderWithBar();
    await waitFor(() => expect(focusedCardId()).not.toBeNull());

    const episodeCard = (id: string): HTMLElement => {
      const node = document.querySelector<HTMLElement>(`[data-card-id="${id}"]`);
      if (node === null) throw new Error(`o episódio ${id} não foi pintado`);
      return node;
    };
    const library = screen.getByRole('button', { name: 'Biblioteca' });

    // ANTES: o anel desce até o EP1; a barra está pintada e sem o foco.
    for (let step = 0; step < 8 && focusedCardId() !== '4:1'; step += 1) {
      press('ArrowUp');
      await waitFor(() => expect(focusedCardId()).not.toBeNull());
    }
    expect(focusedCardId()).toBe('4:1');
    expect(document.activeElement).toBe(episodeCard('4:1'));
    expect(episodeCard('4:1').getAttribute('data-focused')).toBe('true');
    expect(document.activeElement?.hasAttribute('data-tv-topnav-item')).toBe(false);
    expect(document.activeElement).not.toBe(library);

    // DURANTE: ↑ no EP1 solta o foco do episódio — nenhum episódio continua sendo o foco.
    press('ArrowUp');
    await waitFor(() => expect(document.activeElement).toBe(library));
    expect(document.activeElement?.getAttribute('data-card-id')).toBeNull();
    expect(document.querySelector('[data-tv-series]')?.contains(document.activeElement)).toBe(
      false,
    );

    // DEPOIS: o primeiro item da barra tem o foco, com o destino que ele carrega.
    expect(library.getAttribute('data-item-id')).toBe('library');
    expect(document.activeElement?.hasAttribute('data-tv-topnav-item')).toBe(true);
    expect(document.activeElement?.getAttribute('data-card-id')).toBeNull();

    // E ↓ devolve o anel ao EP1, a linha que a tela guardou para o viewer — é o handler da barra
    // respondendo (o `↓` da barra é quem entrega o anel de volta).
    fireEvent.keyDown(library, { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement).toBe(episodeCard('4:1')));
    expect(episodeCard('4:1').getAttribute('data-focused')).toBe('true');
    expect(document.activeElement?.hasAttribute('data-tv-topnav-item')).toBe(false);
  });

  it('↑ no EP2 continua andando a lista e não entrega a barra', async () => {
    renderWithBar();
    await waitFor(() => expect(focusedCardId()).toBe('4:2'));

    const library = screen.getByRole('button', { name: 'Biblioteca' });

    // EP2 é a primeira linha visível da temporada, não a primeira do stop map: ↑ anda a lista.
    press('ArrowUp');
    await waitFor(() => expect(focusedCardId()).toBe('4:1'));
    expect(document.activeElement?.getAttribute('data-card-id')).toBe('4:1');
    expect(document.activeElement).not.toBe(library);
    expect(document.querySelector('[data-tv-topnav-item]:focus')).toBeNull();

    // E o EP1, uma tecla depois, entrega: o seam depende do stop, não da ordem dos testes.
    press('ArrowUp');
    await waitFor(() => expect(document.activeElement).toBe(library));
  });

  /**
   * A navegação é dona das teclas que nascem nela (run anime-tracker-ui-v6, achado da F2): com a
   * barra focada, `→` era engolido pela gramática da temporada (`useRowSubfocus.enterCorner` lia a
   * tecla sem a guarda `isInRail` que o `useRingKeys` já tinha): o item da barra não andava e o
   * canto «Excluir» do EP1 era armado **sem o foco visível na tela**, um segundo estado pintado que
   * o viewer não pediu. Medido nos três pontos, positiva e negativa:
   *
   * ANTES   — «Biblioteca» focada; nenhum canto de ação pintado.
   * DURANTE — `→` na barra: o item não pode continuar em «Biblioteca» (negativa) e o caminho
   *           `→` da temporada não pode armar o `Excluir` do EP1 (negativa).
   * DEPOIS  — «Lançamentos» focada (positiva) e nenhum `data-delete-focused="true"` na tela.
   */
  it('→ na barra anda na barra e não arma o Excluir do EP1', async () => {
    renderWithBar();
    await waitFor(() => expect(focusedCardId()).not.toBeNull());

    const library = screen.getByRole('button', { name: 'Biblioteca' });
    const season = screen.getByRole('button', { name: 'Lançamentos' });
    const deleteCorner = (): Element | null =>
      document.querySelector('[data-delete-focused="true"]');

    for (let step = 0; step < 8 && focusedCardId() !== '4:1'; step += 1) {
      press('ArrowUp');
      await waitFor(() => expect(focusedCardId()).not.toBeNull());
    }
    expect(focusedCardId()).toBe('4:1');
    press('ArrowUp');
    await waitFor(() => expect(document.activeElement).toBe(library));

    // ANTES: a barra tem o foco e a temporada não pintou nenhum canto de ação.
    expect(deleteCorner()).toBeNull();
    expect(document.activeElement?.hasAttribute('data-tv-topnav-item')).toBe(true);

    // DURANTE: → é da barra; não pode ficar preso e não pode armar o canto do episódio.
    fireEvent.keyDown(library, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(season));
    expect(document.activeElement).not.toBe(library);
    expect(deleteCorner()).toBeNull();

    // DEPOIS: a barra anda e a temporada continua com o stop guardado, sem canto armado.
    expect(season.getAttribute('data-item-id')).toBe('season');
    expect(document.activeElement?.getAttribute('data-tv-topnav-item')).toBe('true');
    expect(document.activeElement?.getAttribute('data-card-id')).toBeNull();
    expect(document.querySelector('[data-tv-series]')?.contains(document.activeElement)).toBe(
      false,
    );
  });
});

/**
 * Run anime-tracker-ui-v8, defeito 3: a tela de detalhes consome o `ringOwner`. Com a barra dona do
 * anel, a lista de episódios, as chips e o voltar não pintam nada — o item do menu é o único
 * selecionado. A regra é do v7 (shelf-only) e passa a valer aqui também.
 */
describe('o dono do anel na tela da série (run anime-tracker-ui-v8, defeito 3)', () => {
  it('com a barra dona do anel, nenhum controle da tela pinta seleção', async () => {
    renderPageWithBar();
    await waitFor(() =>
      expect(document.querySelectorAll('.tv-series-item').length).toBeGreaterThan(0),
    );

    // NEGATIVO: a lista, as chips e o voltar não pintam.
    expect(document.querySelectorAll('[data-tv-card][data-focused="true"]').length).toBe(0);
    expect(document.querySelector('[data-tv-card][data-focused="true"]')).toBeNull();
  });
});

describe('spec 83 — pull-to-refresh da série', () => {
  it('refaz a leitura da série ao soltar o gesto', async () => {
    setMobileViewportForPullRefresh();
    const series = detail();
    let reads = 0;
    stubFetch({
      [`/api/v1/series/${series.id}`]: () => {
        reads += 1;
        return jsonResponse({ body: series });
      },
      ...playbackHandlers(series),
    });
    render(
      <MemoryRouter initialEntries={[`/series/${series.id}`]}>
        <TvRefreshProvider>
          <Routes>
            <Route path="/series/:id" element={<TvSeriesPage />} />
            <Route path="/play" element={<PlayProbe />} />
          </Routes>
        </TvRefreshProvider>
      </MemoryRouter>,
    );
    const region = await screen.findByRole('region', { name: 'Série na TV' });
    await waitFor(() => expect(reads).toBe(1));

    pullToRefreshForTests(region);

    await waitFor(() => expect(reads).toBe(2));
  });
});
