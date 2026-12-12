import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openRoute, prepare, settleFocus } from './harness';
import { SCREENS } from './screens';

/**
 * Run anime-tracker-ui-v8, FRENTE B — the operator's defects 3, 4 and 5 on the two screens of this
 * frente, measured at 1920×1080: «Lançamentos» (`/tv/season`) and the series detail
 * (`/tv/series/:id`). The library and the search wall belong to FRENTE C and are measured by
 * `tests/tv-nav/v8-shelf.spec.ts`, never here.
 *
 * - **defect 3** — one paint at a time, on the season wall and the episode list: while the top bar
 *   owns the ring (`ringOwner === 'bar'`), the screen paints **zero** controls and the bar item is
 *   the only selected one. Measured arrow-in, click and back-from-another-screen, ANTES / DURANTE /
 *   DEPOIS, with the positive (bar item painted) and the negative (grid zero) halves.
 * - **defect 4** — on the season wall an anime card's selection is the **cover only**: the ring, the
 *   zoom and the glow live on `.tv-tile-thumb`; the title and the meta line sit outside the ring,
 *   unscaled and unshadowed. Geometry is read live (the cover grows ~6 %, the title does not).
 * - **defect 5** — anime cards carry no «Adicionar» (+): no `[data-tv-season-add]` and no
 *   `.tv-season-add` anywhere on the season screen, and no height reserved for the pill.
 *
 * Every case writes its screenshot and its measured JSON before asserting, so a red run still
 * leaves the evidence (`before/`) and a green run leaves the same names under `after/`.
 */

const SEASON = SCREENS.find((screen) => screen.name === 'tv-season')!;
const SERIES = SCREENS.find((screen) => screen.name === 'tv-series')!;

/** The run's print directory: fixed by the manager's contract, overridable for a phase folder. */
const OUT =
  process.env.V8_PRINTS_DIR ??
  '/home/ravi/.local/state/nrv-orch/runs/anime-tracker-ui-v8/prints/02-cards-rings';

/** Writes the evidence of a state (JSON + 1920×1080 screenshot) before any assertion runs. */
async function capture(page: Page, slug: string, measured: unknown): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${slug}.json`), `${JSON.stringify(measured, null, 2)}\n`);
  await page.screenshot({ path: path.join(OUT, `${slug}.png`), fullPage: false });
}

interface Paint {
  /** Bar items carrying the block of light (`:focus`). */
  barFocused: string[];
  /** Every ring stop painted as focused (`[data-tv-card][data-focused="true"]`). */
  cards: string[];
  /** The subset of `cards` inside the screen's own wall. */
  gridCards: string[];
  /** The browser's focused control, by its own id. */
  active: string | null;
}

const paint = async (page: Page): Promise<Paint> =>
  page.evaluate(() => {
    const idOf = (element: Element): string | null =>
      element.getAttribute('data-card-id') ??
      element.getAttribute('data-item-id') ??
      element.getAttribute('data-chip-id') ??
      (element.classList.contains('tv-rail-search-input') ? 'tv-rail-search-input' : null);
    const active = document.activeElement;
    return {
      barFocused: [...document.querySelectorAll<HTMLElement>('[data-tv-topnav-item]')]
        .filter((item) => item.matches(':focus'))
        .map((item) => item.getAttribute('data-item-id') ?? '?'),
      cards: [...document.querySelectorAll<HTMLElement>('[data-tv-card][data-focused="true"]')].map(
        (card) => card.getAttribute('data-card-id') ?? '?',
      ),
      gridCards: [...document.querySelectorAll<HTMLElement>('[data-tv-card][data-focused="true"]')]
        .filter((card) => card.closest('[data-tv-season-grid], .tv-home-grid') !== null)
        .map((card) => card.getAttribute('data-card-id') ?? '?'),
      active: active === null ? null : idOf(active),
    };
  });

/** The four measurements of an anime card: box, cover, title and the pseudo-element rings. */
async function measureCard(page: Page, focusedSelector: string) {
  return page.evaluate((selector: string) => {
    const tile = document.querySelector<HTMLElement>(selector);
    if (tile === null) throw new Error(`no focused card: ${selector}`);
    const thumb = tile.querySelector<HTMLElement>('.tv-tile-thumb');
    const title = tile.querySelector<HTMLElement>('.tv-tile-title');
    if (thumb === null || title === null) throw new Error('card without cover or title');
    const box = (element: Element | null) =>
      element === null ? null : element.getBoundingClientRect().toJSON();
    const pseudo = (element: Element | null, which: string) => {
      if (element === null) return null;
      const style = getComputedStyle(element, which);
      return {
        content: style.content,
        padding: style.padding,
        inset: [style.top, style.left, style.bottom, style.right],
        background: style.backgroundImage,
      };
    };
    return {
      tile: box(tile),
      thumb: box(thumb),
      title: box(title),
      tileTransform: getComputedStyle(tile).transform,
      thumbTransform: getComputedStyle(thumb).transform,
      tileShadow: getComputedStyle(tile).boxShadow,
      thumbShadow: getComputedStyle(thumb).boxShadow,
      tileRing: pseudo(tile, '::before'),
      thumbRing: pseudo(thumb, '::before'),
    };
  }, focusedSelector);
}

/** A resting sibling of the focused card, same grid/row, to compare geometry against. */
async function measureSibling(page: Page, focusedSelector: string) {
  return page.evaluate((selector: string) => {
    const tile = document.querySelector<HTMLElement>(selector);
    if (tile === null) throw new Error(`no focused card: ${selector}`);
    const slot = tile.parentElement;
    const candidates = slot === null ? [] : [...(slot.parentElement?.children ?? [])];
    const sibling = candidates
      .map((node) => node.querySelector<HTMLElement>('.tv-tile'))
      .find((node) => node !== null && node !== tile && node.dataset.focused !== 'true');
    if (sibling === null || sibling === undefined) return null;
    const thumb = sibling.querySelector<HTMLElement>('.tv-tile-thumb');
    const title = sibling.querySelector<HTMLElement>('.tv-tile-title');
    return {
      tile: sibling.getBoundingClientRect().toJSON(),
      thumb: thumb === null ? null : thumb.getBoundingClientRect().toJSON(),
      title: title === null ? null : title.getBoundingClientRect().toJSON(),
    };
  }, focusedSelector);
}

/**
 * The settled paint: samples the DOM until five consecutive readings are identical.
 *
 * The route change, the browser's history focus restore and the ring's own paint land in different
 * frames; a single read can catch the screen mid-hand-over. This waits for the frame to stop — it
 * does not relax what is asserted afterwards.
 */
async function settledPaint(page: Page): Promise<Paint> {
  let previous = '';
  let stable = 0;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const current = await paint(page);
    const signature = JSON.stringify(current);
    if (signature === previous) {
      stable += 1;
      if (stable >= 5) return current;
    } else {
      stable = 0;
      previous = signature;
    }
    await page.waitForTimeout(100);
  }
  throw new Error('the paint never settled');
}

const brand = '255, 77, 141';

test.beforeEach(async ({ page }) => {
  await prepare(page);
});

/* --------------------------------------------------------------------------------------------- */
/* Defect 3 — one paint at a time on the season screen                                             */
/* --------------------------------------------------------------------------------------------- */

test.describe('defect 3 — season: the wall lets go when the bar owns the ring', () => {
  test('arrow: wall → tabs → bar → back to the wall', async ({ page }) => {
    await openRoute(page, SEASON);
    await settleFocus(page);

    // ANTES: the ring is on a poster — one painted control, the bar only orients.
    const before = await paint(page);
    await capture(page, 'before-season-arrow', before);
    expect(before.barFocused).toEqual([]);
    expect(before.gridCards).toHaveLength(1);
    expect(before.cards).toHaveLength(1);

    // DURANTE: ↑ to the tabs, then ↑ to the bar — the bar item is the only paint.
    await page.keyboard.press('ArrowUp');
    await settleFocus(page);
    const onTabs = await paint(page);
    expect(onTabs.cards).toHaveLength(1);
    expect(onTabs.cards[0]!.startsWith('tab:')).toBe(true);

    await page.keyboard.press('ArrowUp');
    await settleFocus(page);
    const inBar = await paint(page);
    await capture(page, 'during-season-bar', inBar);
    expect(inBar.barFocused).toEqual(['season']);
    expect(inBar.cards).toEqual([]);
    expect(inBar.gridCards).toEqual([]);

    // DEPOIS: ↓ returns to the tab the ring left from (one paint), ↓ again reaches the wall.
    await page.keyboard.press('ArrowDown');
    await settleFocus(page);
    const toTabs = await paint(page);
    await capture(page, 'after-season-return', toTabs);
    expect(toTabs.barFocused).toEqual([]);
    expect(toTabs.cards).toHaveLength(1);
    expect(toTabs.cards[0]!.startsWith('tab:')).toBe(true);
    expect(toTabs.active).toBe(toTabs.cards[0]);

    await page.keyboard.press('ArrowDown');
    await settleFocus(page);
    const toWall = await paint(page);
    expect(toWall.gridCards).toHaveLength(1);
    expect(toWall.active).toBe(toWall.gridCards[0]);
  });

  test('click: the bar item claims the ring and the wall paints zero', async ({ page }) => {
    await openRoute(page, SEASON);
    await settleFocus(page);
    const before = await paint(page);
    expect(before.cards).toHaveLength(1);

    // DURANTE/DEPOIS: the pointer presses the bar's current item — the bar keeps the ring and the
    // wall lets go of the poster it was painting.
    await page.locator('[data-item-id="season"]').click();
    await settleFocus(page);
    const clicked = await paint(page);
    await capture(page, 'during-season-click', clicked);
    expect(clicked.barFocused).toEqual(['season']);
    expect(clicked.cards).toEqual([]);
    expect(clicked.gridCards).toEqual([]);
  });

  test('return from another screen: exactly one control painted, never two', async ({ page }) => {
    await openRoute(page, SEASON);
    await settleFocus(page);
    await page.locator('[data-item-id="library"]').click();
    await page.waitForFunction(() => window.location.pathname === '/tv');
    await settleFocus(page);

    await page.locator('[data-item-id="season"]').click();
    await page.waitForFunction(() => window.location.pathname === '/tv/season');
    await settleFocus(page);
    const returned = await paint(page);
    await capture(page, 'during-season-from-nav', returned);
    // One paint, whichever subtree owns it; never the menu item *and* the last grid card.
    expect(returned.barFocused.length + returned.cards.length).toBe(1);
  });
});

/* --------------------------------------------------------------------------------------------- */
/* Defect 3 — the series detail (episode list beside the bar)                                      */
/* --------------------------------------------------------------------------------------------- */

test.describe('defect 3 — series: the episode list lets go when the bar owns the ring', () => {
  test('arrow: the last painted episode is unpainted at the bar, and comes back on ↓', async ({
    page,
  }) => {
    await openRoute(page, SERIES);
    await settleFocus(page);

    // ANTES: one episode row painted.
    const before = await paint(page);
    await capture(page, 'before-series-wall', before);
    expect(before.cards).toHaveLength(1);
    expect(before.barFocused).toEqual([]);
    const painted = before.cards[0];

    // DURANTE: ↑ walks up the season and hands the ring to the bar on its first line.
    for (let press = 0; press < 14; press += 1) {
      if ((await paint(page)).barFocused.length > 0) break;
      await page.keyboard.press('ArrowUp');
      await settleFocus(page);
    }
    const inBar = await paint(page);
    await capture(page, 'during-series-bar', inBar);
    expect(inBar.barFocused).toEqual(['library']);
    expect(inBar.cards).toEqual([]);
    expect(inBar.cards).not.toContain(painted);

    // DEPOIS: ↓ returns to the list — exactly one row painted, the browser focus on it.
    await page.keyboard.press('ArrowDown');
    await settleFocus(page);
    const back = await paint(page);
    await capture(page, 'after-series-return', back);
    expect(back.barFocused).toEqual([]);
    expect(back.cards).toHaveLength(1);
    expect(back.active).toBe(back.cards[0]);
  });

  test('return from another screen: exactly one row painted, no bar item', async ({ page }) => {
    await openRoute(page, SERIES);
    await settleFocus(page);
    await page.locator('[data-item-id="library"]').click();
    await page.waitForFunction(() => window.location.pathname === '/tv');
    // The SPA's history entry: `page.goBack()` waits for a document load that never comes.
    await page.evaluate(() => window.history.back());
    await page.waitForFunction(() => window.location.pathname === '/tv/series/2');
    await settleFocus(page);

    // The contract is "one paint, and the browser's focus on it". Read the settled frame — the
    // route change, the browser's focus restore and the ring's paint land in different frames — and
    // assert the defect's negative half: never the bar item *and* the last row at the same time.
    const returned = await settledPaint(page);
    await capture(page, 'after-series-history', returned);
    expect(returned.cards.length + returned.barFocused.length).toBe(1);
    if (returned.cards.length === 1) {
      expect(returned.active).toBe(returned.cards[0]);
      expect(returned.barFocused).toEqual([]);
    } else {
      expect(returned.active).toBe(returned.barFocused[0]);
      expect(returned.cards).toEqual([]);
    }

    // And the screen is not a dead end: ↓ gives the ring back to the list, one row, focused.
    await page.keyboard.press('ArrowDown');
    const afterDown = await settledPaint(page);
    expect(afterDown.barFocused).toEqual([]);
    expect(afterDown.cards).toHaveLength(1);
    expect(afterDown.active).toBe(afterDown.cards[0]);
  });
});

/* --------------------------------------------------------------------------------------------- */
/* Defect 4 — the ring, the zoom and the shadow of an anime card are the cover's                   */
/* --------------------------------------------------------------------------------------------- */

interface CardCase {
  slug: string;
  /** Opens the screen and leaves the ring on an anime poster. */
  open: (page: Page) => Promise<void>;
}

const CARD_CASES: readonly CardCase[] = [
  {
    slug: 'season',
    open: async (page) => {
      await openRoute(page, SEASON);
      await settleFocus(page);
    },
  },
];

for (const cardCase of CARD_CASES) {
  test(`defect 4 — ${cardCase.slug}: ring, zoom and shadow on the cover only`, async ({ page }) => {
    await cardCase.open(page);
    const selector = '[data-tv-card][data-focused="true"]';
    const measured = await measureCard(page, selector);
    const sibling = await measureSibling(page, selector);
    await capture(page, `defect4-${cardCase.slug}`, { measured, sibling });

    // POSITIVO: the cover wears the brand ring and the brand glow; it is the cover that grows.
    expect(measured.thumbRing?.content).not.toBe('none');
    expect(measured.thumbRing?.padding).toBe('3px');
    expect(measured.thumbRing?.background).toContain('linear-gradient');
    expect(measured.thumbShadow).toContain(brand);
    expect(measured.thumbTransform).not.toBe('none');

    // NEGATIVO: the card itself is not transformed, not shadowed and draws no ring.
    expect(measured.tileTransform).toBe('none');
    expect(measured.tileShadow).toBe('none');
    expect(measured.tileRing?.content ?? 'none').toBe('none');

    // GEOMETRIA: the cover grows ~6 % against a resting sibling of the same line…
    expect(sibling).not.toBeNull();
    const ratio = measured.thumb!.width / sibling!.thumb!.width;
    expect(ratio).toBeGreaterThan(1.03);
    expect(ratio).toBeLessThan(1.09);

    // …and the title does not: same width, same box, outside the cover's ring.
    expect(Math.abs(measured.title!.width - sibling!.title!.width)).toBeLessThan(1.5);
    expect(Math.abs(measured.title!.height - sibling!.title!.height)).toBeLessThan(1.5);
    // The title starts after the cover's *layout* box (the zoom grows the cover into the gap).
    const layoutBottom = measured.thumb!.top + measured.thumb!.height / 1.06;
    expect(measured.title!.top).toBeGreaterThanOrEqual(layoutBottom - 0.5);
  });
}

/* --------------------------------------------------------------------------------------------- */
/* Defect 5 — no «Adicionar» (+) on anime cards                                                    */
/* --------------------------------------------------------------------------------------------- */

test.describe('defect 5 — no add button on anime cards', () => {
  test('season: the pill and its space are gone from every poster', async ({ page }) => {
    await openRoute(page, SEASON);
    await settleFocus(page);
    const counts = await page.evaluate(() => ({
      buttons: document.querySelectorAll('[data-tv-season-add]').length,
      classes: document.querySelectorAll('.tv-season-add').length,
      nestedButtons: [...document.querySelectorAll('[data-tv-season-grid] .tv-tile')].filter(
        (tile) => tile.querySelector('button') !== null,
      ).length,
      posters: document.querySelectorAll('[data-tv-season-grid] .tv-tile').length,
      /** The pill's row does not reserve height any more: slot height == tile height. */
      slotExtra: [...document.querySelectorAll('[data-tv-season-grid] .tv-season-slot')].map(
        (slot) => {
          const tile = slot.querySelector('.tv-tile');
          if (tile === null) return 0;
          return Math.abs(
            slot.getBoundingClientRect().height - tile.getBoundingClientRect().height,
          );
        },
      ),
    }));
    await capture(page, 'defect5-season', counts);
    expect(counts.posters).toBeGreaterThan(0);
    expect(counts.buttons).toBe(0);
    expect(counts.classes).toBe(0);
    expect(counts.nestedButtons).toBe(0);
    expect(Math.max(...counts.slotExtra)).toBeLessThanOrEqual(1);
  });
});
