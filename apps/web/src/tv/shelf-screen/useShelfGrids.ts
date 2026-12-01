import { useCallback, useRef } from 'react';
import { gridColumnsOf } from '../useTvFocus';
import type { TvHomeSection } from './types';

/**
 * How many cards one line of each grid holds, read off the grid the page actually painted.
 *
 * `gridColumnsOf` (in `useTvFocus`, shared with `/tv/season`) reads the resolved
 * `grid-template-columns` at the moment of the press, so the count follows the stylesheet's
 * breakpoints — six tracks at 1920, four at 1280, three at 900 — with no second copy of those
 * numbers in the TypeScript, and a resize needs no invalidation. `gridColumns` is the escape hatch
 * for a screen that must not measure (jsdom in the tests, which has no layout at all).
 *
 * The container of each section is registered by section **id**, not index: a section that appeared
 * above the library would move every index, and the ring would then measure the wrong grid.
 */

/** A line always holds at least one card; the same floor `useTvFocus` applies to its own count. */
const normaliseColumns = (columns: number): number =>
  Number.isFinite(columns) && columns >= 1 ? Math.floor(columns) : 1;

export interface ShelfGrids {
  /** The ref callback of one section's grid, stable for the life of the screen. */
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
      return gridColumnsOf(gridElements.current.get(section.id) ?? null);
    },
    [gridColumns, view],
  );

  return { registerGrid, columnsForSection };
}
