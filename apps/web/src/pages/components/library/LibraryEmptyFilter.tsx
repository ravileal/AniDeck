import type { ReactElement } from 'react';
import { Button, EmptyState } from '@ravileal/ui';
import type { LibraryStatusFilter } from './LibraryFilters';
import { counted } from './statusSummary';

/**
 * A filtered shelf with nothing in it must not borrow the grid's "no series at all" empty state:
 * the library is not empty, the filter is. The copy names the filter and counts the shelf, and the
 * way out is the same URL write the pills make.
 */

/** The empty state's noun per filter, in the singular: "Nenhuma série em exibição". */
const EMPTY_NOUN: Record<Exclude<LibraryStatusFilter, 'all'>, string> = {
  releasing: 'em exibição',
  finished: 'finalizada',
  announced: 'anunciada',
};

export interface LibraryEmptyFilterProps {
  filter: Exclude<LibraryStatusFilter, 'all'>;
  /** Size of the whole shelf, filter aside — the copy counts it. */
  total: number;
  onShowAll: () => void;
}

export function LibraryEmptyFilter({
  filter,
  total,
  onShowAll,
}: LibraryEmptyFilterProps): ReactElement {
  return (
    <EmptyState
      title={`Nenhuma série ${EMPTY_NOUN[filter]}`}
      description={`A estante tem ${counted(total, 'série', 'séries')} — escolha "Todas" para ver a estante inteira.`}
      action={
        <Button variant="secondary" size="sm" onClick={onShowAll}>
          Ver todas
        </Button>
      }
    />
  );
}
