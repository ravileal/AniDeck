import type { ReactElement } from 'react';
import { IconButton } from '@ravileal/ui';
import type { QueueItemDTO } from '../../api/types';
import { CloseIcon } from '../components/icons';
import type { QueueRowState } from './queueRowState';

/**
 * "Dispensar" (dismiss-row): the only verb a row that can never move again owns. It carries the
 * episode in its label so two failed rows are told apart, and it sends one request — the row leaves
 * the list and nothing on disk changes, so there is no undo to offer.
 */
interface DismissContext {
  row: QueueRowState;
  busy: boolean;
  handlers: { onDismiss?: (item: QueueItemDTO) => void };
}

export function dismiss({ row, busy, handlers }: DismissContext): ReactElement {
  return (
    <IconButton
      size="sm"
      variant="ghost"
      aria-label={`Dispensar ${row.episodesLabel}`}
      title="Remover esta linha da fila (o download não é apagado)"
      disabled={busy}
      onClick={() => handlers.onDismiss?.(row.item)}
    >
      <CloseIcon />
    </IconButton>
  );
}
