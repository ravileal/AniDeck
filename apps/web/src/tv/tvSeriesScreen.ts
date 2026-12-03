import type { EpisodeRemovalBlocker } from '../api/series';
import type { SeriesSituation } from './seriesNavigation';
import { SERIES_SITUATIONS, situationOf } from './seriesNavigation';
import type { TvStopMap } from './useTvFocus';
import { REMOVAL_MS } from '../components/undo';

/**
 * The series screen's own vocabulary, outside the component (T83 §6).
 *
 * Three things live here, and none of them is a decision the render makes per frame: the situation
 * chips, the explicit stop graph the remote walks, and the one sentence a failed removal shows. They
 * were inside `TvSeriesPage.tsx`, which is the orchestration of the screen — and the reviewed bundle
 * was 1 683 lines of exactly that mixture.
 */

/** One chip of the left column: a situation for the tracker. */
export interface TvChip {
  key: string;
  label: string;
  active: boolean;
  description: string;
}

/**
 * The chips, in ring order: the three situations.
 *
 * There is no subtitle chip: the player derives the track from the file itself (a pt-BR track is
 * played and nothing is translated over it; a file without one gets the automatic rendition while
 * it downloads), so there is no preference left for the viewer to toggle here.
 */
export function seriesChips(tracking: { monitored: boolean; autoDownload: boolean }): TvChip[] {
  const active: SeriesSituation = situationOf(tracking);
  return SERIES_SITUATIONS.map((chip) => ({
    key: `situation:${chip.id}`,
    label: chip.label,
    active: chip.id === active,
    description: chip.description,
  }));
}

/**
 * The stops of the screen (T46 §1), in the screen's own order — never the DOM's.
 *
 * Four rows, not three: the removal stop is *below* the buttons of the first line, not the last item
 * of the chips row. That distinction is the fix the viewer asked for: `←` from the season can only
 * land on the first line (`back`/chips), `↓` on that line is the way to "Remover da biblioteca", and
 * `↑` from removal can only climb back to the first line — never into the `Excluir` action a still
 * carries on its right.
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
 * How long a removal takes to leave (T46 §6, shared with the toast since T54). The DELETE runs in
 * parallel; the route change waits for the animation so the viewer sees the item leave instead of the
 * screen blinking away.
 */
export const REMOVAL_ANIMATION_MS = REMOVAL_MS;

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

/**
 * Why a removal did not finish, in the viewer's words (T64, T67).
 *
 * One sentence per reason the api can give, because a blanket "não foi possível" hides the only
 * thing that differs between them: a file the server still reports, a progress row left behind, a
 * player that still serves the deleted episode, or a read that never came back.
 */
export function removalNotice(reason: EpisodeRemovalBlocker): string {
  switch (reason) {
    case 'file_still_there':
      return 'A remoção não terminou: o servidor ainda reporta o arquivo deste episódio.';
    case 'progress_still_there':
      return 'A remoção não terminou: o progresso deste episódio ainda está gravado no servidor.';
    case 'player_still_plays':
      return 'A remoção não terminou: o player ainda consegue abrir este episódio.';
    default:
      return 'Não foi possível confirmar a remoção: o servidor não respondeu.';
  }
}
