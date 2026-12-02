import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { SeriesDTO } from '../../../api/types';
import { filterByStatus, libraryStatusCounts, parseStatusFilter } from './LibraryFilters';
import type { LibraryStatusFilter } from './LibraryFilters';

/**
 * The shelf's filter (task T-H2), read from and written to the URL.
 *
 * `?status=` is read exactly like `?q=`: straight from the address, never mirrored in `useState`,
 * so a reload or a back/forward step lands on the same shelf. The three derived values travel
 * together because they are one fact — which pill is pressed, how many series each pill stands for,
 * and the list the grid may draw — and the page owns the filtering so `LibraryResults` only ever
 * receives a list it should paint.
 */

export interface StatusFilter {
  /** The pill currently pressed; `all` is the absent parameter. */
  value: LibraryStatusFilter;
  /** The numbers the pills and the header print, from the same array. */
  counts: Record<LibraryStatusFilter, number>;
  /** The list the grid receives. */
  visible: SeriesDTO[];
  select: (next: LibraryStatusFilter) => void;
}

export function useStatusFilter(series: SeriesDTO[]): StatusFilter {
  const [searchParams, setSearchParams] = useSearchParams();
  const value = parseStatusFilter(searchParams.get('status'));
  const counts = useMemo(() => libraryStatusCounts(series), [series]);
  const visible = useMemo(() => filterByStatus(series, value), [series, value]);

  /**
   * A pill press writes `?status=` and leaves the rest of the query alone, so the rail's term
   * survives a filter change. `setSearchParams` pushes by default, which is what makes back walk
   * the filters; "Todas" is the absence of the parameter, not `status=all`.
   */
  const select = useCallback(
    (next: LibraryStatusFilter): void => {
      const params = new URLSearchParams(searchParams);
      if (next === 'all') params.delete('status');
      else params.set('status', next);
      setSearchParams(params);
    },
    [searchParams, setSearchParams],
  );

  return { value, counts, visible, select };
}
