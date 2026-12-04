import { expect, test } from '@playwright/test';
import { stubApi } from './api-stub';

/**
 * `/season`'s card text column, measured in the browser the reader uses.
 *
 * The wall draws AniList strings the library has never curated: the recorded cour carries
 * `Tsuihou Sareta Cheat Fuyo Majutsushi wa Kimama na Second Life wo Ouka Suru.…` (233 characters)
 * and English titles that run to two lines in a 221 px column. The kit's poster rule clamps the
 * romaji to two lines, but the line *under* it — the English title — had no clamp at all, so a card
 * with a long English title pushed its own meta line 16 px below its neighbours' and made the whole
 * row taller: at 1280 the «Lançando hoje» row measured 437 px with cards keeping 422 px elsewhere,
 * and its two long-title cards ended their text exactly on the card's bottom edge.
 *
 * jsdom has no layout, so none of that is visible to Vitest. This spec is where a real Chromium
 * answers: the two-line title box, the one-line subtitle box with reticências, every card of a row
 * ending its meta at one y, and a row whose height does not depend on how long the strings are.
 *
 * Time is frozen by the harness (`screen.ts` pins it for the baseline); this spec pins the same
 * instant so which cour entries are «hoje» is a property of the fixture, never of the day it runs.
 */

const FIXED_NOW = new Date('2026-12-04T15:00:00.000Z');

interface TextBox {
  height: number;
  lineHeight: number;
  clamp: string;
  scrollH: number;
  clientH: number;
}

interface CardBox {
  text: string;
  top: number;
  height: number;
  bottom: number;
  title: TextBox | null;
  subtitle: TextBox | null;
  metaY: number | null;
  metaBottom: number | null;
}

/**
 * Every card of the wall, read inside the page.
 *
 * One self-contained function: `page.evaluate` serialises its body, so a helper defined at module
 * scope would not travel with it.
 */
const readCards = (selector: string): CardBox[] => {
  const boxOf = (element: HTMLElement | null): TextBox | null => {
    if (element === null) return null;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      height: Math.round(rect.height),
      lineHeight: Number.parseFloat(style.lineHeight),
      clamp: style.getPropertyValue('-webkit-line-clamp'),
      scrollH: element.scrollHeight,
      clientH: element.clientHeight,
    };
  };

  return [...document.querySelectorAll(`${selector} .ui-item-grid-cell`)].map((cell) => {
    const card = cell.firstElementChild as HTMLElement;
    const rect = card.getBoundingClientRect();
    const meta = card.querySelector<HTMLElement>('.ui-item-meta');
    return {
      text: card.querySelector<HTMLElement>('.ui-item-title')?.textContent ?? '',
      top: Math.round(rect.top),
      height: Math.round(rect.height),
      bottom: Math.round(rect.bottom),
      title: boxOf(card.querySelector<HTMLElement>('.season-card-title')),
      subtitle: boxOf(card.querySelector<HTMLElement>('.season-card-subtitle')),
      metaY: meta === null ? null : Math.round(meta.getBoundingClientRect().top),
      metaBottom: meta === null ? null : Math.round(meta.getBoundingClientRect().bottom),
    };
  });
};

test.describe('season card text column', () => {
  test.beforeEach(async ({ page }) => {
    await stubApi(page);
    await page.clock.setFixedTime(FIXED_NOW);
    await page.goto('/season');
    await page.locator('.season-page .ui-item-grid-cell').first().waitFor({ state: 'visible' });
  });

  test('clamps the romaji to two reserved lines and cuts the rest with reticências', async ({
    page,
  }) => {
    // The 233-character romaji is announced for the *next* cour, so it lives on the second tab; the
    // «Lançando hoje» wall is covered by the two tests below.
    await page.getByRole('tab', { name: 'Próxima temporada' }).click();
    await page.locator('.season-page .ui-item-grid-cell').nth(19).waitFor({ state: 'visible' });
    const cards = await page.evaluate(readCards, '.season-page');

    expect(cards.length).toBeGreaterThan(0);
    // Every card carries the box — the clamp is the card's, not one entry's special case.
    expect(cards.filter((card) => card.title === null)).toEqual([]);

    const wrongBox = cards
      .filter((card) => card.title !== null)
      .map((card) => {
        const title = card.title as TextBox;
        // Two lines of the pinned 1.3 line-height, whatever the string needs (a one-line romaji
        // reserves the same box, which is what keeps the subtitle on one y across the row). The
        // pair of spellings the box declares is pinned in the jsdom spec: this Chromium does not
        // implement the standard `line-clamp` at all, so only the prefixed one is computable here.
        const tooTall = title.height > Math.round(2 * title.lineHeight) + 1;
        return { text: card.text, clamp: title.clamp, tooTall };
      })
      .filter((entry) => entry.clamp !== '2' || entry.tooTall);
    expect(wrongBox).toEqual([]);

    const long = cards.find((card) => card.text.startsWith('Tsuihou Sareta'));
    expect(long).toBeDefined();
    const title = long?.title;
    if (title === null || title === undefined || long === undefined) return;
    // `scrollHeight` above `clientHeight` is what draws the reticências: equality would mean the
    // string was cut mid-word by the card's own edge instead.
    expect(title.scrollH).toBeGreaterThan(title.clientH);
    expect(long.bottom).toBeGreaterThanOrEqual(long.height + long.top - 1);
  });

  test('clamps the English title to one line instead of letting it grow the card', async ({
    page,
  }) => {
    const cards = await page.evaluate(readCards, '.season-page');

    // The box exists on every card, empty or not: the line is reserved, never collapsed, so the
    // meta that follows starts at the same y whether the entry has an English title or not.
    expect(cards.filter((card) => card.subtitle === null)).toEqual([]);

    const wrongBox = cards
      .filter((card) => card.subtitle !== null)
      .map((card) => {
        const subtitle = card.subtitle as TextBox;
        return {
          text: card.text,
          clamp: subtitle.clamp,
          tooTall: subtitle.height > Math.round(subtitle.lineHeight) + 1,
        };
      })
      .filter((entry) => entry.clamp !== '1' || entry.tooTall);
    expect(wrongBox).toEqual([]);

    // At least one recorded entry has an English title long enough to wrap in this column: the
    // ellipsis is not a hypothetical.
    expect(
      cards.filter((card) => (card.subtitle?.scrollH ?? 0) > (card.subtitle?.clientH ?? 0)),
    ).not.toEqual([]);
    for (const card of cards) {
      if (card.subtitle === null) continue;
      // The cut stays inside the card, above the meta line it used to push around.
      expect(card.metaY ?? 0).toBeGreaterThan(card.top);
      expect(card.metaBottom ?? 0).toBeLessThanOrEqual(card.bottom);
    }
  });

  test('puts the meta line of every card of a row on one y', async ({ page }) => {
    const cards = await page.evaluate(readCards, '.season-page');

    const rows = new Map<number, CardBox[]>();
    for (const card of cards) rows.set(card.top, [...(rows.get(card.top) ?? []), card]);
    expect(rows.size).toBeGreaterThan(0);

    for (const [top, row] of rows) {
      const metaYs = row.map((card) => card.metaY);
      const heights = row.map((card) => card.height);
      // One y for the meta line and one height per row: a card taller than its neighbour, or a
      // meta line below theirs, is the bug this file exists for.
      expect({
        top,
        metaYs,
        heights,
        aligned: new Set(metaYs).size === 1,
        equal: new Set(heights).size === 1,
      }).toEqual({
        top,
        metaYs,
        heights,
        aligned: true,
        equal: true,
      });
    }
  });

  test('keeps the row height off the strings: shortening the text moves no card', async ({
    page,
  }) => {
    // The isolation of the bug: shorten every string in place and re-measure. A card the text sizes
    // shrinks; a card that clamps it does not move a pixel. Measured before the fix: the «Lançando
    // hoje» row went from 437 px to 422 px the moment its English titles were replaced by
    // `Fool Night` — the extra line was the English title's, not the cover's.
    const effect = await page.evaluate(() => {
      const cells = [...document.querySelectorAll('.season-page .ui-item-grid-cell')];
      const before = cells.map((cell) =>
        Math.round((cell.firstElementChild as HTMLElement).getBoundingClientRect().height),
      );
      for (const cell of cells) {
        // Both lines, whichever element carries each one: the point is that no string sizes the
        // card, not which component owns the clamp.
        for (const line of [
          cell.querySelector<HTMLElement>('.ui-item-title'),
          cell.querySelector<HTMLElement>('.ui-item-subtitle'),
        ]) {
          if (line !== null) line.textContent = 'Fool Night';
        }
      }
      const after = cells.map((cell) =>
        Math.round((cell.firstElementChild as HTMLElement).getBoundingClientRect().height),
      );
      return { before, after };
    });

    expect(effect.before.filter((height) => height > 0)).not.toEqual([]);
    expect(effect.after).toEqual(effect.before);
  });
});
