import type { QueueItemDTO } from '../../api/types';
import type { QueueAction } from './queueActions';

/**
 * The handler surface of the queue page, keyed by verb: `useQueueActions` owns the busy marker and
 * the toast copy, this table only wires one handler per verb.
 */
export interface QueueActionHandlers {
  onRetry: (item: QueueItemDTO) => void;
  onDismiss: (item: QueueItemDTO) => void;
  onCancel: (item: QueueItemDTO) => void;
  onJump: (item: QueueItemDTO) => void;
  onRemoveQueue: (item: QueueItemDTO) => void;
  onPause: (item: QueueItemDTO) => void;
  onResume: (item: QueueItemDTO) => void;
  onDeleteFiles: (item: QueueItemDTO) => void;
}

export const buildActionHandlers = (
  run: (kind: QueueAction, item: QueueItemDTO) => void,
): QueueActionHandlers => ({
  onRetry: (item) => run('retry', item),
  onDismiss: (item) => run('dismiss', item),
  onCancel: (item) => run('cancel', item),
  onJump: (item) => run('jump', item),
  onRemoveQueue: (item) => run('removeQueue', item),
  onPause: (item) => run('pause', item),
  onResume: (item) => run('resume', item),
  onDeleteFiles: (item) => run('deleteFiles', item),
});
