import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openRoute, prepare, settleFocus } from './harness';
import { SCREENS } from './screens';

/**
 * The operator's v7 defect list, as measured screens: what the chrome really paints at 1920×1080.
 *
 * Four defects live here, all of them states rather than pixels:
 *
 * - **one paint** — with the ring anywhere, exactly one control looks selected: the bar item under
 *   the ring, or the card on the wall. The previous stop loses its paint on every path (arrow, a
 *   pointer click, a return from another screen);
 * - **the search opens unpainted** — the field owns the caret and no poster is painted as focused;
 * - **the search wait is the mode's one loading block** (`TvLoading`: mark + ring + `role=status`),
 *   centred, and the empty answer's ways out are centred with it;
 * - **the card's ring wraps the card** — the band and its glow live on the card's outer box, so the
 *   title and the meta line are inside the ring, not the poster alone.
 *
 * Each case measures ANTES / DURANTE / DEPOIS and asserts both halves: what must be painted and what
 * must not. A number is read from the live DOM, never from the sheet.
 */

const TV = SCREENS[0]!;

const SEARCH_FIXTURE = path.join(__dirname, '..', 'visual', 'fixtures', 'metadata-search.json');
const searchRows = JSON.parse(fs.readFileSync(SEARCH_FIXTURE, 'utf8')) as unknown[];

interface Paint {
  /** Bar items with the block of light — the ring's own paint (`:focus`). */
  barFocused: string[];
  /** Bar items carrying the «where I am» marker; at most one, and never a second ring. */
  barMarked: string[];
  /** Wall controls painted as focused (the card ring). */
  cards: string[];
}

/** What the screen paints right now, read from the DOM. */
const paint = async (page: Page): Promise<Paint> =>
  page.evaluate(() => ({
    barFocused: [...document.querySelectorAll<HTMLElement>('[data-tv-topnav-item]')]
      .filter((item) => item.matches(':focus'))
      .map((item) => item.getAttribute('data-item-id') ?? '?'),
    barMarked: [...document.querySelectorAll<HTMLElement>('[data-tv-topnav-item]')]
      .filter((item) => item.getAttribute('data-current') === 'true')
      .map((item) => item.getAttribute('data-item-id') ?? '?'),
    cards: [...document.querySelectorAll<HTMLElement>('[data-tv-card][data-focused="true"]')].map(
      (card) => card.getAttribute('data-card-id') ?? '?',
    ),
  }));

const focusedId = async (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active === null) return null;
    const named = active.getAttribute('data-item-id') ?? active.getAttribute('data-card-id');
    if (named !== null) return named;
    if (active.classList.contains('tv-rail-search-input')) return 'tv-rail-search-input';
    return active.tagName;
  });

/** The selected controls: the block of light, or the card ring. The marker is not a selection. */
const selected = (current: Paint): number => current.barFocused.length + current.cards.length;

/** The request the field's debounce sends, held so the loading state can be read. */
async function holdSearch(page: Page, rows: unknown[], ms: number): Promise<void> {
  await page.route('**/api/v1/metadata/search**', async (route) => {
    if (ms > 0) await new Promise((done) => setTimeout(done, ms));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(rows),
    });
  });
}

/** The ring of a control, as the sheet paints it: the control's radius and its pseudo's radius. */
async function ringMath(
  page: Page,
  selector: string,
): Promise<{ button: number; ring: number; width: number; height: number; padding: string }> {
  return page.evaluate((sel: string) => {
    const element = document.querySelector<HTMLElement>(sel);
    if (element === null) throw new Error(`no ${sel}`);
    const style = getComputedStyle(element);
    const pseudo = ['::before', '::after']
      .map((which) => getComputedStyle(element, which))
      .find((candidate) => candidate.content !== 'none' && candidate.opacity !== '0');
    if (pseudo === undefined) throw new Error(`no ring pseudo on ${sel}`);
    const box = element.getBoundingClientRect();
    return {
      button: Number.parseFloat(style.borderTopLeftRadius),
      ring: Number.parseFloat(pseudo.borderTopLeftRadius),
      width: box.width,
      height: box.height,
      padding: pseudo.padding,
    };
  }, selector);
}

test.beforeEach(async ({ page }) => {
  await prepare(page);
});

test.describe('one control painted at a time (defect 4)', () => {
  test('a bar item takes the paint from the card, and the card takes it back', async ({ page }) => {
    await openRoute(page, TV);

    // ANTES: the ring is on the wall — one selected control, the card; the bar only orients.
    expect(await focusedId(page)).toBe('recent:series:2');
    const atWall = await paint(page);
    expect(atWall.cards).toEqual(['recent:series:2']);
    expect(atWall.barFocused).toEqual([]);
    expect(selected(atWall)).toBe(1);

    // DURANTE: ↑ hands the ring to the bar — the item under it paints, the card lets go.
    await page.keyboard.press('ArrowUp');
    await settleFocus(page);
    expect(await focusedId(page)).toBe('library');
    const inBar = await paint(page);
    expect(inBar.barFocused).toEqual(['library']);
    expect(inBar.cards).toEqual([]);
    expect(inBar.barMarked).toEqual(['library']);

    // → walks the bar: the previous item is unpainted, the new one is the only selection.
    await page.keyboard.press('ArrowRight');
    await settleFocus(page);
    const moved = await paint(page);
    expect(moved.barFocused).toEqual(['season']);
    expect(moved.barFocused).not.toContain('library');
    expect(moved.cards).toEqual([]);
    expect(selected(moved)).toBe(1);

    // DEPOIS: ↓ gives the ring back to the card it left, and the bar's block goes away.
    await page.keyboard.press('ArrowDown');
    await settleFocus(page);
    const back = await paint(page);
    expect(back.cards).toEqual(['recent:series:2']);
    expect(back.barFocused).toEqual([]);
    expect(selected(back)).toBe(1);
  });

  test('a pointer click on a bar item leaves exactly one paint', async ({ page }) => {
    await openRoute(page, TV);

    // ANTES: the bar has the ring on «Biblioteca» and the wall paints no card.
    await page.keyboard.press('ArrowUp');
    await settleFocus(page);
    await page.keyboard.press('ArrowRight');
    await settleFocus(page);
    expect((await paint(page)).barFocused).toEqual(['season']);

    // DURANTE/DEPOIS: the pointer picks «Biblioteca» — it becomes the only painted item, and the
    // item the ring left («Lançamentos») lets go of the block of light.
    await page.locator('[data-item-id="library"]').click();
    await settleFocus(page);
    const clicked = await paint(page);
    expect(clicked.barFocused).toEqual(['library']);
    expect(clicked.barFocused).not.toContain('season');
    expect(clicked.cards).toEqual([]);
    expect(selected(clicked)).toBe(1);
  });

  test('coming back from another screen leaves exactly one paint', async ({ page }) => {
    await openRoute(page, TV);
    await page.locator('[data-item-id="season"]').click();
    await page.waitForFunction(() => window.location.pathname === '/tv/season');
    await settleFocus(page);

    // The season screen paints its own card; the bar has no item painted (the route marker is the
    // only bar signal, and it is not a selection).
    const away = await paint(page);
    expect(away.barFocused).toEqual([]);

    await page.locator('[data-item-id="library"]').click();
    await page.waitForFunction(() => window.location.pathname === '/tv');
    await settleFocus(page);

    // DEPOIS: back on /tv the menu holds the ring on the item that was pressed — one selection.
    const returned = await paint(page);
    expect(returned.barFocused).toEqual(['library']);
    expect(returned.cards).toEqual([]);
    expect(selected(returned)).toBe(1);
  });
});

test.describe('the search opens with nothing painted (defect 7)', () => {
  test('the field owns the caret and no poster is painted as focused', async ({ page }) => {
    await openRoute(page, TV);

    // ANTES: the wall paints its card.
    expect((await paint(page)).cards).toEqual(['recent:series:2']);

    // DURANTE: the search opens — the caret in the field, no card painted.
    await page.keyboard.press('s');
    await page.waitForTimeout(600);
    expect(await focusedId(page)).toBe('tv-rail-search-input');
    const open = await paint(page);
    expect(open.cards).toEqual([]);
    expect(open.barFocused).toEqual([]);
    expect(selected(open)).toBe(0);

    // DEPOIS: ↓ hands the ring to the wall; the first answer is the one paint.
    await page.keyboard.press('ArrowDown');
    await settleFocus(page);
    const entered = await paint(page);
    expect(entered.cards).toHaveLength(1);
    expect(entered.barFocused).toEqual([]);
  });

  test('typing a query keeps the field as the only control with the ring', async ({ page }) => {
    await holdSearch(page, searchRows, 0);
    await openRoute(page, TV);
    await page.keyboard.press('s');
    await page.waitForTimeout(400);

    await page.keyboard.type('tokyo');
    await page.waitForFunction(() => document.querySelectorAll('[data-tv-card]').length > 3, null, {
      timeout: 5000,
    });
    await settleFocus(page);

    expect(await focusedId(page)).toBe('tv-rail-search-input');
    const typing = await paint(page);
    expect(typing.cards).toEqual([]);
    expect(typing.barFocused).toEqual([]);
  });
});

test.describe('the search wait is the one loading block (defect 3)', () => {
  test('paints TvLoading, centred, while the query is in flight', async ({ page }) => {
    await holdSearch(page, searchRows, 1500);
    await openRoute(page, TV);
    await page.keyboard.press('s');
    await page.waitForTimeout(400);
    await page.keyboard.type('tokyo');

    const loading = page.locator('[data-tv-loading]');
    await loading.waitFor({ state: 'visible', timeout: 4000 });

    // The standardised block: role=status, the AniDeck mark and the turning brand ring.
    await expect(loading).toHaveAttribute('role', 'status');
    expect(await loading.locator('img.tv-loading-mark-img').count()).toBe(1);
    expect(await loading.locator('.tv-loading-ring').count()).toBe(1);
    await expect(loading.locator('.tv-loading-label')).toContainText('Buscando');

    // CENTRADO: the label's own box is on the viewport's centre line.
    const centre = await page.evaluate(() => {
      const label = document.querySelector<HTMLElement>('[data-tv-loading] .tv-loading-label');
      if (label === null) return null;
      const box = label.getBoundingClientRect();
      return { label: box.x + box.width / 2, viewport: window.innerWidth / 2 };
    });
    expect(centre).not.toBeNull();
    expect(Math.abs((centre?.label ?? 0) - (centre?.viewport ?? 0))).toBeLessThanOrEqual(2);

    // DEPOIS: the answer replaces the wait — the block goes away, the cards arrive.
    await page.waitForFunction(() => document.querySelector('[data-tv-loading]') === null, null, {
      timeout: 8000,
    });
    expect(await page.locator('[data-tv-card]').count()).toBeGreaterThan(3);
    // NEGATIVO: the wait is not also said as a loose status line under the heading.
    expect(
      await page.locator('[data-tv-search-status]').filter({ hasText: 'Buscando' }).count(),
    ).toBe(0);
  });

  test('the ways out of an empty answer are centred', async ({ page }) => {
    await holdSearch(page, [], 0);
    await openRoute(page, TV);
    await page.keyboard.press('s');
    await page.waitForTimeout(400);
    await page.keyboard.type('zzzz');
    // The empty answer is the section's own node: wait for that node, not for a button inside it,
    // and read the settled screen — the section commits once more right after the answer lands.
    await page.waitForSelector('.tv-empty-actions', { state: 'visible', timeout: 6000 });
    await page.waitForTimeout(400);
    await page.waitForSelector('.tv-empty-actions', { state: 'visible', timeout: 4000 });
    await settleFocus(page);

    const geometry = await page.evaluate(() => {
      const row = document.querySelector('.tv-empty-actions') as HTMLElement;
      const text = document.querySelector('.tv-empty-text') as HTMLElement;
      const box = row.getBoundingClientRect();
      return {
        rowCentre: box.x + box.width / 2,
        viewport: window.innerWidth / 2,
        textAlign: getComputedStyle(text).textAlign,
        actions: document.querySelectorAll('[data-tv-empty-action]').length,
      };
    });
    expect(geometry.actions).toBe(2);
    expect(Math.abs(geometry.rowCentre - geometry.viewport)).toBeLessThanOrEqual(2);
    expect(geometry.textAlign).toBe('center');
  });
});

test.describe("the card ring is the cover's (defect 2-home, revised by v8 defect 4)", () => {
  test('the ring, the glow and the zoom live on the cover, not on the card box', async ({
    page,
  }) => {
    await openRoute(page, TV);
    for (let index = 0; index < 14; index += 1) {
      await page.keyboard.press('ArrowDown');
      await settleFocus(page);
      const id = await focusedId(page);
      if (id !== null && id.startsWith('library:')) break;
    }

    const measure = await page.evaluate(() => {
      const tile = document.querySelector<HTMLElement>(
        '[data-tv-card][data-focused="true"][data-card-id^="library:"]',
      );
      if (tile === null) return null;
      const thumb = tile.querySelector<HTMLElement>('.tv-tile-thumb');
      const title = tile.querySelector<HTMLElement>('.tv-tile-title');
      const meta = tile.querySelector<HTMLElement>('.tv-tile-meta');
      const ring = getComputedStyle(tile, '::before');
      const thumbRing = thumb === null ? null : getComputedStyle(thumb, '::before');
      const box = (element: Element | null) =>
        element === null ? null : element.getBoundingClientRect().toJSON();
      return {
        tile: box(tile),
        thumb: box(thumb),
        title: box(title),
        meta: box(meta),
        tileShadow: getComputedStyle(tile).boxShadow,
        tileTransform: getComputedStyle(tile).transform,
        thumbShadow: thumb === null ? null : getComputedStyle(thumb).boxShadow,
        thumbTransform: thumb === null ? null : getComputedStyle(thumb).transform,
        ringContent: ring.content,
        tileRadius: getComputedStyle(tile).borderTopLeftRadius,
        thumbRadius: thumb === null ? null : getComputedStyle(thumb).borderTopLeftRadius,
        thumbRingContent: thumbRing?.content ?? null,
        thumbRingInset: thumbRing === null ? null : [thumbRing.top, thumbRing.left],
        thumbRingRadius: thumbRing?.borderTopLeftRadius ?? null,
      };
    });
    expect(measure).not.toBeNull();
    const m = measure!;

    /*
     * POSITIVO: a capa veste o anel, o glow e o zoom (run anime-tracker-ui-v8, defeito 4). O anel
     * fica no retângulo dela: `inset: 0`, raio herdado da capa — não o do card.
     */
    expect(m.thumbRingContent).not.toBe('none');
    expect(m.thumbRingInset).toEqual(['0px', '0px']);
    expect(m.thumbRingRadius).toBe(m.thumbRadius);
    expect(m.thumbShadow).toContain('255, 77, 141');
    expect(m.thumbTransform).toBe('matrix(1.06, 0, 0, 1.06, 0, 0)');

    // O título fica FORA do retângulo da capa: ele vem abaixo, e o card é mais alto que a capa.
    expect(m.title).not.toBeNull();
    expect(m.thumb!.bottom).toBeLessThanOrEqual(m.title!.top);
    expect(m.tile!.bottom).toBeGreaterThan(m.thumb!.bottom);

    // NEGATIVO: o card não escala, não projeta sombra e não pinta banda própria.
    expect(m.tileTransform).toBe('none');
    expect(m.tileShadow).toBe('none');
    expect(m.ringContent).toBe('none');
  });
});

test.describe('the ring follows the control radius, corners clean (defect 5)', () => {
  /** A ring drawn at `inset: -3px` on a control of radius `r` must have radius `r + 3`. */
  const expectConcentric = async (page: Page, selector: string, label: string): Promise<void> => {
    const math = await ringMath(page, selector);
    const circle = math.button >= Math.min(math.width, math.height) / 2 - 0.5;
    if (circle) {
      // A pill/round control: any radius at or beyond half the box is the same circle.
      expect(math.ring, label).toBeGreaterThanOrEqual(Math.min(math.width, math.height) / 2);
      return;
    }
    expect(math.padding, label).toBe('3px');
    expect(math.ring - math.button, label).toBeCloseTo(3, 1);
  };

  test('the search field, its arrow and its clear button', async ({ page }) => {
    await openRoute(page, TV);
    await page.keyboard.press('s');
    await page.waitForTimeout(400);
    await page.keyboard.type('tokyo');
    await page.waitForTimeout(400);

    await expect(page.locator('.tv-rail-search-field')).toBeVisible();
    await expectConcentric(page, '.tv-rail-search-field', 'campo');

    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(200);
    await expect(page.locator('.tv-rail-search-back')).toBeFocused();
    await expectConcentric(page, '.tv-rail-search-back', 'seta voltar');

    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    for (let index = 0; index < 5; index += 1) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(200);
    await expect(page.locator('.tv-rail-search-clear')).toBeFocused();
    await expectConcentric(page, '.tv-rail-search-clear', 'limpar');
  });

  test('the focused card of the home', async ({ page }) => {
    await openRoute(page, TV);
    await expectConcentric(page, '[data-tv-card][data-focused="true"]', 'card recente');
  });

  /**
   * The pixels, not the sheet: the cover is painted a solid colour and the corner is walked on the
   * diagonal. The v8 band is drawn inside the cover (`inset: 0`, radius inherited), so the corner
   * must have no pixel of the page between the band and the artwork — the sliver the operator saw
   * when the band's radius did not match the box. Measured on the compositor's own output.
   */
  test('no sliver of the page between the band and the cover at the corner', async ({ page }) => {
    await openRoute(page, TV);
    for (let index = 0; index < 14; index += 1) {
      const id = await page.evaluate(
        () => document.activeElement?.getAttribute('data-card-id') ?? null,
      );
      if (id !== null && id.startsWith('library:')) break;
      await page.keyboard.press('ArrowDown');
      await settleFocus(page);
    }

    const box = await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>(
        '[data-tv-card][data-focused="true"][data-card-id^="library:"]',
      );
      if (card === null) return null;
      const thumb = card.querySelector<HTMLElement>('.tv-tile-thumb');
      if (thumb !== null) {
        // A flat colour of its own: anything that is not the ring or the page is the card.
        thumb.style.background = 'rgb(0, 201, 167)';
        const image = thumb.querySelector('img');
        if (image !== null) image.style.display = 'none';
        const initials = thumb.querySelector<HTMLElement>('.tv-tile-initials');
        if (initials !== null) initials.style.display = 'none';
      }
      // O anel do v8 mora na CAPA: o canto a medir é o da capa, não o da caixa do card.
      return (thumb ?? card).getBoundingClientRect().toJSON();
    });
    expect(box).not.toBeNull();

    const bleed = 10;
    const shot = await page.screenshot({
      clip: {
        x: box!.x - bleed,
        y: box!.y - bleed,
        width: 44,
        height: 44,
      },
    });
    const gap = await page.evaluate(
      async ({ dataUrl, origin }: { dataUrl: string; origin: number }) => {
        const image = new Image();
        image.src = dataUrl;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        if (context === null) return -1;
        context.drawImage(image, 0, 0);
        const kind = (x: number, y: number): 'page' | 'ring' | 'card' | 'other' => {
          const [r, g, b] = context.getImageData(x, y, 1, 1).data;
          if (r < 70 && g < 70 && (b ?? 0) < 90) return 'page';
          if ((r ?? 0) > 120 && (r ?? 0) > (g ?? 0) + 40) return 'ring';
          if ((g ?? 0) > 140 && (r ?? 0) < 80) return 'card';
          return 'other';
        };
        const walk: Array<'page' | 'ring' | 'card' | 'other'> = [];
        for (let step = 0; step < 26; step += 1) walk.push(kind(origin + step, origin + step));
        const firstRing = walk.indexOf('ring');
        if (firstRing < 0) return -1;
        let firstCard = -1;
        for (let index = firstRing; index < walk.length; index += 1) {
          if (walk[index] === 'card') {
            firstCard = index;
            break;
          }
        }
        if (firstCard < 0) return -1;
        return walk.slice(firstRing, firstCard).filter((pixel) => pixel === 'page').length;
      },
      { dataUrl: `data:image/png;base64,${shot.toString('base64')}`, origin: bleed },
    );

    expect(gap).toBe(0);
  });
});
