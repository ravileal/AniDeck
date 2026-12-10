import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openRoute, prepare, settleFocus } from './harness';
import { SCREENS } from './screens';

/**
 * The season band of `/tv/series/:id`: the heading and the season are one block, that block is
 * centred in the panel, and the season takes the whole column as soon as it needs the room.
 *
 * The arrow-key contract judges *where the ring goes*; it says nothing about a list hung from the
 * top edge with the rest of the panel empty, which is the complaint this spec pins ("a lista de eps
 * movida para o topo em vez de centralizada e usando toda a altura disponível"). Measured before the
 * fix, against the recorded fixtures:
 *
 * - 1920×1080, the 13-episode season: the band ran from y=110 to 1032 (922 of 1080 px, 85.4%) while
 *   the panel's insets were 56 px above and 48 px below — the whole column 4 px under the panel's
 *   centre, and the band another 54 px lower because of the heading above it;
 * - 3840×2160, the 4K panel, where those same 13 rows fit (scrollHeight === clientHeight): 24 px of
 *   inset above the first row and 233 px of void below the last — the rows 105 px above the centre
 *   of their band, and no free space left around the block at all, because the list was `flex: 1`;
 * - 1920×1080 with a three-episode season: 24 px above, 502 px below — 239 px above the centre.
 *
 * After the fix the same three readings are 930 px of band and 48/48 insets, 24/24 px around the
 * rows inside a block that keeps 217 px of free space (109 above, 108 below), and 24/24 px inside a
 * block with 487 px of free space (244/243). Four properties, all measured — never a pixel
 * snapshot: the panel's inset is symmetric, the band owns what the column has left under the
 * heading, a season that fits is centred, and a season that does not fit is never cut.
 */

const SPEC = SCREENS.find((screen) => screen.name === 'tv-series')!;

/** The recorded season, trimmed for the case a panel is taller than the list. */
const DETAIL = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../visual/fixtures/series-detail.json'), 'utf8'),
) as { episodes: unknown[] };

/** The inset `tv.css` documents for the 10-foot screens: 48 px from every edge of the panel. */
const SAFE_MARGIN = 48;

/** Centring tolerance: a pixel of rounding either way is not a defect (the fits are exact). */
const CENTRE_TOLERANCE = 12;

/**
 * The heading and its margin above the band. The band cannot start at the column's own top.
 *
 * 54 px was the box of the 26 px uppercase heading. Run anime-tracker-ui-v3 shipped the heading at
 * 30 px sentence case (the owner's print), which measures 59 px of column before the band; the
 * constant follows the approved type, it is not a tolerance.
 */
const HEADING_ROOM = 57;

interface Frame {
  top: number;
  bottom: number;
  height: number;
}

interface Band {
  panel: Frame;
  column: Frame;
  head: Frame;
  band: Frame;
  rows: { count: number; first: Frame | null; last: Frame | null };
  scroll: { top: number; height: number; client: number };
}

/** The screen as the viewer measures it right now, in CSS pixels. */
async function measureBand(page: Page): Promise<Band> {
  return page.evaluate(() => {
    const frame = (selector: string): Frame => {
      const element = document.querySelector(selector);
      if (element === null) throw new Error(`no ${selector} on the screen`);
      const rect = element.getBoundingClientRect();
      return {
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        height: Math.round(rect.height),
      };
    };
    const rows = [...document.querySelectorAll('.tv-series-item')];
    const list = document.querySelector('[data-tv-shelf]');
    if (!(list instanceof HTMLElement)) throw new Error('the season band is not a scroller');
    return {
      panel: frame('[data-tv-series]'),
      column: frame('.tv-series-episodes'),
      head: frame('.tv-series-episodes-head'),
      band: frame('[data-tv-shelf]'),
      rows: {
        count: rows.length,
        first: rows[0] === undefined ? null : frame('.tv-series-item'),
        last:
          rows[rows.length - 1] === undefined
            ? null
            : frame('.tv-series-item-wrap:last-child .tv-series-item'),
      },
      scroll: { top: list.scrollTop, height: list.scrollHeight, client: list.clientHeight },
    };
  });
}

/** Free space above the heading and below the band, inside the column. `0` when it fills it. */
interface Surround {
  above: number;
  below: number;
  free: number;
}

function surround(band: Band): Surround {
  const above = band.head.top - band.column.top;
  const below = band.column.bottom - band.band.bottom;
  return { above, below, free: above + below };
}

/** How far the block sits from the middle of its column (positive = it sits low). */
function blockOffCentre(band: Band): number {
  const space = surround(band);
  return (space.above - space.below) / 2;
}

/** How far the rows' block sits from the middle of the band (positive = it sits low). */
function rowsOffCentre(band: Band): number {
  const first = band.rows.first;
  const last = band.rows.last;
  if (first === null || last === null) throw new Error('the season painted no rows');
  return (first.top - band.band.top - (band.band.bottom - last.bottom)) / 2;
}

test.describe('the season band of the series screen', () => {
  test('1920×1080: one symmetric inset, and the band owns the column under the heading', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await prepare(page);
    await openRoute(page, SPEC);
    const band = await measureBand(page);

    // The panel's safe margin is the same above and below, so the two columns are centred as a
    // block. It was 56/48 before this rule existed: an 8 px slide of the whole screen.
    expect(Math.abs(band.column.top - band.panel.top - SAFE_MARGIN)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(band.panel.bottom - band.column.bottom - (band.column.top - band.panel.top)),
    ).toBeLessThanOrEqual(1);

    // Thirteen episodes do not fit: the band takes everything the column has under the heading
    // (nothing else may take a share) and scrolls rather than clipping the season.
    expect(band.band.top - band.column.top).toBeLessThanOrEqual(HEADING_ROOM + 2);
    expect(band.column.bottom - band.band.bottom).toBeLessThanOrEqual(1);
    expect(band.band.height / band.panel.height).toBeGreaterThanOrEqual(0.85);
    expect(band.scroll.height).toBeGreaterThan(band.scroll.client);
  });

  test('3840×2160: a season that fits is centred, with the heading above it', async ({ page }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await prepare(page);
    await openRoute(page, SPEC);
    const band = await measureBand(page);
    const space = surround(band);

    // The 4K panel is the case where the recorded season fits (13 × 125 px rows in a 1793 px
    // block), so there is free space to place — and it belongs on both sides of the block.
    expect(band.scroll.height).toBe(band.scroll.client);
    expect(space.free).toBeGreaterThan(0);
    expect(Math.abs(blockOffCentre(band))).toBeLessThanOrEqual(CENTRE_TOLERANCE);

    // Inside the band the rows sit on the same inset above and below.
    expect(Math.abs(rowsOffCentre(band))).toBeLessThanOrEqual(CENTRE_TOLERANCE);
  });

  test('1920×1080 with a short season: the rows are centred, not hung from the top', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await prepare(page);
    // Three episodes: the season is far shorter than the column, which is the case the owner sees
    // on a series that has just started airing.
    await page.route('**/api/v1/series/2', async (route) => {
      await route.fulfill({ json: { ...DETAIL, episodes: DETAIL.episodes.slice(0, 3) } });
    });
    await openRoute(page, SPEC);
    const band = await measureBand(page);
    const space = surround(band);

    expect(band.rows.count).toBe(3);
    expect(band.scroll.height).toBe(band.scroll.client);
    expect(band.band.height).toBeLessThan(band.column.height);
    // Surplus space around a three-row block: 400 px was the 26 px heading's figure; the approved
    // 30 px heading takes the same 4–6 px back (measured 394 here), so the floor follows it.
    expect(space.free).toBeGreaterThan(390);
    expect(Math.abs(blockOffCentre(band))).toBeLessThanOrEqual(CENTRE_TOLERANCE);
    expect(Math.abs(rowsOffCentre(band))).toBeLessThanOrEqual(CENTRE_TOLERANCE);
  });

  test('1920×1080: walking to the first episode leaves its row whole', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await prepare(page);
    await openRoute(page, SPEC);

    // Up from wherever the resume episode is, until the ring clamps at the top of the season.
    for (let press = 0; press < 14; press += 1) {
      await page.keyboard.press('ArrowUp');
    }
    await settleFocus(page);
    const band = await measureBand(page);

    // The band must still be its own scroller: centring that swallowed the overflow would scroll
    // the first rows out of reach, and this is the row the viewer lands on coming back to a season.
    expect(band.scroll.top).toBe(0);
    expect(band.rows.first).not.toBeNull();
    expect((band.rows.first?.top ?? 0) - band.band.top).toBeGreaterThanOrEqual(20);
  });
});
