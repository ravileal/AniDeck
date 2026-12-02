import type { ReactElement } from 'react';
import { EmptyState, ItemGrid } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import type { SeriesDTO } from '../../../api/types';

/**
 * The library grid: the kit's `ItemGrid` drawn with the numbers the page's shape asks for.
 *
 * The column count is never written here. `adaptive` measures its container, derives the count
 * from the minimum width and publishes that minimum as `--ui-item-grid-min`, which the stylesheet
 * reads in `repeat(auto-fill, minmax(min(var(--ui-item-grid-min), 100%), 1fr))`. The count is
 * therefore a function of the width and this floor, never of the device.
 */

/** Gap of the gallery grid, equal on both axes so rows and columns breathe the same. */
const GRID_GAP = 20;

/**
 * Minimum width of one column (T-H5).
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

/** What a settled, empty library says: an invitation, not a blank page. */
const EMPTY_LIBRARY = (
  <EmptyState
    title="Nenhuma série na biblioteca"
    description="Adicione um anime pela busca do AniList para começar a acompanhar episódios."
  />
);

export interface ResultsGridProps {
  series: SeriesDTO[];
  /** The user's choice of shape; the count inside it is the kit's. */
  layout: ItemGridLayout;
  /** The first read has not answered yet: draw one line of skeletons instead of the cards. */
  loading: boolean;
  renderSeries: (item: SeriesDTO) => ReactElement;
}

export function ResultsGrid({
  series,
  layout,
  loading,
  renderSeries,
}: ResultsGridProps): ReactElement {
  if (loading) {
    return (
      <ItemGrid
        items={series}
        layout={KIT_LAYOUT[layout]}
        minColumnWidth={GRID_MIN_COLUMN_WIDTH}
        gap={GRID_GAP}
        loading
        renderItem={renderSeries}
      />
    );
  }

  return (
    <ItemGrid
      items={series}
      layout={KIT_LAYOUT[layout]}
      minColumnWidth={GRID_MIN_COLUMN_WIDTH}
      getKey={(item) => item.id}
      gap={GRID_GAP}
      renderItem={renderSeries}
      empty={EMPTY_LIBRARY}
    />
  );
}
