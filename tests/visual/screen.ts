import { test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { stubApi } from './api-stub';
import { measure } from './measure';
import type { ScreenSpec } from './measure';
import { assertBaseline } from './baseline';

/**
 * The one test every screen runs: stub the api, open the route, wait for the anchor the screen
 * paints *after* its data lands, settle the page, measure, compare with the baseline.
 *
 * The anchor is the whole trick. `goto` resolving only means the document loaded; measuring then
 * records a skeleton. Waiting for a card, a row, a tile — the element that exists because the read
 * answered — is waiting for the layout the contract is about.
 *
 * Settling is about one real source of noise: the sidebar expands while the pointer hovers it, and
 * Playwright's pointer starts at (0,0), on top of the rail. Left alone, the library would be
 * measured with a 264 px rail (five columns) instead of the 64 px one a reader at this desk sees
 * (six). The pointer therefore moves to the middle of the content and the test waits for the rail
 * to finish its 180 ms width transition before anything is measured.
 *
 * Time is frozen at a fixed instant so countdown copy («amanhã», «em 3 h») does not change the
 * numbers on a different day: the clock is pinned in the browser only, every timer still runs.
 */

export interface Screen {
  /** Test title. */
  name: string;
  /** Route the spec opens, and the first half of the baseline key. */
  route: string;
  /** Selector that only exists once the screen's own data has painted. */
  anchor: string;
  /** The screen's primary grid, or `null` when it has none. */
  grid: string | null;
  /** Landmark boxes: name → selector. */
  boxes: Record<string, string>;
}

/** 12:00 in São Paulo, the day the fixtures were captured. */
const FIXED_NOW = new Date('2026-12-04T15:00:00.000Z');

const RAIL_COLLAPSED_WIDTH = 64;

/**
 * Freezes every transition and animation at its endpoint.
 *
 * Measured mid-fade, a button's background is a *blend* of two tokens — `#111e30` between `#101c2e`
 * and `#17273a` — which is neither the colour before nor the one after, and it failed the run on
 * whichever frame the paint happened to land. The contract is about the state a reader sees, so the
 * clock for motion is stopped before anything is read. Transitions only, never `display` or
 * `opacity`: the layout is exactly the settled one. `scroll-behavior` is pinned here too, because
 * the television screens scroll themselves (the series list centres the episode the viewer stopped
 * at) and a gliding scroll is a position that moves under the ruler.
 */
const FREEZE_MOTION = `*, *::before, *::after {
  transition-duration: 0s !important;
  transition-delay: 0s !important;
  animation-duration: 0s !important;
  animation-delay: 0s !important;
  scroll-behavior: auto !important;
}`;

/**
 * Jumps every animation that is already in flight to its endpoint.
 *
 * `transition-duration: 0s` stops the *next* transition; it does not touch one that is already
 * running. The chip row on `/tv/series/:id` repaints its background the moment the series answers,
 * and a run that measured 16 ms into that 120 ms fade recorded `rgba(86, 219, 197, 0.247)` — a
 * blend of two tokens, 1 px of card width and a colour that changed between two runs of the same
 * commit. Finishing the animation is what "the state a viewer sees" means: the endpoint, never a
 * frame on the way there. An infinite animation cannot be finished, so it is cancelled instead —
 * it is decoration, and the layout under it is the settled one either way.
 */
async function finishAnimations(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      try {
        animation.finish();
      } catch {
        animation.cancel();
      }
    }
  });
}

/**
 * Freezes scrolling at its destination, not on the way there.
 *
 * The television screens scroll on purpose: `/tv/series/:id` centres the episode the viewer
 * stopped at, and a smooth `scroll-behavior` would leave the list between two positions for a few
 * frames — and every box below the fold is measured relative to the viewport, so a list caught
 * mid-scroll moves them all. `scroll-behavior: auto` (in `FREEZE_MOTION`) removes the animation;
 * this waits until every scroller is still, so the measurement is of the settled page even when the
 * scroll is applied by a `requestAnimationFrame` after the last paint.
 */
const SCROLL_STABLE_FRAMES = 12;

async function settleScroll(page: Page): Promise<void> {
  await page.evaluate(async (frames: number) => {
    const signature = (): string => {
      const parts = [String(window.scrollY), String(window.scrollX)];
      for (const element of document.querySelectorAll('*')) {
        if (element.scrollTop === 0 && element.scrollLeft === 0) continue;
        parts.push(`${String(element.scrollTop)}:${String(element.scrollLeft)}`);
      }
      return parts.join('|');
    };
    const frame = (): Promise<void> =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => {
          done();
        });
      });
    let previous = signature();
    for (let index = 0; index < frames; index += 1) {
      await frame();
      const current = signature();
      if (current === previous) return;
      previous = current;
    }
  }, SCROLL_STABLE_FRAMES);
}

/**
 * The gutter a desktop scrollbar takes, reserved explicitly.
 *
 * Headless Chromium paints overlay scrollbars, and an overlay bar occupies no width: at a 1440
 * window the content measured 1328 px instead of the 1313 px a desktop Chrome gives, and those
 * 15 px are the difference between seven columns and the six a reader actually sees. Reserving
 * the gutter keeps the contract pinned to the product instead of to the harness. It is only
 * reserved when the document really scrolls, which is when a browser would take it.
 */
const SCROLLBAR_GUTTER = 15;

const RESERVE_SCROLLBAR_GUTTER = `html { margin-right: ${SCROLLBAR_GUTTER}px !important; }`;

/**
 * Waits for the screen a reader sees: rail collapsed, fonts loaded, motion frozen, scroll still.
 * Exported for the specs that measure geometry of their own (`continue-watching-time`) instead of
 * comparing a baseline, so both read the same settled frame.
 */
export async function settle(page: Page): Promise<void> {
  const viewport = page.viewportSize();
  // The top-right corner is page padding in every screen: it hovers nothing, so no card lifts its
  // 2 px transform and no button paints its hover colour between the baseline and this run.
  if (viewport !== null) await page.mouse.move(viewport.width - 2, 2);
  // The TV splash sits above the wall for up to a second after the listing answers; it is a first
  // frame, not a layout, and measuring under it would read its colours instead of the screen's.
  await page.waitForFunction(() => document.querySelector('[data-tv-splash]') === null);
  await page.addStyleTag({ content: FREEZE_MOTION });
  await finishAnimations(page);
  const scrolls = await page.evaluate(
    () => document.documentElement.scrollHeight > window.innerHeight,
  );
  if (scrolls) await page.addStyleTag({ content: RESERVE_SCROLLBAR_GUTTER });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.waitForFunction((width) => {
    const rail = document.querySelector('.app-sidebar');
    return rail === null || Math.round(rail.getBoundingClientRect().width) === width;
  }, RAIL_COLLAPSED_WIDTH);
  await settleScroll(page);
  // The freeze above landed before the scroll; a scroll can start a reveal transition of its own.
  await finishAnimations(page);
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );
}

/** Registers the visual contract of one screen as a test. */
export function visualContract(screen: Screen): void {
  const spec: ScreenSpec = { grid: screen.grid, boxes: screen.boxes };

  test.describe(screen.name, () => {
    test(`${screen.route} keeps the geometry of its baseline`, async ({ page }, testInfo) => {
      await stubApi(page);
      await page.clock.setFixedTime(FIXED_NOW);
      await page.goto(screen.route);
      await page.locator(screen.anchor).first().waitFor({ state: 'visible' });
      await settle(page);
      const measurement = await measure(page, spec);
      assertBaseline(screen.route, testInfo.project.name, measurement);
    });
  });
}
