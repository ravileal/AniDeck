import { send } from './client/verbs';
import { segment } from './client/verbs';
import type { RequestOptions } from './client/core';
import type { QueueState } from './types';

/**
 * The dismiss verb (dismiss-row), kept out of `api/queue.ts` so that module does not grow: it is
 * the explicit exit of the two states that can never move again, and the api answers 409
 * `wrong_state` for every other one because those already own a verb.
 */

export const canDismiss = (state: QueueState): boolean =>
  state === 'failed' || state === 'cancelled';

/**
 * `DELETE /api/v1/queue/:id`: forgets a `failed`/`cancelled` row and nothing else — the torrent,
 * the payload and any library file stay. 204 on the first call, 404 once the row is already gone.
 */
export const dismissQueueItem = (id: string, options: RequestOptions = {}): Promise<void> =>
  send<void>('DELETE', `/api/v1/queue/${segment(id)}`, undefined, options);
