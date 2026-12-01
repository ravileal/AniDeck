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
            layout={layout}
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
            layout={layout}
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
