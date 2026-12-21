import { useCallback } from 'react';
import type { RefObject } from 'react';
import { allows } from '../episode/actions';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import type { TvEpisodeRow } from '../episode/row';
import type { PendingState } from './pending';
import type { TvChip } from '../tvSeriesScreen';
import { BACK_ROW, CHIP_ROW, REMOVE_ROW } from '../tvSeriesScreen';
import type { SeriesSituation } from '../seriesNavigation';
import type { TvFocus } from '../useTvFocus';
import { situationAt } from './screenData';

/**
 * The OK of the screen, and the click (T40 §1, T70, T83 §1, T87): one stop, one verb. The ring names
 * the stop and this table says what it means — leave, remove, change the situation, undo, download
 * from an entered corner, play, ask the API for an episode it has no answer for, or (a failure)
 * open the dialog that explains the reason.
 */
export interface SeriesActivateOptions {
  /** The situation chips, in ring order. */
  chips: readonly TvChip[];
  /** Every row of the season, in display order — the season is the last row of the ring. */
  rows: readonly TvEpisodeRow[];
  /** The row's own wait, when a write is on the wire. */
  pending?: PendingState | null;
  /** The row the removal owns (T70), if any: it answers nothing while the notice is up (T85). */
  removalKey: string | null;
  /** The entered corner, read through the ref so a key that lands late sees the live entry. */
  subfocusRef: RefObject<RowSubfocus | null>;
  leaveToLibrary: () => void;
  applySituation: (situation: SeriesSituation) => void;
  removeSeriesNow: () => void;
  downloadOnly: (row: TvEpisodeRow) => Promise<void>;
  activateRow: (row: TvEpisodeRow) => void;
  startWatch: (row: TvEpisodeRow) => Promise<void>;
  /** T87: the failed row's own OK is the retry the failure offers (never the dialog). */
  retryRow: (row: TvEpisodeRow) => void;
  /** T87: the failed row's only corner opens the dialog that explains the reason. */
  openFailure: (key: string) => void;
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
  // A1/A4: cancel confirmation or in-flight cancel owns the row — play/download must not start.
  const cancelPending =
    options.pending?.key === row.key &&
    (options.pending.phase === 'queuing' || options.pending.phase === 'waiting') &&
    options.pending.action === 'cancel';
  const sub = options.subfocusRef.current as { isConfirming?: (key: string) => boolean } | null;
  const confirming = typeof sub?.isConfirming === 'function' ? sub.isConfirming(row.key) : false;
  if (cancelPending || confirming) return;
  if (verbs.removalAnswers(row)) return;
  // A failed row has nothing to play: its own OK is the retry the failure offers. Spec 58: a
  // neutral `unanswered` file (unverified / failed `/playback`) retries the verification the same
  // way — never a `POST …/watch` or a play.
  if (row.card.kind === 'failed' || row.card.kind === 'unanswered') {
    options.retryRow(row);
    return;
  }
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
  const { chips, rows, removalKey, subfocusRef, leaveToLibrary, applySituation } = options;

  const verbs: StopVerbs = {
    /**
     * T70/T85: while a removal owns the row, the card answers **nothing**. The notice says what
     * happened and offers no press; the press is swallowed so it cannot become a download of a file
     * the api is still deleting.
     */
    removalAnswers: (row: TvEpisodeRow): boolean => row.key === removalKey,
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
    [applySituation, chips, leaveToLibrary, options, removalKey, rows, subfocusRef, verbs],
  );
}
