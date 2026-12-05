import { expect, test } from '@playwright/test';
import { stubApi } from './api-stub';
import { settle } from './screen';

/**
 * `/tv/series/2` — the ficha's column and the still's corner are two different boxes (T-geometry).
 *
 * The panel (`SeriesView`'s `.tv-series-info`) and the round `i` of a failed still used to share one
 * class name, and the button's rules — 46 px square, 50% radius — won the cascade, so the panel was
 * measured as 46×46 with nine children squeezed into it. A class-name assertion would only pin the
 * spelling; what the product promises is geometry: the panel fills the grid's left column, its
 * children stack without overlapping, and the corner keeps the still's 46 px target. Reusing the
 * name on either element fails one of the two measurements.
 *
 * Measured on the settled screen the viewer sees: motion frozen, the list scrolled to the resumed
 * episode.
 */

const FIXED_NOW = new Date('2026-12-04T15:00:00.000Z');

const PANEL = '[data-tv-series] > .tv-series-info';
const CORNER = '[data-info-id]';

interface Box {
  tag: string;
  x: number;
  y: number;
  w: number;
  h: number;
  display: string;
  radius: string;
}

test.describe('tv-series ficha × still corner', () => {
  test('/tv/series/2 keeps the panel in its column and the corner at 46 px', async ({ page }) => {
    await stubApi(page);
    await page.clock.setFixedTime(FIXED_NOW);
    await page.goto('/tv/series/2');
    await page.locator('[data-tv-series] .tv-series-item').first().waitFor({ state: 'visible' });
    await settle(page);

    const reading = await page.evaluate(
      ({
        panelSelector,
        cornerSelector,
      }): {
        panel: Box | null;
        children: Box[];
        corners: Box[];
        panelText: string;
      } => {
        const box = (element: Element | null): Box | null => {
          if (element === null) return null;
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            tag: element.tagName.toLowerCase(),
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            w: Math.round(rect.width),
            h: Math.round(rect.height),
            display: style.display,
            radius: style.borderRadius,
          };
        };
        const panel = document.querySelector(panelSelector);
        return {
          panel: box(panel),
          children: (panel === null ? [] : [...panel.children])
            .map((child) => box(child))
            .filter((child): child is Box => child !== null),
          corners: [...document.querySelectorAll(cornerSelector)]
            .map((corner) => box(corner))
            .filter((corner): corner is Box => corner !== null),
          panelText: (panel?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        };
      },
      { panelSelector: PANEL, cornerSelector: CORNER },
    );

    expect(reading.panel, 'the ficha panel must exist').not.toBeNull();
    const panel = reading.panel as Box;

    // The left column of `.tv-series` at 1280/1440/1920 is 599/682/932 px wide; anything at the
    // button's 46 px means the two rules collided again.
    expect(panel.w, 'panel width').toBeGreaterThan(500);
    expect(panel.h, 'panel height').toBeGreaterThan(500);
    expect(panel.display, 'panel still lays its children in a column').toBe('flex');

    // Nine children carry the screen's copy: eyebrow, title, meta, next, facts, synopsis, chips,
    // the chips hint and the removal chip. Squeezed into 46 px they all overlap.
    expect(reading.children.length, 'text children of the panel').toBeGreaterThanOrEqual(9);
    expect(reading.panelText).toContain('Tokyo Revengers');
    expect(reading.panelText).toContain('em exibição');

    let previousBottom = -Infinity;
    for (const child of reading.children.filter((c) => c.w > 0 && c.h > 0)) {
      expect(child.w, `child <${child.tag}> fits the column`).toBeLessThanOrEqual(panel.w);
      expect(child.y, `child <${child.tag}> starts below the previous one`).toBeGreaterThanOrEqual(
        previousBottom - 1,
      );
      previousBottom = child.y + child.h;
    }

    // The failed stills keep the round 46 px corner: the button's own measure, not the panel's.
    expect(reading.corners.length, 'failed stills paint the info corner').toBeGreaterThanOrEqual(1);
    for (const corner of reading.corners) {
      expect(corner.tag).toBe('button');
      expect(corner.w, 'corner width').toBe(46);
      expect(corner.h, 'corner height').toBe(46);
      expect(corner.radius, 'corner radius').toBe('50%');
    }
  });
});
