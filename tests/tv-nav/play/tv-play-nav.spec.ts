import path from 'node:path';
import { expect, test } from '@playwright/test';
import { assertScreenGraph } from '../assert';
import { CORNER, EXIT_ID, HUD_BAND, paintOf, readTopCorner, SHOT_DIR } from './layers';
import { discover, measurePlay, osdVisible, settle, snapshot } from './screen';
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
 * The fifth is the one this screen learned the hard way, and the reason the route has no way-out
 * button at all. The old `#tv-play-exit` was painted *over* a player whose stage is `position:
 * fixed; z-index: 40`, so "the node exists and takes focus" was true while the button was invisible
 * under the stage. Hiding it would have left the worse bug — an invisible stop that still takes the
 * ring. `./layers.ts` now proves the absence the same way it once proved the pixels: the id is
 * nowhere in the DOM, no painted button sits in the HUD's band, the corner's pixel belongs to the
 * player, and a real screenshot of that band is written under `test-results/`.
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

  // The library hides its OSD and blurs the ring 5 s into playback, and nothing re-arms that
  // deadline while the ring sits on a stop: a66e166 removed the periodic wake on purpose, so the HUD
  // fades after a few seconds without interaction. Past the deadline the OSD is idle-hidden and the
  // ring is blurred to the body — but playback is still running.
  await page.waitForTimeout(5_200);
  expect(await osdVisible(page)).toBe(false);
  expect((await snapshot(page)).id).toBeNull();
  expect((await state()).paused).toBe(false);
  expect((await state()).label).toBe('Pausar');

  // The next Enter is real activity: it wakes the OSD and toggles playback again in the same press,
  // even with the ring blurred.
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('video')?.paused === true);
  await expect(page.locator('#pl-play')).toHaveAttribute('aria-label', 'Reproduzir');
  expect(await osdVisible(page)).toBe(true);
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
 * O modo TV não tem botão de sair — nem visível, nem escondido.
 *
 * The old Sair was the only control this route painted, and the only ring stop that was not the
 * library's. Its removal is measured twice: structurally (no node carries the id, no painted
 * button reaches into the HUD band) and by the compositor (`elementFromPoint` at the exact patch
 * the pill owned, plus a screenshot of the HUD band kept as evidence). The assertion is `0`, not
 * "hidden": a control that exists but is invisible would still be a stop the ring can land on.
 */
test('/tv/play não pinta botão de sair: o canto do HUD é do player', async ({ page }) => {
  await preparePlay(page);
  await openPlay(page);

  const corner = await readTopCorner(page);
  expect(corner.exits, `o modo TV ainda tem um #${EXIT_ID} no DOM`).toBe(0);
  expect(
    corner.buttons.map((button) => (button.id === '' ? button.label : `#${button.id}`)),
    'a faixa do HUD ainda tem um controle pintado — o Sair voltou por outro nome',
  ).toEqual([]);

  // The pixel the old pill owned: the player's own chrome, and not a control.
  const hit = corner.hit;
  expect(hit, 'nada foi pintado no centro do canto antigo').not.toBeNull();
  expect(hit?.isControl, `o canto ainda é um controle (${hit?.tag ?? '?'}#${hit?.id ?? ''})`).toBe(
    false,
  );
  expect(hit?.inPlayer, 'o canto não pertence ao player: algo da rota pinta ali').toBe(true);

  // The evidence: the HUD band at the top of the 1920×1080 page, and the old patch itself.
  const band = await paintOf(page, HUD_BAND, { file: path.join(SHOT_DIR, 'hud-no-exit.png') });
  expect(band.size).toEqual({ width: HUD_BAND.width, height: HUD_BAND.height });
  const patch = await paintOf(page, CORNER, { file: path.join(SHOT_DIR, 'corner-no-exit.png') });
  expect(patch.accent, 'a pílula antiga ainda deixa pixels de acento no canto').toBe(0);

  process.stdout.write(
    `tv-nav: /tv/play sem sair — ids "${EXIT_ID}" no DOM: ${String(corner.exits)}; controles na faixa do HUD: ${String(
      corner.buttons.length,
    )}; centro do canto = ${hit?.tag ?? '?'}#${hit?.id ?? ''} (${hit?.className ?? '—'}), dentro do player: ${String(
      hit?.inPlayer,
    )}; acento no canto ${String(patch.accent)}; luma da faixa ${String(band.luma)}; print ${path.join(
      SHOT_DIR,
      'hud-no-exit.png',
    )}\n`,
  );
});

/**
 * A complete ↑/↓ walk, with the row crossed by ←/→ — every `document.activeElement.id` in order.
 *
 * The stops are the library's six: the bar, play/pause, back-10, forward-10, mute and the subtitle
 * gear. The walk starts on the route's opening stop and presses up past the bar (which must clamp,
 * not fall through to the library's `tvUp`, which hides the OSD), down into the transport row, and
 * across it. The set of ids the walk visits must be *exactly* the set of painted stops: a stop that
 * is visited but not painted is the invisible-focus bug, and a stop painted but never visited is a
 * ring that cannot reach its own chrome.
 *
 * It ends with `Escape` from the bar: Voltar is the exit, and it has to be a route even after the
 * player has been walked (the OSD is up, so the library closes the route instead of a fullscreen
 * the TV does not have).
 */
test('/tv/play: a caminhada de teclado termina na barra, sem stop fantasma', async ({ page }) => {
  await preparePlay(page);

  await page.goto('/tv/series/2');
  await page.locator('[data-tv-series]').waitFor({ state: 'visible' });

  await openPlay(page);
  const painted = await discover(page);
  const paintedIds = painted.map((node) => node.id).sort();
  expect(paintedIds).not.toContain(EXIT_ID);

  const WALK = [
    'ArrowUp',
    'ArrowUp',
    'ArrowUp',
    'ArrowDown',
    'ArrowDown',
    'ArrowLeft',
    'ArrowLeft',
    'ArrowLeft',
    'ArrowUp',
    'ArrowDown',
    'ArrowRight',
    'ArrowRight',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'ArrowDown',
  ] as const;

  const visited: string[] = [];
  for (const key of WALK) {
    await page.keyboard.press(key);
    await settle(page);
    const active = await snapshot(page);
    const id = active?.id ?? null;
    expect(id, `a caminhada perdeu o foco depois de ${key}`).not.toBeNull();
    expect(paintedIds, `"${id ?? 'nada'}" recebeu o foco e não é um stop pintado`).toContain(
      id ?? '',
    );
    visited.push(id as string);
  }

  // Every painted stop was reached, and nothing else was.
  expect([...new Set(visited)].sort()).toEqual(paintedIds);

  // Voltar, from the top of the ring, is a route back to the series.
  await page.keyboard.press('ArrowUp');
  await settle(page);
  expect((await snapshot(page)).id).toBe('pl-seek');
  await page.keyboard.press('Escape');
  await page.waitForURL('**/tv/series/2');
  await expect(page.locator('[data-tv-play]')).toHaveCount(0);

  process.stdout.write(
    `tv-nav: /tv/play caminhada — ${visited.join(' → ')}; stops pintados ${paintedIds.join(', ')}; Escape → /tv/series/2\n`,
  );
});
