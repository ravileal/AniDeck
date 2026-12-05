import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { stubApi } from '../visual/api-stub';

/**
 * The six animations of the television mode, measured in Chromium instead of read from the sheet.
 *
 * A `@keyframes` block and an `animation:` shorthand prove only that a name is spelled. They do not
 * prove the element carrying it is mounted, that the animation object exists, that it advances, or
 * that the reduced-motion branch reaches `none` while leaving the element on screen. Each of those
 * is a separate failure mode and each one has shipped in a stylesheet that looked right:
 *
 * - the rule matches nothing because the state class never lands on that node;
 * - the animation is declared but already `finished` in the same frame the element appears, so the
 *   viewer never sees a frame of it;
 * - `prefers-reduced-motion` slows an infinite spinner down instead of stopping it (that is the one
 *   this suite found: `.tv-series-spinner` used to go to 2.4 s, not to `none`);
 * - the state is real but the element was removed from the layout at the same time, so "no motion"
 *   is true for the wrong reason.
 *
 * The measurement is the browser's own animation object, never a re-implementation of the
 * keyframes. `getComputedStyle` gives the declared name/duration/iteration; `element.getAnimations()`
 * gives the object the style engine built from the published rule and its `playState`; and setting
 * that object's `currentTime` samples *its* keyframes at chosen instants, which is what makes a
 * one-shot enter/leave animation measurable after it has already finished (`both` keeps the fill,
 * so the object is still there, in `finished`). The infinite animations are additionally watched in
 * real time: their clock must advance with `playState: 'running'`. (The paint is asserted from the
 * keyframe samples: a composited transform is painted by the compositor, so `getComputedStyle` in a
 * headless page can lag the animation clock by a frame even though the animation is running.)
 *
 * Every state is reached through the screen's real UI and its real request: the delayed api answer
 * is the test's own route handler, held open only while the state is on screen. Nothing is injected
 * into the DOM and no element is synthesized, so the selector under measurement is the one the
 * screen paints.
 *
 * Opt-in: `pnpm tv-anim` builds the web app and serves that build with `vite preview` before running
 * this suite, so the rules under measurement are the published ones and not a dev-server transform.
 * The geometry is viewport-independent, so the suite runs once, on the television's 1920×1080 ruler.
 */

// eslint-disable-next-line no-empty-pattern -- Playwright requires the fixtures argument to be destructured
test.beforeEach(({}, testInfo) => {
  test.skip(
    testInfo.project.name !== '1920x1080',
    'an animation does not change with the viewport; the television ruler measures it once',
  );
});

/** Every request this suite holds open is released (aborted) when the state has been measured. */
type Release = () => void;

/**
 * Holds every request matching `matcher` until the returned function is called.
 *
 * Holding the answer is how the transient states exist long enough to be measured without a
 * synthetic DOM: the screen paints `loading`/`removing`/`queuing` from state it sets *before* the
 * request settles, so a route that never settles is a state that stays on screen. The matcher is a
 * predicate on the parsed URL instead of a glob because the series DELETE carries a query string
 * (`?deleteFiles=false`) that a `**` glob would silently forget.
 */
async function hold(page: Page, matcher: (url: URL) => boolean): Promise<Release> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(matcher, async (route) => {
    await gate;
    await route.abort();
  });
  return release;
}

/** The routes and the one element each state is measured on. */
const STATES = {
  splash: '[data-tv-splash]',
  splashMark: '.tv-splash-mark',
  seasonLoading: '[data-tv-season-loading]',
  cardLeaving: "[data-tv-series][data-removing='true']",
  deleteRing: '.tv-series-delete-ring',
  playRing: '.tv-series-orb-busy',
} as const;

/** The fixture series every detail screen opens; `DETAIL_SERIES_ID` in `api-stub.ts`. */
const DETAIL_ROUTE = '/tv/series/2';

/** Opens `/tv` with the shelf unanswered, which keeps the splash until its one-second ceiling. */
async function openSplash(page: Page): Promise<Release> {
  await stubApi(page);
  const release = await hold(page, (url) => url.pathname === '/api/v1/series');
  await page.goto('/tv');
  await page.locator(STATES.splash).waitFor({ state: 'attached' });
  return release;
}

/** The recorded page of the cour, so page 1 is a real wall and page 2 is the one left in flight. */
const SEASON_PAGE = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'visual', 'fixtures', 'season.json'), 'utf8'),
) as unknown;

/**
 * Opens `/tv/season` with page 1 painted and page 2 in flight.
 *
 * The foot only exists once the wall has entries (`SeasonFoot` is rendered under `hasEntries`), so
 * the loading line cannot be measured on the first read of the screen: page 1 has to land first.
 * The route answers page 1 with `x-season-has-next: true`, then holds page 2 — which is exactly the
 * state the lazy list is in while the viewer scrolls to the end of a cour.
 */
async function openSeasonLoading(page: Page): Promise<Release> {
  await stubApi(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === '/api/v1/metadata/season',
    async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('page') !== '1') {
        await gate;
        await route.abort();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'x-season-page': '1', 'x-season-has-next': 'true' },
        body: JSON.stringify(SEASON_PAGE),
      });
    },
  );
  await page.goto('/tv/season');
  await page.locator('[data-tv-season] .tv-home-grid > *').first().waitFor({ state: 'visible' });
  // The sentinel is what the viewer's scroll reaches; scrolling the screen's own scrollport is the
  // gesture, not a call into the hook.
  await page.evaluate(() => {
    const home = document.querySelector('.tv-home');
    if (home !== null) home.scrollTop = home.scrollHeight;
  });
  await page.locator(STATES.seasonLoading).waitFor({ state: 'visible' });
  return () => {
    release();
  };
}

/**
 * Presses one of the television's controls through its own `click()` handler.
 *
 * The corners and the remove verb are ring targets painted for a remote: a synthetic pointer
 * sequence fires `pointerdown` first, which moves the ring (and the trash's own arm/disarm effect)
 * *before* the click lands, so the button the pointer aimed at is no longer the one it hits. Calling
 * the element's `click` is the same handler the OK key runs, without a mouse event that the product
 * does not have.
 */
async function pressControl(page: Page, selector: string): Promise<void> {
  await page
    .locator(selector)
    .first()
    .evaluate((element) => {
      (element as HTMLElement).click();
    });
}

/** Opens the series screen and presses «Remover da biblioteca», holding the DELETE open. */
async function openCardLeaving(page: Page): Promise<Release> {
  await stubApi(page);
  const release = await hold(
    page,
    (url) => url.pathname === '/api/v1/series/2' && url.searchParams.has('deleteFiles'),
  );
  await page.goto(DETAIL_ROUTE);
  await page.locator('[data-tv-series] .tv-series-item').first().waitFor({ state: 'visible' });
  await pressControl(page, '[data-tv-remove-series]');
  await page.locator(STATES.cardLeaving).waitFor({ state: 'visible' });
  return release;
}

/** Opens the series screen and performs the two presses of the trash, holding the file DELETE. */
async function openDeleteRing(page: Page): Promise<Release> {
  await stubApi(page);
  const release = await hold(page, (url) =>
    /^\/api\/v1\/series\/2\/episodes\/\d+\/\d+\/file$/.test(url.pathname),
  );
  await page.goto(DETAIL_ROUTE);
  await page.locator('[data-tv-series] .tv-series-item').first().waitFor({ state: 'visible' });
  await pressControl(page, '[data-delete-id]');
  await expect(page.locator('[data-delete-id]').first()).toHaveAttribute(
    'data-delete-armed',
    'true',
  );
  await pressControl(page, '[data-delete-id]');
  await page.locator(STATES.deleteRing).waitFor({ state: 'visible' });
  return release;
}

/**
 * Opens the series screen and presses a missing episode's still, holding the `watch` submission open.
 *
 * T87 replaced the 16 px meta spinner with the play wait on the circle's own border: the row is
 * `missing` (no file, no download), so OK is the `POST …/watch` and the orb wears the ring until the
 * answer opens the player. The card is picked by key because the fixture's first row is a failed
 * still, whose OK opens the failure dialog instead.
 */
async function openPlayBusy(page: Page): Promise<Release> {
  await stubApi(page);
  const release = await hold(page, (url) => url.pathname.endsWith('/watch'));
  await page.goto(DETAIL_ROUTE);
  await page.locator('[data-tv-series] .tv-series-item').first().waitFor({ state: 'visible' });
  await pressControl(page, '[data-card-id="4:9"]');
  await page.locator(STATES.playRing).waitFor({ state: 'visible' });
  return release;
}

interface Sample {
  at: number;
  opacity: string;
  transform: string;
}

interface Reading {
  name: string;
  duration: string;
  iteration: string;
  fill: string;
  direction: string;
  playState: string;
  currentTime: number | null;
  samples: Sample[];
}

/**
 * Reads the animation the published rule created for one element, then samples its keyframes.
 *
 * `playState` is read before `pause()` so a one-shot records `finished` (it really ran to its end)
 * instead of the `paused` this measurement causes. Sampling with `currentTime` is how the *same*
 * animation object is inspected at its endpoints: an enter animation is 260 ms long and is gone from
 * the screen a second later, so wall-clock reads would depend on machine speed.
 */
async function read(page: Page, selector: string, times: number[]): Promise<Reading> {
  return page.evaluate(
    ({ selector: target, times: instants }) => {
      const element = document.querySelector(target);
      if (element === null) throw new Error(`no element matches ${target}`);
      const style = getComputedStyle(element);
      const animation =
        element
          .getAnimations()
          .find(
            (candidate) =>
              candidate instanceof CSSAnimation && candidate.animationName === style.animationName,
          ) ?? null;
      const playState = animation?.playState ?? 'none';
      const currentTime =
        animation?.currentTime === null || animation?.currentTime === undefined
          ? null
          : Number(animation.currentTime);

      const samples = instants.map((at) => {
        if (animation !== null) {
          animation.pause();
          animation.currentTime = at;
        }
        const computed = getComputedStyle(element);
        return { at, opacity: computed.opacity, transform: computed.transform };
      });

      return {
        name: style.animationName,
        duration: style.animationDuration,
        iteration: style.animationIterationCount,
        fill: style.animationFillMode,
        direction: style.animationDirection,
        playState,
        currentTime,
        samples,
      };
    },
    { selector, times },
  );
}

interface LiveSample {
  playState: string;
  beforeTime: number;
  afterTime: number;
  beforeOpacity: string;
  afterOpacity: string;
  beforeTransform: string;
  afterTransform: string;
}

/** Watches an infinite animation really run: it is `running` and its clock advances. */
async function live(page: Page, selector: string): Promise<LiveSample> {
  return page.evaluate(async (target) => {
    const element = document.querySelector(target);
    if (element === null) throw new Error(`no element matches ${target}`);
    const style = getComputedStyle(element);
    const animation = element
      .getAnimations()
      .find(
        (candidate) =>
          candidate instanceof CSSAnimation && candidate.animationName === style.animationName,
      );
    if (animation === undefined) throw new Error(`no animation named ${style.animationName}`);

    /*
     * A CSS animation starts on the frame after its element is inserted, and until that frame its
     * `currentTime` is 0. Wait for the timeline to own it before taking the "before" reading, or the
     * two reads land in the pending frame and both report zero.
     */
    for (let frame = 0; frame < 120 && Number(animation.currentTime) === 0; frame += 1) {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    }

    const beforeTime = Number(animation.currentTime);
    const before = getComputedStyle(element);
    /*
     * One frame plus one task, not a bare `setTimeout`: the browser advances a CSS animation at the
     * frame boundary, so a read inside the `requestAnimationFrame` callback still sees the previous
     * frame's style. The task queued from inside the frame runs after that frame has been committed,
     * which is the earliest moment `getComputedStyle` reports the new matrix.
     */
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        setTimeout(resolve, 30);
      });
    });
    const after = getComputedStyle(element);
    return {
      playState: animation.playState,
      beforeTime,
      afterTime: Number(animation.currentTime),
      beforeOpacity: before.opacity,
      afterOpacity: after.opacity,
      beforeTransform: before.transform,
      afterTransform: after.transform,
    };
  }, selector);
}

/** Whether two samples paint differently — the definition of "it moved" this suite uses. */
function moved(samples: Sample[]): boolean {
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (first === undefined || last === undefined) return false;
  return first.opacity !== last.opacity || first.transform !== last.transform;
}

/** Prints the literal measurement, so a run carries its own evidence and not only a green tick. */
function report(label: string, reading: Reading): void {
  console.log(
    `${label}: name=${reading.name} duration=${reading.duration} iteration=${reading.iteration} fill=${reading.fill} direction=${reading.direction} playState=${reading.playState} samples=${JSON.stringify(reading.samples)}`,
  );
}

interface StaticReading {
  name: string;
  duration: string;
  animations: number;
  opacity: string;
  visibility: string;
  width: number;
  height: number;
}

/** The reduced-motion reading: the declaration must be `none` and the element still painted. */
async function readStatic(page: Page, selector: string): Promise<StaticReading> {
  return page.evaluate((target) => {
    const element = document.querySelector(target);
    if (element === null) throw new Error(`no element matches ${target}`);
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return {
      name: style.animationName,
      duration: style.animationDuration,
      animations: element.getAnimations().length,
      opacity: style.opacity,
      visibility: style.visibility,
      width: box.width,
      height: box.height,
    };
  }, selector);
}

/** `animation: none` on a node that still occupies the screen: the only acceptable reduce branch. */
function expectStill(reading: StaticReading, label: string): void {
  console.log(
    `${label} (reduced motion): name=${reading.name} duration=${reading.duration} animations=${String(reading.animations)} opacity=${reading.opacity} visibility=${reading.visibility} box=${String(reading.width)}x${String(reading.height)}`,
  );
  expect(reading.name, label).toBe('none');
  expect(reading.animations, label).toBe(0);
  expect(reading.visibility, label).toBe('visible');
  expect(Number(reading.opacity), label).toBeGreaterThan(0);
  expect(reading.width, label).toBeGreaterThan(0);
  expect(reading.height, label).toBeGreaterThan(0);
}

test.describe('the TV animations, measured', () => {
  test('splash: the overlay enters and the mark pulses', async ({ page }) => {
    const release = await openSplash(page);
    try {
      const splash = await read(page, STATES.splash, [0, 260]);
      const mark = await read(page, STATES.splashMark, [0, 450, 900]);
      report('tv-splash-in', splash);
      report('tv-splash-pulse', mark);

      expect(splash.name).toBe('tv-splash-in');
      expect(splash.duration).toBe('0.26s');
      expect(splash.iteration).toBe('1');
      expect(splash.fill).toBe('both');
      expect(['running', 'finished']).toContain(splash.playState);
      expect(splash.samples[0]?.opacity).toBe('0');
      expect(splash.samples[1]?.opacity).toBe('1');
      expect(splash.samples[0]?.transform).toBe('matrix(1.02, 0, 0, 1.02, 0, 0)');
      expect(splash.samples[1]?.transform).toBe('matrix(1, 0, 0, 1, 0, 0)');
      expect(moved(splash.samples)).toBe(true);

      expect(mark.name).toBe('tv-splash-pulse');
      expect(mark.duration).toBe('0.9s');
      expect(mark.iteration).toBe('infinite');
      expect(mark.direction).toBe('alternate');
      expect(['running', 'paused', 'finished']).toContain(mark.playState);
      expect(mark.samples[0]?.opacity).toBe('0.86');
      expect(mark.samples[2]?.opacity).toBe('1');
      expect(mark.samples[0]?.transform).toBe('matrix(1, 0, 0, 1, 0, 0)');
      expect(mark.samples[2]?.transform).toBe('matrix(1.03, 0, 0, 1.03, 0, 0)');
      expect(moved(mark.samples)).toBe(true);
    } finally {
      release();
    }
  });

  test('season foot: the loading line pulses while the page is in flight', async ({ page }) => {
    const release = await openSeasonLoading(page);
    try {
      const running = await live(page, STATES.seasonLoading);
      const reading = await read(page, STATES.seasonLoading, [0, 700]);
      console.log(
        `tv-season-pulse live: playState=${running.playState} currentTime=${String(running.beforeTime)}→${String(running.afterTime)} opacity=${running.beforeOpacity}→${running.afterOpacity}`,
      );
      report('tv-season-pulse', reading);

      expect(reading.name).toBe('tv-season-pulse');
      expect(reading.duration).toBe('1.4s');
      expect(reading.iteration).toBe('infinite');
      expect(running.playState).toBe('running');
      expect(running.afterTime).toBeGreaterThan(running.beforeTime);

      expect(reading.samples[0]?.opacity).toBe('0.45');
      expect(reading.samples[1]?.opacity).toBe('1');
      expect(moved(reading.samples)).toBe(true);
    } finally {
      release();
    }
  });

  test('card leaving: the series screen fades and scales out once', async ({ page }) => {
    const release = await openCardLeaving(page);
    try {
      const reading = await read(page, STATES.cardLeaving, [0, 220]);
      report('tv-card-leave', reading);

      expect(reading.name).toBe('tv-card-leave');
      expect(reading.duration).toBe('0.22s');
      expect(reading.iteration).toBe('1');
      expect(reading.fill).toBe('both');
      expect(['running', 'finished']).toContain(reading.playState);
      expect(reading.samples[0]?.opacity).toBe('1');
      expect(reading.samples[1]?.opacity).toBe('0');
      expect(reading.samples[0]?.transform).toBe('matrix(1, 0, 0, 1, 0, 0)');
      expect(reading.samples[1]?.transform).toBe('matrix(0.96, 0, 0, 0.96, 0, 0)');
      expect(moved(reading.samples)).toBe(true);
    } finally {
      release();
    }
  });

  test('delete ring: the trash spins while the file is being deleted', async ({ page }) => {
    const release = await openDeleteRing(page);
    try {
      const running = await live(page, STATES.deleteRing);
      const reading = await read(page, STATES.deleteRing, [0, 450]);
      console.log(
        `tv-series-delete-spin live: playState=${running.playState} currentTime=${String(running.beforeTime)}→${String(running.afterTime)} transform=${running.beforeTransform}→${running.afterTransform}`,
      );
      report('tv-series-delete-spin', reading);

      expect(reading.name).toBe('tv-series-delete-spin');
      expect(reading.duration).toBe('0.9s');
      expect(reading.iteration).toBe('infinite');
      expect(running.playState).toBe('running');
      expect(running.afterTime).toBeGreaterThan(running.beforeTime);

      expect(reading.samples[0]?.transform).toBe('matrix(1, 0, 0, 1, 0, 0)');
      expect(reading.samples[1]?.transform).toBe('matrix(-1, 0, 0, -1, 0, 0)');
      expect(moved(reading.samples)).toBe(true);
    } finally {
      release();
    }
  });

  test('play wait: the circle border spins while the watch request is queued', async ({ page }) => {
    const release = await openPlayBusy(page);
    try {
      const running = await live(page, STATES.playRing);
      const reading = await read(page, STATES.playRing, [0, 450]);
      console.log(
        `tv-series-orb-busy-spin live: playState=${running.playState} currentTime=${String(running.beforeTime)}→${String(running.afterTime)} transform=${running.beforeTransform}→${running.afterTransform}`,
      );
      report('tv-series-orb-busy-spin', reading);

      expect(reading.name).toBe('tv-series-orb-busy-spin');
      expect(reading.duration).toBe('0.9s');
      expect(reading.iteration).toBe('infinite');
      expect(running.playState).toBe('running');
      expect(running.afterTime).toBeGreaterThan(running.beforeTime);

      expect(reading.samples[0]?.transform).toBe('matrix(1, 0, 0, 1, 0, 0)');
      expect(reading.samples[1]?.transform).toBe('matrix(-1, 0, 0, -1, 0, 0)');
      expect(moved(reading.samples)).toBe(true);
    } finally {
      release();
    }
  });
});

test.describe('the same six states with prefers-reduced-motion: reduce', () => {
  test.use({ reducedMotion: 'reduce' });

  test('splash and mark stop animating but stay on screen', async ({ page }) => {
    const release = await openSplash(page);
    try {
      expectStill(await readStatic(page, STATES.splash), 'tv-splash');
      expectStill(await readStatic(page, STATES.splashMark), 'tv-splash-mark');
    } finally {
      release();
    }
  });

  test('the season loading line stops animating but stays on screen', async ({ page }) => {
    const release = await openSeasonLoading(page);
    try {
      expectStill(await readStatic(page, STATES.seasonLoading), 'tv-season-loading');
    } finally {
      release();
    }
  });

  test('the leaving card stops animating but stays on screen', async ({ page }) => {
    const release = await openCardLeaving(page);
    try {
      expectStill(await readStatic(page, STATES.cardLeaving), 'tv-series[data-removing]');
    } finally {
      release();
    }
  });

  test('the delete ring stops animating but stays on screen', async ({ page }) => {
    const release = await openDeleteRing(page);
    try {
      expectStill(await readStatic(page, STATES.deleteRing), 'tv-series-delete-ring');
    } finally {
      release();
    }
  });

  test('the play wait stops animating but stays on screen', async ({ page }) => {
    const release = await openPlayBusy(page);
    try {
      expectStill(await readStatic(page, STATES.playRing), 'tv-series-orb-busy');
    } finally {
      release();
    }
  });
});
