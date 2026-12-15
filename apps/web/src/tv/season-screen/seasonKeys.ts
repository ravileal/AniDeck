import { isInRail } from '../focus/dom';
import { columnOf, lineOf } from '../useTvFocus';
import type { TvFocus } from '../useTvFocus';
import { TV_SEASON_STOP_ROWS } from './seasonStopMap';

/**
 * What one press means to `/tv/season`, as a value (T40 §4, T63 §1, T66 §1).
 *
 * The screen owns one verb the ring does not: the hand-over of the left edge to the rail (and of the
 * tabs row to the bar above it). It is a capture-phase press — taken before `useTvFocus` sees it —
 * and a press inside the navigation is not: the bar owns its own items (T66 §1).
 *
 * The card's «Adicionar» action is gone (operator's v8 defect 5), so the wall has no in-place verb:
 * `→` at the end of a line is the ring's own clamp, exactly as it is on every other screen.
 */
export type SeasonKeyAction = {
  /** `←` on the first column of the wall, or `↑` on the tabs: the navigation takes the ring. */
  kind: 'rail';
  line: number;
  /** Which row handed over: the wall lands on its line, the tabs on the chip they were on. */
  from: 'wall' | 'tabs';
};

export interface SeasonKeyInput {
  key: string;
  /** Where the press landed: a press inside the rail belongs to the rail's own items. */
  target?: unknown;
  /** The ring's stop, or `null` before the wall has a poster. */
  focused: TvFocus | null;
  /** The wall's row in the stop map (`TV_SEASON_STOP_ROWS.grid`). */
  gridRow: number;
  /** `true` while the screen is mounted in a shell that has a rail. */
  hasRail: boolean;
  /** The measured column count of the wall, read only when the press needs it. */
  columnsOf: () => number;
}

/**
 * The press, decided. `null` means "not ours": the ring keeps the key, exactly as if this screen
 * had never listened — a stray letter must not move focus, and `→`/`↓`/`↑` on the wall are the
 * ring's own.
 */
export function seasonKeyAction(input: SeasonKeyInput): SeasonKeyAction | null {
  if (isInRail(input.target ?? null)) return null;
  const { columnsOf, focused, gridRow, hasRail, key } = input;
  if (focused === null || !hasRail) return null;

  /*
   * The bar is the row above the header (run anime-tracker-ui-v3): on the tabs row, `↑` hands the
   * ring to it — the same seam the shelf uses on the first line of the library, and the only way a
   * remote reaches «Biblioteca»/«Buscar» from this screen.
   */
  if (key === 'ArrowUp' && focused.row === TV_SEASON_STOP_ROWS.tabs) {
    return { kind: 'rail', line: 0, from: 'tabs' };
  }

  // The left edge of the wall is the rail (T66 §1): `←` hands the ring over on the line it left.
  if (key === 'ArrowLeft' && focused.row === gridRow) {
    const width = columnsOf();
    return columnOf(focused.index, width) === 0
      ? { kind: 'rail', line: lineOf(focused.index, width), from: 'wall' }
      : null;
  }

  return null;
}
