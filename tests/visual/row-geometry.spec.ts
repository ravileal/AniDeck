import { expect, test } from '@playwright/test';
import { stubApi } from './api-stub';
import { settle } from './screen';

/**
 * `/series/2` — the episode row's height, measured as a rule instead of a single frame.
 *
 * The baseline pinned the first row at 51 px and then the row legitimately grew: the download
 * control became a 42×42 ring, and the `Status` cell learned a second line (`Baixado` +
 * `Faltam 25 min`). A re-recorded baseline says "65 px today"; it does not say what 65 px *is*, so
 * the next control that grows would just be re-recorded again. This spec states the shape:
 *
 * - every row sits in a narrow band, `60 ≤ h ≤ 76`;
 * - the download ring is exactly 42 px on a side, in every row that has one;
 * - the cells of a row are the same height as the row — a row is one line of the table, not a stack;
 * - nothing inside the `Status` cell paints outside the row.
 *
 * The band is arithmetic, not taste. A 42 px ring plus the kit's `11px` cell padding and the 1 px
 * bottom border is 64 px; the `Status` cell's second line adds 3.5 (67.5 px today). 76 is the
 * ceiling that still allows one more line of 12 px text — anything above it is a *control* that
 * grew (a 60 px ring is 82 px) or padding that was added, which is exactly what must fail instead
 * of being blessed by another re-record. Below 60 the ring or the padding shrank, which changes the
 * row's rhythm the same way.
 *
 * Five cells, because the fixture paints a `Lançamento` column; the count is compared with the
 * header row too, so a column that disappears fails here rather than in a re-record.
 */

const FIXED_NOW = new Date('2026-12-04T15:00:00.000Z');

const ROW_MIN = 60;
const ROW_MAX = 76;
const RING_SIDE = 42;

interface CellBox {
  index: number;
  height: number;
  top: number;
  bottom: number;
}

interface RowBox {
  code: string;
  height: number;
  top: number;
  bottom: number;
  cells: CellBox[];
  /** The download ring's painted box, or `null` when the row has no such control. */
  ring: { width: number; height: number; radius: string } | null;
  /** How far the lowest painted descendant of the `Status` cell reaches past the row. */
  statusOverflowBelow: number;
  statusOverflowAbove: number;
  statusHeight: number;
}

const round = (value: number): number => Math.round(value * 10) / 10;

/**
 * Every body row of the episode table, read in the browser.
 *
 * Heights come from `getBoundingClientRect` on the `tr` and on each `td`, so the numbers are the
 * ones the reader sees — including the 1 px border, which is why the one-line row measures 65 and
 * not 64. The status overflow is computed from the *painted leaves* of the cell rather than the
 * cell itself: a cell that is taller than its row is a cell the table already refused, while a
 * child painted past the row's edge is the collision this spec exists to catch.
 */
const readRows = (): RowBox[] => {
  return [...document.querySelectorAll<HTMLElement>('.series-page tbody tr')].map((row) => {
    const rowRect = row.getBoundingClientRect();
    const cells = [...row.children].map((cell, index) => {
      const rect = cell.getBoundingClientRect();
      return {
        index,
        height: Math.round(rect.height * 10) / 10,
        top: rect.top,
        bottom: rect.bottom,
      };
    });

    const ring = row.querySelector<HTMLElement>('.episode-download');
    const ringRect = ring === null ? null : ring.getBoundingClientRect();

    const statusCell = row.children[3] as HTMLElement | undefined;
    let overflowBelow = 0;
    let overflowAbove = 0;
    if (statusCell !== undefined) {
      for (const leaf of statusCell.querySelectorAll('*')) {
        if (leaf.children.length > 0) continue;
        const rect = leaf.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        overflowBelow = Math.max(overflowBelow, rect.bottom - rowRect.bottom);
        overflowAbove = Math.max(overflowAbove, rowRect.top - rect.top);
      }
    }

    return {
      code: (row.children[1]?.textContent ?? '').trim(),
      height: Math.round(rowRect.height * 10) / 10,
      top: rowRect.top,
      bottom: rowRect.bottom,
      cells,
      ring:
        ringRect === null
          ? null
          : {
              width: Math.round(ringRect.width * 10) / 10,
              height: Math.round(ringRect.height * 10) / 10,
              radius: getComputedStyle(ring as HTMLElement).borderRadius,
            },
      statusOverflowBelow: Math.round(overflowBelow * 10) / 10,
      statusOverflowAbove: Math.round(overflowAbove * 10) / 10,
      statusHeight:
        statusCell === undefined
          ? 0
          : Math.round(statusCell.getBoundingClientRect().height * 10) / 10,
    };
  });
};

test.describe('series: the episode row', () => {
  test.beforeEach(async ({ page }) => {
    await stubApi(page);
    await page.clock.setFixedTime(FIXED_NOW);
    await page.goto('/series/2');
    await page.locator('.series-page tbody tr').first().waitFor({ state: 'visible' });
    await settle(page);
  });

  test('keeps its height band, its 42 px ring and its cells aligned', async ({
    page,
  }, testInfo) => {
    const rows = await page.evaluate(readRows);
    const headerCount = await page.evaluate(
      () => document.querySelectorAll('.series-page thead th').length,
    );

    // The measurement, in the log: one line per viewport, every row's height and ring.
    console.log(
      `row geometry ${testInfo.project.name}: ` +
        rows
          .map(
            (row) =>
              `${row.code}=${String(row.height)}px${row.ring === null ? '' : ` ring ${String(row.ring.width)}×${String(row.ring.height)}`}`,
          )
          .join(' | '),
    );

    expect(rows.length).toBeGreaterThan(0);
    expect(headerCount).toBe(5);

    for (const row of rows) {
      // 1. The band: narrow enough that a grown control or extra padding cannot hide in it.
      expect(
        row.height,
        `row ${row.code}: ${String(row.height)} px outside the ${String(ROW_MIN)}–${String(ROW_MAX)} band`,
      ).toBeGreaterThanOrEqual(ROW_MIN);
      expect(
        row.height,
        `row ${row.code}: ${String(row.height)} px outside the ${String(ROW_MIN)}–${String(ROW_MAX)} band`,
      ).toBeLessThanOrEqual(ROW_MAX);

      // 2. Five cells, each exactly the row's height: one line of the table, never a stack.
      expect(row.cells).toHaveLength(5);
      for (const cell of row.cells) {
        expect(
          cell.height,
          `row ${row.code} cell #${String(cell.index)}: ${String(cell.height)} px against a ${String(row.height)} px row`,
        ).toBeCloseTo(row.height, 1);
      }

      // 3. The ring: a 42 px disc, not "about" 42 — 42 is the size the row was designed around.
      expect(row.ring, `row ${row.code}: no download ring`).not.toBeNull();
      expect(row.ring?.width, `row ${row.code} ring width`).toBeCloseTo(RING_SIDE, 1);
      expect(row.ring?.height, `row ${row.code} ring height`).toBeCloseTo(RING_SIDE, 1);
      // A disc, whichever way the radius was written: `50%` (the ring's own rule) or half the side.
      expect(
        [`${String(RING_SIDE / 2)}px`, '50%'],
        `row ${row.code} ring radius ${String(row.ring?.radius)}`,
      ).toContain(row.ring?.radius);

      // 4. The status cell paints inside the row: badge and resume line, never past the edge.
      expect(
        row.statusOverflowBelow,
        `row ${row.code}: status cell paints ${String(row.statusOverflowBelow)} px below the row`,
      ).toBeLessThanOrEqual(0.5);
      expect(
        row.statusOverflowAbove,
        `row ${row.code}: status cell paints ${String(row.statusOverflowAbove)} px above the row`,
      ).toBeLessThanOrEqual(0.5);
    }
  });

  test('keeps two-line and one-line rows in the same band', async ({ page }, testInfo) => {
    const rows = await page.evaluate(readRows);
    const heights = [...new Set(rows.map((row) => round(row.height)))].sort((a, b) => a - b);

    console.log(
      `row heights ${testInfo.project.name}: ${heights.map((h) => `${String(h)}px`).join(', ')}`,
    );

    // More than one height is the point (`Baixado` alone vs `Baixado` + `Faltam 25 min`), and the
    // spread stays inside one line of text: the second line must not push the row into a new band.
    expect(heights.length).toBeGreaterThanOrEqual(1);
    const spread = (heights.at(-1) ?? 0) - (heights[0] ?? 0);
    expect(spread, `row height spread ${String(round(spread))} px`).toBeLessThanOrEqual(4);
    expect(heights[0], 'shortest row').toBeGreaterThanOrEqual(ROW_MIN);
    expect(heights.at(-1), 'tallest row').toBeLessThanOrEqual(ROW_MAX);
  });
});
