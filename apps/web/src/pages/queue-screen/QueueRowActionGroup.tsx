import { Fragment } from 'react';
import type { ReactElement } from 'react';
import { Button, IconButton } from '@ravileal/ui';
import type { QueueItemDTO } from '../../api/types';
import {
  HistoryIcon,
  InfoIcon,
  QueueJumpIcon,
  RefreshIcon,
  RemoveQueueIcon,
  StopIcon,
  TrashIcon,
} from '../components/icons';
import { PlaybackButton } from '../components/PlaybackButton';
import { actionsFor } from './queueRowActions';
import type { QueueRowAction, QueueRowState } from './queueRowState';
import { actionGroupStyle } from './queueRowStyles';

/**
 * The row's verbs, as a table keyed by the action the state union grants.
 *
 * The right-to-left reading order is the one the row always had — play, history, retry, files,
 * pause, resume, cancel, clean the payload — and it lives here as data (`ACTION_ORDER`), so a new
 * verb is one entry instead of another branch in the markup.
 */

export interface QueueRowHandlers {
  onRetry: (item: QueueItemDTO) => void;
  onCancel: (item: QueueItemDTO) => void;
  onFiles?: (item: QueueItemDTO) => void;
  onPause?: (item: QueueItemDTO) => void;
  onResume?: (item: QueueItemDTO) => void;
  onDeleteFiles?: (item: QueueItemDTO) => void;
  onJump?: (item: QueueItemDTO) => void;
  onRemoveQueue?: (item: QueueItemDTO) => void;
  onOpenHistory: () => void;
}

interface ActionContext {
  row: QueueRowState;
  busy: boolean;
  handlers: QueueRowHandlers;
}

const ACTION_ORDER: readonly QueueRowAction[] = [
  'jump',
  'play',
  'history',
  'retry',
  'files',
  'pause',
  'resume',
  'cancel',
  'removeQueue',
  'deleteFiles',
];

const jump = ({ row, busy, handlers }: ActionContext): ReactElement => (
  <IconButton
    size="sm"
    variant="ghost"
    aria-label="Furar fila"
    title="Mover para o início da fila"
    disabled={busy}
    onClick={() => handlers.onJump?.(row.item)}
  >
    <QueueJumpIcon />
  </IconButton>
);

const play = ({ row, busy }: ActionContext): ReactElement => (
  <PlaybackButton
    kind="queue"
    id={row.item.id}
    title={`${row.seriesTitle} ${row.episodesLabel}`}
    code={row.episodesLabel}
    disabled={busy}
  />
);

const history = ({ handlers }: ActionContext): ReactElement => (
  <IconButton
    size="sm"
    variant="ghost"
    aria-label="Histórico de torrents"
    title="Histórico de torrents"
    onClick={handlers.onOpenHistory}
  >
    <HistoryIcon />
  </IconButton>
);

const retry = ({ row, busy, handlers }: ActionContext): ReactElement => (
  <IconButton
    size="sm"
    variant="ghost"
    aria-label="Tentar novamente"
    title="Tentar novamente"
    disabled={busy}
    onClick={() => handlers.onRetry(row.item)}
  >
    <RefreshIcon />
  </IconButton>
);

const files = ({ row, busy, handlers }: ActionContext): ReactElement => (
  <IconButton
    size="sm"
    variant="ghost"
    aria-label="Arquivos"
    title="Arquivos"
    disabled={busy || row.infoHash === null}
    onClick={() => handlers.onFiles?.(row.item)}
  >
    <InfoIcon />
  </IconButton>
);

const pause = ({ row, busy, handlers }: ActionContext): ReactElement => (
  <Button
    size="sm"
    variant="secondary"
    title="Pausar o download"
    disabled={busy}
    onClick={() => handlers.onPause?.(row.item)}
  >
    Pausar
  </Button>
);

const resume = ({ row, busy, handlers }: ActionContext): ReactElement => (
  <Button
    size="sm"
    variant="secondary"
    title="Retomar o download"
    disabled={busy}
    onClick={() => handlers.onResume?.(row.item)}
  >
    Retomar
  </Button>
);

const cancel = ({ row, busy, handlers }: ActionContext): ReactElement => (
  <IconButton
    size="sm"
    variant="ghost"
    aria-label="Cancelar"
    title="Cancelar"
    style={{ color: 'var(--ui-red)' }}
    disabled={busy}
    onClick={() => handlers.onCancel(row.item)}
  >
    <StopIcon />
  </IconButton>
);

const removeQueue = ({ row, busy, handlers }: ActionContext): ReactElement => (
  <IconButton
    size="sm"
    variant="ghost"
    aria-label="Remover da fila"
    title="Remover da fila de download"
    style={{ color: 'var(--ui-red)' }}
    disabled={busy}
    onClick={() => handlers.onRemoveQueue?.(row.item)}
  >
    <RemoveQueueIcon />
  </IconButton>
);

const deleteFiles = ({ row, busy, handlers }: ActionContext): ReactElement => (
  <IconButton
    size="sm"
    variant="ghost"
    aria-label="Apagar arquivos"
    title="Apagar os arquivos baixados"
    disabled={busy}
    onClick={() => handlers.onDeleteFiles?.(row.item)}
  >
    <TrashIcon />
  </IconButton>
);

/** One renderer per verb: the markup never asks a second time whether the verb is allowed. */
const ACTION_BUTTONS: Readonly<Record<QueueRowAction, (context: ActionContext) => ReactElement>> =
  Object.freeze({
    jump,
    play,
    history,
    retry,
    files,
    pause,
    resume,
    cancel,
    removeQueue,
    deleteFiles,
  });

export function QueueRowActionGroup(context: ActionContext): ReactElement {
  const granted = actionsFor(context.row);
  return (
    <div style={actionGroupStyle}>
      {ACTION_ORDER.filter((action) => granted.includes(action)).map((action) => (
        <Fragment key={action}>{ACTION_BUTTONS[action](context)}</Fragment>
      ))}
    </div>
  );
}
