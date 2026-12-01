import type { TvStopMap, TvStopMapRow } from '../useTvFocus';
import { TV_SEASON_TAB_IDS } from './seasonWindows';

/**
 * The stops of `/tv/season`, as an explicit map (T46 §1's map, T51 §3's `grid` row, T63's window
 * rows).
 *
 * The viewer watches on a television, so every control is a *stop* of the ring stated by the screen
 * instead of by DOM order:
 *
 * ```
 *   row 0  tabs     ←/→ «Temporada atual» / «Próxima temporada» / «Temporadas passadas»
 *   row 1  pasts    ←/→ the four past cours (only while «passadas» is selected)
 *   row 2  wall     ←/→ walk the line, ↑/↓ change line by the *measured* column count
 * ```
 *
 * The pager is gone, and so are its stops: ↓ on the last line of the wall clamps (there is nothing
 * below to page), and reaching the last tile *is* how the remote asks for more.
 */

/** The rows the ring walks, exported so a test reads the same statement the screen uses. */
export const TV_SEASON_STOP_ROWS = Object.freeze({ tabs: 0, past: 1, grid: 2 });

/**
 * The explicit stop map of the page.
 *
 * - **tabs**: three stops on one line; ↓ is the past chips row when it exists, else the wall.
 * - **pasts**: the four past cours, one line; ↑ is the tabs, ↓ is the wall. An empty row (no past
 *   selected, or a calendar with no past) holds no stop and is simply skipped by the map.
 * - **wall**: `tileCount` posters in lines of the measured column count. ↑ on its first line is the
 *   row above it, and there is nothing below.
 *
 * Exported as a pure function of what the page holds: no counts are hidden inside the component.
 */
export function tvSeasonStopMap(input: { tiles: number; pastCount: number }): TvStopMap {
  const above = input.pastCount > 0 ? TV_SEASON_STOP_ROWS.past : TV_SEASON_STOP_ROWS.tabs;
  const rows: TvStopMapRow[] = [
    {
      axis: 'horizontal',
      count: TV_SEASON_TAB_IDS.length,
      down: input.pastCount > 0 ? TV_SEASON_STOP_ROWS.past : TV_SEASON_STOP_ROWS.grid,
    },
    {
      axis: 'horizontal',
      count: Math.max(0, input.pastCount),
      up: TV_SEASON_STOP_ROWS.tabs,
      down: TV_SEASON_STOP_ROWS.grid,
    },
    { axis: 'grid', count: Math.max(0, input.tiles), up: above },
  ];
  return rows;
}
