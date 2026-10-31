import { api } from './client';
import type { RequestOptions } from './client';
import type { QueueItemDTO, QueueState } from './types';

/**
 * Queue data access, state predicates and labels (task T7.3).
 *
 * The state machine lives in `packages/domain` and is enforced by the api; the web only reflects
 * it. Keeping the predicates here (instead of in the page) means the row, the page and the tests
 * agree on one definition of "retryable" and "cancellable".
 */

/** Polling cadence required by the task spec: 3 s while the tab is visible. */
export const QUEUE_POLL_INTERVAL_MS = 3000;

/** `GET /api/v1/queue` — newest last, matching the api's `created_at` order. */
export const fetchQueue = (options: RequestOptions = {}): Promise<QueueItemDTO[]> =>
  api.listQueue({}, options);

/** `POST /api/v1/queue {releaseId}` — 202 fresh grab, 200 idempotent replay, 409 blocked. */
export const grabRelease = (
  releaseId: number,
  options: RequestOptions = {},
): Promise<QueueItemDTO> => api.enqueue({ releaseId }, options);

export const retryQueueItem = (id: string, options: RequestOptions = {}): Promise<QueueItemDTO> =>
  api.retryQueueItem(id, options);

export const cancelQueueItem = (id: string, options: RequestOptions = {}): Promise<QueueItemDTO> =>
  api.cancelQueueItem(id, options);

/** Terminal states never move again; `importing` is non-terminal but not cancellable. */
export const isTerminalQueueState = (state: QueueState): boolean =>
  state === 'imported' || state === 'failed';

/** Retry is only legal from `failed` (contracts §Endpoints). */
export const canRetry = (state: QueueState): boolean => state === 'failed';

/** Cancel is legal from `queued|published|downloading`; `importing` is already past the point. */
export const canCancel = (state: QueueState): boolean =>
  state === 'queued' || state === 'published' || state === 'downloading';

/** Queue state badge text (PT-BR; the API keeps the English machine state). */
export const queueStateLabel = (state: QueueState): string => {
  switch (state) {
    case 'queued':
      return 'Na fila';
    case 'published':
      return 'Publicado';
    case 'downloading':
      return 'Baixando';
    case 'importing':
      return 'Importando';
    case 'imported':
      return 'Importado';
    case 'failed':
      return 'Falhou';
  }
};

export const queueStateTone = (
  state: QueueState,
): 'neutral' | 'info' | 'success' | 'warning' | 'danger' => {
  switch (state) {
    case 'queued':
      return 'neutral';
    case 'published':
      return 'info';
    case 'downloading':
      return 'info';
    case 'importing':
      return 'warning';
    case 'imported':
      return 'success';
    case 'failed':
      return 'danger';
  }
};

/**
 * `T1 · E1, E2` for the queue row. An empty episode list means the whole season, so the row still
 * says `T1` instead of printing a dangling separator.
 */
export const queueEpisodesLabel = (season: number, episodes: number[]): string => {
  const sorted = [...episodes].sort((left, right) => left - right);
  if (sorted.length === 0) return `T${season}`;
  return `T${season} · E${sorted.join(', E')}`;
};

/** Indexer name as the row shows it: the feed's `nyaa` becomes `Nyaa`. */
export const queueIndexerLabel = (indexer: string): string =>
  indexer === '' ? indexer : indexer.charAt(0).toUpperCase() + indexer.slice(1);

const pad2 = (value: number): string => String(value).padStart(2, '0');

/**
 * `HH:MM` in the viewer's local timezone for a timeline entry. An unparsable timestamp falls back
 * to the raw string rather than printing `NaN:NaN`; the full ISO value stays in the `title`.
 */
export const queueTimelineTime = (at: string): string => {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};
