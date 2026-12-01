import { columnOf, lineOf } from '../useTvFocus';
import type { TvFocus } from '../useTvFocus';

/**
 * What one press means to `/tv/season`, as a value (T40 §4, T63 §1, T66 §1).
 *
 * The screen owns two verbs the ring itself does not: the add action *inside* a tile, and the
 * hand-over of the leftmost column to the rail. Both are capture-phase presses — taken before
 * `useTvFocus` sees them, so the ring never walks off an edge it was supposed to hand over — and
 * both are pure decisions about the press and the screen's shape, which is why they are stated here
 * instead of inside a listener.
 */
export type SeasonKeyAction =
  /** Enter inside the add action, on a tile that can still be added. */
  | { kind: 'add'; index: number }
  /** The key is ours but changes nothing: consumed so the ring does not walk behind the action. */
  | { kind: 'swallow' }
  /** `←` inside the add action: the ring goes back to the poster. */
  | { kind: 'leave-add' }
  /** `←` on the first column of the wall: the rail takes the ring, on this line. */
  | { kind: 'rail'; line: number }
  /** `→` at the right end of a line: the ring steps into that tile's action. */
  | { kind: 'enter-add'; index: number };

export interface SeasonKeyInput {
  key: string;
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
 * ring's own (they leave the action through the screen's `setInAdd(null)` effect).
 */
export function seasonKeyAction(input: SeasonKeyInput): SeasonKeyAction | null {
  if (input.addIndex !== null) return addAction(input.key, input.addIndex, input.canAdd);
  return gridAction(input);
}

/**
 * The add action has the ring while it is open: Enter adds (or is swallowed on a tile that is
 * already owned), ← puts the ring back on the poster, → stays. Everything else falls through to the
 * ring, whose move closes the action.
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
   * The left edge of the wall is the rail (T66 §1): `←` on the first column of a line hands the ring
   * over and remembers the line, and the rail's `→` brings it back to that same line.
   */
  if (key === 'ArrowLeft') {
    if (!hasRail || focused.row !== gridRow) return null;
    const width = columnsOf();
    return columnOf(focused.index, width) === 0
      ? { kind: 'rail', line: lineOf(focused.index, width) }
      : null;
  }

  if (key !== 'ArrowRight' || focused.row !== gridRow) return null;
  if (!canAdd(focused.index)) return null;
  // Only the right end of a line hands over: everywhere else `→` walks the wall.
  const width = columnsOf();
  const atLineEnd = columnOf(focused.index, width) === width - 1 || focused.index === tileCount - 1;
  return atLineEnd ? { kind: 'enter-add', index: focused.index } : null;
}
