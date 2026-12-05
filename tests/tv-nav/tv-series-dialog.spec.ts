import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openRoute, prepare } from './harness';
import { SCREENS } from './screens';

/**
 * The two paths a failed row offers on the series screen, measured in the browser the viewer uses.
 *
 * T87 split one control into two: OK on the card is a retry (one `POST …/watch`, no dialog), while
 * the reason lives in the info corner (`→` enters it, Enter opens it, Escape closes it). The focus
 * hold in `useFocusPaint` re-asserts the card for two seconds after a focus change, so the dialog
 * must be excluded from that cycle: `Fechar` keeps the focus while the dialog is open, a resize does
 * not steal it, and Escape gives it back to the row. Neither path writes more than its own request.
 */

const spec = SCREENS.find((screen) => screen.name === 'tv-series');
if (spec === undefined) throw new Error('the tv-series screen is missing from SCREENS');

/** Walks down until the ring stands on `key`, with a bound so a broken screen fails as a path. */
async function focusCard(page: Page, key: string): Promise<void> {
  for (let step = 0; step < 20; step += 1) {
    const current = await page.evaluate(
      () => document.activeElement?.getAttribute('data-card-id') ?? null,
    );
    if (current === key) return;
    await page.keyboard.press('ArrowDown');
  }
  const current = await page.evaluate(
    () => document.activeElement?.getAttribute('data-card-id') ?? null,
  );
  throw new Error(`the ring did not reach ${key} (last stop: ${current ?? 'nothing'})`);
}

/** Every watch request the press leaves behind, so a second one is a failure and not a detail. */
function watchCollector(page: Page): string[] {
  const watches: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/watch')) {
      watches.push(request.url());
    }
  });
  return watches;
}

test('tv-series (/tv/series/2): OK on the failed row retries the download without a dialog', async ({
  page,
}) => {
  await prepare(page);
  await openRoute(page, spec);

  const watches = watchCollector(page);
  const dialog = page.locator('[data-tv-dialog]');
  const card = page.locator('[data-card-id="4:6"]');

  // ANTES: the failed row owns the ring, wears the retry circle, and nothing was written yet.
  await focusCard(page, '4:6');
  await expect(card).toHaveAttribute('data-episode-state', 'failed');
  await expect(card.locator('[data-tv-orb]')).toHaveAttribute('data-tv-orb', 'retry');
  await expect(dialog).toHaveCount(0);
  expect(watches).toEqual([]);
  expect(new URL(page.url()).pathname).toBe('/tv/series/2');

  // DURANTE: the press writes exactly one watch and must never open the explanation.
  await page.keyboard.press('Enter');
  await expect.poll(() => watches.length).toBe(1);
  await expect(dialog).toHaveCount(0);

  // DEPOIS: still on the series screen, one write only, no dialog, no player, no second retry.
  await page.waitForTimeout(2300);
  expect(watches).toHaveLength(1);
  await expect(dialog).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe('/tv/series/2');
});

test('tv-series (/tv/series/2): the info corner opens the failure dialog and keeps the focus', async ({
  page,
}) => {
  await prepare(page);
  await openRoute(page, spec);

  const watches = watchCollector(page);
  const dialog = page.locator('[data-tv-dialog]');
  const info = page.locator('[data-info-id="4:6"]');

  // ANTES: the failed row is focused, its info corner is idle, nothing is written or painted.
  await focusCard(page, '4:6');
  await expect(info).toHaveAttribute('data-info-focused', 'false');
  await expect(dialog).toHaveCount(0);
  expect(watches).toEqual([]);

  // DURANTE: → enters the info corner; stepping into it opens nothing and writes nothing.
  await page.keyboard.press('ArrowRight');
  await expect(info).toHaveAttribute('data-info-focused', 'true');
  await expect(dialog).toHaveCount(0);
  expect(watches).toEqual([]);
  expect(new URL(page.url()).pathname).toBe('/tv/series/2');

  // DEPOIS: Enter opens this episode's dialog with `Fechar` focused, and never writes a watch.
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('data-dialog-id', 'S04E06');
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-dialog-action')))
    .toBe('close');
  expect(watches).toEqual([]);
  expect(new URL(page.url()).pathname).toBe('/tv/series/2');

  // The two-second focus hold must not pull the focus back to the card.
  await page.waitForTimeout(2300);
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute('data-dialog-action')),
  ).toBe('close');
  await expect(dialog).toBeVisible();
  expect(watches).toEqual([]);

  // A resize re-runs the paint effect; the dialog is still the owner of the focus.
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.waitForTimeout(250);
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute('data-dialog-action')),
  ).toBe('close');
  await expect(dialog).toBeVisible();
  expect(watches).toEqual([]);
  await page.setViewportSize({ width: 1920, height: 1080 });

  // Escape closes it and returns the focus to the row; this path writes nothing at all.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-card-id')))
    .toBe('4:6');
  expect(watches).toEqual([]);
  expect(new URL(page.url()).pathname).toBe('/tv/series/2');
});
