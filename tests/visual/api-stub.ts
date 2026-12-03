import fs from 'node:fs';
import path from 'node:path';
import type { Page, Route } from '@playwright/test';

/**
 * The api the visual contract runs against: recorded fixtures, served by URL, with no real request
 * ever leaving the browser.
 *
 * The fixture files are real captures (`tests/visual/fixtures/`), so the screens draw the same
 * number of cards — and therefore the same grid — as the sandbox did on the day they were taken.
 * Which fixture answers which URL is a fixed table: a fixture that is missing never falls back to
 * the network, it answers the empty shape the screen can already draw, because a test that reaches
 * the real api is a test that fails when the sandbox is down and passes when it is not.
 *
 * The queue is the one screen whose rows arrive on SSE, not on a read: `/api/v1/queue/stream` is
 * served as one `queue` frame with the recorded rows, followed by `retry: 60000` so the browser
 * does not reopen the stream mid-measurement.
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

const seriesById = new Map(series.map((row) => [row.id, row]));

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

const json = (route: Route, body: unknown): Promise<void> =>
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });

/**
 * The body for one api path, or `undefined` when the path is not in the table.
 *
 * `detail` is the only recorded series with episodes; every other id answers its library row with
 * an empty episode list, which is the shape the contract allows and the one the card already knows
 * how to draw. Without it the library's per-series reads crash on `episodes` not being iterable.
 */
function apiBody(pathname: string): unknown {
  if (pathname === '/api/v1/series') return series;
  if (pathname === '/api/v1/series/2') return detail;
  if (pathname === '/api/v1/metadata/season') return season;
  if (pathname === '/api/v1/queue') return queue;
  if (pathname === '/api/v1/queue/swaps') return [];
  if (pathname === '/api/v1/queue/files') return [];

  const detailMatch = /^\/api\/v1\/series\/(\d+)$/.exec(pathname);
  if (detailMatch !== null) {
    const row = seriesById.get(Number(detailMatch[1]));
    return row === undefined ? { items: [] } : { ...row, episodes: [], relations: [] };
  }

  // An episode list is an array on the wire; a `{items: []}` here would crash the TV's `for…of`.
  if (/^\/api\/v1\/series\/\d+\/episodes$/.test(pathname)) return [];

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
    return json(route, apiBody(pathname) ?? { items: [] });
  });

  await page.route('**/config', (route) => json(route, CONFIG));
}
