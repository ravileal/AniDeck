import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The gradient pills carry no border (operator): the active series chip and the active season
 * tab paint their brand gradient edge to edge — the 3px reserved border box they share with
 * their inactive siblings is traded for padding, so the pill's outer size does not change.
 * jsdom cannot resolve a border from a stylesheet, so this measures the computed style in
 * Chromium over the real shipped CSS — the same trick as `cancel-confirm-border.spec.ts`.
 *
 * Positive: active chip/tab compute `border-top-width: 0px`.
 * Negative: the inactive chip keeps its 3px reserved border (the focus ring's room).
 */
const SERIES_CSS = fs.readFileSync(
  path.join(__dirname, '../../apps/web/src/tv/tvSeries.css'),
  'utf8',
);
const SEASON_CSS = fs.readFileSync(
  path.join(__dirname, '../../apps/web/src/tv/tvSeason.css'),
  'utf8',
);

async function mount(page: Page, css: string, body: string): Promise<void> {
  await page.setContent(
    `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>`,
  );
}

async function borderTopOf(page: Page, selector: string): Promise<string> {
  return page.evaluate((sel) => {
    const style = getComputedStyle(document.querySelector(sel)!);
    return `${style.borderTopWidth} ${style.borderTopStyle}`;
  }, selector);
}

test('the active series chip has no border; the inactive one keeps its reserved 3px', async ({
  page,
}) => {
  await mount(
    page,
    SERIES_CSS,
    '<button class="tv-series-chip" data-active="true">Automático</button>' +
      '<button class="tv-series-chip" data-active="false">Monitorando</button>',
  );

  expect(await borderTopOf(page, '.tv-series-chip[data-active="true"]')).toBe('0px none');
  expect(await borderTopOf(page, '.tv-series-chip[data-active="false"]')).toBe('3px solid');
});

test('the active season tab has no border', async ({ page }) => {
  await mount(
    page,
    SEASON_CSS,
    '<div data-tv-season><button class="tv-season-tab" data-active="true">Temporada atual</button></div>',
  );

  expect(await borderTopOf(page, '.tv-season-tab[data-active="true"]')).toBe('0px none');
});
