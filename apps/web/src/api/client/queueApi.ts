import { withQuery } from './core';
import type { QueueHistoryParsedDTO } from '../swaps/verdict';
import type { RequestOptions } from './core';
import { get, parsePayload, segment, send } from './verbs';
import { parseQueueHistory, parseQueueSwaps } from '../queueSwap';
import type {
  CreateQueueItemInput,
  ListQueueQuery,
  QueueItemDTO,
  QueueSwapFeedDTO,
} from '../types';

/** The queue's routes: the rows, the swap history the banner announces and the four row actions. */

export const queueApi = {
  enqueue(input: CreateQueueItemInput, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return send<QueueItemDTO>('POST', '/api/v1/queue', input, options);
  },

  listQueue(query: ListQueueQuery = {}, options: RequestOptions = {}): Promise<QueueItemDTO[]> {
    return get<QueueItemDTO[]>(withQuery('/api/v1/queue', { ...query }), options);
  },

  getQueueItem(id: string, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return get<QueueItemDTO>(`/api/v1/queue/${segment(id)}`, options);
  },

  /**
   * `GET /api/v1/queue/:id/history` (T28.4): every torrent the row's swap chain consulted. The body
   * is parsed before it reaches the modal — an unreadable chain is an error, never a short list.
   */
  queueHistory(id: string, options: RequestOptions = {}): Promise<QueueHistoryParsedDTO> {
    return get<unknown>(`/api/v1/queue/${segment(id)}/history`, options).then((body) =>
      parsePayload(parseQueueHistory, body),
    );
  },

  /** `GET /api/v1/queue/swaps?sinceHours=` (T28.4): the recent swaps the banner announces. */
  queueSwaps(
    query: { sinceHours: number; limit?: number },
    options: RequestOptions = {},
  ): Promise<QueueSwapFeedDTO> {
    return get<unknown>(
      withQuery('/api/v1/queue/swaps', { sinceHours: query.sinceHours, limit: query.limit }),
      options,
    ).then((body) => parsePayload(parseQueueSwaps, body));
  },

  retryQueueItem(id: string, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return send<QueueItemDTO>('POST', `/api/v1/queue/${segment(id)}/retry`, undefined, options);
  },

  cancelQueueItem(id: string, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return send<QueueItemDTO>('POST', `/api/v1/queue/${segment(id)}/cancel`, undefined, options);
  },

  /**
   * `POST /api/v1/queue/:id/episodes/:number/cancel` (spec 51): cancels one episode inside a
   * multi-episode item; the answer is the trimmed item (or the cancelled one when it was the last).
   */
  cancelQueueEpisodeItem(
    id: string,
    episodeNumber: number,
    options: RequestOptions = {},
  ): Promise<QueueItemDTO> {
    return send<QueueItemDTO>(
      'POST',
      `/api/v1/queue/${segment(id)}/episodes/${segment(episodeNumber)}/cancel`,
      undefined,
      options,
    );
  },

  /**
   * `POST /api/v1/queue/:id/jump`: moves the row's torrent to the front of the client's queue.
   * Idempotent — a row already carrying `jumpedAt` answers its current document.
   */
  jumpQueueItem(id: string, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return send<QueueItemDTO>('POST', `/api/v1/queue/${segment(id)}/jump`, undefined, options);
  },

  /** `POST /api/v1/queue/:id/pause` (T43): stops the torrent, keeps the row's state. */
  pauseQueueItem(id: string, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return send<QueueItemDTO>('POST', `/api/v1/queue/${segment(id)}/pause`, undefined, options);
  },

  /** `POST /api/v1/queue/:id/resume` (T43): the other half of a pause. */
  resumeQueueItem(id: string, options: RequestOptions = {}): Promise<QueueItemDTO> {
    return send<QueueItemDTO>('POST', `/api/v1/queue/${segment(id)}/resume`, undefined, options);
  },

  /**
   * `DELETE /api/v1/queue/:id/file` (T43): removes the torrent and the payload of a settled row.
   * Answers 204, so the typed result is `void`; the rebuilt row arrives on the queue stream.
   */
  deleteQueueFiles: (id: string, options: RequestOptions = {}): Promise<void> =>
    send<void>('DELETE', `/api/v1/queue/${segment(id)}/file`, undefined, options),
};
