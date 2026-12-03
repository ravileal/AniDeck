import type { MutableRefObject } from 'react';
import type { TvAction, TvFocus } from './types';

/**
 * What one press does once it is the ring's: OK, back, a buffered press, or a move.
 *
 * The listener in `useRingKeys` decides whether a press belongs to the ring at all (typing targets,
 * the rail's own ring, keys the model does not own); this file decides what happens to a press that
 * does. Keeping the two apart is what keeps the listener a listener: it attaches once, reads its
 * refs and hands the action over.
 */

/**
 * How many presses the ring keeps while it has no stop to move (T40 §1).
 *
 * The series screen installs the ring while the season is still being fetched: a viewer who presses
 * ↓ (or OK) at that moment is talking to a list that does not exist yet, and dropping the press was
 * the measured bug — "presses during the fetch are lost". A handful is enough for the gesture a
 * person can make in the time a fetch takes, and the cap keeps a stuck key from walking the season
 * the moment it appears.
 */
const MAX_BUFFERED_PRESSES = 8;

/** What a press reads: the live rows, the buffers and the two callbacks of the screen. */
export interface PressContext {
  /** Card count per row, as the live values the listener reads through its own ref. */
  rows: readonly number[];
  /** Presses that arrived before the ring had a stop to move (replayed on the first stop). */
  pending: MutableRefObject<TvAction[]>;
  /** Whether a remote has already steered this screen. */
  steered: MutableRefObject<boolean>;
  walk: (state: TvFocus, action: TvAction) => TvFocus | null;
  moveTo: (next: TvFocus | null) => void;
  onActivate?: (focus: TvFocus) => void;
  onBack?: () => void;
}

/**
 * OK on a stop: activate it, or keep the press until a stop exists.
 *
 * OK with no stop yet (the season is still being read) is buffered like a move: the viewer pressed
 * the control they expect to exist, and it does exist a render later.
 */
function pressActivate(
  state: TvFocus | null,
  count: number,
  pending: TvAction[],
  onActivate: ((focus: TvFocus) => void) | undefined,
): void {
  if (state !== null && count > 0) {
    onActivate?.(state);
    return;
  }
  if (state === null && pending.length < MAX_BUFFERED_PRESSES) pending.push('activate');
}

/** Applies one ring-owned press: back, OK, a buffered move, or the walk itself. */
export function dispatchPress(
  action: TvAction,
  state: TvFocus | null,
  context: PressContext,
): void {
  const { rows, pending, steered, walk, moveTo, onActivate, onBack } = context;
  const count = state === null ? 0 : (rows[state.row] ?? 0);
  steered.current = true;

  if (action === 'back') {
    onBack?.();
    return;
  }
  if (action === 'activate') {
    pressActivate(state, count, pending.current, onActivate);
    return;
  }
  if (state === null) {
    if (pending.current.length < MAX_BUFFERED_PRESSES) pending.current.push(action);
    return;
  }

  moveTo(walk(state, action));
}
