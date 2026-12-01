import { useCallback } from 'react';
import type { RefObject } from 'react';
import type { UndoWindow } from '../../components/undo';
import { allows } from '../episode/actions';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import type { TvEpisodeRow } from '../episode/row';
import type { TvChip } from '../tvSeriesScreen';
import { BACK_ROW, CHIP_ROW, REMOVE_ROW } from '../tvSeriesScreen';
import type { SeriesSituation } from '../seriesNavigation';
import type { TvFocus } from '../useTvFocus';
import { situationAt } from './screenData';

/**
 * The OK of the screen, and the click (T40 §1, T70, T83 §1): one stop, one verb.
 *
 * The ring names the stop it stands on and this table says what that stop means — leave, remove the
 * series, change the situation, undo a removal, download from an entered corner, play, or ask the
 * api for an episode it has no answer for. It was a block of `if`s in the middle of the component's
 * body; it is a function of the stop now, so it can be asserted without painting the screen.
 */
export interface SeriesActivateOptions {
  /** The situation chips, in ring order. */
  chips: readonly TvChip[];
  /** Every row of the season, in display order — the season is the last row of the ring. */
  rows: readonly TvEpisodeRow[];
  /** The row the removal owns (T70), if any: it answers exactly one thing, and it is the undo. */
  removalKey: string | null;
  /** The row whose undo window is open, if any. */
  undoKey: string | null;
  /** The undo window itself: its `undo()` is the only verb a removal answers. */
  undo: UndoWindow;
  /** The entered corner, read through the ref so a key that lands late sees the live entry. */
  subfocusRef: RefObject<RowSubfocus | null>;
  leaveToLibrary: () => void;
  applySituation: (situation: SeriesSituation) => void;
  removeSeriesNow: () => void;
  downloadOnly: (row: TvEpisodeRow) => Promise<void>;
  activateRow: (row: TvEpisodeRow) => void;
  startWatch: (row: TvEpisodeRow) => Promise<void>;
}

/**
 * `key` is the ring pressing OK on what it stands on; `pointer` is a click, which is a target and
 * never a sub-control (T40 §1).
 */
export type ActivateSource = 'key' | 'pointer';

export interface StopVerbs {
  /** The season's row the stop names asks for a download from its entered corner. */
  downloadEntered: (row: TvEpisodeRow) => boolean;
  /** The row the removal owns: it answers the undo, and nothing else (T70). */
  removalAnswers: (row: TvEpisodeRow) => boolean;
}

/** The row part of the table: the removal's monopoly, the entered corner, then the card's verb. */
function runRow(
  row: TvEpisodeRow,
  source: ActivateSource,
  verbs: StopVerbs,
  options: SeriesActivateOptions,
): void {
  if (verbs.removalAnswers(row)) return;
  if (source === 'key' && verbs.downloadEntered(row)) {
    void options.downloadOnly(row);
    return;
  }
  // The verb comes from the table the card paints, never from a boolean here.
  if (allows(row.card, 'play')) {
    options.activateRow(row);
    return;
  }
  if (row.canWatchNow) void options.startWatch(row);
}

export function useSeriesActivate(
  options: SeriesActivateOptions,
): (focus: TvFocus, source?: ActivateSource) => void {
  const { chips, rows, removalKey, undoKey, undo, subfocusRef, leaveToLibrary, applySituation } =
    options;

  const verbs: StopVerbs = {
    /** T70: while a removal owns the row, the card answers exactly one thing, and it is the undo. */
    removalAnswers: (row: TvEpisodeRow): boolean => {
      if (row.key !== removalKey) return false;
      if (row.key === undoKey) undo.undo();
      return true;
    },
    /** Belt and braces: the download icon's Enter never reaches the ring, but if it did… */
    downloadEntered: (row: TvEpisodeRow): boolean => {
      const entering = subfocusRef.current?.current() ?? null;
      return entering !== null && entering.verb === 'download' && entering.key === row.key;
    },
  };

  return useCallback(
    (focus: TvFocus, source: ActivateSource = 'key'): void => {
      if (focus.row === BACK_ROW) {
        leaveToLibrary();
        return;
      }
      if (focus.row === REMOVE_ROW) {
        void options.removeSeriesNow();
        return;
      }
      if (focus.row === CHIP_ROW) {
        const situation = situationAt(chips, focus.index);
        if (situation !== null) applySituation(situation);
        return;
      }
      const row = rows[focus.index];
      if (row !== undefined) runRow(row, source, verbs, options);
    },
    [
      applySituation,
      chips,
      leaveToLibrary,
      options,
      removalKey,
      rows,
      subfocusRef,
      undo,
      undoKey,
      verbs,
    ],
  );
}
