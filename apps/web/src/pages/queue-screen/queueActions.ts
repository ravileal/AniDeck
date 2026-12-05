import {
  cancelQueueItem,
  deleteQueueFiles,
  jumpQueueItem,
  pauseQueueItem,
  resumeQueueItem,
  retryQueueItem,
} from '../../api/queue';
import { dismissQueueItem } from '../../api/queueDismiss';

/**
 * The page's write verbs as data: one table per concern (request, done copy, failure copy, tone),
 * so "which request does `retry` send" is a lookup instead of a branch.
 */

export const QUEUE_ACTIONS = [
  'retry',
  'dismiss',
  'cancel',
  'jump',
  'removeQueue',
  'pause',
  'resume',
  'deleteFiles',
] as const;

export type QueueAction = (typeof QUEUE_ACTIONS)[number];

/** `POST :id/retry|cancel|pause|resume`, `DELETE :id/file` — one entry per verb. */
export const QUEUE_REQUESTS: Readonly<Record<QueueAction, (id: string) => Promise<unknown>>> =
  Object.freeze({
    retry: retryQueueItem,
    dismiss: dismissQueueItem,
    cancel: cancelQueueItem,
    jump: jumpQueueItem,
    removeQueue: cancelQueueItem,
    pause: pauseQueueItem,
    resume: resumeQueueItem,
    deleteFiles: deleteQueueFiles,
  });

export const ACTION_DONE: Readonly<Record<QueueAction, string>> = Object.freeze({
  retry: 'Tentativa reiniciada',
  dismiss: 'Download dispensado',
  cancel: 'Download cancelado',
  jump: 'Fila furada',
  removeQueue: 'Removido da fila',
  pause: 'Download pausado',
  resume: 'Download retomado',
  deleteFiles: 'Arquivos apagados',
});

export const ACTION_FAILED: Readonly<Record<QueueAction, string>> = Object.freeze({
  retry: 'Não foi possível tentar novamente',
  dismiss: 'Não foi possível dispensar',
  cancel: 'Não foi possível cancelar',
  jump: 'Não foi possível furar a fila',
  removeQueue: 'Não foi possível remover da fila',
  pause: 'Não foi possível pausar',
  resume: 'Não foi possível retomar',
  deleteFiles: 'Não foi possível apagar os arquivos',
});

export const ACTION_TONE: Readonly<Record<QueueAction, 'info' | 'warning'>> = Object.freeze({
  retry: 'info',
  dismiss: 'info',
  cancel: 'warning',
  jump: 'info',
  removeQueue: 'info',
  pause: 'info',
  resume: 'info',
  deleteFiles: 'warning',
});

/** A retry or a cancel can swap the torrent, so the banner is re-read there; nothing else can. */
export const ACTIONS_THAT_SWAP: ReadonlySet<QueueAction> = new Set<QueueAction>([
  'retry',
  'cancel',
  'removeQueue',
]);

/** The api's own refusal for a download the player's client carries (T43). */
export const PLAYER_SIDE_CODE = 'player_side_download';
