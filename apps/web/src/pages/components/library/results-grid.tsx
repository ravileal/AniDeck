import type { CSSProperties, ReactElement } from 'react';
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

/** Space between two columns: the mockup's measure, unchanged. */
const GRID_COLUMN_GAP = 20;

/**
 * Space between two rows, a little wider than between columns so a row of posters reads as a band
 * instead of a lattice. `ItemGrid` takes one `gap` for both axes, so the vertical one rides the
 * `style` prop — the kit merges it last, over the `gap` shorthand its own stylesheet sets.
 */
const GRID_ROW_GAP = 24;

/**
 * Minimum width of one column (T-H5, refit to the approved mockup: six covers at 1280).
 *
 *   columns = floor((width + gap) / (min + gap))
 *
 * The grid's container reports 1153px at 1280 (1280 − 64 rail − 48 page padding − 15 scrollbar) and
 * 1313px at 1440. At a 172px floor and a 20px gap:
 *
 *   (1153 + 20) / (172 + 20) = 6.109 → 6 columns
 *   (1313 + 20) / (172 + 20) = 6.943 → 6 columns
 *
 * The band that holds six on both widths is 170.4 < min ≤ 175.5: below 170.4 a seventh column
 * already fits at 1440, and above 175.5 the 1280 container drops to five. 172 sits inside it on
 * the low side, so 1440 keeps ~11px of headroom before a seventh appears. Each cover comes out
 * (1153 − 5 × 20) / 6 = 175.5px wide, and the kit's 2:3 poster ratio makes it 263px tall — the
 * mockup's ~174 × 260. `min(…, 100%)` keeps one column inside a narrower container, which is what
 * rules out the horizontal scroll.
 */
const GRID_MIN_COLUMN_WIDTH = 172;

/** The vertical half of the grid's spacing; the horizontal one is the `gap` prop above. */
const GRID_STYLE: CSSProperties = { rowGap: GRID_ROW_GAP };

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
        gap={GRID_COLUMN_GAP}
        style={GRID_STYLE}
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
      gap={GRID_COLUMN_GAP}
      style={GRID_STYLE}
      renderItem={renderSeries}
      empty={EMPTY_LIBRARY}
    />
  );
}
