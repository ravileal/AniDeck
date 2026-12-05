import { useCallback, useMemo, useState } from 'react';
import { useToast } from '@ravileal/ui';
import { toApiError } from '../../api/client';
import type { QueueItemDTO } from '../../api/types';
import {
  ACTION_DONE,
  ACTION_FAILED,
  ACTION_TONE,
  ACTIONS_THAT_SWAP,
  PLAYER_SIDE_CODE,
  QUEUE_REQUESTS,
} from './queueActions';
import type { QueueAction } from './queueActions';

/**
 * The page's five write verbs: one busy marker, the toast copy, and the one refusal that changes
 * the screen instead of just saying so (T43).
 *
 * The row's new state is never patched in by hand: the write announces itself and the api is
 * already pushing the rebuilt list, so this hook only owns the in-flight marker and the copy. A
 * download the player's own client carries is remembered per id — the pause button disappears
 * instead of being offered again.
 */

type Toast = ReturnType<typeof useToast>;

export interface QueueActionHandlers {
  onRetry: (item: QueueItemDTO) => void;
  onCancel: (item: QueueItemDTO) => void;
  onJump: (item: QueueItemDTO) => void;
  onRemoveQueue: (item: QueueItemDTO) => void;
  onPause: (item: QueueItemDTO) => void;
  onResume: (item: QueueItemDTO) => void;
  onDeleteFiles: (item: QueueItemDTO) => void;
}

export interface QueueActionsResult {
  /** The row whose write is in flight; its buttons are disabled. */
  busyId: string | null;
  /** Rows the api answered `player_side_download` for: Pausar is hidden for them. */
  playerSide: ReadonlySet<string>;
  handlers: QueueActionHandlers;
}

const PLAYER_SIDE_TOAST = {
  title: 'Este download está no player',
  description: 'O player baixa este torrent por conta própria, então não há o que pausar na fila.',
  tone: 'warning',
} as const;

export function useQueueActions(toast: Toast, onSwapMaybe: () => void): QueueActionsResult {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [playerSide, setPlayerSide] = useState<ReadonlySet<string>>(new Set());

  const run = useCallback(
    (kind: QueueAction, item: QueueItemDTO): void => {
      setBusyId(item.id);
      void QUEUE_REQUESTS[kind](item.id).then(
        () => {
          setBusyId(null);
          if (ACTIONS_THAT_SWAP.has(kind)) onSwapMaybe();
          toast.showToast({
            title: ACTION_DONE[kind],
            description: `Item ${item.id.slice(0, 8)}`,
            tone: ACTION_TONE[kind],
          });
        },
        (reason: unknown) => {
          setBusyId(null);
          const error = toApiError(reason);
          if (kind === 'pause' && error.code === PLAYER_SIDE_CODE) {
            setPlayerSide((current) => new Set(current).add(item.id));
            toast.showToast(PLAYER_SIDE_TOAST);
            return;
          }
          toast.showToast({
            title: ACTION_FAILED[kind],
            description: error.message,
            tone: 'danger',
          });
        },
      );
    },
    [toast, onSwapMaybe],
  );

  const handlers = useMemo<QueueActionHandlers>(
    () => ({
      onRetry: (item) => run('retry', item),
      onCancel: (item) => run('cancel', item),
      onJump: (item) => run('jump', item),
      onRemoveQueue: (item) => run('removeQueue', item),
      onPause: (item) => run('pause', item),
      onResume: (item) => run('resume', item),
      onDeleteFiles: (item) => run('deleteFiles', item),
    }),
    [run],
  );

  return { busyId, playerSide, handlers };
}
