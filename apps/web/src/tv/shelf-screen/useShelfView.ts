import { useMemo } from 'react';
import type { TvSearch } from '../tvSearch';
import { searchSectionOf } from './searchSection';
import { sectionsKeyOf } from './stops';
import type { TvHomeSection } from './types';

/**
 * What the screen is showing right now: the shelves, or the one wall that answers a query.
 *
 * The split matters to the ring: `sectionsKey` is the identity of what is painted, and the scroll
 * pass depends on it, so a section that appears above the focused card moves it down the page and
 * the scroll follows even though the stop itself did not change.
 */
export interface ShelfViewState {
  view: TvHomeSection[];
  /** `null` while no query stands — the shelves are the page then. */
  searchSection: TvHomeSection | null;
  sectionsKey: string;
}

export function useShelfView(sections: readonly TvHomeSection[], search: TvSearch): ShelfViewState {
  const searchSection = useMemo(
    () => searchSectionOf(search),
    [search.active, search.failed, search.query, search.results, search.searching],
  );

  const view = useMemo<TvHomeSection[]>(
    () => (searchSection === null ? [...sections] : [searchSection]),
    [searchSection, sections],
  );

  const sectionsKey = useMemo(() => sectionsKeyOf(view), [view]);

  return { view, searchSection, sectionsKey };
}
