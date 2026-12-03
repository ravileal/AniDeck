import type { ReactElement } from 'react';
import { PageHeader, ViewSwitcher } from '@ravileal/ui';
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
 */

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
    <PageHeader
      title="Biblioteca"
      subtitle={statusSummary(counts)}
      actions={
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
      }
    />
  );
}
