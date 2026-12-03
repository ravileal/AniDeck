import { useCallback, useState } from 'react';

/**
 * The rail's own expansion state (T51 §1, T69, T66 §2).
 *
 * `pinned` is the viewer's own decision (the toggle), while `hovered` and `focused` are transient
 * readings of where the pointer and the keyboard are. `expanded` is their union, which is what the
 * stylesheet paints — the state is never mirrored into a local width: the slot that reserves the
 * room reads it through `onExpandedChange` and the two boxes animate one step (T69).
 *
 * The verbs are the only way to move it, so every way of leaving the rail (Escape, a walk to the
 * wall, a search handed over) collapses the same three flags — one path forgetting one of them is
 * how the rail used to stay half open.
 */

export interface RailState {
  expanded: boolean;
  /** The caret request: `true` while the rail is asking the field for the focus. */
  fieldRequest: boolean;
  /** The toggle flips **pinned**, never the derived state (see below). */
  toggle: () => void;
  hover: (inside: boolean) => void;
  focus: (inside: boolean) => void;
  /** Opens the rail with the field ready to type into — one key does both halves (T51 §2). */
  openField: () => void;
  /** Back to the 88px paint: the wall takes the ring, or Escape closed the rail. */
  collapse: () => void;
  clearFieldRequest: () => void;
}

export function useRailState(): RailState {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [fieldRequest, setFieldRequest] = useState(false);

  const collapse = useCallback((): void => {
    setPinned(false);
    setHovered(false);
    setFocused(false);
    // The rail hands the ring back: the painted card takes the focus, never the document's body.
    document.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]')?.focus();
  }, []);
  const openField = useCallback((): void => {
    setPinned(true);
    setFieldRequest(true);
  }, []);

  const toggle = useCallback((): void => {
    // The toggle flips **pinned**, never the derived state: a click focuses this button first, and
    // reading `expanded` here would collapse on the click that meant to pin it open.
    setPinned((current) => !current);
    setHovered(false);
    setFocused(false);
  }, []);

  const clearFieldRequest = useCallback((): void => setFieldRequest(false), []);

  return {
    expanded: pinned || hovered || focused,
    fieldRequest,
    toggle,
    hover: setHovered,
    focus: setFocused,
    openField,
    collapse,
    clearFieldRequest,
  };
}
