import {
  cancelQueueItem,
  deleteQueueFiles,
  pauseQueueItem,
  resumeQueueItem,
  retryQueueItem,
} from '../../api/queue';

/**
 * The page's write verbs, as data.
 *
 * The page used to pick the request through a four-deep nested ternary and repeat the same five
 * cases three times (toast copy, failure copy, tone). One table per concern keeps the five cases
 * readable and makes "which request does `retry` send" a lookup instead of a branch.
 */

export const QUEUE_ACTIONS = ['retry', 'cancel', 'pause', 'resume', 'deleteFiles'] as const;

export type QueueAction = (typeof QUEUE_ACTIONS)[number];

/** `POST :id/retry|cancel|pause|resume`, `DELETE :id/file` — one entry per verb. */
export const QUEUE_REQUESTS: Readonly<Record<QueueAction, (id: string) => Promise<unknown>>> =
  Object.freeze({
    retry: retryQueueItem,
    cancel: cancelQueueItem,
    pause: pauseQueueItem,
    resume: resumeQueueItem,
    deleteFiles: deleteQueueFiles,
  });

export const ACTION_DONE: Readonly<Record<QueueAction, string>> = Object.freeze({
  retry: 'Tentativa reiniciada',
  cancel: 'Download cancelado',
  pause: 'Download pausado',
  resume: 'Download retomado',
  deleteFiles: 'Arquivos apagados',
});

export const ACTION_FAILED: Readonly<Record<QueueAction, string>> = Object.freeze({
  retry: 'Não foi possível tentar novamente',
  cancel: 'Não foi possível cancelar',
  pause: 'Não foi possível pausar',
  resume: 'Não foi possível retomar',
  deleteFiles: 'Não foi possível apagar os arquivos',
});

export const ACTION_TONE: Readonly<Record<QueueAction, 'info' | 'warning'>> = Object.freeze({
  retry: 'info',
  cancel: 'warning',
  pause: 'info',
  resume: 'info',
  deleteFiles: 'warning',
});

/**
 * A retry or a cancel can produce a swap (the tracker re-evaluates the torrent), so the banner is
 * re-read there; pausing, resuming and deleting the payload never swap anything.
 */
export const ACTIONS_THAT_SWAP: ReadonlySet<QueueAction> = new Set<QueueAction>([
  'retry',
  'cancel',
]);

/** The api's own refusal for a download the player's client carries (T43). */
export const PLAYER_SIDE_CODE = 'player_side_download';
