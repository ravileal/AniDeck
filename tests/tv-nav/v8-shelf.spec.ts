import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openRoute, prepare, settleFocus } from './harness';
import { SCREENS } from './screens';

/**
 * The operator's v8 shelf defects, measured at 1920×1080 (run anime-tracker-ui-v8, FRENTE C).
 *
 * Two defects live here, both about **what the browser really paints**, never about the sheet:
 *
 * 3. **the wall lets go when the bar takes the ring** — with a query standing, the results wall is
 *    still painted behind the menu, and the last answer must not stay marked as selected next to the
 *    bar item that owns the ring. The stop is remembered (`useShelfFocus` keeps it across the
 *    query); the *paint* is not. Asserted per state, positive and negative: one answer with the ring
 *    on the wall, zero with the ring on the bar (and none while the field holds the caret).
 * 4. **the ring, the zoom and the shadow are the cover's** — on the library poster and on a search
 *    result the selected object is the artwork, not the button around it: the cover grows, the band
 *    hugs the cover's own rectangle, and the title/meta keep their resting size, position and shadow.
 *    The 16:9 episode card keeps its own outside ring and is not this rule's object.
 *
 * The screen is the real one: `prepare` answers with the recorded library, and the search is typed
 * into the bar's own field (the fixture answers `/api/v1/metadata/search`). Every measurement is a
 * pair — before/during/after a focus move — with the positive and the negative asserted at each
 * point, so deleting the ring or zooming the card fails a test instead of passing one.
 */

const PRINTS =
  process.env.V8_PRINTS ??
  path.join('/home/ravi/.local/state/nrv-orch/runs/anime-tracker-ui-v8/prints/C-shelf');
const PHASE = process.env.V8_PHASE ?? 'adhoc';
const OUT = path.join(PRINTS, PHASE);

const TV = SCREENS[0]!;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Geometry {
  cardId: string | null;
  kind: string | null;
  card: { rect: Rect; transform: string; shadow: string; radius: string } | null;
  thumb: { rect: Rect; transform: string; shadow: string } | null;
  title: Rect | null;
  meta: Rect | null;
  cardRing: { content: string; inset: string; background: string };
  thumbRing: { content: string; inset: string; background: string; radius: string };
}

const rectOf = (element: Element | null): Rect | null => {
  if (element === null) return null;
  const box = element.getBoundingClientRect();
  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    w: Math.round(box.width),
    h: Math.round(box.height),
  };
};

/** The focused card (or a named one) as the browser resolved it right now. */
async function geometry(page: Page, cardId?: string): Promise<Geometry | null> {
  return page.evaluate((wanted: string | null) => {
    const card =
      wanted === null
        ? document.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]')
        : document.querySelector<HTMLElement>(`[data-tv-card][data-card-id="${wanted}"]`);
    if (card === null) return null;
    const thumb = card.querySelector<HTMLElement>('.tv-tile-thumb');
    const title = card.querySelector<HTMLElement>('.tv-tile-title');
    const meta = card.querySelector<HTMLElement>('.tv-tile-meta');
    const rect = (element: Element | null) => {
      if (element === null) return null;
      const box = element.getBoundingClientRect();
      return {
        x: Math.round(box.x),
        y: Math.round(box.y),
        w: Math.round(box.width),
        h: Math.round(box.height),
      };
    };
    const cardStyle = getComputedStyle(card);
    const thumbStyle = thumb === null ? null : getComputedStyle(thumb);
    const cardRing = getComputedStyle(card, '::before');
    const thumbRing = thumb === null ? null : getComputedStyle(thumb, '::before');
    return {
      cardId: card.getAttribute('data-card-id'),
      kind: card.getAttribute('data-kind'),
      card: {
        rect: rect(card)!,
        transform: cardStyle.transform,
        shadow: cardStyle.boxShadow,
        radius: cardStyle.borderTopLeftRadius,
      },
      thumb:
        thumb === null || thumbStyle === null
          ? null
          : { rect: rect(thumb)!, transform: thumbStyle.transform, shadow: thumbStyle.boxShadow },
      title: rect(title),
      meta: rect(meta),
      cardRing: {
        content: cardRing.content,
        inset: cardRing.inset,
        background: cardRing.backgroundImage,
      },
      thumbRing:
        thumbRing === null
          ? { content: 'none', inset: '', background: '', radius: '' }
          : {
              content: thumbRing.content,
              inset: thumbRing.inset,
              background: thumbRing.backgroundImage,
              radius: thumbRing.borderTopLeftRadius,
            },
    };
  }, cardId ?? null);
}

interface Paint {
  active: string | null;
  cards: string[];
  barItems: number;
  field: boolean;
}

/** What the screen paints as selected, read from the DOM. */
const paint = (page: Page): Promise<Paint> =>
  page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    return {
      active:
        active === null
          ? null
          : (active.getAttribute('data-item-id') ??
            active.getAttribute('data-card-id') ??
            active.className ??
            active.tagName),
      cards: [...document.querySelectorAll<HTMLElement>('[data-tv-card][data-focused="true"]')].map(
        (card) => card.getAttribute('data-card-id') ?? '?',
      ),
      barItems: document.querySelectorAll('[data-tv-topnav-item]').length,
      field: document.querySelector('.tv-rail-search-input') !== null,
    };
  });

/** Reads a card until the ring lands on the shelf's own wall (the page opens on the band). */
async function openLibraryCard(page: Page): Promise<string> {
  await openRoute(page, TV);
  for (let press = 0; press < 12; press += 1) {
    const current = await paint(page);
    const id = current.cards[0] ?? '';
    if (id.startsWith('library:')) return id;
    await page.keyboard.press('ArrowDown');
    await settleFocus(page);
  }
  throw new Error('the ring never reached the library grid');
}

/** One 1920×1080 frame of the state being read. */
async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, name) });
}

function writeMeasured(name: string, payload: unknown): void {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${name}.json`), `${JSON.stringify(payload, null, 2)}\n`);
}

/** The two numbers a geometry check compares: the cover's scale and the title's rectangle. */
function scaleOf(focused: Geometry, resting: Geometry): number {
  return (focused.thumb?.rect.w ?? 0) / (resting.thumb?.rect.w ?? 1);
}

test.beforeEach(async ({ page }) => {
  await prepare(page);
});

test.describe('defeito 4 — o anel, o zoom e a sombra são da capa', () => {
  test('biblioteca: a capa cresce, o título não se move e o anel é o retângulo da capa', async ({
    page,
  }) => {
    const focused = await openLibraryCard(page);
    const first = await geometry(page, focused);
    expect(first).not.toBeNull();
    expect(first!.kind).not.toBe('episode');

    // A sibling of the same grid, resting: the pair is the "before" of the cover's measurement.
    const siblingId = await page.evaluate((id: string) => {
      const cards = [
        ...document.querySelectorAll<HTMLElement>('#tv-section-library [data-tv-card]'),
      ];
      const other = cards.find((card) => card.getAttribute('data-card-id') !== id);
      return other?.getAttribute('data-card-id') ?? null;
    }, focused);
    expect(siblingId).not.toBeNull();
    const resting = await geometry(page, siblingId!);
    expect(resting).not.toBeNull();

    await shot(page, '01-library-focused-1920x1080.png');
    writeMeasured('library-before-move', { phase: PHASE, focused: first, resting });

    // The card is not the ring: no scale, no shadow, no pseudo band on the button itself.
    expect(first!.card!.transform, 'card transform').toBe('none');
    expect(first!.card!.shadow, 'card shadow').toBe('none');
    expect(first!.cardRing.content, 'card band').toBe('none');

    // The cover is: it grows by the mode's 1.06 and the band hugs its own rectangle (inset 0).
    expect(first!.thumb!.transform, 'thumb transform').toBe('matrix(1.06, 0, 0, 1.06, 0, 0)');
    expect(first!.thumbRing.content, 'thumb band').not.toBe('none');
    expect(first!.thumbRing.inset, 'thumb band inset').toBe('0px');
    expect(first!.thumbRing.radius, 'thumb band radius').toBe(first!.card!.radius);
    expect(scaleOf(first!, resting!), 'cover zoom').toBeGreaterThan(1.04);
    expect(scaleOf(first!, resting!), 'cover zoom').toBeLessThan(1.08);

    // The title does not travel with the zoom: same box as its sibling's, at rest size.
    expect(first!.title, 'title box').not.toBeNull();
    expect(first!.title!.h, 'title height').toBe(resting!.title!.h);
    // Nothing on the title wears the card's old glow.
    expect(first!.card!.shadow).not.toMatch(/255, 77, 141|255, 154, 61/);

    // DURANTE: the ring moves to the sibling — the pair swaps, the rule holds the other way.
    await page.keyboard.press('ArrowRight');
    await settleFocus(page);
    expect((await paint(page)).cards).toEqual([siblingId]);

    // DEPOIS: the first card is at rest (cover back to its resting width), the title never moved.
    const afterFirst = await geometry(page, focused);
    const afterSibling = await geometry(page, siblingId!);
    expect(afterFirst).not.toBeNull();
    expect(afterSibling).not.toBeNull();
    expect(afterFirst!.thumb!.transform, 'resting thumb').toBe('none');
    expect(afterSibling!.thumb!.transform, 'focused sibling thumb').toBe(
      'matrix(1.06, 0, 0, 1.06, 0, 0)',
    );
    expect(afterFirst!.title, 'title did not move').toEqual(first!.title);
    expect(scaleOf(afterSibling!, afterFirst!), 'sibling cover zoom').toBeGreaterThan(1.04);

    await shot(page, '02-library-neighbour-focused-1920x1080.png');
    writeMeasured('library-after-move', { phase: PHASE, first: afterFirst, sibling: afterSibling });
  });

  test('resultados de busca: a mesma regra na parede de resultados', async ({ page }) => {
    await openRoute(page, TV);
    await page.keyboard.press('s');
    await page.waitForTimeout(500);
    await page.keyboard.type('tokyo');
    await page.waitForFunction(() => document.querySelectorAll('[data-tv-card]').length > 3, null, {
      timeout: 8000,
    });
    await page.keyboard.press('ArrowDown');
    await settleFocus(page);

    const focused = await geometry(page);
    expect(focused).not.toBeNull();
    expect(focused!.cardId).toMatch(/^search:/);

    const siblingId = await page.evaluate((id: string) => {
      const cards = [...document.querySelectorAll<HTMLElement>('[data-tv-card]')];
      return (
        cards
          .find((card) => card.getAttribute('data-card-id') !== id)
          ?.getAttribute('data-card-id') ?? null
      );
    }, focused!.cardId!);
    const resting = await geometry(page, siblingId!);
    expect(resting).not.toBeNull();

    await shot(page, '03-search-result-focused-1920x1080.png');
    writeMeasured('search-result-geometry', { phase: PHASE, focused, resting });

    expect(focused!.card!.transform, 'card transform').toBe('none');
    expect(focused!.card!.shadow, 'card shadow').toBe('none');
    expect(focused!.cardRing.content, 'card band').toBe('none');
    expect(focused!.thumb!.transform, 'thumb transform').toBe('matrix(1.06, 0, 0, 1.06, 0, 0)');
    expect(focused!.thumbRing.content, 'thumb band').not.toBe('none');
    expect(focused!.thumbRing.inset, 'thumb band inset').toBe('0px');
    expect(scaleOf(focused!, resting!), 'search cover zoom').toBeGreaterThan(1.04);
    expect(focused!.title!.h, 'title height').toBe(resting!.title!.h);
  });
});

test.describe('defeito 3 — a parede solta o item quando o menu do topo tem o anel', () => {
  test('busca: campo 0, parede 1, menu 0 — o último resultado não fica aceso ao lado do menu', async ({
    page,
  }) => {
    await openRoute(page, TV);
    await page.keyboard.press('s');
    await page.waitForTimeout(500);
    await page.keyboard.type('tokyo');
    await page.waitForFunction(() => document.querySelectorAll('[data-tv-card]').length > 3, null, {
      timeout: 8000,
    });
    await settleFocus(page);

    // ANTES: the field owns the caret; the wall paints no answer, and the bar is not painted.
    const typing = await paint(page);
    expect(typing.field).toBe(true);
    expect(typing.cards).toEqual([]);
    await shot(page, '04-search-typing-1920x1080.png');

    // DURANTE: ↓ hands the ring to the answers — exactly one, and the field is not selected.
    await page.keyboard.press('ArrowDown');
    await settleFocus(page);
    const wall = await paint(page);
    expect(wall.cards).toHaveLength(1);
    expect(wall.active).toMatch(/^search:/);
    await shot(page, '05-search-wall-1920x1080.png');
    const lastAnswered = wall.cards[0];

    // DEPOIS: the field's ← reaches «Voltar ao menu», and the bar takes the ring.
    await page.keyboard.press('ArrowUp');
    await settleFocus(page);
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowLeft');
    await settleFocus(page);
    await page.keyboard.press('Enter');
    await settleFocus(page);

    const menu = await paint(page);
    expect(menu.field, 'field closed').toBe(false);
    expect(menu.barItems, 'menu painted').toBeGreaterThan(0);
    // Positive: the bar item carries the only selection. Negative: the wall paints nothing — not
    // even the answer the ring left, which stays remembered for ↓.
    expect(menu.active, 'bar focused').not.toBeNull();
    expect(menu.cards, 'wall painted beside the menu').toEqual([]);
    expect(menu.cards).not.toContain(lastAnswered);
    await shot(page, '06-search-menu-1920x1080.png');
    writeMeasured('search-paint', { phase: PHASE, typing, wall, menu });

    // And the remembered stop is what ↓ gives back — one paint again, the same answer.
    await page.keyboard.press('ArrowDown');
    await settleFocus(page);
    const back = await paint(page);
    expect(back.cards).toEqual([lastAnswered]);
    expect(back.cards).toHaveLength(1);
  });
});
