import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The cancel confirmation must stay red even while the button keeps focus.
 * The focus rule uses the accent (green/teal) border; when it outranks the confirm rule,
 * the armed state looks like a normal focused control instead of a destructive one.
 * This measures the browser cascade, not CSS text.
 */
const CSS = fs.readFileSync(path.join(__dirname, '../../apps/web/src/tv/tvSeries.css'), 'utf8');

test('armed cancel keeps the danger border while focused', async ({ page }) => {
  await page.setContent(`<!doctype html><html><head><style>
    :root { --accent: #00c9a7; --danger: #ff6b6b; --text: #eaf0f8; --muted: #9fb4cd; }
    ${CSS}
  </style></head><body>
    <button class="tv-series-cancel" data-cancel-id="1:2" data-cancel-confirm="true"
      data-cancel-focused="true" aria-label="Cancelando…">x</button>
  </body></html>`);

  const border = await page.evaluate(
    () => getComputedStyle(document.querySelector('.tv-series-cancel')!).borderTopColor,
  );
  expect(border).toBe('rgb(255, 107, 107)');
  expect(border).not.toBe('rgb(0, 201, 167)');
});
