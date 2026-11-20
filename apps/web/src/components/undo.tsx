import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import './undo.css';

/**
 * The removal vocabulary both surfaces share (T54).
 *
 * The complaint was that deleting asked a question in words: a label on the control and a red
 * sentence under it, two presses for one decision, and an item that never visibly left. The rule
 * that replaces it is one behaviour, written once:
 *
 * 1. **The press is the decision.** `DELETE` goes out on the first OK; nothing on the screen asks
 *    anything before it.
 * 2. **The item leaves.** During the undo window it carries `data-undo` (and never `data-removing`,
 *    the write still in flight), and CSS fades + collapses it in {@link REMOVAL_MS}, so the gap
 *    closes instead of the item blinking out.
 * 3. **The window is the second chance.** {@link UNDO_WINDOW_MS} of "Desfazer" — and the toast says
 *    plainly what undoing can restore, because a file that was unlinked does not come back: the
 *    undo re-downloads it.
 *
 * The component and the hook live here, not in either screen, so the desktop and the television
 * cannot drift into two different grammars for the same verb.
 */

/** How long the item takes to fade and collapse, in ms. CSS reads it through `REMOVAL_MS`. */
export const REMOVAL_MS = 220;

/** How long the undo window stays open, in ms (5 s). */
export const UNDO_WINDOW_MS = 5000;

/**
 * How long a destructive control stays **armed** after its first press (T64), in ms.
 *
 * Both surfaces ask the removal question on the button itself: the first press turns the trash into
 * a check with the danger ring, and the second one inside this window does the write. It lives here
 * with the rest of the removal vocabulary so the desktop and the television cannot drift into two
 * different pauses for the same question.
 */
export const DELETE_ARM_MS = 3000;

/** What left, in the viewer's words, and what undoing it really does. */
export interface UndoNotice {
  /** Identity of the item, so a list can mark exactly the row/card that left. */
  key: string;
  /** `S04E02 · O título` — nothing else is needed to know what the toast is about. */
  label: string;
  /**
   * One line of truth: what "Desfazer" restores, and what it cannot. A removed file is gone from
   * the disk, so the honest sentence names the download; a promise it cannot keep is worse than no
   * undo at all.
   */
  detail: string;
  /** The button's own word. Defaults to `Desfazer`. */
  action?: string;
}

/** Where the undo request itself stands. */
export type UndoPhase = 'open' | 'undoing' | 'failed';

export interface UndoWindow {
  /** The notice on screen, or `null` when no window is open. */
  notice: UndoNotice | null;
  /** `null` with no window; `failed` keeps the notice up with the reason and a retry. */
  phase: UndoPhase | null;
  /** The reason the undo could not run, in the api's words. */
  error: string | null;
  /** `true` while the item of `key` is out of the screen and still undoable. */
  isPending: (key: string) => boolean;
  /** Starts the window for an item that has just left (the caller has already written the api). */
  open: (notice: UndoNotice) => void;
  /** Ends the window without undoing: the item stays gone and the caller re-reads the api. */
  close: () => void;
  /** Runs the caller's undo. */
  undo: () => void;
}

export interface UseUndoWindowOptions {
  /**
   * The undo itself. It throws (with a sentence) when the api refuses; the toast then shows the
   * reason and offers the retry instead of silently pretending the item is back.
   */
  onUndo: (notice: UndoNotice) => Promise<void>;
  /** The window ran out: the caller re-reads the source of truth (nothing is restored). */
  onExpire: (notice: UndoNotice) => void;
}

interface WindowState {
  notice: UndoNotice;
  phase: UndoPhase;
  error: string | null;
}

/**
 * The one-shot undo window.
 *
 * A single timer, replaced when a second item leaves while the first is still undoable: two toasts
 * would be two decisions in one corner, and the second removal is the more recent intent.
 */
export function useUndoWindow({ onUndo, onExpire }: UseUndoWindowOptions): UndoWindow {
  const [state, setState] = useState<WindowState | null>(null);

  // Read through refs: the timer and the promise callbacks are created once per window, and they
  // must see the caller's latest functions without restarting the countdown.
  const stateRef = useRef<WindowState | null>(null);
  stateRef.current = state;
  const onUndoRef = useRef(onUndo);
  onUndoRef.current = onUndo;
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  const timer = useRef<number | null>(null);
  const clearTimer = useCallback((): void => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  useEffect(() => () => clearTimer(), [clearTimer]);

  const open = useCallback(
    (notice: UndoNotice): void => {
      clearTimer();
      setState({ notice, phase: 'open', error: null });
      timer.current = window.setTimeout(() => {
        timer.current = null;
        const current = stateRef.current;
        setState(null);
        if (current !== null) onExpireRef.current(current.notice);
      }, UNDO_WINDOW_MS);
    },
    [clearTimer],
  );

  const close = useCallback((): void => {
    clearTimer();
    setState(null);
  }, [clearTimer]);

  const undo = useCallback((): void => {
    const current = stateRef.current;
    if (current === null || current.phase === 'undoing') return;
    setState({ ...current, phase: 'undoing', error: null });
    // `Promise.resolve().then` and not `async` here: a caller's undo that throws synchronously must
    // land on the same `failed` path as a rejected request, never as an unhandled error.
    void Promise.resolve()
      .then(() => onUndoRef.current(current.notice))
      .then(
        () => {
          clearTimer();
          setState(null);
        },
        (reason: unknown) => {
          const message = reason instanceof Error ? reason.message : String(reason);
          setState((previous) =>
            previous === null ? previous : { ...previous, phase: 'failed', error: message },
          );
        },
      );
  }, [clearTimer]);

  const isPending = useCallback((key: string): boolean => state?.notice.key === key, [state]);

  /* One object per state change, not per render: the screens put it in dependency arrays, and a
   * fresh identity every render would re-attach their key listeners for nothing. */
  return useMemo(
    () => ({
      notice: state?.notice ?? null,
      phase: state?.phase ?? null,
      error: state?.error ?? null,
      isPending,
      open,
      close,
      undo,
    }),
    [close, isPending, open, state, undo],
  );
}

export interface UndoToastProps {
  notice: UndoNotice | null;
  phase: UndoPhase | null;
  /** The api's refusal, when the undo could not run. */
  error?: string | null;
  onUndo: () => void;
  /** A surface that needs its own scale (the sofa) adds a class; the behaviour is the same. */
  className?: string;
}

/**
 * The toast itself: a status, never an alert. It is painted after the write, so it can only ever
 * say "this left" and "here is how to bring it back" — never "are you sure?".
 */
export function UndoToast({
  notice,
  phase,
  error = null,
  onUndo,
  className,
}: UndoToastProps): ReactElement | null {
  if (notice === null) return null;
  const failed = phase === 'failed' && error !== null;
  return (
    <div
      className={className === undefined ? 'undo-toast' : `undo-toast ${className}`}
      role="status"
      aria-live="polite"
      data-undo-toast
      data-undo="true"
    >
      <span className="undo-toast-body">
        <span className="undo-toast-label">{notice.label}</span>
        <span className="undo-toast-detail" data-tone={failed ? 'danger' : 'neutral'}>
          {failed ? error : notice.detail}
        </span>
      </span>
      <button
        type="button"
        className="undo-toast-action"
        data-undo-action
        disabled={phase === 'undoing'}
        onClick={onUndo}
      >
        {phase === 'undoing'
          ? 'Desfazendo…'
          : failed
            ? 'Tentar de novo'
            : (notice.action ?? 'Desfazer')}
      </button>
      <span
        className="undo-toast-timer"
        aria-hidden="true"
        style={{ animationDuration: `${UNDO_WINDOW_MS}ms` } as CSSProperties}
      />
    </div>
  );
}
