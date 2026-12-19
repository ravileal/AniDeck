import fs from 'node:fs';
import path from 'node:path';
import type { Page, Request, Route } from '@playwright/test';

/**
 * The api the visual contract runs against: recorded fixtures, served by URL, with no real request
 * ever leaving the browser.
 *
 * The fixture files are real captures (`tests/visual/fixtures/`, taken from the sandbox at
 * `127.0.0.1:8481`), so the screens draw the same number of cards — and therefore the same grid —
 * as the sandbox did on the day they were taken. Which fixture answers which URL is a fixed table:
 * a fixture that is missing never falls back to the network, it answers the empty shape the screen
 * can already draw, because a test that reaches the real api is a test that fails when the sandbox
 * is down and passes when it is not.
 *
 * The queue is the one screen whose rows arrive on SSE, not on a read: `/api/v1/queue/stream` is
 * served as one `queue` frame with the recorded rows, followed by `retry: 60000` so the browser
 * does not reopen the stream mid-measurement.
 *
 * `/api/v1/metadata/season` is the one answer that carries transport metadata the screen reads: the
 * lazy «Lançamentos» wall walks pages while `x-season-has-next` says the cour continues, and the
 * sandbox's cour holds 5 000 entries (AniList's own count), so the stub answers the recorded page
 * and *stops* — `x-season-has-next: false`. The payload is the capture verbatim; only the paging
 * verdict is pinned, because an endless cour is a wall that never stops painting.
 */

const FIXTURES = path.join(__dirname, 'fixtures');

interface SeriesRow {
  id: number;
}

type Json = Record<string, unknown>;

const readFixture = <T>(name: string): T =>
  JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8')) as T;

const series = readFixture<SeriesRow[]>('series.json');
const detail = readFixture<Json>('series-detail.json');
const season = readFixture<Json[]>('season.json');
const queue = readFixture<Json[]>('queue.json');
const scoring = readFixture<Json>('scoring.json');
const seriesScoring = readFixture<Json>('series-scoring.json');
const preview = readFixture<Json>('anilist-16498.json');
const search = readFixture<Json[]>('metadata-search.json');
const playback = readFixture<Record<string, Json>>('episode-playback.json');
const logsPage = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../../apps/web/src/tv/logs/__fixtures__/logs-page.json'),
    'utf8',
  ),
) as Json;
const LOGS_STATUS = {
  live: true,
  uptime_s: 15120,
  version: '1.0.0-visual',
  checked_at: '2026-12-18T17:12:20.000Z',
};
const LOGS_EXPORT = logsPage['logs']
  .map((entry) => {
    const row = entry as Json;
    return `[${String(row['ts'])}] [${String(row['module']).toUpperCase()}] ${String(row['level']).toUpperCase()} ${String(row['message'])}`;
  })
  .join('\n');
const seriesById = new Map(series.map((row) => [row.id, row]));

/**
 * The rows `POST /api/v1/series` created, by AniList id.
 *
 * The write answers the row it created — that `id` is what the previews route to, so a stub that
 * answered the library list here measured a screen navigating to `/tv/series/undefined`. One row
 * per entry, kept in `seriesById` so the screen the write opens can read it back.
 */
const createdByAnilist = new Map<number, Json>();

function createdSeries(body: Json | null): Json {
  const anilistId = Number(body?.['anilistId'] ?? 0);
  const known = createdByAnilist.get(anilistId);
  if (known !== undefined) return known;
  const id = series.length + 1;
  const row: Json = {
    ...(series[0] ?? {}),
    id,
    anilistId,
    titleRomaji: `AniList ${String(anilistId)}`,
    episodes: [],
    relations: [],
  };
  createdByAnilist.set(anilistId, row);
  seriesById.set(id, row as unknown as SeriesRow);
  return row;
}

/** The JSON body of a write, or `null` when there is none (a GET, a form). */
function postedBody(request: Request): Json | null {
  try {
    return (request.postDataJSON() ?? null) as Json | null;
  } catch {
    return null;
  }
}

/** The one AniList entry the fixtures carry, and the id every `/anilist/:id` screen opens. */
const PREVIEW_ANILIST_ID = 16498;

/** The one series whose detail, scoring and playback were recorded. */
const DETAIL_SERIES_ID = 2;

/** The shell's `GET /config`; the chips in the rail's footer read these three facts. */
const CONFIG: Json = {
  libraryPath: '/animes',
  downloadsPath: '/downloads',
  hubUrl: 'http://127.0.0.1:8787',
  importMode: 'hardlink',
  version: '1.0.0-visual',
  indexers: ['animetosho'],
};

/** One SSE frame. */
const frame = (event: string, data: unknown): string =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * A snapshot the client accepts, then a 60 s reconnect delay.
 *
 * Without the `retry` the fulfilled response ends the stream and `EventSource` reopens it three
 * seconds later, which repaints the connection state while the measurement is running.
 */
const QUEUE_STREAM =
  'retry: 60000\n\n' +
  frame('ready', {}) +
  frame('hub', { state: 'live' }) +
  frame('queue', {
    revision: 1,
    generatedAt: '2026-11-27T17:05:00.000Z',
    count: queue.length,
    items: queue,
  });

const LOGS_STREAM =
  'retry: 60000\n\n' +
  frame('ready', { cursor: 1006 }) +
  frame('log', {
    id: 1007,
    ts: '2026-12-18T17:12:21.000Z',
    received_at: '2026-12-18T17:12:21.050Z',
    service: 'anideck',
    module: 'system',
    level: 'info',
    message: 'log ao vivo de teste visual',
    trace_id: null,
    container: null,
    attrs: {},
  });

const json = (route: Route, body: unknown, headers: Record<string, string> = {}): Promise<void> =>
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers,
    body: JSON.stringify(body),
  });

/** One row of the table: the body plus the two things a route can also carry. */
interface Answer {
  body: unknown;
  /** Response headers the client reads — only the season's paging verdict does. */
  headers?: Record<string, string>;
  /** Non-200, for the paths whose honest answer is "not found". */
  status?: number;
}

/**
 * The answer for one api path, or `undefined` when the path is not in the table.
 *
 * `detail` is the only recorded series with episodes; every other id answers its library row with
 * an empty episode list, which is the shape the contract allows and the one the card already knows
 * how to draw. Without it the library's per-series reads crash on `episodes` not being iterable.
 */
function apiAnswer(pathname: string, method: string, body: Json | null): Answer | undefined {
  if (pathname === '/api/v1/series') {
    return { body: method === 'POST' ? createdSeries(body) : series };
  }
  if (pathname === `/api/v1/series/${String(DETAIL_SERIES_ID)}`) return { body: detail };
  if (pathname === '/api/v1/scoring') return { body: scoring };
  if (pathname === `/api/v1/series/${String(DETAIL_SERIES_ID)}/scoring`) {
    return { body: seriesScoring };
  }
  if (pathname === '/api/v1/metadata/season') {
    return { body: season, headers: { 'x-season-page': '1', 'x-season-has-next': 'false' } };
  }
  if (pathname === '/api/v1/metadata/search') return { body: search };
  if (pathname === '/api/v1/queue') return { body: queue };
  if (pathname === '/api/v1/logs') return { body: logsPage };
  if (pathname === '/api/v1/logs/status') return { body: LOGS_STATUS };
  if (pathname === '/api/v1/logs/export') {
    return {
      body: LOGS_EXPORT,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    };
  }
  if (pathname === '/api/v1/queue/swaps') return { body: [] };
  if (pathname === '/api/v1/queue/files') return { body: [] };

  const previewMatch = /^\/api\/v1\/metadata\/anilist\/(\d+)$/.exec(pathname);
  if (previewMatch !== null) {
    // AniList does not know an id outside the capture: the screen's own 404 branch is the honest
    // answer, never an empty object it would half-paint.
    return Number(previewMatch[1]) === PREVIEW_ANILIST_ID
      ? { body: preview }
      : { body: { error: 'not_found' }, status: 404 };
  }

  const playbackMatch = /^\/api\/v1\/episodes\/(\d+)\/playback$/.exec(pathname);
  if (playbackMatch !== null) {
    const answer = playback[playbackMatch[1] ?? ''];
    return answer === undefined ? { body: { error: 'not_found' }, status: 404 } : { body: answer };
  }

  const detailMatch = /^\/api\/v1\/series\/(\d+)$/.exec(pathname);
  if (detailMatch !== null) {
    const row = seriesById.get(Number(detailMatch[1]));
    return row === undefined
      ? { body: { items: [] } }
      : { body: { ...row, episodes: [], relations: [] } };
  }

  // An episode list is an array on the wire; a `{items: []}` here would crash the TV's `for…of`.
  if (/^\/api\/v1\/series\/\d+\/episodes$/.test(pathname)) return { body: [] };

  return undefined;
}

/**
 * Installs the stub on one page.
 *
 * Registered order matters: Playwright matches routes last-in-first-out, so the catch-all goes
 * first and every handler installed after it takes precedence. The catch-all is what makes "no real
 * request" true — the only origin allowed to answer is the dev server itself (Vite's own modules),
 * and the anilist CDN the fixtures point at is aborted, so a poster never depends on the network.
 */
export async function stubApi(page: Page): Promise<void> {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return url.hostname === 'localhost' ? route.continue() : route.abort();
  });

  await page.route('**/api/v1/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/v1/queue/stream') {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        headers: { 'cache-control': 'no-cache' },
        body: QUEUE_STREAM,
      });
    }
    if (pathname === '/api/v1/logs/stream') {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        headers: { 'cache-control': 'no-cache', 'x-accel-buffering': 'no' },
        body: LOGS_STREAM,
      });
    }
    const answer = apiAnswer(pathname, route.request().method(), postedBody(route.request()));
    if (answer === undefined) return json(route, { items: [] });
    if (pathname === '/api/v1/logs/export') {
      return route.fulfill({
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'content-disposition': 'attachment; filename="anideck-logs.log"',
          'cache-control': 'no-store',
        },
        body: String(answer.body),
      });
    }
    if (answer.status !== undefined) {
      return route.fulfill({
        status: answer.status,
        contentType: 'application/json',
        headers: answer.headers ?? {},
        body: JSON.stringify(answer.body),
      });
    }
    return json(route, answer.body, answer.headers ?? {});
  });

  await page.route('**/config', (route) => json(route, CONFIG));
}
