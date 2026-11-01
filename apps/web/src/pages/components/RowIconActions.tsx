import { useState } from 'react';
import type { ReactElement } from 'react';
import { IconButton } from '@ravileal/ui';
import { CheckIcon, CloseIcon, PencilIcon, TrashIcon } from './icons';

export interface RowIconActionsProps {
  /**
   * What the pencil does: focus the field the row edits. Omit it when the row is edited in place and
   * the pencil would have nothing to act on — a button that does nothing is worse than no button.
   */
  onEdit?: () => void;
  onDelete: () => void;
  /** Delete asks for an inline confirmation (trash -> check) by default. */
  confirmDelete?: boolean;
  editLabel?: string;
  deleteLabel?: string;
  cancelLabel?: string;
}

/**
 * Inline row actions drawn as icon-only buttons, so the row belongs to its fields instead of to its
 * buttons. The labels never leave the accessibility tree: each icon carries its full sentence as
 * `aria-label` plus a `title` for the hover hint, which is also what the specs query by.
 */
export function RowIconActions({
  onEdit,
  onDelete,
  confirmDelete = true,
  editLabel = 'Editar',
  deleteLabel = 'Remover',
  cancelLabel = 'Cancelar',
}: RowIconActionsProps): ReactElement {
  const [confirming, setConfirming] = useState(false);
  const stack = { display: 'flex', gap: 6 } as const;

  if (confirming) {
    return (
      <div style={stack}>
        <IconButton
          variant="danger"
          size="sm"
          aria-label={deleteLabel}
          title={deleteLabel}
          onClick={() => {
            onDelete();
            setConfirming(false);
          }}
        >
          <CheckIcon />
        </IconButton>
        <IconButton
          variant="ghost"
          size="sm"
          aria-label={cancelLabel}
          title={cancelLabel}
          onClick={() => setConfirming(false)}
        >
          <CloseIcon />
        </IconButton>
      </div>
    );
  }

  return (
    <div style={stack}>
      {onEdit ? (
        <IconButton
          variant="ghost"
          size="sm"
          aria-label={editLabel}
          title={editLabel}
          onClick={onEdit}
        >
          <PencilIcon />
        </IconButton>
      ) : null}
      <IconButton
        variant="ghost"
        size="sm"
        aria-label={deleteLabel}
        title={deleteLabel}
        style={{ color: 'var(--ui-red)' }}
        onClick={() => (confirmDelete ? setConfirming(true) : onDelete())}
      >
        <TrashIcon />
      </IconButton>
    </div>
  );
}
