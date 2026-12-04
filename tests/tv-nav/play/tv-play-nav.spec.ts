import path from 'node:path';
import { expect, test } from '@playwright/test';
import { assertScreenGraph } from '../assert';
import { paintOf, readExitLayer, ringClip, SHOT_DIR } from './layers';
import { measurePlay, osdVisible, settle, snapshot } from './screen';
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
 * 1. the opening state (the ring on play/pause, the OSD up, and the same on a second document);
 * 2. every arrow from every stop, judged by `../graph.ts`'s spatial oracle and ratcheted by
 *    `../assert.ts` against `../graph/tv-play-player.json`;
 * 3. `Enter` on the play/pause control really toggles the `<video>` (playing, time advances,
 *    pausing again);
 * 4. `Voltar` (Esc and webOS' 461) leaves the player for the series route it came from.
 *
 * The fifth is the one this screen learned the hard way: the way out is painted *over* a player
 * whose stage is `position: fixed; z-index: 40`, so "the node exists and takes focus" was true
 * while the button was invisible under the stage. `./layers.ts` measures the compositor's answer —
 * `elementFromPoint` at the button's centre and the accent pixels of the ring in a real screenshot.
 */

test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

/** The fixture clip is 6 s long; the <video> duration is the proof it was decoded. */
const CLIP_SECONDS = 6;

test('/tv/play abre no play/pause, com o OSD à vista, e a primeira seta sobe para a barra', async ({
  page,
}) => {
  await preparePlay(page);

  await openPlay(page);
  const first = await snapshot(page);
  await openPlay(page);
  const second = await snapshot(page);

  // The route gives the ring a stop itself: the viewer never lands on a screen with no focus, and
  // the OSD is up at that instant, so the ring cannot fall on chrome the player already hid. The
  // second document proves the opening is deterministic, not a leftover of the first mount.
  expect(first.id).toBe('pl-play');
  expect(second.id).toBe(first.id);
  expect(first.box).not.toBeNull();
  expect(await osdVisible(page)).toBe(true);

  // The first ↑ is the one the old screen used to spend revealing the ring: it now walks up to
  // the progress bar.
  await page.keyboard.press('ArrowUp');
  await settle(page);
  expect((await snapshot(page)).id).toBe('pl-seek');

  // And the bar's ↓ lands on the transport nearest its band, not on the row's first button.
  await page.keyboard.press('ArrowDown');
  await settle(page);
  expect((await snapshot(page)).id).toBe('pl-mute');
});

test('/tv/play leva cada seta ao vizinho espacial dos controles do player', async ({ page }) => {
  test.setTimeout(900_000);
  await preparePlay(page);

  const { graph, problems } = await measurePlay(page);
  assertScreenGraph(graph, problems);

  process.stdout.write(
    `tv-nav: ${graph.screen} — ${String(graph.nodes.length)} controls, ${String(graph.edges.length)} movements, ${String(graph.terminals.length)} terminals, ${String(graph.knownViolations.length)} known violation(s)\n`,
  );
});

test('/tv/play alterna a reprodução com Enter no controle do meio', async ({ page }) => {
  await preparePlay(page);
  await openPlay(page);

  // The route opens on the play/pause control, so Enter works without a walk.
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

  // The library hides its OSD and blurs the ring 5 s into playback. The route keeps resetting that
  // deadline while the ring is on a stop, so past it the button is still focused and still painted.
  await page.waitForTimeout(5_200);
  expect(await osdVisible(page)).toBe(true);
  expect((await snapshot(page)).id).toBe('pl-play');
  expect((await state()).paused).toBe(false);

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

/**
 * The way out has to be the pixel the viewer sees, not just a node with a box.
 *
 * Measured the way the compositor decides it: `elementFromPoint` at the button's centre (who owns
 * that pixel) and the accent pixels of the ring in a real 1920×1080 screenshot. The pill is read
 * twice — unfocused and focused — so the count cannot pass on something else accent-coloured: with
 * the ring off, the same clip must contain none.
 */
test('/tv/play: o botão Sair fica por cima do player e o anel de foco acende', async ({ page }) => {
  await preparePlay(page);
  await openPlay(page);

  const before = await readExitLayer(page);
  expect(before.painted, 'o botão Sair não foi pintado').toBe(true);
  expect(before.box).not.toBeNull();
  const box = before.box!;

  // Who wins the centre of the button. Before the fix this was `.pl-title`: the player's stage
  // paints at `z-index: 40`, the route's chrome at `1`, and the taller layer owns the pixel.
  const hit = before.at ?? { id: '', tag: 'nothing', className: '—', isExit: false };
  expect(
    hit.isExit,
    `o centro do botão Sair [${String(box.x + box.width / 2)}, ${String(
      box.y + box.height / 2,
    )}] pertence a "${hit.tag}${hit.id === '' ? '' : `#${hit.id}`}" (${hit.className}), não ao botão`,
  ).toBe(true);

  // The unfocused control: the clip is the pill and the 12 px around it, and nothing there is
  // accent-coloured. This is the control for the count below.
  const ring = ringClip(box);
  const unfocused = await paintOf(page, ring, {
    file: path.join(SHOT_DIR, 'exit-unfocused.png'),
  });
  expect(unfocused.accent, 'a pílula sem foco não devia ter pixels de acento').toBe(0);

  // The real remote path to the stop: ↑ from play/pause lands on the bar, the bar's ↑ on the exit.
  await page.keyboard.press('ArrowUp');
  await settle(page);
  expect((await snapshot(page)).id).toBe('pl-seek');
  await page.keyboard.press('ArrowUp');
  await settle(page);
  expect((await snapshot(page)).id).toBe('tv-play-exit');

  const focused = await readExitLayer(page);
  expect(focused.outline.style).toBe('solid');
  expect(focused.outline.width).toBe('3px');

  const ringed = await paintOf(page, ring, { file: path.join(SHOT_DIR, 'exit-focused.png') });
  expect(ringed.size).toEqual({ width: ring.width, height: ring.height });
  expect(ringed.accent, 'o anel de foco não tem um único pixel de acento à vista').toBeGreaterThan(
    0,
  );

  /*
   * The HUD is the player's, the pill is the route's: with the stage idle (the library's own class,
   * the state `scheduleIdle` paints after five seconds) the OSD is gone and the way out is not.
   */
  await page.evaluate(() => {
    document.querySelector('.pl-stage')?.classList.add('is-idle');
  });
  await settle(page);
  const idle = await readExitLayer(page);
  expect(await osdVisible(page)).toBe(false);
  expect(idle.at?.isExit).toBe(true);
  expect(idle.opacity).toBe('1');
  expect(idle.visibility).toBe('visible');
  const idlePaint = await paintOf(page, ring, { file: path.join(SHOT_DIR, 'exit-idle.png') });
  expect(idlePaint.accent).toBeGreaterThan(0);

  process.stdout.write(
    `tv-nav: tv-play-exit — caixa [${String(box.x)}, ${String(box.y)}, ${String(
      box.width,
    )}, ${String(box.height)}], z-index ${before.zIndex} em ${before.context?.selector ?? '?'} (${
      before.context?.reason ?? '?'
    }); centro = ${before.at?.tag ?? '?'}#${before.at?.id ?? ''}; acento sem foco ${String(
      unfocused.accent,
    )} / com foco ${String(ringed.accent)} / OSD oculto ${String(idlePaint.accent)}; luma ${String(
      unfocused.luma,
    )} → ${String(ringed.luma)}\n`,
  );
});

/** The stop the way out is reached by, and that `Enter` on it still leaves the player. */
test('/tv/play: o caminho de teclado até o Sair continua saindo do player', async ({ page }) => {
  await preparePlay(page);

  await page.goto('/tv/series/2');
  await page.locator('[data-tv-series]').waitFor({ state: 'visible' });

  await openPlay(page);
  expect((await snapshot(page)).id).toBe('pl-play');

  for (const [key, expected] of [
    ['ArrowUp', 'pl-seek'],
    ['ArrowUp', 'tv-play-exit'],
    ['ArrowDown', 'pl-seek'],
    ['ArrowDown', 'pl-mute'],
    ['ArrowUp', 'pl-seek'],
    ['ArrowUp', 'tv-play-exit'],
  ] as const) {
    await page.keyboard.press(key);
    await settle(page);
    expect((await snapshot(page)).id).toBe(expected);
    // Every stop of the walk is a pixel the viewer can see: the ring's control owns its centre.
    const layer = await readExitLayer(page);
    if (expected === 'tv-play-exit') expect(layer.at?.isExit).toBe(true);
  }

  await page.keyboard.press('Enter');
  await page.waitForURL('**/tv/series/2');
  await expect(page.locator('[data-tv-play]')).toHaveCount(0);
});
