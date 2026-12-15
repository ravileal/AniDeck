import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DELETE_ARM_MS } from '../../components/undo';
import type { EpisodeVerb } from '../seriesNavigation';
import { followSubfocus, subfocusVerbs } from '../seriesNavigation';
import type { TvFocus } from '../useTvFocus';
import type { TvEpisodeRow } from './row';
import type { SubfocusEntry, SubfocusKeyContext } from './subfocusTypes';
import { isInRail } from '../focus/dom';
import { unlessDialog } from '../focus/tvDialog';
export type { SubfocusEntry };

/**
 * The four corners of a still, and the grammar of entering and leaving them (T40 §5, T44, T81, T83).
 *
 * `→` enters the corner, `OK` there does that verb, `←` goes back to the still, and a destructive
 * verb asks on the control itself before it runs. That is a *state* (`which verb of which row is
 * entered`, plus the cancellation's question), and it used to be four `useState` calls written
 * together by hand inside the screen — which is how the live TV ended up with two sub-focuses at
 * once. Here it is one machine: the entry is a value, the question belongs to the cancellation, and
 * every clearing path goes through `clear()`.
 */

/** What the hook needs from the screen: the rows, the ring, and the writes a press runs. */
export interface RowSubfocusOptions {
  /** Every row of the season, in display order. */
  rows: readonly TvEpisodeRow[];
  /** The stop the ring is on, or `null` before the season lands. */
  focused: TvFocus | null;
  /** The row the removal owns, and the row whose notice is up (T70), if any. */
  removalKey: string | null;
  noticeKey: string | null;
  /** The row of the season at a stop index — the ring's own reading of `focused`. */
  rowAt: (index: number) => TvEpisodeRow | undefined;
  /** The index of the season's row in the screen's stop map (the corners live on that row). */
  episodeRow: number;
  /** The viewer is steering: the ring stops following the screen's "on deck" episode. */
  claim: () => void;
  /** The writes a press runs: the download corner, the cancel corner, the trash, the monitor toggle. */
  onDownload: (row: TvEpisodeRow) => void;
  onCancel: (row: TvEpisodeRow) => void;
  onDelete: (row: TvEpisodeRow) => void;
  onMonitor: (row: TvEpisodeRow) => void;
  /** The failure's info corner: the only way to the dialog from the row itself. */
  onInfo: (row: TvEpisodeRow) => void;
  /** The explicit play corner (downloaded rows): same as card play. */
  onPlay: (row: TvEpisodeRow) => void;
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
  /** The entry right now, for a caller that must act on it without re-rendering. */
  current: () => SubfocusEntry | null;
}

/** A key the ring cannot own: consumed on the window before `useTvFocus` ever sees it. */
const swallow = (event: KeyboardEvent): void => {
  event.preventDefault();
  event.stopPropagation();
};

/**
 * `Enter` inside an entered corner — the verb's own write. `cancel` asks first and writes on the
 * second press. A row the removal owns answers **nothing**: the notice is information, and the card
 * grants no verb while it is up (T85).
 */
const pressCorner = (ctx: SubfocusKeyContext, row: TvEpisodeRow): void => {
  if (ctx.verb === 'download') {
    ctx.onDownload(row);
    return;
  }
  if (ctx.verb === 'play') {
    ctx.onPlay(row);
    return;
  }
  if (ctx.verb === 'monitor') {
    ctx.onMonitor(row);
    return;
  }
  if (ctx.verb === 'info') {
    ctx.onInfo(row);
    return;
  }
  if (ctx.verb === 'cancel') {
    if (ctx.question() === row.key) ctx.onCancel(row);
    else ctx.ask(row.key);
    return;
  }
  // A row the removal owns has nothing to press (T85): not the trash, and no undo.
  if (row.key === ctx.removalKey) return;
  ctx.onDelete(row);
};

/**
 * The corner's own keys. A press it does not act on is *not* swallowed: Back still belongs to the
 * ring; only `←` (back to the still) and `→` (nowhere: the last column inside the row) are consumed.
 */
const cornerKeys = (event: KeyboardEvent, ctx: SubfocusKeyContext): void => {
  if (event.key === 'Enter') {
    swallow(event);
    const row = ctx.rows.find((candidate) => candidate.key === ctx.entry()?.key);
    if (row !== undefined) pressCorner(ctx, row);
    return;
  }
  if (event.key === 'ArrowLeft') {
    swallow(event);
    ctx.leave();
    return;
  }
  if (event.key === 'ArrowRight') swallow(event);
};

const FIRST_CORNER: readonly EpisodeVerb[] = [
  'delete',
  'cancel',
  'download',
  'info',
  'monitor',
  'play',
];

/**
 * `→` on the still: enter the row's corner, reading the verbs it is **really** painting from the same
 * rule the sub-focus uses (T81) — a row with none of them (a future episode, a synthetic one) grows
 * no corner.
 */
const enterCorner = (event: KeyboardEvent, ctx: SubfocusKeyContext): void => {
  if (event.key !== 'ArrowRight' || ctx.focused === null || ctx.focused.row !== ctx.episodeRow) {
    return;
  }
  const row = ctx.rowAt(ctx.focused.index);
  if (row === undefined) return;
  const offered = subfocusVerbs(row, row.key === ctx.removalKey);
  if (offered.length === 0) return;
  swallow(event);
  // T85: the trash first, then the ask, then the failure's `i` — the retry stays on the card's OK.
  ctx.enterRow(row.key, FIRST_CORNER.find((verb) => offered.includes(verb)) ?? 'download');
};

/** One press, routed: the entered corner owns it when there is one, the still otherwise. */
const handleSubfocusKey = (event: KeyboardEvent, ctx: SubfocusKeyContext): void => {
  // A key the screen acts on is the viewer steering: the ring stops following `initial`.
  ctx.claim();
  const current = ctx.entry();
  if (current !== null) {
    cornerKeys(event, { ...ctx, verb: current.verb });
    return;
  }
  enterCorner(event, ctx);
};

export function useRowSubfocus(options: RowSubfocusOptions): RowSubfocus {
  const {
    rows,
    focused,
    removalKey,
    noticeKey,
    rowAt,
    episodeRow,
    claim,
    onDownload,
    onCancel,
    onDelete,
    onMonitor,
    onInfo,
    onPlay,
  } = options;

  const [entry, setEntry] = useState<SubfocusEntry | null>(null);
  const [question, setQuestion] = useState<string | null>(null);
  /** Read through refs: the keydown listener is attached once, and a stale entry is a lost press. */
  const entryRef = useRef<SubfocusEntry | null>(entry);
  entryRef.current = entry;
  const questionRef = useRef<string | null>(question);
  questionRef.current = question;

  /**
   * The cancel question's window: the same clock as the armed delete ({@link DELETE_ARM_MS}).
   * One timer only, replaced on every arm — as in `useArmedDelete`, nothing stacks.
   */
  const questionTimerRef = useRef<number | null>(null);

  const clearQuestionTimer = useCallback((): void => {
    if (questionTimerRef.current !== null) {
      window.clearTimeout(questionTimerRef.current);
      questionTimerRef.current = null;
    }
  }, []);

  /** Closes the question and its window together: no path clears one without the other. */
  const clearQuestion = useCallback((): void => {
    clearQuestionTimer();
    setQuestion(null);
  }, [clearQuestionTimer]);

  /** Opens (or reopens) the question; on expiry it returns to idle without running anything. */
  const askQuestion = useCallback(
    (key: string): void => {
      clearQuestionTimer();
      setQuestion(key);
      questionTimerRef.current = window.setTimeout(() => {
        questionTimerRef.current = null;
        setQuestion((current) => (current === key ? null : current));
      }, DELETE_ARM_MS);
    },
    [clearQuestionTimer],
  );

  // The window never outlives the hook: no timer fires on state that is already gone.
  useEffect(() => () => clearQuestionTimer(), [clearQuestionTimer]);

  const clear = useCallback((): void => {
    setEntry(null);
    clearQuestion();
  }, [clearQuestion]);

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
    const offered = subfocusVerbs(row, removalKey === entry.key);
    const next = followSubfocus(entry.verb, offered);
    if (next === entry.verb) return;
    // An active cancel confirmation owns its 3s window: a refetch may transiently
    // rebuild the row without the cancel control, but the question/timer is the source
    // of truth until the row is gone or removal takes over.
    if (
      entry.verb === 'cancel' &&
      questionRef.current === entry.key &&
      row &&
      removalKey !== entry.key
    ) {
      return;
    }
    setEntry(next === null ? null : { key: entry.key, verb: next });
    // The question belongs to the cancellation: an entry that left it takes the question with it.
    if (next !== 'cancel') clearQuestion();
  }, [clearQuestion, entry, removalKey, rows]);

  const verbOf = (row: TvEpisodeRow, removal: boolean): EpisodeVerb | null => {
    if (entry === null || entry.key !== row.key) return null;
    return followSubfocus(entry.verb, subfocusVerbs(row, removal));
  };

  const isConfirming = (key: string): boolean => question === key;

  const enter = useCallback(
    (key: string, verb: EpisodeVerb): void => {
      setEntry({ key, verb });
      if (verb !== 'cancel') clearQuestion();
    },
    [clearQuestion],
  );

  const leave = useCallback((): void => {
    setEntry(null);
    clearQuestion();
  }, [clearQuestion]);

  const pressCancel = useCallback(
    (row: TvEpisodeRow): void => {
      if (row.cancelItemId === null) return;
      if (questionRef.current === row.key) {
        // Executing inside the window ends the window; the screen still answers with answerCancel.
        clearQuestionTimer();
        onCancel(row);
        return;
      }
      setEntry({ key: row.key, verb: 'cancel' });
      askQuestion(row.key);
    },
    [askQuestion, clearQuestionTimer, onCancel],
  );

  const answerCancel = useCallback((): void => {
    clearQuestion();
  }, [clearQuestion]);

  /** The ring moving elsewhere leaves the corners: the states must never disagree on screen. */
  const ringKey = focused === null ? null : (rowAt(focused.index)?.key ?? null);
  const ringRow = focused?.row ?? -1;
  const prevRingRef = useRef<{ key: string | null; row: number } | null>(null);
  useEffect(() => {
    const prev = prevRingRef.current;
    prevRingRef.current = { key: ringKey, row: ringRow };
    if (prev !== null && prev.key === ringKey && prev.row === ringRow) return;
    if (prev === null) return;
    // The confirm window is owned by the 3s timer; refetch-driven ring changes must not
    // steal it. A real navigation away still disarms via the timer.
    if (questionRef.current !== null) return;
    setEntry(null);
    clearQuestion();
  }, [clearQuestion, ringKey, ringRow]);

  /**
   * The keys the ring cannot own (S2, pedido 6; T40 §5), captured on the window **before** it.
   * `useTvFocus` listens on `window` in the bubble phase and swallows every arrow and Enter; a
   * capture listener on the same target runs first, and `stopPropagation` keeps the press from ever
   * reaching the ring. That is what lets `→` enter the row's action inside the still, `Enter` there
   * download (or ask to cancel) without navigating, and `←` come back to the still.
   *
   * The grammar lives above, in `handleSubfocusKey` and its helpers: this effect only resolves the
   * screen's current facts into the context one press reads.
   */
  useEffect(() => {
    const ctx: SubfocusKeyContext = {
      verb: null,
      entry: () => entryRef.current,
      question: () => questionRef.current,
      ask: askQuestion,
      enterRow: (key, verb) => {
        setEntry({ key, verb });
        if (verb !== 'cancel') clearQuestion();
      },
      leave,
      rows,
      focused,
      episodeRow,
      removalKey,
      noticeKey,
      rowAt,
      claim,
      onDownload,
      onCancel,
      onDelete,
      onMonitor,
      onInfo,
      onPlay,
    };
    const onKeyDown = unlessDialog((event: KeyboardEvent) => {
      /*
       * A press made while the browser's focus sits in the top bar is the navigation's, never the
       * still's (run anime-tracker-ui-v6). Without this guard the `→` that was meant to walk the bar
       * entered the row's corner behind it: the item did not move and the EP1's «Excluir» was armed
       * with the ring still painted on the bar — a second focused state the viewer never asked for.
       * `useRingKeys` has answered the same question with the same guard since T66 §1.
       */
      if (isInRail(event.target)) return;
      handleSubfocusKey(event, ctx);
    });
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    askQuestion,
    claim,
    clearQuestion,
    episodeRow,
    focused,
    leave,
    onCancel,
    onDelete,
    onDownload,
    removalKey,
    rowAt,
    rows,
    noticeKey,
    onMonitor,
    onInfo,
    onPlay,
  ]);

  const current = useCallback((): SubfocusEntry | null => entryRef.current, []);

  return { verbOf, isConfirming, clear, enter, pressCancel, answerCancel, leave, current };
}
