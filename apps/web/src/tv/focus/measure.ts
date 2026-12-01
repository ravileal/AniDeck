import { FALLBACK_COLUMNS } from './constants';
import { normaliseColumns } from './geometry';

/**
 * How wide a row really is, read from the layout instead of asserted.
 *
 * The same screen has to answer at 1920×1080 (six 320px cards plus gutters), at 1280×720 (four) and
 * on a phone (one), and `columns` is never hard-coded because of it. Two readers, because the app
 * has two kinds of row: a shelf of cards laid out with flex (matched by `offsetTop`) and a CSS grid
 * wall (`grid-template-columns`, the resolved track list the browser actually laid out).
 */

/**
 * How many cards share the first visual line of a shelf — the column count, read from the layout
 * itself (the same trick the player's `tv.js` used on `grid-template-columns`, and the reason the
 * ring behaves the same on a 1080p panel, a 720p one and a rotated phone).
 *
 * Cards are matched by their `offsetTop`: a wrapped grid puts the second line lower, and a single
 * horizontally scrolled line leaves every card on the same `offsetTop` — in that case the whole
 * shelf is one line and the count is the shelf's length, which is exactly what ↑/↓ needs to change
 * shelf instead of walking a line that does not exist.
 *
 * `offsetTop`, not `getBoundingClientRect().top`: the focused card is drawn at `scale(1.04)`, and a
 * rect includes its transform. Measured that way the focused card sits ~4px above its neighbours and
 * the count reads 1 — one column, which turns ↑/↓ into a card-by-card walk inside a line that is
 * actually horizontal. Layout offsets ignore transforms, so the count stays truthful.
 */
export function measureColumns(cards: readonly Element[]): number {
  const first = cards[0];
  if (first === undefined) return FALLBACK_COLUMNS;
  const topOf = (card: Element): number => {
    const offset = (card as HTMLElement).offsetTop;
    return typeof offset === 'number' ? offset : Math.round(card.getBoundingClientRect().top);
  };
  const firstTop = topOf(first);
  let columns = 0;
  for (const card of cards) {
    if (topOf(card) === firstTop) columns += 1;
  }
  return normaliseColumns(columns);
}

/**
 * How many tracks the painted grid holds — the column count read from `grid-template-columns`,
 * which is the resolved track list the browser actually laid out (`284px 284px 284px …`).
 *
 * This is the reader for a *wall* (`/tv`, `/tv/season`): it follows the stylesheet's breakpoints
 * (six tracks at 1920, four at 1280, three at 900) with no second copy of those numbers in the
 * TypeScript, while `measureColumns` above serves a shelf of cards that is not a CSS grid at all.
 * A cleared value (`none`, or a document with no layout — jsdom) falls back to a single line, which
 * is the degenerate reading: every ←/→ leaves the row.
 */
export function gridColumnsOf(grid: Element | null): number {
  if (grid === null) return FALLBACK_COLUMNS;
  const tracks = getComputedStyle(grid).gridTemplateColumns;
  if (typeof tracks !== 'string') return FALLBACK_COLUMNS;
  const value = tracks.trim();
  if (value === '' || value === 'none') return FALLBACK_COLUMNS;
  return normaliseColumns(value.split(/\s+/).length);
}
