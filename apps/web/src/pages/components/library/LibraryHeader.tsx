import type { ReactElement } from 'react';
import { ViewSwitcher } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import type { LibraryStatusFilter } from './LibraryFilters';
import { LibrarySearch } from './LibrarySearch';
import { statusSummary } from './statusSummary';

/**
 * The library's header (T-H1, search moved here in T-H7): the title, the status census under it,
 * the library search and the layout switch.
 *
 * The search sits in the actions row, to the right of the title block, because that is where the
 * photo puts it — the field is the header's, while the term it edits is still the URL's (see
 * `LibrarySearch`). It takes the counts, not the array: the census is the only thing it needs from
 * the shelf, and the numbers it prints are the same ones the pills beside the grid carry.
 *
 * The block is drawn here instead of through the kit's `PageHeader` because the approved mockup
 * sets a 24px title over a 12px census, while the kit fixes 22/13 with no size knob. The row keeps
 * the kit's own `ui-page-header` classes, so the layout (title left, actions right, the phone
 * stack) is still the package's; only the two numeric sizes are the library's to state.
 */

/** The mockup's title scale: 24px, 700, the same tracking the kit gave its 22px title. */
const TITLE_STYLE = {
  margin: 0,
  fontSize: 24,
  fontWeight: 700,
  letterSpacing: '-0.5px',
  color: 'var(--ui-text)',
} as const;

/** The census line under the title: 12px, which is also the app's smallest type. */
const CENSUS_STYLE = {
  margin: '2px 0 0',
  fontSize: 12,
  color: 'var(--ui-text-2)',
} as const;

export interface LibraryHeaderProps {
  counts: Record<LibraryStatusFilter, number>;
  layout: ItemGridLayout;
  onLayoutChange: (next: ItemGridLayout) => void;
}

export function LibraryHeader({
  counts,
  layout,
  onLayoutChange,
}: LibraryHeaderProps): ReactElement {
  return (
    <header className="ui-page-header library-header">
      <div className="ui-page-header-main">
        <div style={{ minWidth: 0 }}>
          <h1 style={TITLE_STYLE}>Biblioteca</h1>
          <p style={CENSUS_STYLE}>{statusSummary(counts)}</p>
        </div>
      </div>

      <div className="ui-page-header-actions">
        <div className="library-toolbar">
          <LibrarySearch />
          <ViewSwitcher
            value={layout}
            onChange={onLayoutChange}
            layouts={['grid', 'list']}
            storageKey="anime-tracker:library-layout"
            labels={{ grid: 'Grade', list: 'Lista' }}
            size="md"
            ariaLabel="Formato da biblioteca"
          />
        </div>
      </div>
    </header>
  );
}
