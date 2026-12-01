import type { TvAction, TvRowAxis } from './types';
import { TV_BACK_KEY_CODE } from './constants';

/**
 * What a pressed key *means* to the ring (T37 §F2).
 *
 * Keys, per the plan:
 * - ←/→ walk the line and wrap at its ends (a ring — the wrap is where a missing stop shows up);
 * - ↑/↓ change line by the *real* column count and never fall off the grid (up on the first line is
 *   a no-op);
 * - Enter is OK and activates the card;
 * - Escape and keyCode 461 (the webOS back key) both climb one level.
 *
 * Tab is deliberately not part of the model: on a TV it is unreachable, so nothing depends on it.
 * This file only translates; the walks themselves live in `geometry`, `columns` and `stopMap`.
 */

/**
 * Translates a raw press into the ring's vocabulary. `null` is the important answer: a key the model
 * does not own must leave the screen exactly as it was — a stray letter must not move focus or
 * swallow the browser's own behaviour (Ctrl+R, F5, DevTools on a laptop).
 */
export function tvActionFor(event: { key: string; keyCode?: number }): TvAction | null {
  if (event.keyCode === TV_BACK_KEY_CODE) return 'back';
  switch (event.key) {
    case 'ArrowLeft':
    case 'ArrowRight':
    case 'ArrowUp':
    case 'ArrowDown':
      return event.key;
    case 'Enter':
      return 'activate';
    case 'Escape':
      return 'back';
    default:
      return null;
  }
}

/**
 * Which axis a key walks.
 *
 * ←/→ are horizontal, ↑/↓ vertical — and that is all the columns layout needs to know, because a
 * press is either "walk this column" or "go to the neighbour".
 */
export function axisForKey(key: TvAction): TvRowAxis | null {
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowRight':
      return 'horizontal';
    case 'ArrowUp':
    case 'ArrowDown':
      return 'vertical';
    default:
      return null;
  }
}
