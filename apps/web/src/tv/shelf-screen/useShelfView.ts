import { useMemo } from 'react';
import type { TvSearch } from '../tvSearch';
import { searchSectionOf } from './searchSection';
import { sectionsKeyOf } from './stops';
import type { TvHomeSection } from './types';

/**
 * What the screen is showing right now: the shelves, or the one wall that answers a query — or,
 * since the v5 corrections, the one wall that opens on the cour while the field is empty.
 *
 * The split matters to the ring: `sectionsKey` is the identity of what is painted, and the scroll
 * pass depends on it, so a section that appears above the focused card moves it down the page and
 * the scroll follows even though the stop itself did not change.
 */
export interface ShelfViewState {
  view: TvHomeSection[];
  /** `null` while no query stands and the field is closed — the shelves are the page then. */
  searchSection: TvHomeSection | null;
  sectionsKey: string;
}

export function useShelfView(sections: readonly TvHomeSection[], search: TvSearch): ShelfViewState {
  const searchSection = useMemo(
    () => searchSectionOf(search),
    [
      search.active,
      search.browse,
      search.browseFailed,
      search.browseLoading,
      search.browseResults,
      search.failed,
      search.query,
      search.results,
      search.searching,
    ],
  );

  const view = useMemo<TvHomeSection[]>(
    () => (searchSection === null ? [...sections] : [searchSection]),
    [searchSection, sections],
  );

  const sectionsKey = useMemo(() => sectionsKeyOf(view), [view]);

  return { view, searchSection, sectionsKey };
}
