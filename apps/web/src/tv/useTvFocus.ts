import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * The TV focus engine (task T37, F2).
 *
 * A remote has five keys that matter and no mouse: Chromium does *not* move focus with the arrow
 * keys, so the ring is ours to run. The model is one flat list of cards per shelf, with the cards of
 * one shelf laid out in lines of `columns` — and `columns` is measured from the real layout, never
 * hard-coded, because the same screen has to answer at 1920×1080 (six 320px cards plus gutters), at
 * 1280×720 (four) and on a phone (one).
 *
 * Everything that decides *where focus goes* is a pure, exported function, so the acceptance
 * (`N+1` keys, a full turn of the ring, per width) is a unit test instead of a television in a
 * living room. `useTvFocus` is the thin React shell around them: it owns the focused index, wires
 * the keys, moves DOM focus and scrolls the shelf just enough to keep the card on screen.
 *
 * Keys, per the plan (T37 §F2):
 * - ←/→ walk the line and wrap at its ends (a ring — the wrap is where a missing stop shows up);
 * - ↑/↓ change line by the *real* column count and never fall off the grid (up on the first line is
 *   a no-op);
 * - Enter is OK and activates the card;
 * - Escape and keyCode 461 (the webOS back key) both climb one level.
 * Tab is deliberately not part of the model: on a TV it is unreachable, so nothing depends on it.
 */

/** The four arrows as `KeyboardEvent.key` spells them. */
export type TvArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

/** Which way one row is walked: a shelf line is horizontal, a column of episodes is vertical. */
export type TvRowAxis = 'horizontal' | 'vertical';

/**
 * The axis of one row of the explicit stop map (T51 §3). A `grid` row is a wall of stops, walked in
 * lines of `columns`; the other two are a single line and a single column.
 */
export type TvStopAxis = TvRowAxis | 'grid';

/**
 * How the screen lays its rows out (T37/F5). `shelf` is F1/F2: rows are lines of cards, ↑/↓ change
 * line or shelf and ←/→ walk the line. `columns` is the series screen: every row is a *column* of
 * the two-column layout, each column is walked along its own axis (the chips row sideways, the
 * episode list up and down), and the key of the *other* axis switches column.
 */
export type TvLayout = 'shelf' | 'columns';

/** What one key press means to the ring. `null` from `tvActionFor` means "not ours". */
export type TvAction = TvArrowKey | 'activate' | 'back';

/** One stop of the ring: which shelf, which card inside it. */
export interface TvFocus {
  row: number;
  index: number;
}

/** webOS' back key. It arrives as a raw keyCode and no `key`, so it has to be matched by number. */
export const TV_BACK_KEY_CODE = 461;

/** Columns the ring assumes when the layout cannot be measured (jsdom, a card not painted yet). */
export const FALLBACK_COLUMNS = 1;

/** A sane floor for a measured count: a line always holds at least one card. */
const normaliseColumns = (columns: number): number =>
  Number.isFinite(columns) && columns >= 1 ? Math.floor(columns) : FALLBACK_COLUMNS;

/**
 * Translates a raw press into the ring's vocabulary. `null` is the important answer: a key the model
 * does not own must leave the screen exactly as it was — a stray letter must not move focus or
 * swallow the browser's own behaviour (Ctrl+R, F5, DevTools on a laptop).
 */
export function tvActionFor(event: { key: string; keyCode?: number }): TvAction | null {
  if (event.keyCode === TV_BACK_KEY_CODE) return 'back';
  switch (event.key) {
    case 'ArrowLeft':
    case 'ArrowRight':
    case 'ArrowUp':
    case 'ArrowDown':
      return event.key;
    case 'Enter':
      return 'activate';
    case 'Escape':
      return 'back';
    default:
      return null;
  }
}

/**
 * The ring itself, over an index space of `length` stops: → from the last stop is the first, ← from
 * the first is the last. `null` only for an empty line, which is the one case with no stop at all.
 * A `current` outside the range (a row that shrank under the focus) re-enters at the near end
 * instead of throwing.
 */
export function ringIndex(
  length: number,
  current: number,
  key: 'ArrowLeft' | 'ArrowRight',
): number | null {
  if (!Number.isInteger(length) || length <= 0) return null;
  const inside = Number.isInteger(current) && current >= 0 && current < length;
  if (!inside) return key === 'ArrowRight' ? 0 : length - 1;
  return key === 'ArrowRight' ? (current + 1) % length : (current - 1 + length) % length;
}

/**
 * `nextInRing(items, current, key)` — the same walk stated over the cards themselves, which is how
 * the tests read it. The item values never matter: the ring is a position, not a payload.
 */
export function nextInRing<T>(
  items: readonly T[],
  current: number,
  key: 'ArrowLeft' | 'ArrowRight',
): number | null {
  return ringIndex(items.length, current, key);
}

/** Where a flat index sits horizontally, in a line that holds `columns` cards. */
export function columnOf(index: number, columns: number): number {
  const width = normaliseColumns(columns);
  if (!Number.isInteger(index) || index < 0) return 0;
  return index % width;
}

/** Which visual line a flat index sits on. The inverse of `columnOf` for a whole stop. */
export function lineOf(index: number, columns: number): number {
  const width = normaliseColumns(columns);
  if (!Number.isInteger(index) || index < 0) return 0;
  return Math.floor(index / width);
}

/**
 * ↑/↓ between lines and shelves, using the real column count.
 *
 * Two moves wear the same key, in this order: first the line inside the current shelf (a shelf wider
 * than the screen wraps into several lines at the measured width), then — only at the top/bottom
 * line — the neighbouring shelf. The target stop keeps the column you were on and clamps to the
 * shorter shelf, so a vertical walk never teleports to a different column and never leaves the grid:
 * ↑ on the first line of the first shelf answers `null`, which the caller treats as "swallow the
 * key, stay put".
 */
export function moveVertically(
  state: TvFocus,
  key: 'ArrowUp' | 'ArrowDown',
  rows: readonly number[],
  columns: number,
): TvFocus | null {
  if (rows.length === 0) return null;
  const currentCount = rows[state.row] ?? 0;
  if (currentCount <= 0) return null;

  const width = normaliseColumns(columns);
  const column = columnOf(state.index, width);
  const line = lineOf(state.index, width);
  const direction = key === 'ArrowUp' ? -1 : 1;

  const lastLine = lineOf(currentCount - 1, width);
  if (direction < 0 && line > 0) {
    return { row: state.row, index: (line - 1) * width + column };
  }
  if (direction > 0 && line < lastLine) {
    return { row: state.row, index: Math.min((line + 1) * width + column, currentCount - 1) };
  }

  const targetRow = state.row + direction;
  if (targetRow < 0 || targetRow >= rows.length) return null;

  const targetCount = rows[targetRow] ?? 0;
  if (targetCount <= 0) return null;

  // Same line and column in the neighbouring shelf, clamped to what that shelf actually holds.
  const targetLine = Math.min(line, lineOf(targetCount - 1, width));
  return { row: targetRow, index: Math.min(targetLine * width + column, targetCount - 1) };
}

/**
 * Which axis a key walks.
 *
 * ←/→ are horizontal, ↑/↓ vertical — and that is all the columns layout needs to know, because a
 * press is either "walk this column" or "go to the neighbour".
 */
export function axisForKey(key: TvAction): TvRowAxis | null {
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowRight':
      return 'horizontal';
    case 'ArrowUp':
    case 'ArrowDown':
      return 'vertical';
    default:
      return null;
  }
}

/**
 * The two-column walk (T37/F5, `/tv/series/:id`).
 *
 * Every row is a column with its own axis. A press along the column's own axis walks it; a press
 * *across* it changes column. That is the whole remote grammar of the screen:
 *
 * - on the episode list (vertical): ↑/↓ walk the season, ← jumps to the chips, → has nowhere to go;
 * - on the chips (horizontal): ←/→ walk the three situations and the subtitle toggle, → leaves to
 *   the episode list;
 * - the columns are clamped, never wrapped: a wrapped column switch would jump from the chip on the
 *   left to nothing on the right and lose the episode the viewer was on.
 *
 * A vertical column *clamps* at its ends instead of wrapping (unlike a horizontal ring): the last
 * episode is the end of the list, and pressing ↓ there must not teleport to the top of a season the
 * viewer is halfway through. `null` means "our key, nothing to do": the caller swallows it and the
 * screen stays exactly as it was.
 */
export function moveInColumns(
  state: TvFocus,
  key: TvArrowKey,
  rows: readonly number[],
  axes: readonly TvRowAxis[] = [],
  remembered: ReadonlyMap<number, number> = new Map(),
): TvFocus | null {
  const count = rows[state.row] ?? 0;
  if (count <= 0) return null;

  const axis = axes[state.row] ?? 'vertical';
  const keyAxis = axisForKey(key);
  if (keyAxis === null) return null;

  const step = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
  const inside = Number.isInteger(state.index) && state.index >= 0 && state.index < count;
  const base = inside ? state.index : step > 0 ? -1 : count;

  if (keyAxis === axis) {
    const index = base + step;
    if (index >= 0 && index < count) {
      return index === state.index ? null : { row: state.row, index };
    }
    /*
     * Walked off the end of the column. Only a horizontal column hands over to its neighbour: the
     * chips row sits to the left of the episodes, so → from the last chip *is* how the viewer gets
     * back to the list. A vertical list clamps instead — the last episode is the end of the season,
     * and ↓ there must not teleport anywhere.
     */
    if (axis === 'horizontal') return switchColumn(state, step, rows, remembered);
    return null;
  }

  return switchColumn(state, step, rows, remembered);
}

/**
 * One row of the explicit stop map (T46 §1).
 *
 * The map is the screen's own statement of where the ring goes, in the order the *screen* decided
 * instead of the order the DOM happens to have. Each row declares its axis (a horizontal line or a
 * vertical list) and, for a press across that axis, which row it hands over to. `null`/absent means
 * "this key stops here" — the one reading that never invents a stop the layout does not have.
 *
 * The series screen's map is the reason this exists: its removal stop is a row of its own below the
 * chips, so ← from the season can never clamp its way onto it and ↑ from it can never climb into an
 * episode's `Excluir` action. Neither answer depends on `querySelectorAll`, which would also have to
 * agree with CSS `order` and with nodes that are painted but not controls.
 */
export interface TvStopMapRow {
  /**
   * `horizontal` walks a line, `vertical` walks a list, and `grid` walks a *wall*: the stops are
   * laid out in lines of `columns`, ←/→ walk the line and ↑/↓ change line by the real column count.
   * A grid row is what `/tv/season` needs — a header of tabs above twelve posters that wrap into
   * two lines at 1080p and three at 900px — and no other axis can state it.
   */
  axis: TvStopAxis;
  /** How many stops the row holds. A row with no stop answers nothing. */
  count: number;
  /** Row reached on ↑, ↓, ← and → when that key crosses this row's axis. */
  up?: number | null;
  down?: number | null;
  left?: number | null;
  right?: number | null;
}

/** The explicit stop graph, one entry per row, in the screen's own reading order. */
export type TvStopMap = readonly TvStopMapRow[];

/** The neighbouring column, at the depth the viewer left it.
 *
 * `remembered` is the index each column was last on (`useTvFocus` keeps it): a trip from E03 to a
 * chip and back returns to E03, not to whatever happened to share its depth. A column never visited
 * falls back to the same depth, clamped to what it holds; `null` when there is no column in that
 * direction, which the caller treats as \"swallow the key, stay put\".
 */
function switchColumn(
  state: TvFocus,
  direction: -1 | 1,
  rows: readonly number[],
  remembered: ReadonlyMap<number, number>,
): TvFocus | null {
  const targetRow = state.row + direction;
  if (targetRow < 0 || targetRow >= rows.length) return null;
  const targetCount = rows[targetRow] ?? 0;
  if (targetCount <= 0) return null;

  const clamped = Math.min(Math.max(state.index, 0), targetCount - 1);
  const kept = remembered.get(targetRow);
  const index = kept !== undefined && kept >= 0 && kept < targetCount ? kept : clamped;
  return { row: targetRow, index };
}

/**
 * The walk over an explicit {@link TvStopMap} (T46 §1).
 *
 * Two rules, and both are deliberately small:
 *
 * 1. **Along the row's own axis** the ring walks one stop and clamps. It does not wrap: wrapping a
 *    line of buttons whose last stop is "remove from the library" is exactly how ← used to land on
 *    a destructive verb.
 * 2. **Across the axis** the press follows the row's declared neighbour, at the depth the viewer
 *    left that row (`remembered`). A row the screen did not connect answers `null`; the caller
 *    swallows the key and the screen does not move.
 *
 * A `grid` row (T51 §3) walks in two dimensions instead: ←/→ stay on their line and clamp at its
 * ends, ↑/↓ change line by `columns`, and only a press that leaves the first/last line follows
 * `up`/`down`. `columns` is a number or a per-row reader, so a wall can be measured at the moment
 * of the press (1920 and 900 do not hold the same number of posters).
 *
 * The map is a value, not a DOM walk: the series screen can keep its removal stop below the chips
 * and its season to the right without any element order deciding what ← or ↑ means.
 */
export function moveOnStopMap(
  state: TvFocus,
  key: TvArrowKey,
  map: TvStopMap,
  remembered: ReadonlyMap<number, number> = new Map(),
  columns: number | ((row: number) => number) = FALLBACK_COLUMNS,
): TvFocus | null {
  const row = map[state.row];
  if (row === undefined || row.count <= 0) return null;

  const keyAxis = axisForKey(key);
  if (keyAxis === null) return null;

  if (row.axis === 'grid') return moveInGridRow(state, key, row, map, remembered, columns);

  if (keyAxis === row.axis) {
    const step = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
    const inside = Number.isInteger(state.index) && state.index >= 0 && state.index < row.count;
    const base = inside ? state.index : step > 0 ? -1 : row.count;
    const index = base + step;
    if (index >= 0 && index < row.count) {
      return index === state.index ? null : { row: state.row, index };
    }
    // Walked off the line: the map may hand that direction over explicitly (the last chip → the
    // season). Without such a neighbour the line clamps, which is the safe default for a row of
    // destructive verbs.
  }

  const targetRow = neighbourFor(row, key);
  return targetRow === undefined ? null : crossTo(targetRow, state, map, remembered);
}

/** The row this key hands over to, when the press crosses (or leaves) the current row. */
function neighbourFor(row: TvStopMapRow, key: TvArrowKey): number | null | undefined {
  switch (key) {
    case 'ArrowUp':
      return row.up;
    case 'ArrowDown':
      return row.down;
    case 'ArrowLeft':
      return row.left;
    case 'ArrowRight':
      return row.right;
  }
}

/**
 * The walk over one `grid` row of the map (T51 §3, `/tv/season`).
 *
 * A wall is not a line: ←/→ must stay on the line they are on (a wrapped wall would jump the ring
 * from the sixth poster of a line to the first of the next, which reads as a teleport), ↑/↓ must
 * change line by the *measured* column count, and only a press at the edge of the wall follows the
 * row's declared neighbour — the tabs above, the pager below.
 *
 * A vertical crossing keeps the **column** instead of the flat index: pressing ↑ on the fifth poster
 * of the second line lands on the fifth stop of the header (clamped), not on whatever happens to
 * share its depth. `crossTo` still honours the depth the viewer left the target row, so coming back
 * down from the tabs returns to the poster they were on.
 */
function moveInGridRow(
  state: TvFocus,
  key: TvArrowKey,
  row: TvStopMapRow,
  map: TvStopMap,
  remembered: ReadonlyMap<number, number>,
  columns: number | ((row: number) => number),
): TvFocus | null {
  const width = normaliseColumns(typeof columns === 'function' ? columns(state.row) : columns);
  const inside = Number.isInteger(state.index) && state.index >= 0 && state.index < row.count;
  if (!inside) {
    // A stop the row no longer holds (the page changed under the ring): re-enter at the top-left.
    return { row: state.row, index: 0 };
  }

  const line = lineOf(state.index, width);
  const column = columnOf(state.index, width);
  const lastLine = lineOf(row.count - 1, width);

  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const next = state.index + (key === 'ArrowRight' ? 1 : -1);
    const onSameLine = next >= 0 && next < row.count && lineOf(next, width) === line;
    if (onSameLine) return { row: state.row, index: next };
    // Walked off the line: the map may hand that direction over (the row's own action, a
    // neighbouring column). Without one the line clamps.
    const targetRow = neighbourFor(row, key);
    return targetRow === undefined || targetRow === null
      ? null
      : crossTo(targetRow, state, map, remembered);
  }

  const down = key === 'ArrowDown';
  if (down && line < lastLine) {
    return { row: state.row, index: Math.min((line + 1) * width + column, row.count - 1) };
  }
  if (!down && line > 0) return { row: state.row, index: (line - 1) * width + column };

  const targetRow = neighbourFor(row, key);
  return targetRow === undefined || targetRow === null
    ? null
    : crossTo(targetRow, { row: state.row, index: column }, map, remembered);
}

/** One row crossing, at the depth the viewer left the target row. */
function crossTo(
  targetRow: number | null,
  state: TvFocus,
  map: TvStopMap,
  remembered: ReadonlyMap<number, number>,
): TvFocus | null {
  if (targetRow === null) return null;
  const target = map[targetRow];
  if (target === undefined || target.count <= 0) return null;

  const clamped = Math.min(Math.max(state.index, 0), target.count - 1);
  const kept = remembered.get(targetRow);
  const index = kept !== undefined && kept >= 0 && kept < target.count ? kept : clamped;
  return { row: targetRow, index };
}

/**
 * The horizontal scroll that keeps the focused card visible, and nothing more.
 *
 * `current`, `itemStart` and `viewport` are `scrollLeft`, the card's offset inside the track and
 * the track's visible width. A card already fully visible returns `current` unchanged — the shelf
 * must not drift while the ring walks cards that were already on screen. The two edges are landings
 * on purpose: a card just out of view is placed flush against the edge instead of centred, so the
 * neighbouring card that comes next is half visible and the ring reads as a direction, not a jump.
 * `maxScroll` is the hard ceiling (`scrollWidth - clientWidth`), so a short last card cannot push
 * the shelf past its end.
 *
 * `inset` is the track's own horizontal padding. It matters at both ends: `offsetLeft` already
 * includes the padding, so a plain landing on `itemStart` would scroll the shelf's 48px safe margin
 * away and leave the first card (and its 1.04 ring) touching the panel edge — measured at 390px
 * wide, the focused card came out 6px outside the viewport. Subtracting the inset keeps the margin
 * where the layout put it.
 *
 * The vertical list of the series screen is *not* this function's job any more (T40 §3): it centres
 * the focused episode through `focusScrollDelta`, in one pass, and a second clamp here fought it —
 * it landed flush on the edge and never moved a card that was already visible, which is exactly the
 * "only when it leaves the border" behaviour the spec removed.
 */
export function clampScroll(
  current: number,
  itemStart: number,
  itemSize: number,
  viewport: number,
  maxScroll: number,
  inset = 0,
): number {
  const ceiling = Number.isFinite(maxScroll) ? Math.max(0, maxScroll) : 0;
  const padding = Number.isFinite(inset) ? Math.max(0, inset) : 0;
  let next = Number.isFinite(current) ? current : 0;

  if (Number.isFinite(itemSize) && Number.isFinite(viewport) && itemSize > 0 && viewport > 0) {
    const start = itemStart - padding;
    if (start < next) next = start;
    else if (itemStart + itemSize + padding > next + viewport) {
      next = itemStart + itemSize + padding - viewport;
    }
  }

  if (next < 0) next = 0;
  if (next > ceiling) next = ceiling;
  return next;
}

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

/** The bits of an element the ring needs; a narrow type so jsdom's partial layout is not fought. */
interface FocusableCard {
  focus: (options?: { preventScroll?: boolean }) => void;
  closest: (selector: string) => Element | null;
  offsetLeft: number;
  offsetWidth: number;
}

/** Marker the shelf track carries, so a card can find its own scroller without a prop chain. */
export const TV_SHELF_SELECTOR = '[data-tv-shelf]';

/**
 * How long the ring keeps re-asserting that its card has the browser's focus, and how often.
 *
 * A history navigation (the TV coming back from the player) re-applies the browser's own idea of the
 * focus once the document is up — measured late enough that a couple of frames were not enough: the
 * card said `data-focused` and `document.activeElement` said `BODY` two seconds after the return.
 * Two seconds of checks at 200 ms, plus a re-assert on `pageshow`/`focus`, covers the restore and
 * costs nothing on a normal move (the first check already passes).
 */
const FOCUS_HOLD_MS = 200;
const FOCUS_HOLD_ATTEMPTS = 10;

/**
 * The track's horizontal padding, in px. `getComputedStyle` is the only way to read what the
 * stylesheet decided (48px at 1080p, 24px below 900px), and jsdom answers `''` — hence the `|| 0`.
 */
const horizontalPadding = (element: Element): number => {
  const value = Number.parseFloat(getComputedStyle(element).paddingLeft);
  return Number.isFinite(value) ? value : 0;
};

/** A pressed key that belongs to a text field is the field's, not the ring's. */
const isTypingTarget = (target: EventTarget | null): boolean => {
  if (target === null || typeof target !== 'object') return false;
  const element = target as { tagName?: unknown; isContentEditable?: unknown };
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return element.isContentEditable === true;
};

/**
 * `true` while the browser's focus sits in the TV rail (T66 §1).
 *
 * A `←` on the leftmost column of a grid hands the ring to the rail; the hold below re-asserts the
 * card for up to two seconds after a move, and without this guard it pulled the focus straight back
 * out of the sidebar — the rail painted `data-expanded="true"` for one frame and the card was
 * selected again, which is the same dead end the viewer reported, one frame later.
 */
const isInRail = (target: EventTarget | null): boolean => {
  if (target === null || typeof target !== 'object') return false;
  const element = target as { closest?: unknown };
  if (typeof element.closest !== 'function') return false;
  return (element.closest as (selector: string) => Element | null)('[data-tv-rail]') !== null;
};

/**
 * How many presses the ring keeps while it has no stop to move (T40 §1).
 *
 * The series screen installs the ring while the season is still being fetched: a viewer who presses
 * ↓ (or OK) at that moment is talking to a list that does not exist yet, and dropping the press was
 * the measured bug — "presses during the fetch are lost". A handful is enough for the gesture a
 * person can make in the time a fetch takes, and the cap keeps a stuck key from walking the season
 * the moment it appears.
 */
const MAX_BUFFERED_PRESSES = 8;

export interface UseTvFocusOptions {
  /** Card count per row, in the order the rows are rendered (`shelf` lines or `columns`). */
  rows: readonly number[];
  /**
   * Column count per shelf. Omitted (the app's case) means "measure the DOM"; a number or a
   * per-row function exists so a test can state the layout it is testing instead of faking rects.
   * Unused by the `columns` layout, where the axis decides the direction instead of a grid.
   */
  columns?: number | ((row: number) => number);
  /**
   * The layout the screen uses. `shelf` (default) is F1/F2's grid of lines; `columns` is F5's
   * two-column series screen, where a row is a column and each one is walked along its own axis.
   */
  layout?: TvLayout;
  /**
   * Axis per row, for the `columns` layout. Omitted rows default to `vertical` (an episode list);
   * the chips row declares `horizontal` so ←/→ walk it and → leaves to the episode list.
   */
  axes?: readonly TvRowAxis[];
  /**
   * Explicit stop map (T46 §1). When present it replaces the generic `columns` walk: the screen says
   * which row each arrow hands over to instead of the hook inferring it from adjacency. `rows` is
   * still what the focus validation and the empty-screen fallback read.
   */
  map?: TvStopMap;
  /** `false` detaches the keys (a modal, a screen that owns its own input). Default: attached. */
  enabled?: boolean;
  /**
   * Where the ring should start, when the screen knows better than the top-left card: coming back
   * from the player is a fresh document (F3), so the stop the viewer left is restored from
   * `tvFocusMemory` and handed here. Ignored when it points past the end of what is rendered — the
   * shelves are live, and a remembered card may have left the library meanwhile.
   */
  initial?: TvFocus | null;
  /** OK/Enter on a stop. Called once per press, never from a state updater. */
  onActivate?: (focus: TvFocus) => void;
  /** Escape or keyCode 461: climb one level. */
  onBack?: () => void;
}

export interface TvFocusApi {
  /** The stop the ring is on; `null` before the first shelf has a card. */
  focused: TvFocus | null;
  /** `data-focused` for the card at this stop — the CSS hook the ring paints with. */
  isFocused: (row: number, index: number) => boolean;
  /** Ref callback for a card: it is how the ring finds the element to focus and measure. */
  registerCard: (row: number, index: number) => (element: HTMLElement | null) => void;
  /**
   * Says the viewer has taken the screen: from now on the ring only moves on a press.
   *
   * `initial` is followed until the first interaction, because a screen's lists arrive separately
   * and the first paint's "on deck" card is not the one of a moment later. A press on a row's own
   * control is that interaction even though it moves nothing — and that is exactly the case the TV
   * measured (T83 §3): a viewer who pressed the trash of the on-deck episode had the ring silently
   * carried to another row 375 ms later, when the season read changed which episode is on deck.
   */
  claim: () => void;
  /**
   * Moves the ring to a stop the *pointer* picked (T40 §1).
   *
   * A mouse is not a remote: the ring used to be keyboard-only, so a click never moved
   * `data-focused` and the screen and the pointer could disagree about what was selected. The screen
   * calls this on pointerdown before activating, which is what makes one click enough.
   */
  focusOn: (row: number, index: number) => void;
}

/**
 * React shell around the ring. One instance per screen: the focus is a screen-level fact, not a
 * per-card one, which is why the cards only receive a ref and a boolean.
 *
 * The hook focuses the first card on mount (a remote cannot click, so a screen that starts with no
 * focus is a dead screen) and keeps the focused card in view as the ring moves. Card elements live
 * in a registry keyed `row:index` because the ring needs the real element for `focus()`, for the
 * column measurement and for the scroll — a `useState` per card would re-render all N of them on
 * every key.
 */
export function useTvFocus({
  rows,
  columns,
  layout = 'shelf',
  axes,
  map,
  enabled = true,
  initial = null,
  onActivate,
  onBack,
}: UseTvFocusOptions): TvFocusApi {
  const [focused, setFocused] = useState<TvFocus | null>(null);
  const cards = useRef(new Map<string, FocusableCard>());
  const refCache = useRef(new Map<string, (element: HTMLElement | null) => void>());

  // Callbacks and the current stop are read from refs: the keydown listener is attached once, and
  // re-attaching it on every render would drop presses that land between the two.
  const focusedRef = useRef<TvFocus | null>(null);
  focusedRef.current = focused;
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const axesRef = useRef<readonly TvRowAxis[]>(axes ?? []);
  axesRef.current = axes ?? [];
  const mapRef = useRef<TvStopMap | undefined>(map);
  mapRef.current = map;
  const layoutRef = useRef<TvLayout>(layout);
  layoutRef.current = layout;
  /** The index each row was last on, so a hop between columns comes back to where it left. */
  const lastIndexRef = useRef<Map<number, number>>(new Map());
  /** Shape of the shelves, as a value the focus effect can depend on (a new array is not one). */
  const rowsKey = rows.join(',');

  const registerCard = useCallback((row: number, index: number) => {
    const key = `${row}:${index}`;
    const cached = refCache.current.get(key);
    if (cached !== undefined) return cached;
    // A stable ref per stop: React calls `null` then the element on every re-render, and a fresh
    // closure each time would empty the registry between the two calls.
    const assign = (element: HTMLElement | null): void => {
      if (element === null) cards.current.delete(key);
      else cards.current.set(key, element);
    };
    refCache.current.set(key, assign);
    return assign;
  }, []);

  const columnsFor = useCallback(
    (row: number): number => {
      if (typeof columns === 'number') return normaliseColumns(columns);
      if (typeof columns === 'function') return normaliseColumns(columns(row));
      const shelf: Element[] = [];
      const count = rows[row] ?? 0;
      for (let index = 0; index < count; index += 1) {
        const card = cards.current.get(`${row}:${index}`);
        if (card !== undefined) shelf.push(card as unknown as Element);
      }
      return measureColumns(shelf);
    },
    [columns, rows],
  );

  /** Whether a remote has already steered this screen: from then on the ring only moves on a press. */
  const steered = useRef(false);

  /** `initial` as a stop that exists right now, or `null` when it points nowhere (a shelf shrank). */
  const liveInitial = useCallback((): TvFocus | null => {
    if (initial === null) return null;
    const count = rows[initial.row] ?? 0;
    const inside =
      Number.isInteger(initial.index) &&
      initial.row >= 0 &&
      initial.index >= 0 &&
      initial.index < count;
    return inside ? initial : null;
  }, [initial, rows]);

  // A remote has no pointer: a screen with no focus is a screen with no controls. The first card of
  // the first shelf takes it as soon as there is one — unless the caller brought a remembered stop
  // back from the player, which wins as long as it still exists (it may not: the queue is live).
  useEffect(() => {
    if (!enabled || focused !== null) return;
    const start = liveInitial();
    if (start !== null) {
      setFocused(start);
      return;
    }
    if ((rows[0] ?? 0) > 0) setFocused({ row: 0, index: 0 });
  }, [enabled, focused, liveInitial, rows]);

  /**
   * The caller's stop is not final: a screen's lists arrive separately (the queue stream is live,
   * the library is a fetch), so the "first card that can be opened" of the first paint is usually
   * not the one of a moment later — while the fallback above would already have parked the ring on
   * the top-left card, which on `/tv` is a queue row the api cannot play.
   *
   * Until the first press the ring therefore follows `initial` as it is recomputed, and never
   * afterwards: the moment the viewer steers, the screen belongs to them, and a progress frame that
   * re-renders the shelf must not pull the ring back.
   */
  useEffect(() => {
    if (!enabled || steered.current || focused === null) return;
    const target = liveInitial();
    if (target === null) return;
    if (target.row === focused.row && target.index === focused.index) return;
    setFocused(target);
  }, [enabled, focused, liveInitial]);

  /**
   * The shelves are live — the queue row appears when a download starts and vanishes when it ends —
   * so the stop the ring is on can stop existing under it. A focus that points past the end of a
   * shelf (or at a shelf that is gone) would leave the ring with no card to paint and the keys with
   * nothing to own, so it is pulled back to the nearest live stop instead.
   */
  useEffect(() => {
    if (!enabled || focused === null) return;
    const count = rows[focused.row] ?? 0;
    if (count > 0 && focused.index < count) return;

    const start = Math.min(focused.row, rows.length - 1);
    for (let row = start; row >= 0; row -= 1) {
      const rowCount = rows[row] ?? 0;
      if (rowCount > 0) {
        setFocused({ row, index: Math.min(focused.index, rowCount - 1) });
        return;
      }
    }
  }, [enabled, focused, rows]);

  const moveTo = useCallback((next: TvFocus | null): void => {
    if (next === null) return;
    setFocused((current) =>
      current !== null && current.row === next.row && current.index === next.index ? current : next,
    );
  }, []);

  /**
   * The pointer's way in (T40 §1): the screen picks the stop under the cursor and the ring follows.
   *
   * `steered` is set as if a key had been pressed: once the viewer has pointed at something, the
   * "follow the caller's `initial`" effect must not pull the ring back to the on-deck card.
   */
  const claim = useCallback((): void => {
    steered.current = true;
  }, []);

  const focusOn = useCallback((row: number, index: number): void => {
    steered.current = true;
    setFocused((current) =>
      current !== null && current.row === row && current.index === index ? current : { row, index },
    );
  }, []);

  /**
   * One press applied to a stop, without touching React: the keydown handler and the replay of
   * presses buffered during a fetch share it, so a buffered ↓ means exactly what a live ↓ means.
   * `null` is "nothing to do" (a clamp at the end of a column, a clamp at the top of a shelf).
   */
  const walk = useCallback(
    (state: TvFocus, action: TvAction): TvFocus | null => {
      const count = rowsRef.current[state.row] ?? 0;
      if (count <= 0) return null;
      if (action === 'activate' || action === 'back') return null;

      if (mapRef.current !== undefined) {
        // The screen's own stop graph (T46 §1): no DOM order, no adjacency guess. The column count
        // travels with it because a `grid` row is walked in lines (T51 §3).
        return moveOnStopMap(state, action, mapRef.current, lastIndexRef.current, columnsFor);
      }

      if (layoutRef.current === 'columns') {
        // Two columns, each with its own axis: a press walks its column or changes column.
        return moveInColumns(state, action, rowsRef.current, axesRef.current, lastIndexRef.current);
      }

      if (action === 'ArrowLeft' || action === 'ArrowRight') {
        const index = ringIndex(count, state.index, action);
        return index === null ? null : { row: state.row, index };
      }
      if (action === 'ArrowUp' || action === 'ArrowDown') {
        return moveVertically(state, action, rowsRef.current, columnsFor(state.row));
      }
      return null;
    },
    [columnsFor],
  );

  /**
   * Presses that arrived before the ring had a stop to move (T40 §1).
   *
   * The series screen mounts the ring while its season is in flight, so arrows and OK can legitimately
   * arrive with `focused === null`. They are kept here and replayed, in order, on the first render
   * that has a stop — never discarded, which is what the old `if (state === null) return` did.
   */
  const pending = useRef<TvAction[]>([]);

  /**
   * A viewport change re-runs the paint/scroll pass. The panel of a TV never resizes, but the same
   * screen is opened in a browser window and on a rotated phone, and the shelf's geometry (48px of
   * safe margin, how many cards fit) changes with it: without a re-clamp the card that was focused
   * stays half outside the new track — measured at 390px wide, the ring had a card clipped by 24px
   * because the old offset was still applied after the margin shrank.
   */
  const [layoutTick, setLayoutTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const onResize = (): void => setLayoutTick((value) => value + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (isTypingTarget(event.target)) return;
      const action = tvActionFor(event);
      // Not our key: no preventDefault, no state change, the browser keeps it.
      if (action === null) return;

      const state = focusedRef.current;
      const count = state === null ? 0 : (rowsRef.current[state.row] ?? 0);

      // Every key that *is* ours is swallowed, including OK on a card that cannot open: the arrow
      // keys would otherwise scroll the page under the shelf, and Enter would reactivate a button
      // whose default action the ring already decided.
      event.preventDefault();
      steered.current = true;

      if (action === 'activate') {
        // OK with no stop yet (the season is still being read) is buffered like a move: the viewer
        // pressed the control they expect to exist, and it does exist a render later.
        if (state !== null && count > 0) onActivateRef.current?.(state);
        else if (state === null && pending.current.length < MAX_BUFFERED_PRESSES) {
          pending.current.push(action);
        }
        return;
      }
      if (action === 'back') {
        onBackRef.current?.();
        return;
      }
      if (state === null) {
        if (pending.current.length < MAX_BUFFERED_PRESSES) pending.current.push(action);
        return;
      }

      moveTo(walk(state, action));
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [columnsFor, enabled, moveTo, walk]);

  /**
   * Replays the presses that arrived before the first stop (T40 §1).
   *
   * The sequence is applied to the stop the ring just took, in order, and the ring lands where the
   * whole gesture would have put it: two ↓ during the fetch is two episodes down, not one. `activate`
   * in the middle of the sequence fires against the stop the sequence had reached, which is what a
   * viewer who pressed ↓ then OK asked for.
   */
  useEffect(() => {
    if (!enabled || focused === null) return;
    const buffered = pending.current;
    if (buffered.length === 0) return;
    pending.current = [];

    let state = focused;
    for (const action of buffered) {
      if (action === 'activate') {
        onActivateRef.current?.(state);
        continue;
      }
      const next = walk(state, action);
      if (next !== null) state = next;
    }
    moveTo(state);
  }, [enabled, focused, moveTo, rowsKey, walk]);

  /** Where each column was left, kept for the column switch (see `moveInColumns`). */
  useEffect(() => {
    if (focused !== null) lastIndexRef.current.set(focused.row, focused.index);
  }, [focused]);

  /**
   * Paint and scroll: the DOM focus has to follow the ring, and the shelf has to follow the card.
   *
   * `rowsKey` is a dependency on purpose. Moving a stop is not the only way the focused element can
   * change: a shelf that appears above the current one shifts every card down a row, and the ring
   * would then paint `data-focused` on one card while the browser's focus stayed on another (the
   * Enter key follows the ring, so the two disagreeing is the worst of both). Re-running the effect
   * whenever the shape of the shelves changes keeps `document.activeElement` and the accent border
   * on the same card.
   */
  useEffect(() => {
    if (!enabled || focused === null) return;
    const card = cards.current.get(`${focused.row}:${focused.index}`);
    if (card === undefined) return;

    card.focus({ preventScroll: true });

    /**
     * Hold the focus, for a moment. A history navigation (the TV coming back from the player, or
     * the browser's own back) restores *its* idea of the focus after the document is up, and that
     * idea is the old one — the ring then paints `data-focused` on a card while `activeElement` is
     * `body`. Measured exactly that way: the card said `4:1` and the document said `BODY`, so the
     * ring's state was right and the visible focus was nowhere. Re-asserting it for a couple of
     * seconds, and again whenever the page is shown or the window takes focus back, keeps the accent
     * border and the browser's focus on the same card — which is what `:focus-visible` and any
     * assistive device read.
     */
    let attempt = 0;
    let timer = 0;
    const hold = (): void => {
      if (document.activeElement !== (card as unknown as Element)) {
        // Never steal it from a field: a screen with an input owns its own keys (and its own focus).
        if (isTypingTarget(document.activeElement)) return;
        // Nor from the rail: a ← on the wall's left edge handed the ring over on purpose (T66 §1).
        if (isInRail(document.activeElement)) return;
        card.focus({ preventScroll: true });
      }
      attempt += 1;
      if (attempt < FOCUS_HOLD_ATTEMPTS) timer = window.setTimeout(hold, FOCUS_HOLD_MS);
    };
    hold();

    // The two moments the browser restores its own focus: the page coming back from a history
    // navigation (`pageshow`) and the window regaining focus.
    window.addEventListener('pageshow', hold);
    window.addEventListener('focus', hold);

    const shelf = card.closest(TV_SHELF_SELECTOR) as
      | (Element & {
          scrollLeft: number;
          scrollTop: number;
          clientWidth: number;
          clientHeight: number;
          scrollWidth: number;
          scrollHeight: number;
        })
      | null;
    const cleanup = (): void => {
      window.clearTimeout(timer);
      window.removeEventListener('pageshow', hold);
      window.removeEventListener('focus', hold);
    };
    if (shelf === null) return cleanup;

    /**
     * Which scroll this card needs. The columns layout stacks the episodes, and its vertical list is
     * scrolled by the *screen* (`focusScrollDelta`, which centres the stop); the ring deliberately
     * does not clamp it too (T40 §3) — two passes fought, and the loser was the centring.
     */
    const vertical =
      layoutRef.current === 'columns' &&
      (axesRef.current[focused.row] ?? 'vertical') === 'vertical';
    if (vertical) return cleanup;

    const box = card as unknown as { offsetLeft?: number; offsetWidth?: number };
    const next = clampScroll(
      shelf.scrollLeft,
      typeof box.offsetLeft === 'number' ? box.offsetLeft : card.offsetLeft,
      typeof box.offsetWidth === 'number' ? box.offsetWidth : card.offsetWidth,
      shelf.clientWidth,
      shelf.scrollWidth - shelf.clientWidth,
      horizontalPadding(shelf),
    );
    if (next !== shelf.scrollLeft) shelf.scrollLeft = next;

    return cleanup;
  }, [enabled, focused, rowsKey, layoutTick]);

  const isFocused = useCallback(
    (row: number, index: number): boolean =>
      focused !== null && focused.row === row && focused.index === index,
    [focused],
  );

  return { focused, isFocused, registerCard, focusOn, claim };
}
