import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EpisodeVerb } from '../seriesNavigation';
import { followSubfocus, subfocusVerbs } from '../seriesNavigation';
import type { TvFocus } from '../useTvFocus';
import type { TvEpisodeRow } from './row';

/**
 * The four corners of a still, and the grammar of entering and leaving them (T40 §5, T44, T81, T83).
 *
 * A still carries up to two controls beside itself: one shared corner (`Baixar`/`Cancelar`) and the
 * trash. The remote enters the corner with `→`, `OK` there does that verb, `←` goes back to the
 * still, and a destructive verb asks on the control itself before it runs. That is a *state*
 * (`which verb of which row is entered`, plus the cancellation's question), and it used to live in
 * four `useState` calls inside a 1 683-line screen — three of them written together by hand every
 * time, which is how the live TV ended up with two sub-focuses at once.
 *
 * Here the four are one state machine: the entry is a value, the question belongs to the
 * cancellation, and every clearing path goes through `clear()`.
 */

/** What the hook needs from the screen: the rows, the ring, and the writes a press runs. */
export interface RowSubfocusOptions {
  /** Every row of the season, in display order. */
  rows: readonly TvEpisodeRow[];
  /** The stop the ring is on, or `null` before the season lands. */
  focused: TvFocus | null;
  /** The row the removal owns (T70), if any. */
  removalKey: string | null;
  /** The row whose undo window is open (T70), if any. */
  undoKey: string | null;
  /** The row of the season at a stop index — the ring's own reading of `focused`. */
  rowAt: (index: number) => TvEpisodeRow | undefined;
  /** The index of the season's row in the screen's stop map (the corners live on that row). */
  episodeRow: number;
  /** The viewer is steering: the ring stops following the screen's "on deck" episode. */
  claim: () => void;
  /** `Enter` on the download corner, or the corner's own click. */
  onDownload: (row: TvEpisodeRow) => void;
  /** The second `Enter` on the cancel corner: the write. */
  onCancel: (row: TvEpisodeRow) => void;
  /** `Enter` on the trash. */
  onDelete: (row: TvEpisodeRow) => void;
  /** `Desfazer` of the undo window. */
  onUndo: () => void;
}

export interface RowSubfocus {
  /** Which verb this row is **really** showing this frame (T81), or `null` for the still itself. */
  verbOf: (row: TvEpisodeRow, removal: boolean) => EpisodeVerb | null;
  /** `true` while this row's cancellation is waiting for its second OK. */
  isConfirming: (key: string) => boolean;
  /** Drops every sub-control: a pointer press on a row, `←` out of a corner, any ring move. */
  clear: () => void;
  /** Enters one verb of one row (the pointer's path into a corner). */
  enter: (key: string, verb: EpisodeVerb) => void;
  /** The pointer's press on the cancel corner: ask first, run it on the second press. */
  pressCancel: (row: TvEpisodeRow) => void;
  /** The question is answered (or abandoned): it never outlives the press. */
  answerCancel: () => void;
  /** The `←` of an entered corner. */
  leave: () => void;
  /** The entry right now, for a caller that must act on the key it names without re-rendering. */
  current: () => SubfocusEntry | null;
}

/** Which verb of which row is entered right now. */
export interface SubfocusEntry {
  key: string;
  verb: EpisodeVerb;
}

export function useRowSubfocus(options: RowSubfocusOptions): RowSubfocus {
  const {
    rows,
    focused,
    removalKey,
    undoKey,
    rowAt,
    episodeRow,
    claim,
    onDownload,
    onCancel,
    onDelete,
    onUndo,
  } = options;

  const [entry, setEntry] = useState<SubfocusEntry | null>(null);
  const [question, setQuestion] = useState<string | null>(null);
  /** Read through refs: the keydown listener is attached once, and a stale entry is a lost press. */
  const entryRef = useRef<SubfocusEntry | null>(entry);
  entryRef.current = entry;
  const questionRef = useRef<string | null>(question);
  questionRef.current = question;

  const clear = useCallback((): void => {
    setEntry(null);
    setQuestion(null);
  }, []);

  /**
   * T81: the sub-focus follows the control, whatever the swap.
   *
   * The row says which verbs it really paints (`subfocusVerbs`), the entry is resolved against
   * exactly those, and the state follows the answer. `useLayoutEffect` so the commit that swaps the
   * control is already the commit that carries the sub-focus — the screen never paints a focus on a
   * button that does not exist, not even between commits.
   */
  useLayoutEffect(() => {
    if (entry === null) return;
    const row = rows.find((candidate) => candidate.key === entry.key);
    const next = followSubfocus(entry.verb, subfocusVerbs(row, removalKey === entry.key));
    if (next === entry.verb) return;
    setEntry(next === null ? null : { key: entry.key, verb: next });
    // The question belongs to the cancellation: an entry that left it takes the question with it.
    if (next !== 'cancel') setQuestion(null);
  }, [entry, removalKey, rows]);

  const verbOf = (row: TvEpisodeRow, removal: boolean): EpisodeVerb | null => {
    if (entry === null || entry.key !== row.key) return null;
    return followSubfocus(entry.verb, subfocusVerbs(row, removal));
  };

  const isConfirming = (key: string): boolean => question === key;

  const enter = useCallback((key: string, verb: EpisodeVerb): void => {
    setEntry({ key, verb });
    if (verb !== 'cancel') setQuestion(null);
  }, []);

  const leave = useCallback((): void => {
    setEntry(null);
    setQuestion(null);
  }, []);

  const pressCancel = useCallback(
    (row: TvEpisodeRow): void => {
      if (row.cancelItemId === null) return;
      if (questionRef.current === row.key) {
        onCancel(row);
        return;
      }
      setEntry({ key: row.key, verb: 'cancel' });
      setQuestion(row.key);
    },
    [onCancel],
  );

  const answerCancel = useCallback((): void => {
    setQuestion(null);
  }, []);

  /** The ring moving elsewhere leaves the corners: the states must never disagree on screen. */
  const ringKey = focused === null ? null : (rowAt(focused.index)?.key ?? null);
  const ringRow = focused?.row ?? -1;
  useEffect(() => {
    setEntry(null);
    setQuestion(null);
  }, [ringKey, ringRow]);

  /**
   * The keys the ring cannot own (S2, pedido 6; T40 §5), captured on the window **before** it.
   *
   * `useTvFocus` listens on `window` in the bubble phase and deliberately swallows every arrow and
   * Enter; a capture listener on the same target runs first, and `stopPropagation` keeps the press
   * from ever reaching the ring. That is what lets `→` enter the row's action inside the still
   * instead of leaving the season sideways, `Enter` there download (or ask to cancel) without
   * navigating, and `←` come back to the still.
   */
  useEffect(() => {
    const swallow = (event: KeyboardEvent): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    const byKey = (key: string): TvEpisodeRow | undefined =>
      rows.find((candidate) => candidate.key === key);

    const onKeyDown = (event: KeyboardEvent): void => {
      // A key the screen acts on is the viewer steering: the ring stops following `initial`.
      claim();
      const current = entryRef.current;

      if (current?.verb === 'download') {
        if (event.key === 'Enter') {
          swallow(event);
          const row = byKey(current.key);
          if (row !== undefined) onDownload(row);
          return;
        }
        if (event.key === 'ArrowLeft') {
          swallow(event);
          leave();
          return;
        }
        if (event.key === 'ArrowRight') swallow(event);
        return;
      }

      if (current?.verb === 'cancel') {
        // The cancellation is destructive on the api, so Enter asks first and only the second Enter
        // does it; `←` leaves the action without touching the download.
        if (event.key === 'Enter') {
          swallow(event);
          const row = byKey(current.key);
          if (row === undefined) return;
          if (questionRef.current === row.key) onCancel(row);
          else setQuestion(row.key);
          return;
        }
        if (event.key === 'ArrowLeft') {
          swallow(event);
          leave();
          return;
        }
        if (event.key === 'ArrowRight') swallow(event);
        return;
      }

      if (current?.verb === 'delete') {
        // T44, the same grammar as `Cancelar`: the first Enter asks, the second deletes the file,
        // and `←` puts the ring back on the still without touching anything.
        if (event.key === 'Enter') {
          swallow(event);
          const row = byKey(current.key);
          if (row === undefined) return;
          // T70: once the removal owns this row, the only press it answers is the undo — the same
          // decision the card's own OK takes, so the remote never has to find the toast.
          if (row.key === removalKey) {
            if (row.key === undoKey) onUndo();
            return;
          }
          onDelete(row);
          return;
        }
        if (event.key === 'ArrowLeft') {
          swallow(event);
          leave();
          return;
        }
        if (event.key === 'ArrowRight') swallow(event);
        return;
      }

      if (event.key !== 'ArrowRight' || focused === null || focused.row !== episodeRow) return;
      const row = rowAt(focused.index);
      if (row === undefined) return;
      // The verbs the row is really painting, from the same rule the sub-focus uses (T81). A row
      // with none of them (a future episode, a synthetic row) grows no corner.
      const offered = subfocusVerbs(row, row.key === removalKey);
      if (offered.length === 0) return;
      swallow(event);
      if (offered.includes('delete')) {
        setQuestion(null);
        setEntry({ key: row.key, verb: 'delete' });
        return;
      }
      if (offered.includes('cancel')) {
        setEntry({ key: row.key, verb: 'cancel' });
        return;
      }
      setEntry({ key: row.key, verb: 'download' });
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    claim,
    episodeRow,
    focused,
    leave,
    onCancel,
    onDelete,
    onDownload,
    onUndo,
    removalKey,
    rowAt,
    rows,
    undoKey,
  ]);

  const current = useCallback((): SubfocusEntry | null => entryRef.current, []);

  return { verbOf, isConfirming, clear, enter, pressCancel, answerCancel, leave, current };
}
