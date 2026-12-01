import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/**
 * Where each cour was left (T63 §2).
 *
 * The offset is a scroll position, not a reason to re-render, so it is kept outside React state and
 * read/written exactly when the window changes: leaving a cour halfway down and coming back puts the
 * viewer where they were, which is the difference between a selector and a reload.
 *
 * The first page of a cour the viewer is returning to lands *after* the switch, so the restore has
 * two halves: the switch zeroes the new cour and arms the pending restore, and the first page that
 * arrives for it re-applies the remembered offset.
 */
export function useSeasonScrollMemory(input: {
  activeKey: string;
  /** The page's scrollport (`.tv-home`), which is the element whose `scrollTop` is remembered. */
  sectionRef: RefObject<HTMLElement>;
  /** How many entries the cour on screen holds (the restore waits for the first page). */
  entryCount: number;
}): void {
  const { activeKey, entryCount, sectionRef } = input;

  const scrollMemory = useRef(new Map<string, number>());
  const previousKey = useRef(activeKey);
  const pendingRestore = useRef<string | null>(null);

  useEffect(() => {
    const element = sectionRef.current;
    const previous = previousKey.current;
    if (previous === activeKey) return;
    if (element !== null) scrollMemory.current.set(previous, element.scrollTop);
    previousKey.current = activeKey;

    const remembered = scrollMemory.current.get(activeKey) ?? 0;
    pendingRestore.current = remembered > 0 ? activeKey : null;
    if (element !== null) element.scrollTop = 0;
  }, [activeKey, sectionRef]);

  useEffect(() => {
    if (pendingRestore.current !== activeKey) return;
    if (entryCount === 0) return;
    const element = sectionRef.current;
    pendingRestore.current = null;
    if (element !== null) element.scrollTop = scrollMemory.current.get(activeKey) ?? 0;
  }, [activeKey, entryCount, sectionRef]);
}

/**
 * Keeps the focused stop inside the page's band (the section is its own scrollport, so the browser's
 * own `focus()` does not scroll the wall the way it would in the window).
 */
export function useSeasonFocusScroll(input: {
  sectionRef: RefObject<HTMLElement>;
  focusedRow: number;
  focusedIndex: number;
  tileCount: number;
}): void {
  const { focusedIndex, focusedRow, sectionRef, tileCount } = input;

  useEffect(() => {
    if (focusedRow < 0) return;
    const card = sectionRef.current?.querySelector<HTMLElement>(
      '[data-tv-card][data-focused="true"]',
    );
    if (card === null || card === undefined) return;
    if (typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [focusedIndex, focusedRow, sectionRef, tileCount]);
}
