import type { TvStopMap } from '../useTvFocus';

/**
 * The series screen's stop graph, and the row numbers it is written in (T46 §1).
 *
 * Four rows, not three: the removal stop is *below* the buttons of the first line, not the last item
 * of the chips row. That distinction is the fix the viewer asked for: `←` from the season can only
 * land on the first line (`back`/chips), `↓` on that line is the way to "Remover da biblioteca", and
 * `↑` from removal can only climb back to the first line — never into the `Excluir` action a still
 * carries on its right.
 *
 * The map is a value, not a DOM walk, and it lives beside the screen's other vocabulary in
 * `tvSeriesScreen` (which re-exports every name here) so a reader finds the graph without opening
 * the page that paints it.
 */

export const BACK_ROW = 0;
export const CHIP_ROW = 1;
export const REMOVE_ROW = 2;
export const EPISODE_ROW = 3;
export const TV_SERIES_STOP_ROWS = Object.freeze({
  back: BACK_ROW,
  chips: CHIP_ROW,
  remove: REMOVE_ROW,
  episodes: EPISODE_ROW,
});

/**
 * The explicit map the ring walks (T46 §1). It is exported so the keyboard tests can read the same
 * statement the screen uses instead of inferring it from the rendered order.
 */
export function tvSeriesStopMap(chipCount: number, episodeCount: number): TvStopMap {
  return [
    // Back: ↓ hands over to the chips; ↑ has nowhere to go (it is the top of the screen). → is the
    // season, which starts to the right of both left-hand lines.
    { axis: 'horizontal', count: 1, down: CHIP_ROW, right: EPISODE_ROW },
    // The first line: ←/→ walk back and the chips, ↑ returns to the back arrow, ↓ is removal.
    {
      axis: 'horizontal',
      count: Math.max(0, chipCount),
      up: BACK_ROW,
      down: REMOVE_ROW,
      right: EPISODE_ROW,
    },
    // Removal: a row of its own. ↑ is the first line, → is the season. ↓ has nowhere to go: the
    // season is beside it, not under it, and the press used to drop the ring into the episode list
    // from a button that has no neighbour below (the measured escape).
    { axis: 'horizontal', count: 1, up: CHIP_ROW, right: EPISODE_ROW },
    // The season: ↑/↓ walk it, ← is the first line. → is the row's own action, intercepted by the
    // screen before the ring (Baixar / Cancelar / Excluir).
    { axis: 'vertical', count: Math.max(0, episodeCount), left: CHIP_ROW },
  ];
}
