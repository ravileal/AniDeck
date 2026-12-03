import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { prepare } from '../harness';

/**
 * The stream `/tv/play` plays in this suite: the recorded `/playback` answer, with the player's
 * origin rewritten to the dev server, and an HLS rendition of the same episode served from
 * `hls/` — a 6 s, 128×72 clip (47 KB of mpegts) that no request ever leaves the machine for.
 *
 * The route only mounts the player when it receives a `/playback` answer as navigation state, so
 * the answer is installed as the entry's `history.state` before the app boots (`addInitScript`):
 * the router reads `state.usr`, exactly as it does after the series screen pushes the route. The
 * only field rewritten is `playerBaseUrl` — the library composes every URL as
 * `baseUrl + /hls/local/<ref>/…`, so pointing the base at our own origin is what makes the live
 * HLS the app would fetch from `192.168.1.12:8498` resolve to the fixture below.
 *
 * `/markers/local/<ref>` and `/api/local/subtitles` are answered with the empty shapes the player
 * already knows how to draw (no chapters, no tracks): they are not what this screen is about, and
 * a 404 there would leave the library's boot-time retries running during a measurement.
 */

/** The recorded answer the fixture set carries for episode 14 (series 2, Tokyo Revengers). */
const FIXTURE = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../../visual/fixtures/episode-playback.json'), 'utf8'),
) as Record<string, Record<string, unknown>>;

export const EPISODE_ID = 14;
export const SERIES_ID = 2;

/** The episode's answer, as the series screen hands it to the route. */
export const PLAYBACK = FIXTURE[String(EPISODE_ID)]!;

/** The route state the viewer's OK press would build (`tvPlayState`), without importing React. */
const ROUTE_STATE = {
  playback: PLAYBACK,
  title: { episode: 'T4 · EP01', series: 'Tokyo Revengers' },
  seriesId: SERIES_ID,
  episodeId: EPISODE_ID,
};

const HLS_DIR = path.join(__dirname, 'hls');

const CONTENT_TYPE: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.m2ts': 'video/mp2t',
};

/** Freezes the player's own transitions so a box is read at its settled value, not mid-fade. */
const FREEZE_MOTION = `*, *::before, *::after {
  transition-duration: 0s !important;
  transition-delay: 0s !important;
  animation-duration: 0s !important;
  animation-delay: 0s !important;
}`;

/** Installs the recorded api, the local HLS and the route state the player mounts from. */
export async function preparePlay(page: Page): Promise<void> {
  await prepare(page);

  await page.addInitScript((state) => {
    if (window.location.pathname !== '/tv/play') return;
    // `storage` is on by default: the player resumes from `liveplay.<ref>`. A position written by
    // the previous measurement would move the playhead (and, after a dozen reloads, end the file).
    try {
      window.localStorage.clear();
    } catch {
      // A document without storage (privacy mode) simply has no resume position to clear.
    }
    const playback = { ...(state.playback as object), playerBaseUrl: window.location.origin };
    window.history.replaceState({ usr: { ...state, playback }, key: 'tv-play', idx: 0 }, '');
  }, ROUTE_STATE);

  await page.route('**/api/v1/episodes/*/playback', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...PLAYBACK, playerBaseUrl: new URL(route.request().url()).origin }),
    }),
  );

  await page.route('**/hls/local/**', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    const file = path.join(HLS_DIR, name);
    const type = CONTENT_TYPE[path.extname(name)];
    if (type === undefined || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
  });

  await page.route('**/markers/local/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ duration: 6, chapters: [], intro: null, credits: null }),
    }),
  );

  await page.route('**/api/local/subtitles**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ tracks: [] }),
    }),
  );
}

/**
 * Opens `/tv/play` on a fresh document, waits until the player is really playing the fixture, then
 * pauses it.
 *
 * The pause is not cosmetic and not an assertion: the player's OSD hides and **blurs the ring**
 * after 5 s of playback (`scheduleIdle`), and that timer is a `setTimeout` a fixed clock does not
 * stop. A paused video makes the timer a no-op (`if (video.paused) return`), so the screen stays
 * the same shape for as long as a measurement takes. `currentTime > 0.15` is the proof that a
 * segment of the local HLS was actually decoded before the pause.
 */
export async function openPlay(page: Page): Promise<void> {
  await page.goto('/tv/play');
  await page.locator('#pl-seek').waitFor({ state: 'visible' });
  await page.waitForFunction(
    () => {
      const video = document.querySelector('video');
      return video !== null && video.currentTime > 0.15;
    },
    undefined,
    { timeout: 20_000 },
  );
  await page.evaluate(() => {
    document.querySelector('video')?.pause();
  });
  await page.waitForFunction(() => document.querySelector('video')?.paused === true);
  await page.addStyleTag({ content: FREEZE_MOTION });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) => {
      requestAnimationFrame(() => requestAnimationFrame(() => done()));
    });
  });
}

/** The playback state this route was mounted with, for assertions about what is being played. */
export const PLAYBACK_OF_RECORD = PLAYBACK;
