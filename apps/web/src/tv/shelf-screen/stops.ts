import { columnOf, lineOf } from '../useTvFocus';
import type { TvHomeSection } from './types';

/**
 * The ring's arithmetic over the flat list of stops: the page has three grids sharing one ring, so a
 * press means "walk this grid" or "leave for the neighbour" depending on where the viewer stands.
 *
 * Every function here is a value in, a value out — the section index and the card index, never a DOM
 * node and never state. That is what makes the walk testable without a browser: the same helpers are
 * exercised through the screen with real key presses and, one level down, as arithmetic.
 */

/** One stop of the flat ring: which section, which card inside it. */
export interface FlatStop {
  id: string;
  memoryId: string;
  section: number;
  index: number;
}

/** Every card of every painted section, in reading order — the ring's own list. */
export function flatStops(view: readonly TvHomeSection[]): FlatStop[] {
  const stops: FlatStop[] = [];
  view.forEach((section, sectionIndex) => {
    section.cards.forEach((card, index) => {
      stops.push({ id: card.id, memoryId: card.memoryId, section: sectionIndex, index });
    });
  });
  return stops;
}

/**
 * The identity of what is painted, section ids and card ids in order. The scroll pass depends on it:
 * a section that appears above the focused card moves it down the page, and the scroll has to follow
 * even though the stop itself did not change.
 */
export const sectionsKeyOf = (view: readonly TvHomeSection[]): string =>
  view
    .map((section) => `${section.id}:${section.cards.map((card) => card.id).join('|')}`)
    .join(';');

/** Where `id` sits in the flat list, or `null` when the card no longer exists. */
export function stopOf(flat: readonly FlatStop[], id: string): FlatStop | null {
  return flat.find((stop) => stop.id === id) ?? null;
}

/**
 * The stop the page *wants* the ring on: the card the viewer left (a fresh document after the
 * series screen — the id is what survives), else the first card of the page.
 *
 * The card it was, then the same series anywhere (a section that vanished under it: the episode got
 * finished, the row left «Continuar assistindo»), then the top of the page.
 */
export function defaultStopOf(flat: readonly FlatStop[], remembered: string | null): string | null {
  if (flat.length === 0) return null;
  if (remembered === null) return flat[0]?.id ?? null;
  const exact = flat.find((stop) => stop.id === remembered);
  const sameSeries = flat.find((stop) => stop.memoryId === remembered);
  return exact?.id ?? sameSeries?.id ?? flat[0]?.id ?? null;
}

/**
 * ↓/↑ *inside* one section: the index the move lands on, or `null` when the press is at the section's
 * top/bottom line and therefore belongs to the neighbour. The column is kept — and when the line it
 * would land on is shorter than that column (the wall wraps into a short last line), there is no card
 * under the ring: the press keeps the stop it is on instead of sliding left onto the last tile of the
 * line, which is the teleport the television measured.
 */
export function lineIndex(
  count: number,
  columns: number,
  index: number,
  direction: -1 | 1,
): number | null {
  if (count <= 0) return null;
  const line = lineOf(index, columns);
  const next = line + direction;
  if (next < 0 || next > lineOf(count - 1, columns)) return null;
  const target = next * columnCount(columns) + columnOf(index, columns);
  return target >= count ? index : target;
}

/** ←/→ *inside* one line: the neighbour index, or `null` at either end of the line. */
export function inlineIndex(
  count: number,
  columns: number,
  index: number,
  direction: -1 | 1,
): number | null {
  if (columns <= 1) return null;
  const column = columnOf(index, columns);
  const inside = direction > 0 ? column < columns - 1 : column > 0;
  const next = index + direction;
  if (!inside || next < 0 || next >= count) return null;
  return next;
}

/** Where a crossing from a neighbour lands. */
export interface CrossingTarget {
  /** How many cards the section being entered holds. */
  count: number;
  /** Its own column count — a neighbour may be measured at a different width than the section left. */
  columns: number;
  /** The card index the viewer stood on, in the section they are leaving. */
  fromIndex: number;
  /** …and that section's column count, which is what its index means. */
  fromColumns: number;
  direction: -1 | 1;
}

/**
 * The index a crossing lands on: the same column, on the first line going down and the last going
 * up, clamped to what the target holds. Never past the end — a two-card section between two ten-card
 * ones must not leave the ring on a card that does not exist.
 */
export function enterIndex(target: CrossingTarget): number {
  const { count, columns, fromIndex, fromColumns, direction } = target;
  if (count <= 0) return 0;
  // A one-column neighbour has no lines to speak of: the position is the index, clamped.
  if (columns <= 1) return Math.min(fromIndex, count - 1);
  const line = direction > 0 ? 0 : lineOf(count - 1, columns);
  const column = Math.min(columnOf(fromIndex, fromColumns), columns - 1);
  return Math.min(line * columns + column, count - 1);
}

/** A line always holds at least one card; the same floor `useTvFocus` applies to its own count. */
const columnCount = (columns: number): number =>
  Number.isFinite(columns) && columns >= 1 ? Math.floor(columns) : 1;
