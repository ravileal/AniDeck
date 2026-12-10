import { useCallback, useRef } from 'react';
import { rowColumnsIn } from './columns';
import type { TvHomeSection } from './types';

/**
 * How many cards one line of each section holds — measured off the row the page painted.
 *
 * Since the carousel every section is a single flex row that scrolls sideways, so the answer is
 * «all of them» in a browser that has painted it (`rowColumnsIn`), and one line of all cards in
 * jsdom, which has no layout at all. `gridColumns` is the escape hatch for a screen that must not
 * measure: a test states the line width instead of reading it, exactly like `/tv/season` does.
 *
 * The row is registered by section **id**, not index: a section that appeared above the library
 * would move every index, and the ring would then measure the wrong row.
 */

/** A line always holds at least one card; the same floor `useTvFocus` applies to its own count. */
const normaliseColumns = (columns: number): number =>
  Number.isFinite(columns) && columns >= 1 ? Math.floor(columns) : 1;

export interface ShelfGrids {
  /** The ref callback of one section's row, stable for the life of the screen. */
  registerGrid: (id: string) => (element: HTMLElement | null) => void;
  columnsForSection: (sectionIndex: number) => number;
}

export function useShelfGrids(view: readonly TvHomeSection[], gridColumns?: number): ShelfGrids {
  const gridElements = useRef(new Map<string, HTMLElement>());
  const registrars = useRef(new Map<string, (element: HTMLElement | null) => void>());

  const registerGrid = useCallback((id: string) => {
    const cached = registrars.current.get(id);
    if (cached !== undefined) return cached;
    const assign = (element: HTMLElement | null): void => {
      if (element === null) gridElements.current.delete(id);
      else gridElements.current.set(id, element);
    };
    registrars.current.set(id, assign);
    return assign;
  }, []);

  const columnsForSection = useCallback(
    (sectionIndex: number): number => {
      const section = view[sectionIndex];
      if (section === undefined) return 1;
      if (gridColumns !== undefined) return normaliseColumns(gridColumns);
      return rowColumnsIn(gridElements.current.get(section.id) ?? null);
    },
    [gridColumns, view],
  );

  return { registerGrid, columnsForSection };
}
