import { api, request } from './client';
import type { RequestOptions } from './client';
import type { QueueFilesResultDTO, QueueItemDTO, QueueState, TorrentFileDTO } from './types';

/**
 * Queue data access, state predicates and labels (task T7.3).
 *
 * The state machine lives in `packages/domain` and is enforced by the api; the web only reflects
 * it. Keeping the predicates here (instead of in the page) means the row, the page and the tests
 * agree on one definition of "retryable" and "cancellable".
 */

/** Polling cadence required by the task spec: 3 s while the tab is visible. */
export const QUEUE_POLL_INTERVAL_MS = 3000;

/** `GET /api/v1/queue` — newest first, exactly as the api orders `created_at DESC, id DESC`. */
export const fetchQueue = (options: RequestOptions = {}): Promise<QueueItemDTO[]> =>
  api.listQueue({}, options);

/** What a click asked for: an episode (or a few) inside the release. Omitted = the whole release. */
export interface GrabSelection {
  season?: number;
  episodes?: number[];
}

/** `POST /api/v1/queue {releaseId, season?, episodes?}` — 202 fresh, 200 replay, 409 blocked. */
export const grabRelease = (
  releaseId: number,
  selection: GrabSelection = {},
  options: RequestOptions = {},
): Promise<QueueItemDTO> => api.enqueue({ releaseId, ...selection }, options);

export const retryQueueItem = (id: string, options: RequestOptions = {}): Promise<QueueItemDTO> =>
  api.retryQueueItem(id, options);

export const cancelQueueItem = (id: string, options: RequestOptions = {}): Promise<QueueItemDTO> =>
  api.cancelQueueItem(id, options);

/** `GET /api/v1/queue/:id/files` — live file list of the torrent, index ascending. */
export const fetchQueueFiles = (
  id: string,
  options: RequestOptions = {},
): Promise<TorrentFileDTO[]> =>
  request<TorrentFileDTO[]>(`/api/v1/queue/${encodeURIComponent(id)}/files`, options);

/** `POST /api/v1/queue/:id/files` — the api publishes `download.files-selected` and answers 202. */
export const selectQueueFiles = (
  id: string,
  wanted: readonly number[],
  options: RequestOptions = {},
): Promise<QueueFilesResultDTO> =>
  request<QueueFilesResultDTO>(`/api/v1/queue/${encodeURIComponent(id)}/files`, {
    ...options,
    method: 'POST',
    body: JSON.stringify({ wanted: [...wanted] }),
  });

/**
 * Last path segment of a Transmission file name. Torrents store paths with `/` (and Windows
 * clients may report `\`), so the helper accepts both and never returns an empty label.
 */
export const torrentFileName = (path: string): string => {
  const segments = path.split(/[\\/]/).filter((segment) => segment !== '');
  return segments.length === 0 ? path : String(segments[segments.length - 1]);
};

/**
 * Terminal states never move again; `importing` is non-terminal but not cancellable, and
 * `cancelled` is terminal without the retry edge `failed` has.
 */
export const isTerminalQueueState = (state: QueueState): boolean =>
  state === 'imported' || state === 'failed' || state === 'cancelled';

/** Retry is only legal from `failed` (contracts §Endpoints); a cancelled item is grabbed again. */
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
    case 'cancelled':
      return 'Cancelado';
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
    case 'cancelled':
      return 'neutral';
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
