import { useEffect } from 'react';
import type { RefObject } from 'react';

/**
 * The rail's dedicated key (T51 §1): `s` expands the rail and hands the field the focus; Escape
 * closes it again.
 *
 * Both are read from the window so they work wherever the ring happens to be, and both ignore a
 * press that belongs to a text field — typing an `s` in the search must not re-trigger the search.
 * A press the rail does not act on is left alone: no `preventDefault`, no `stopPropagation`.
 */

/** `true` when the press belongs to something the viewer is typing into. */
const isTyping = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable === true
  );
};

export interface RailKeysOptions {
  /** The rail is open: Escape has something to close. */
  expanded: boolean;
  railRef: RefObject<HTMLElement | null>;
  onOpenField: () => void;
  onCollapse: () => void;
}

export function useRailKeys({ expanded, railRef, onOpenField, onCollapse }: RailKeysOptions): void {
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (isTyping(event.target)) return;

      if (event.key === 's' || event.key === 'S') {
        event.preventDefault();
        onOpenField();
        return;
      }
      if (event.key !== 'Escape' || !expanded) return;
      // Escape from inside the rail also gives the browser focus back, or the field keeps the
      // caret the collapsed rail no longer paints.
      const inside = railRef.current?.contains(document.activeElement) === true;
      if (inside) (document.activeElement as HTMLElement | null)?.blur();
      onCollapse();
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [expanded, onCollapse, onOpenField, railRef]);
}
