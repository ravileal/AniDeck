import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { stubApi } from './api-stub';

/**
 * The library's layer contract, measured where jsdom cannot: the three owner reports of the
 * library screen (the airing strip sharing the page, the rail mirroring the search, the results
 * stacking over the shelf) are all about what is painted and where.
 *
 * Unlike `library.spec.ts` this is not a baseline: each test asserts the invariant itself, so a
 * revert fails here on the first run instead of waiting for a re-recording.
 */

/** A locator's box, or a failure that names the selector instead of measuring a null. */
async function box(
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const measured = await locator.boundingBox();
  if (measured === null) throw new Error('the element is not painted');
  return measured;
}

/** The library screen after its own read answered: the grid is the anchor. */
async function openLibrary(page: Page): Promise<void> {
  await stubApi(page);
  await page.goto('/');
  await page.locator('.library-page .ui-item-grid-cell').first().waitFor({ state: 'visible' });
}

test.describe('library layers', () => {
  test('the library is its own list: the airing cour is not painted under the grid (bug a)', async ({
    page,
  }) => {
    await openLibrary(page);

    await expect(page.locator('.library-page [aria-label="Lançando agora"]')).toHaveCount(0);
    await expect(page.locator('.library-season-strip')).toHaveCount(0);

    // The grid is the last block of the page: only the page's own bottom padding follows it.
    const pageBox = await box(page.locator('.library-page'));
    const gridBox = await box(page.locator('.library-page .ui-item-grid'));
    const below = pageBox.y + pageBox.height - (gridBox.y + gridBox.height);
    expect(below).toBeLessThan(40);
  });

  test('a search replaces the library instead of stacking over it (bug c)', async ({ page }) => {
    await stubApi(page);
    await page.goto('/?q=yagate');
    await page.locator('.library-page .ui-item--poster').first().waitFor({ state: 'visible' });

    await expect(page.locator('.library-main')).toHaveCount(0);
    await expect(page.locator('.library-season-strip')).toHaveCount(0);
    await expect(page.locator('.library-page').getByText('Sua estante')).toHaveCount(0);

    // The results start right under the header: no library block sits between the two.
    const header = await box(page.locator('.library-header'));
    const panel = await box(page.locator('.library-page > .ui-card').first());
    const gap = panel.y - (header.y + header.height);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(48);
  });

  test('the rail never hosts the library search, even while open (bug b)', async ({ page }) => {
    await stubApi(page);
    await page.goto('/?q=yagate');
    await page.locator('.library-page .ui-item--poster').first().waitFor({ state: 'visible' });

    // Open the rail the way a reader does: the pointer enters it.
    await page.mouse.move(20, 420);
    const rail = page.locator('.app-sidebar');
    await expect(rail).toHaveAttribute('data-expanded', 'true');

    await expect(rail.locator('input')).toHaveCount(0);
    await expect(rail.locator('[role="combobox"]')).toHaveCount(0);
    await expect(rail.locator('[role="listbox"]')).toHaveCount(0);

    // The one field is the header's, and it still holds the term.
    const field = page.getByRole('searchbox', { name: 'Buscar na biblioteca' });
    await expect(field).toHaveValue('yagate');
    const fieldBox = await box(field);
    const railBox = await box(rail);
    expect(fieldBox.x).toBeGreaterThan(railBox.x + railBox.width);
  });
});
