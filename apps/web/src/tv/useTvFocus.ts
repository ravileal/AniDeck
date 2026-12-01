import { scrollToCard } from './focus/scroll';

/**
 * The TV focus engine (task T37, F2) — the module every TV screen imports.
 *
 * A remote has five keys that matter and no mouse: Chromium does *not* move focus with the arrow
 * keys, so the ring is ours to run. The model is one flat list of cards per shelf, with the cards of
 * one shelf laid out in lines of `columns` — and `columns` is measured from the real layout, never
 * hard-coded, because the same screen has to answer at 1920×1080 (six 320px cards plus gutters), at
 * 1280×720 (four) and on a phone (one).
 *
 * Everything that decides *where focus goes* is a pure, exported function, so the acceptance
 * (`N+1` keys, a full turn of the ring, per width) is a unit test instead of a television in a
 * living room. The engine lives in `./focus/`, split by the question each module answers:
 *
 * - `focus/types` — the vocabulary (`TvFocus`, `TvStopMap`, `UseTvFocusOptions`, …);
 * - `focus/geometry` — where a stop sits on a line, and the single press that moves it;
 * - `focus/keys` — what a raw `key`/`keyCode` press means to the ring;
 * - `focus/columns` — the two-column walk of `/tv/series/:id`;
 * - `focus/stopMap` — the walk over a screen's explicit stop graph (lines, columns and walls);
 * - `focus/measure` — how wide a row really is, read from the layout;
 * - `focus/useTvFocus` — the React shell and the hooks under it.
 *
 * This file is the import surface and stays the import surface: a screen keeps importing
 * `useTvFocus`, `moveOnStopMap`, `columnOf` or `TvFocus` from here, and the split is invisible to
 * it. `clampScroll` is declared here rather than in `focus/scroll` for one measurable reason: its
 * six positional arguments are the tested contract and the web profile caps parameters at five, so
 * the shape the tests call stays in this (already ratcheted) file while the arithmetic lives in
 * `focus/scroll`.
 */

export type {
  TvAction,
  TvArrowKey,
  TvFocus,
  TvFocusApi,
  TvLayout,
  TvRowAxis,
  TvStopAxis,
  TvStopMap,
  TvStopMapRow,
  UseTvFocusOptions,
} from './focus/types';
export { FALLBACK_COLUMNS, TV_BACK_KEY_CODE, TV_SHELF_SELECTOR } from './focus/constants';
export { tvActionFor, axisForKey } from './focus/keys';
export { columnOf, lineOf, moveVertically, nextInRing, ringIndex } from './focus/geometry';
export { moveInColumns } from './focus/columns';
export { moveOnStopMap } from './focus/stopMap';
export { gridColumnsOf, measureColumns } from './focus/measure';
export { useTvFocus } from './focus/useTvFocus';

/**
 * The horizontal scroll that keeps the focused card visible, and nothing more — see
 * `focus/scroll` for the rule and the two edges.
 *
 * `current`, `itemStart` and `viewport` are `scrollLeft`, the card's offset inside the track and
 * the track's visible width. `inset` is the track's own horizontal padding: `offsetLeft` already
 * includes it, so a plain landing on `itemStart` would scroll the shelf's 48px safe margin away and
 * leave the first card (and its 1.04 ring) touching the panel edge.
 */
export function clampScroll(
  current: number,
  itemStart: number,
  itemSize: number,
  viewport: number,
  maxScroll: number,
  inset = 0,
): number {
  return scrollToCard({ current, itemStart, itemSize, viewport, maxScroll, inset });
}
