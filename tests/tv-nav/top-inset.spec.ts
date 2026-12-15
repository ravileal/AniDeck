import { expect, test } from '@playwright/test';
import { openRoute, prepare } from './harness';
import { SCREENS } from './screens';

/**
 * Item 4 (run anideck-topmenu-busca, Frente A): entering the library must not start with a title
 * cut behind the top menu. Measured the way the viewer sees it: heading boxes against the top
 * bar's bottom edge, in Chromium against the recorded fixtures.
 *
 * Measured on `develop@571761b` (1920×1080): direct entry, entry via «Biblioteca» from the
 * season screen, entry with a remembered library stop, return from the series screen and exit
 * from the search all start with the first title whole (top at 100px, the bar ends at 88px) —
 * no entry path reproduced the cut, so no production code changes for this item; this spec pins
 * the entry contract against regressions.
 */

interface InsetMeasurement {
  navBottom: number;
  firstHeadingText: string | null;
  firstHeadingTop: number | null;
  firstHeadingBottom: number | null;
  libraryHeadingTop: number | null;
  scrollTop: number | null;
}

const measure = async (page: import('@playwright/test').Page): Promise<InsetMeasurement> =>
  page.evaluate(() => {
    const nav = document.querySelector('.tv-topnav')?.getBoundingClientRect();
    const heading = document.querySelector('.tv-home-heading')?.getBoundingClientRect();
    const libraryHeading = document
      .querySelector('#tv-section-library .tv-home-heading')
      ?.getBoundingClientRect();
    return {
      navBottom: nav?.bottom ?? -1,
      firstHeadingText: document.querySelector('.tv-home-heading')?.textContent?.trim() ?? null,
      firstHeadingTop: heading?.top ?? null,
      firstHeadingBottom: heading?.bottom ?? null,
      libraryHeadingTop: libraryHeading?.top ?? null,
      scrollTop: document.querySelector('.tv-shelf')?.scrollTop ?? null,
    };
  });

const expectFirstTitleWhole = (m: InsetMeasurement): void => {
  expect(m.firstHeadingTop).not.toBeNull();
  expect(m.firstHeadingTop!).toBeGreaterThanOrEqual(m.navBottom);
  expect(m.firstHeadingBottom!).toBeGreaterThan(m.navBottom);
};

test('entry to /tv starts below the top menu, first title whole', async ({ page }) => {
  test.setTimeout(180_000);
  await prepare(page);
  await openRoute(page, SCREENS[0]!);
  const m = await measure(page);
  // eslint-disable-next-line no-console -- the measured numbers are the evidence for the item
  console.log('[top-inset] direct entry', JSON.stringify(m));
  expectFirstTitleWhole(m);
  expect(m.libraryHeadingTop!).toBeGreaterThanOrEqual(m.navBottom);
});

test('entry at 1280x720 starts below the top menu, first title whole', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await prepare(page);
  await openRoute(page, SCREENS[0]!);
  const m = await measure(page);
  // eslint-disable-next-line no-console -- the measured numbers are the evidence for the item
  console.log('[top-inset] direct entry 1280x720', JSON.stringify(m));
  expectFirstTitleWhole(m);
});

test('arriving via Biblioteca from the season screen starts below the top menu', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await prepare(page);
  await openRoute(page, SCREENS[1]!);
  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await page.locator('#tv-section-library .tv-home-heading').waitFor({ state: 'visible' });
  await page.waitForTimeout(600);
  const m = await measure(page);
  // eslint-disable-next-line no-console -- the measured numbers are the evidence for the item
  console.log('[top-inset] via Biblioteca', JSON.stringify(m));
  expectFirstTitleWhole(m);
  expect(m.libraryHeadingTop!).toBeGreaterThanOrEqual(m.navBottom);
});

test('entry with a remembered library stop keeps the titles whole', async ({ page }) => {
  test.setTimeout(180_000);
  await prepare(page);
  await openRoute(page, SCREENS[0]!);
  await page.evaluate(() => {
    window.sessionStorage.setItem('anideck:tv-focus:shelf', 'library:series:5');
  });
  await page.reload();
  await page.locator(SCREENS[0]!.anchor).first().waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('[data-tv-splash]') === null);
  await page.waitForTimeout(600);
  const m = await measure(page);
  // eslint-disable-next-line no-console -- the measured numbers are the evidence for the item
  console.log('[top-inset] remembered library stop', JSON.stringify(m));
  expectFirstTitleWhole(m);
  expect(m.libraryHeadingTop!).toBeGreaterThanOrEqual(m.navBottom);
});

test('back from the series screen to the library keeps the first title whole', async ({ page }) => {
  test.setTimeout(180_000);
  await prepare(page);
  await openRoute(page, SCREENS[2]!);
  await page.keyboard.press('Escape');
  await page.locator(SCREENS[0]!.anchor).first().waitFor({ state: 'visible' });
  await page.waitForTimeout(600);
  const m = await measure(page);
  // eslint-disable-next-line no-console -- the measured numbers are the evidence for the item
  console.log('[top-inset] back from series', JSON.stringify(m));
  expectFirstTitleWhole(m);
});
