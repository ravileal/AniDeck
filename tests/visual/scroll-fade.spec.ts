import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Rows entering or leaving a scroller dissolve over the last few pixels instead of being sliced
 * mid-card at the scroller's edge (operator, 2026-12-11: «componentes scrollando são cortados do
 * nada»). jsdom cannot resolve a mask, so this measures the computed `mask-image` in Chromium
 * over the real shipped CSS — the same trick as `cancel-confirm-border.spec.ts`.
 *
 * Positive: the shelf (`.tv-home`) and the episode list (`.tv-series-list`) carry the fade.
 * Negative: the series section carries it only at ≤900px, where the section itself becomes the
 * scroller; on a television-width viewport the section is a fixed grid and must not be masked.
 */
const TV_CSS = fs.readFileSync(path.join(__dirname, '../../apps/web/src/tv/tv.css'), 'utf8');
const SERIES_CSS = fs.readFileSync(
  path.join(__dirname, '../../apps/web/src/tv/tvSeries.css'),
  'utf8',
);

async function mount(page: Page, css: string, body: string): Promise<void> {
  await page.setContent(
    `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>`,
  );
}

async function maskOf(page: Page, selector: string): Promise<string> {
  return page.evaluate((sel) => {
    const style = getComputedStyle(document.querySelector(sel)!);
    return style.maskImage || style.webkitMaskImage;
  }, selector);
}

test('the shelf fades rows at its top and bottom edges', async ({ page }) => {
  await mount(page, TV_CSS, '<div class="tv-home"></div>');

  const mask = await maskOf(page, '.tv-home');
  expect(mask).toContain('linear-gradient');
  expect(mask).not.toBe('none');
});

test('the episode list fades rows at its top and bottom edges', async ({ page }) => {
  await mount(page, SERIES_CSS, '<ul class="tv-series-list"></ul>');

  const mask = await maskOf(page, '.tv-series-list');
  expect(mask).toContain('linear-gradient');
  expect(mask).not.toBe('none');
});

test('the series section fades only where it is the scroller', async ({ page }) => {
  await mount(page, SERIES_CSS, '<section class="tv-series"></section>');

  // Desktop widths: the list scrolls inside the section, the section itself is not masked.
  expect(await maskOf(page, '.tv-series')).toBe('none');

  // Phone widths: the section becomes the scroller, so the fade moves onto it.
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page, SERIES_CSS, '<section class="tv-series"></section>');
  const mask = await maskOf(page, '.tv-series');
  expect(mask).toContain('linear-gradient');
  expect(mask).not.toBe('none');
});
