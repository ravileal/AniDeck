import type { ReactElement } from 'react';
import type { ItemGridLayout } from '@ravileal/ui';
import type { ApiError } from '../../../api/client';
import type { SeriesDTO } from '../../../api/types';
import { LibraryEmptyFilter } from './LibraryEmptyFilter';
import { LibraryFilters } from './LibraryFilters';
import type { LibraryStatusFilter } from './LibraryFilters';
import { LibraryResults } from './LibraryResults';
import { counted } from './statusSummary';
import type { StatusFilter } from './useStatusFilter';

/**
 * The shelf itself: its titled head (the whole-shelf count and the four pills on one row), then
 * either the grid or the filtered-empty state.
 *
 * The page hands this component the filter it already resolved and a renderer for one card; the
 * switch between "the filter hid everything" and "draw the result" lives here, where both outcomes
 * belong, instead of as one nested ternary in the page's JSX. "Sua estante" is a section title, not
 * a page title: it names the array below it, and the pills sit at the end of the same row so the
 * filter reads as part of the section it filters.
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
        <div
          className="library-shelf-head"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div
            className="library-shelf-heading"
            style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}
          >
            <h2
              style={{
                margin: 0,
                fontSize: 18,
                fontWeight: 700,
                letterSpacing: '-0.3px',
                color: 'var(--ui-text)',
              }}
            >
              Sua estante
            </h2>
            <span style={{ fontSize: 12, color: 'var(--ui-text-2)' }}>
              {counted(filter.counts.all, 'série', 'séries')}
            </span>
          </div>

          <div className="library-shelf-filters" style={{ marginLeft: 'auto' }}>
            <LibraryFilters value={filter.value} counts={filter.counts} onChange={filter.select} />
          </div>
        </div>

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
