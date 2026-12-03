import { expect, test } from '@playwright/test';
import { assertScreenGraph } from '../assert';
import { measurePlay, readPlayGraph, settle, snapshot } from './screen';
import { openPlay, preparePlay } from './stream';

/**
 * `/tv/play` with the player actually mounted — the one TV screen the arrow-key contract could not
 * reach before, because the player is a live HLS stream from another origin.
 *
 * The stream is local (`./stream.ts`): the recorded `/playback` answer with its base rewritten to
 * the dev server, plus a 6 s, 128×72 mpegts rendition (47 KB) served from `./hls/` by route
 * interception. Nothing leaves the machine, nothing depends on `192.168.1.12:8498`, and the player
 * is the real bundled library — not a stub.
 *
 * The four measurements are the ones the screen promises:
 *
 * 1. the opening state (and that it is the same on a second document);
 * 2. every arrow from every stop, judged by `../graph.ts`'s spatial oracle and ratcheted by
 *    `../assert.ts` against `../graph/tv-play-player.json`;
 * 3. `Enter` on the play/pause control really toggles the `<video>` (playing, time advances,
 *    pausing again);
 * 4. `Voltar` (Esc and webOS' 461) leaves the player for the series route it came from.
 */

test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

/** The fixture clip is 6 s long; the <video> duration is the proof it was decoded. */
const CLIP_SECONDS = 6;

test('/tv/play abre sempre no mesmo estado, e a primeira seta entrega o anel à barra', async ({
  page,
}) => {
  await preparePlay(page);

  await openPlay(page);
  const first = await snapshot(page);
  await openPlay(page);
  const second = await snapshot(page);

  // The player paints its chrome but takes no focus: the route mounts it and nothing calls
  // `focus()`. Pinned as it is — the day the screen focuses a stop, this is the line that moves.
  expect(first.id).toBe(second.id);
  expect(first.id).toBeNull();

  // The first ↓ is what hands the ring over, and it always lands on the progress bar.
  await page.keyboard.press('ArrowDown');
  await settle(page);
  expect((await snapshot(page)).id).toBe('pl-seek');
});

test('/tv/play leva cada seta ao vizinho espacial dos controles do player', async ({ page }) => {
  test.setTimeout(900_000);
  await preparePlay(page);

  const { graph, problems } = await measurePlay(page, readPlayGraph());
  assertScreenGraph(graph, problems);

  process.stdout.write(
    `tv-nav: ${graph.screen} — ${String(graph.nodes.length)} controls, ${String(graph.edges.length)} movements, ${String(graph.terminals.length)} terminals, ${String(graph.knownViolations.length)} known violation(s)\n`,
  );
});

test('/tv/play alterna a reprodução com Enter no controle do meio', async ({ page }) => {
  await preparePlay(page);
  await openPlay(page);

  // body → ↓ (progress bar) → ↓ ("voltar 10 s", the row's first stop) → → (play/pause).
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowRight'] as const) {
    await page.keyboard.press(key);
    await settle(page);
  }
  expect((await snapshot(page)).id).toBe('pl-play');

  const video = page.locator('video');
  const state = () =>
    page.evaluate(() => {
      const element = document.querySelector('video');
      return {
        paused: element?.paused ?? true,
        time: element?.currentTime ?? 0,
        label: document.querySelector('#pl-play')?.getAttribute('aria-label') ?? '',
      };
    });

  const before = await state();
  expect(before.paused).toBe(true);
  expect(before.label).toBe('Reproduzir');

  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('video')?.paused === false);
  await expect(page.locator('#pl-play')).toHaveAttribute('aria-label', 'Pausar');

  const start = (await state()).time;
  await page.waitForFunction(
    (from) => (document.querySelector('video')?.currentTime ?? 0) > from + 0.4,
    start,
    { timeout: 10_000 },
  );

  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('video')?.paused === true);
  await expect(page.locator('#pl-play')).toHaveAttribute('aria-label', 'Reproduzir');
  const after = await state();
  expect(after.time).toBeGreaterThan(start);

  // The <video> is the recorded episode, not a placeholder: its duration is the clip's.
  expect(Number(await video.evaluate((element: HTMLVideoElement) => element.duration))).toBeCloseTo(
    CLIP_SECONDS,
    0,
  );
});

test('/tv/play sai com Voltar para a rota de onde veio', async ({ page }) => {
  await preparePlay(page);

  // The series screen is the route that pushes this one: paint it first, then open the player.
  await page.goto('/tv/series/2');
  await page.locator('[data-tv-series]').waitFor({ state: 'visible' });

  await openPlay(page);
  await page.keyboard.press('Escape');
  await page.waitForURL('**/tv/series/2');
  await expect(page.locator('[data-tv-play]')).toHaveCount(0);
  await page.locator('[data-tv-series]').waitFor({ state: 'visible' });

  // webOS delivers Voltar as keyCode 461 with no usable `key`; the route translates it to Escape.
  await openPlay(page);
  await page.evaluate(() => {
    const event = new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true });
    Object.defineProperty(event, 'keyCode', { get: () => 461 });
    window.dispatchEvent(event);
  });
  await page.waitForURL('**/tv/series/2');
  await expect(page.locator('[data-tv-play]')).toHaveCount(0);
});
