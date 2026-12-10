import { isInRail } from '../focus/dom';
import { columnOf, lineOf } from '../useTvFocus';
import type { TvFocus } from '../useTvFocus';
import { TV_SEASON_STOP_ROWS } from './seasonStopMap';

/**
 * What one press means to `/tv/season`, as a value (T40 §4, T63 §1, T66 §1).
 *
 * The screen owns two verbs the ring does not: the add action *inside* a tile, and the hand-over of
 * the leftmost column to the rail. Both are capture-phase presses — taken before `useTvFocus` sees
 * them — and a press inside the rail is neither: the rail owns its own items (T66 §1).
 */
export type SeasonKeyAction =
  /** Enter inside the add action, on a tile that can still be added. */
  | { kind: 'add'; index: number }
  /** The key is ours but changes nothing: the ring must not walk behind the open action. */
  | { kind: 'swallow' }
  /** `←` inside the add action: the ring goes back to the poster. */
  | { kind: 'leave-add' }
  /** `←` on the first column of the wall, or `↑` on the tabs: the navigation takes the ring. */
  | { kind: 'rail'; line: number; from: 'wall' | 'tabs' }
  /** `→` at the right end of a line: the ring steps into that tile's action. */
  | { kind: 'enter-add'; index: number };

export interface SeasonKeyInput {
  key: string;
  /** Where the press landed: a press inside the rail belongs to the rail's own items. */
  target?: unknown;
  /** The tile whose action the ring stepped into, or `null` while it is on the poster. */
  addIndex: number | null;
  focused: TvFocus | null;
  /** The wall's row in the stop map (`TV_SEASON_STOP_ROWS.grid`). */
  gridRow: number;
  /** How many posters the wall holds right now. */
  tileCount: number;
  /** `true` while the screen is mounted in a shell that has a rail. */
  hasRail: boolean;
  /** Whether the entry at `index` can still be added (not tracked, not added in this visit). */
  canAdd: (index: number) => boolean;
  /** The measured column count of the wall, read only when the press needs it. */
  columnsOf: () => number;
}

/**
 * The press, decided. `null` means "not ours": the ring keeps the key, exactly as if this screen
 * had never listened — a stray letter must not move focus, and ↑/↓ inside the add action are the
 * ring's own.
 */
export function seasonKeyAction(input: SeasonKeyInput): SeasonKeyAction | null {
  if (isInRail(input.target ?? null)) return null;
  if (input.addIndex !== null) return addAction(input.key, input.addIndex, input.canAdd);
  return gridAction(input);
}

/**
 * The add action has the ring while it is open: Enter adds (or is swallowed on an owned tile), ←
 * puts the ring back on the poster, → stays. Everything else falls through to the ring.
 */
function addAction(
  key: string,
  addIndex: number,
  canAdd: (index: number) => boolean,
): SeasonKeyAction | null {
  if (key === 'Enter')
    return canAdd(addIndex) ? { kind: 'add', index: addIndex } : { kind: 'swallow' };
  if (key === 'ArrowLeft') return { kind: 'leave-add' };
  if (key === 'ArrowRight') return { kind: 'swallow' };
  return null;
}

/** A press while the ring is on the wall: the rail hand-over on `←`, the add action on `→`. */
function gridAction(input: SeasonKeyInput): SeasonKeyAction | null {
  const { canAdd, columnsOf, focused, gridRow, hasRail, key, tileCount } = input;
  if (focused === null) return null;

  /*
   * The bar is the row above the header (run anime-tracker-ui-v3): on the tabs row, `↑` hands the
   * ring to it — the same seam the shelf uses on the first line of the library, and the only way a
   * remote reaches «Biblioteca»/«Buscar» from this screen.
   */
  if (key === 'ArrowUp' && focused.row === TV_SEASON_STOP_ROWS.tabs && hasRail) {
    return { kind: 'rail', line: 0, from: 'tabs' };
  }

  // The left edge of the wall is the rail (T66 §1): `←` hands the ring over on the line it left.
  if (key === 'ArrowLeft') {
    if (!hasRail || focused.row !== gridRow) return null;
    const width = columnsOf();
    return columnOf(focused.index, width) === 0
      ? { kind: 'rail', line: lineOf(focused.index, width), from: 'wall' }
      : null;
  }

  if (key !== 'ArrowRight' || focused.row !== gridRow) return null;
  if (!canAdd(focused.index)) return null;
  // Only the right end of a line hands over: everywhere else `→` walks the wall.
  const width = columnsOf();
  const atLineEnd = columnOf(focused.index, width) === width - 1 || focused.index === tileCount - 1;
  return atLineEnd ? { kind: 'enter-add', index: focused.index } : null;
}
