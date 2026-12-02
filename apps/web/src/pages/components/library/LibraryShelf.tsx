import type { ReactElement } from 'react';
import type { ItemGridLayout } from '@ravileal/ui';
import type { ApiError } from '../../../api/client';
import type { SeriesDTO } from '../../../api/types';
import { LibraryEmptyFilter } from './LibraryEmptyFilter';
import { LibraryFilters } from './LibraryFilters';
import type { LibraryStatusFilter } from './LibraryFilters';
import { LibraryResults } from './LibraryResults';
import type { StatusFilter } from './useStatusFilter';

/**
 * The shelf itself: the pill row, then either the grid or the filtered-empty state.
 *
 * The page hands this component the filter it already resolved and a renderer for one card; the
 * switch between "the filter hid everything" and "draw the result" lives here, where both outcomes
 * belong, instead of as one nested ternary in the page's JSX.
 */

export interface LibraryShelfProps {
  filter: StatusFilter;
  layout: ItemGridLayout;
  loading: boolean;
  error: ApiError | null;
  onRetry: () => void;
  renderSeries: (item: SeriesDTO) => ReactElement;
}

export function LibraryShelf({
  filter,
  layout,
  loading,
  error,
  onRetry,
  renderSeries,
}: LibraryShelfProps): ReactElement {
  /** The filter that hid everything, or `null` while there is something to draw. */
  const hidden: Exclude<LibraryStatusFilter, 'all'> | null =
    filter.value !== 'all' && filter.visible.length === 0 ? filter.value : null;

  return (
    <div className="library-columns" style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <div
        className="library-main"
        style={{
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        <LibraryFilters value={filter.value} counts={filter.counts} onChange={filter.select} />

        {hidden !== null && filter.counts.all > 0 ? (
          <LibraryEmptyFilter
            filter={hidden}
            total={filter.counts.all}
            onShowAll={() => filter.select('all')}
          />
        ) : (
          <LibraryResults
            series={filter.visible}
            layout={layout}
            loading={loading}
            error={error}
            onRetry={onRetry}
            renderSeries={renderSeries}
          />
        )}
      </div>
    </div>
  );
}
