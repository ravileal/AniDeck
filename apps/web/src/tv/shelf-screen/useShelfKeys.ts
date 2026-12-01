import { useEffect, useRef } from 'react';
import { shelfPressOf } from './keys';
import type { ShelfPress } from './keys';

/**
 * The one `keydown` listener of the screen, attached once for the life of the page.
 *
 * The verbs are kept in a ref so a ring move does not detach and re-attach the listener: the
 * handler closes over the live ring, and re-attaching on every move left a gap a fast press could
 * land in.
 */
export interface ShelfVerbs {
  activate: () => void;
  /** Escape / 461: clears a standing query; with nothing to clear it does nothing. */
  back: () => void;
  vertical: (direction: -1 | 1) => void;
  horizontal: (direction: -1 | 1) => void;
}

/** Runs the verb a press names; the caller has already swallowed the browser's own meaning. */
function runPress(press: ShelfPress, verbs: ShelfVerbs): void {
  switch (press.verb) {
    case 'activate':
      verbs.activate();
      return;
    case 'back':
      verbs.back();
      return;
    case 'vertical':
      verbs.vertical(press.direction);
      return;
    default:
      verbs.horizontal(press.direction);
  }
}

/**
 * `onSteer` is the page's "the viewer took the ring" signal: after it, a section that grows under a
 * late episode read must never pull the ring back.
 */
export function useShelfKeys(verbs: ShelfVerbs, onSteer: () => void): void {
  const live = useRef({ verbs, onSteer });
  live.current = { verbs, onSteer };

  useEffect(() => {
    const listener = (event: KeyboardEvent): void => {
      const press = shelfPressOf(event);
      if (press === null) return;
      event.preventDefault();
      live.current.onSteer();
      runPress(press, live.current.verbs);
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
}
