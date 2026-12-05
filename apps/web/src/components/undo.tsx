import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import './undo.css';

/**
 * The removal vocabulary both surfaces share (T54, T85).
 *
 * The complaint that created it was a delete that asked a question in words: a label on the control
 * and a red sentence under it, two presses for one decision, and an item that never visibly left.
 * What replaces it, after the owner's second pass, is **information only**:
 *
 * 1. **The press is the decision.** `DELETE` goes out on the second press; the trash arms on the
 *    first one and *no legend* asks for the confirmation — the danger ring and the check glyph are
 *    the whole question.
 * 2. **The item stays in its place and is already final.** During the write the row carries
 *    `data-removing` and dims; when the answer lands it is painted in its final shape (no file →
 *    "Pronto para baixar"). There is no exit window and no `data-removal` mark to leave behind.
 * 3. **The notice informs, and offers nothing.** There is no "Desfazer": a file that was unlinked
 *    does not come back from the disk, so a button that silently re-downloaded it was a promise the
 *    surface could not keep. The toast names what left and stops there — and the television prints
 *    none at all, because a sofa is not a place for a corner notification.
 *
 * The component and the hook live here, not in either screen, so the desktop and the television
 * cannot drift into two grammars for the same verb.
 */

/** How long the item takes to fade and collapse, in ms. CSS reads it through `REMOVAL_MS`. */
export const REMOVAL_MS = 220;

/** How long the removal notice stays up on the desktop, in ms (5 s). */
export const REMOVAL_NOTICE_MS = 5000;

/**
 * How long a destructive control stays **armed** after its first press (T64), in ms.
 *
 * Both surfaces ask the removal question on the button itself: the first press turns the trash into
 * a check with the danger ring, and the second one inside this window does the write. It lives here
 * with the rest of the removal vocabulary so the desktop and the television cannot drift into two
 * different pauses for the same question.
 */
export const DELETE_ARM_MS = 3000;

/** What left, in the viewer's words. Nothing about it is a promise. */
export interface RemovalNotice {
  /** Identity of the item, so a list can mark exactly the row/card that left. */
  key: string;
  /** `S04E02 · O título` — nothing else is needed to know what the notice is about. */
  label: string;
  /** One line of fact: the file is off the disk, and the episode is downloadable again. */
  detail: string;
}

export interface RemovalWindow {
  /** The notice on screen, or `null` when none is up. */
  notice: RemovalNotice | null;
  /** `true` while the item of `key` is out of the screen and its notice is still up. */
  isPending: (key: string) => boolean;
  /** Starts the notice for an item that has just left (the caller has already written the api). */
  open: (notice: RemovalNotice) => void;
  /** Ends the notice early: the caller re-reads the api. */
  close: () => void;
}

export interface UseRemovalWindowOptions {
  /** The window ran out: the caller re-reads the source of truth (nothing is restored). */
  onExpire: (notice: RemovalNotice) => void;
}

/**
 * The removal notice's window.
 *
 * A single timer, replaced when a second item leaves while the first is still up: two notices would
 * be two sentences in one corner, and the second removal is the more recent intent.
 */
export function useRemovalWindow({ onExpire }: UseRemovalWindowOptions): RemovalWindow {
  const [notice, setNotice] = useState<RemovalNotice | null>(null);

  // Read through a ref: the timer's callback is created once per window and must see the caller's
  // latest `onExpire` without restarting the countdown.
  const noticeRef = useRef<RemovalNotice | null>(null);
  noticeRef.current = notice;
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
    (next: RemovalNotice): void => {
      clearTimer();
      setNotice(next);
      timer.current = window.setTimeout(() => {
        timer.current = null;
        const current = noticeRef.current;
        setNotice(null);
        if (current !== null) onExpireRef.current(current);
      }, REMOVAL_NOTICE_MS);
    },
    [clearTimer],
  );

  const close = useCallback((): void => {
    clearTimer();
    setNotice(null);
  }, [clearTimer]);

  const isPending = useCallback((key: string): boolean => notice?.key === key, [notice]);

  /* One object per state change, not per render: the screens put it in dependency arrays. */
  return useMemo(() => ({ notice, isPending, open, close }), [close, isPending, notice, open]);
}

export interface RemovalToastProps {
  notice: RemovalNotice | null;
}

/**
 * The notice itself: a status, never an alert, and **no control inside it** (T85). It is painted
 * after the write, so it can only ever say "this left" — never "are you sure", never "undo".
 */
export function RemovalToast({ notice }: RemovalToastProps): ReactElement | null {
  if (notice === null) return null;
  return (
    <div className="removal-toast" role="status" aria-live="polite" data-removal-toast>
      <span className="removal-toast-body">
        <span className="removal-toast-label">{notice.label}</span>
        <span className="removal-toast-detail">{notice.detail}</span>
      </span>
    </div>
  );
}
