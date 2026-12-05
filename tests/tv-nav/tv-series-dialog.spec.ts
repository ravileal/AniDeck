import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openRoute, prepare } from './harness';
import { SCREENS } from './screens';

/**
 * The failure dialog on the series screen, measured in the browser the viewer uses.
 *
 * C1 says OK on a failed row explains the failure and writes nothing. The focus hold in
 * `useFocusPaint` re-asserts the card for two seconds after a focus change, so the dialog must be
 * excluded from that cycle: `Fechar` keeps the focus while the dialog is open, Escape closes it and
 * the card gets the focus back, and no `POST …/watch` ever leaves.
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

test('tv-series (/tv/series/2): the failed row opens its dialog and keeps the focus', async ({
  page,
}) => {
  await prepare(page);
  await openRoute(page, spec);

  const watches: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/watch')) {
      watches.push(request.url());
    }
  });

  await focusCard(page, '4:6');
  await page.keyboard.press('Enter');

  const dialog = page.locator('[data-tv-dialog]');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('data-dialog-id', 'S04E06');
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-dialog-action')))
    .toBe('close');

  // The two-second focus hold must not pull the focus back to the card.
  await page.waitForTimeout(2300);
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute('data-dialog-action')),
  ).toBe('close');

  // A resize re-runs the paint effect; the dialog is still the owner of the focus.
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.waitForTimeout(250);
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute('data-dialog-action')),
  ).toBe('close');
  await page.setViewportSize({ width: 1920, height: 1080 });

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-card-id')))
    .toBe('4:6');

  expect(watches).toEqual([]);
  expect(new URL(page.url()).pathname).toBe('/tv/series/2');
});
