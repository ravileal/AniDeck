import type { ReactElement } from 'react';
import { Button, ItemGrid } from '@ravileal/ui';
import type { AnimeMetadataDTO } from '../../../../api/types';
import { SeasonStripCard } from './SeasonStripCard';

/**
 * The strip's four states, in the order the screen reads them: a failed read with its retry, the
 * first read's skeletons, an empty cour, then the entries themselves.
 *
 * Four per line — the cover beside the title — because the strip is one band under the library and
 * not a second gallery: its shape is not a library column count and is declared once, here.
 */

/** Four per line: the strip's shape, not a library column count. */
const STRIP_COLUMNS = 4;

const STRIP_GAP = 12;

/** Four skeletons: one line of the strip. */
const STRIP_SKELETON_COUNT = 4;

export interface SeasonStripBodyProps {
  data: AnimeMetadataDTO[] | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

export function SeasonStripBody({
  data,
  loading,
  error,
  onRetry,
}: SeasonStripBodyProps): ReactElement {
  const items = data ?? [];

  if (error !== null) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span style={{ fontSize: 13, color: 'var(--muted)' }}>
          Não foi possível carregar os lançamentos.
        </span>
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Tentar novamente
        </Button>
      </div>
    );
  }

  if (loading && items.length === 0) {
    return (
      <div role="status" aria-label="Carregando lançamentos">
        <ItemGrid
          items={[]}
          layout="grid"
          columns={STRIP_COLUMNS}
          gap={STRIP_GAP}
          renderItem={SeasonStripCard}
          loading
          skeletonCount={STRIP_SKELETON_COUNT}
        />
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <span style={{ fontSize: 13, color: 'var(--muted)' }}>
        Nenhum lançamento para esta temporada.
      </span>
    );
  }

  return (
    <ItemGrid
      items={items}
      layout="grid"
      columns={STRIP_COLUMNS}
      gap={STRIP_GAP}
      getKey={(anime) => anime.anilistId}
      renderItem={SeasonStripCard}
    />
  );
}
