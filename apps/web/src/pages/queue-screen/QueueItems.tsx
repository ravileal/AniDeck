import type { ReactElement } from 'react';
import { queueEpisodesLabel } from '../../api/queue';
import type { QueueItemDTO } from '../../api/types';
import { RowBoundary } from './RowBoundary';

/**
 * The rows themselves: one `<li>` per download, each inside its own error boundary so a single
 * malformed row cannot blank the queue. Frozen as its own component because the list area's
 * loading/empty states and the rows are two different concerns (and two different spec files).
 */

export interface QueueItemsProps {
  items: readonly QueueItemDTO[];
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

export function QueueItems({ items, renderRow }: QueueItemsProps): ReactElement {
  return (
    <ul aria-label="Itens da fila" style={listStyle}>
      {items.map((item) => (
        <li key={item.id}>
          <RowBoundary label={queueEpisodesLabel(item.season, item.episodes)}>
            {renderRow(item)}
          </RowBoundary>
        </li>
      ))}
    </ul>
  );
}
