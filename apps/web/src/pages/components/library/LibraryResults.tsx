import type { ReactElement } from 'react';
import { Alert, Button, EmptyState, ItemGrid } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import type { ApiError } from '../../../api/client';
import type { SeriesDTO } from '../../../api/types';

/**
 * The library's main column: the read's error, then the grid in whichever state it is in.
 *
 * The states are decided here, in the order the screen reads them, and the error is **not** one of
 * them: it is an alert *above* the grid, because a failed read must never erase the rows the user
 * was already reading. What the error changes is only whether an empty list is painted at all —
 * with a failed read, "nothing here" would be a claim the page cannot make.
 */

/** Gap of the gallery grid, equal on both axes so rows and columns breathe the same. */
const GRID_GAP = 20;

/**
 * Minimum width of one column (T-H5). The kit's `adaptive` layout measures the container, derives
 * the count itself and publishes this number as `--ui-item-grid-min`, which the stylesheet reads in
 * `repeat(auto-fill, minmax(min(var(--ui-item-grid-min), 100%), 1fr))`. The count is therefore a
 * function of the width and this floor, never of the device:
 *
 *   columns = floor((width + gap) / (min + gap))
 *
 * The content column is the viewport minus the 64px rail and the page's 48px padding: 1440 leaves
 * 1328 and 1280 leaves 1168. At a 200px floor, (1328 + 20) / (200 + 20) = 6.1 → 6 columns and
 * (1168 + 20) / (200 + 20) = 5.4 → 5. The floor works in the band 178 < min ≤ 204: below 178 a
 * seventh column fits at 1440 and above 204 the same width drops to five (1280 only falls to four
 * past 217). 200 sits mid-band, so neither breakpoint rounds on the edge. `min(…, 100%)` keeps one
 * column inside a narrower container, which is what rules out the horizontal scroll.
 */
const GRID_MIN_COLUMN_WIDTH = 200;

/**
 * The page's layout state is the user's choice of *shape* (grid or list); the column count inside
 * the grid belongs to the kit. `grid` therefore renders the kit's `adaptive` layout, the only one
 * that resolves columns from the minimum width instead of a fixed number.
 */
const KIT_LAYOUT: Record<ItemGridLayout, ItemGridLayout> = {
  grid: 'adaptive',
  list: 'list',
  adaptive: 'adaptive',
};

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
  const initialLoading = loading && series.length === 0 && error === null;
  const settled = series.length > 0 || (error === null && !loading);
  const kitLayout = KIT_LAYOUT[layout];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error === null ? null : (
        <Alert
          tone="danger"
          title="Não foi possível carregar a biblioteca"
          action={
            <Button variant="secondary" size="sm" onClick={onRetry}>
              Tentar novamente
            </Button>
          }
        >
          {error.message}
        </Alert>
      )}

      {initialLoading ? (
        <div role="status" aria-label="Carregando biblioteca">
          <ItemGrid
            items={series}
            layout={kitLayout}
            minColumnWidth={GRID_MIN_COLUMN_WIDTH}
            getKey={(item) => item.id}
            gap={GRID_GAP}
            loading
            renderItem={renderSeries}
          />
        </div>
      ) : settled ? (
        <div role="group" aria-label="Séries acompanhadas">
          <ItemGrid
            items={series}
            layout={kitLayout}
            minColumnWidth={GRID_MIN_COLUMN_WIDTH}
            getKey={(item) => item.id}
            gap={GRID_GAP}
            renderItem={renderSeries}
            empty={
              <EmptyState
                title="Nenhuma série na biblioteca"
                description="Adicione um anime pela busca do AniList para começar a acompanhar episódios."
              />
            }
          />
        </div>
      ) : null}
    </div>
  );
}
