import type { ReactElement } from 'react';
import type { ItemGridLayout } from '@ravileal/ui';
import type { ApiError } from '../../../api/client';
import type { SeriesDTO } from '../../../api/types';
import { ResultsEnvelope } from './results-envelope';
import { ResultsGrid } from './results-grid';

/**
 * The library's main column: the read's error, then the grid in whichever state it is in.
 *
 * The split follows the questions the screen asks, not the pixels: `ResultsEnvelope` owns when a
 * grid is painted at all and what the failed read says; `ResultsGrid` owns the grid and the
 * numbers behind its columns. This component keeps the contract the page hands down and nothing
 * else — the four states, their order and their copy are one module away.
 */

export interface LibraryResultsProps {
  series: SeriesDTO[];
  layout: ItemGridLayout;
  /** The library read is in flight. */
  loading: boolean;
  error: ApiError | null;
  onRetry: () => void;
  renderSeries: (item: SeriesDTO) => ReactElement;
}

export function LibraryResults({
  series,
  layout,
  loading,
  error,
  onRetry,
  renderSeries,
}: LibraryResultsProps): ReactElement {
  return (
    <ResultsEnvelope
      loading={loading}
      error={error}
      isEmpty={series.length === 0}
      onRetry={onRetry}
    >
      {(state) => (
        <ResultsGrid
          series={series}
          layout={layout}
          loading={state === 'loading'}
          renderSeries={renderSeries}
        />
      )}
    </ResultsEnvelope>
  );
}
