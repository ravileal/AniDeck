import type { EpisodeRemovalBlocker } from '../api/series';
import type { SeriesSituation } from './seriesNavigation';
import { SERIES_SITUATIONS, situationOf } from './seriesNavigation';
import { REMOVAL_MS } from '../components/undo';

/**
 * The series screen's own vocabulary, outside the component (T83 §6).
 *
 * Three things live here, and none of them is a decision the render makes per frame: the situation
 * chips, the explicit stop graph the remote walks (now in `series-screen/stopMap`, re-exported
 * below) and the one sentence a failed removal shows. They were inside `TvSeriesPage.tsx`, which is
 * the orchestration of the screen — and the reviewed bundle was 1 683 lines of exactly that mixture.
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
export {
  BACK_ROW,
  CHIP_ROW,
  EPISODE_ROW,
  REMOVE_ROW,
  TV_SERIES_STOP_ROWS,
  tvSeriesStopMap,
} from './series-screen/stopMap';

/**
 * How long a removal takes to leave (T46 §6, shared with the toast since T54). The DELETE runs in
 * parallel; the route change waits for the animation so the viewer sees the item leave instead of the
 * screen blinking away.
 */
export const REMOVAL_ANIMATION_MS = REMOVAL_MS;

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
