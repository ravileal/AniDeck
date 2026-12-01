import type { ReactElement } from 'react';
import { EmptyState, Skeleton } from '@ravileal/ui';
import type { QueueItemDTO } from '../../api/types';

/**
 * The list area of `/queue`: a skeleton until the first frame, the rows once they arrive, and the
 * empty state when the api says the queue is empty. A dropped connection with no list at all is the
 * page's error banner, so this simply draws nothing while `failed` is true.
 */

export interface QueueListProps {
  /** The rows; `null` until the first `queue` frame. */
  items: readonly QueueItemDTO[] | null;
  /** The page already shows the connection error above the list. */
  failed: boolean;
  renderRow: (item: QueueItemDTO) => ReactElement;
}

const listStyle = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
} as const;

const skeletonStyle = { display: 'grid', gap: 12 } as const;

function QueueLoading(): ReactElement {
  return (
    <div role="status" aria-label="Carregando fila" style={skeletonStyle}>
      {[0, 1, 2].map((row) => (
        <Skeleton key={row} width="100%" height={96} />
      ))}
    </div>
  );
}

export function QueueList({ items, failed, renderRow }: QueueListProps): ReactElement | null {
  if (items === null) return failed ? null : <QueueLoading />;
  if (items.length === 0) {
    return (
      <EmptyState
        title="Fila vazia"
        description="Nenhum download em andamento. Escolha um lançamento na página da série."
      />
    );
  }
  return (
    <ul aria-label="Itens da fila" style={listStyle}>
      {items.map((item) => (
        <li key={item.id}>{renderRow(item)}</li>
      ))}
    </ul>
  );
}
