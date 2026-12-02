import type { ReactElement } from 'react';
import { PageHeader, ViewSwitcher } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import type { LibraryStatusFilter } from './LibraryFilters';
import { statusSummary } from './statusSummary';

/**
 * The library's header (T-H1): the title, the status census under it and the layout switch.
 *
 * It takes the counts, not the array: the census is the only thing it needs from the shelf, and
 * the numbers it prints are the same ones the pills beside the grid carry.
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
