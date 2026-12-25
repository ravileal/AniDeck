import { api, request } from './client';
import type { RequestOptions } from './client';
import { transferBadge } from './transfer';
import type { TransferVerdict } from './transfer';
import type { QueueHistoryParsedDTO } from './swaps/verdict';
import type {
  ImportMode,
  QueueFilesResultDTO,
  QueueItemDTO,
  QueueState,
  QueueSwapFeedDTO,
  QueueTranslationDTO,
  TorrentFileDTO,
} from './types';

/**
 * Queue data access, state predicates and labels (task T7.3).
 *
 * The state machine lives in `packages/domain` and is enforced by the api; the web only reflects
 * it. Keeping the predicates here (instead of in the page) means the row, the page and the tests
 * agree on one definition of "retryable" and "cancellable".
 */

/*
 * There is no `fetchQueue` here on purpose (T29.1): the queue screen reads its rows from
 * `/api/v1/queue/stream`, and `api.listQueue` stays available for a caller that needs a one-shot
 * read outside the live screen.
 */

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

/** `POST /api/v1/queue/:id/episodes/:number/cancel` (spec 51): cancel one episode of the item. */
export const cancelQueueEpisodeItem = (
  id: string,
  episodeNumber: number,
  options: RequestOptions = {},
): Promise<QueueItemDTO> => api.cancelQueueEpisodeItem(id, episodeNumber, options);

/** `POST /api/v1/queue/:id/jump`: moves the torrent to the front of the client's queue. */
export const jumpQueueItem = (id: string, options: RequestOptions = {}): Promise<QueueItemDTO> =>
  api.jumpQueueItem(id, options);

/** `POST /api/v1/queue/:id/pause` (T43): stops the torrent; the row keeps its state. */
export const pauseQueueItem = (id: string, options: RequestOptions = {}): Promise<QueueItemDTO> =>
  api.pauseQueueItem(id, options);

/** `POST /api/v1/queue/:id/resume` (T43): starts the paused torrent again. */
export const resumeQueueItem = (id: string, options: RequestOptions = {}): Promise<QueueItemDTO> =>
  api.resumeQueueItem(id, options);

/**
 * `DELETE /api/v1/queue/:id/file` (T43): removes the torrent **and the payload** of a settled row.
 * Until T43 the route existed but no screen called it, so a cancelled download's bytes stayed on
 * disk with no way to clean them from the UI.
 */
export const deleteQueueFiles = (id: string, options: RequestOptions = {}): Promise<void> =>
  api.deleteQueueFiles(id, options);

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

/** `GET /api/v1/queue/:id/history` — every torrent of the row's swap chain (T28.4). */
export const fetchQueueHistory = (
  id: string,
  options: RequestOptions = {},
): Promise<QueueHistoryParsedDTO> => api.queueHistory(id, options);

/** `GET /api/v1/queue/swaps?sinceHours=` — the recent swaps the page announces (T28.4). */
export const fetchQueueSwaps = (
  sinceHours: number,
  options: RequestOptions = {},
): Promise<QueueSwapFeedDTO> => api.queueSwaps({ sinceHours }, options);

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
 * `cancelled` is terminal without the retry edge `failed` has. `swapped` is terminal for one
 * torrent — the chain moved on, so this row neither downloads nor retries (T28.4).
 */
export const isTerminalQueueState = (state: QueueState): boolean =>
  state === 'imported' || state === 'failed' || state === 'cancelled' || state === 'swapped';

/** Retry is only legal from `failed` (contracts §Endpoints); a cancelled item is grabbed again. */
export const canRetry = (state: QueueState): boolean => state === 'failed';

/** Cancel is legal from `queued|published|downloading`; `importing` is already past the point. */
export const canCancel = (state: QueueState): boolean =>
  state === 'queued' || state === 'published' || state === 'downloading';

/** A row the user paused (T43). The marker, not the state, is what says "stopped on purpose". */
export const isPausedQueueItem = (item: Pick<QueueItemDTO, 'pausedAt'>): boolean =>
  item.pausedAt !== null && item.pausedAt !== undefined;

/**
 * Pause is the client operation of T43, legal on the same in-flight states as cancel — the api
 * accepts `queued|published|downloading`. A row without an infohash has nothing to name to the
 * client, and a download the player's own client carries is refused by the api, so neither offers
 * the button. The row is asked, not the page: one predicate for the row, the page and the tests.
 */
export const canPauseQueueItem = (
  item: Pick<QueueItemDTO, 'state' | 'pausedAt' | 'source'>,
): boolean => canCancel(item.state) && !isPausedQueueItem(item) && item.source?.infoHash != null;

/** Resume is legal only on a paused in-flight row: the same two facts, in the other direction. */
export const canResumeQueueItem = (item: Pick<QueueItemDTO, 'state' | 'pausedAt'>): boolean =>
  canCancel(item.state) && isPausedQueueItem(item);

/**
 * "Apagar arquivos" (T43) exists only for a settled row whose payload still exists, and never under
 * `IMPORT_MODE=hardlink`: there the payload shares the inode with the library file and the api
 * refuses the deletion with `hardlinked_import`. Hiding the button is the honest half; the api
 * keeps the 409 for any client that calls it anyway.
 */
export const canDeleteQueueFiles = (
  item: Pick<QueueItemDTO, 'state' | 'downloadRemovedAt' | 'source'>,
  importMode: ImportMode | undefined,
): boolean =>
  isTerminalQueueState(item.state) &&
  (item.downloadRemovedAt ?? null) === null &&
  importMode !== 'hardlink' &&
  item.source?.infoHash != null;

/**
 * The badge text of one row: a paused download is still `published`/`downloading` in the API
 * vocabulary, but the screen says what the user did (T43). Everything else keeps the state label.
 *
 * T71: the *phase* wins where the state would lie. A row whose player is still accepting the
 * torrent is `published` (so the state alone reads "Aguardando"), and a preparation that failed is
 * `published` too — the row must say both things.
 *
 * `transfer` is the client's own evidence (`transferOf`). It is the only thing that may turn the
 * badge into "Baixando": the state never proves transfer, and a `published` row whose torrent the
 * client does not hold reads "Torrent ausente" instead of a transfer that is not happening.
 */
export const queueRowStateLabel = (
  item: Pick<QueueItemDTO, 'state' | 'pausedAt' | 'phase'>,
  transfer?: TransferVerdict | null,
): string => {
  if (isPausedQueueItem(item) && canCancel(item.state)) return 'Pausado';
  if (item.phase === 'preparing') return 'Preparando';
  if (item.phase === 'failed' && item.state !== 'failed') return 'Falhou';
  return transferBadge(transfer) ?? queueStateLabel(item.state);
};

/** A paused row is a settled, non-error situation: the badge never paints danger/warning. */
export const queueRowStateTone = (
  item: Pick<QueueItemDTO, 'state' | 'pausedAt' | 'phase'>,
  transfer?: TransferVerdict | null,
): 'neutral' | 'info' | 'success' | 'warning' | 'danger' => {
  if (isPausedQueueItem(item) && canCancel(item.state)) return 'neutral';
  if (item.phase === 'preparing') return 'info';
  if (item.phase === 'failed' && item.state !== 'failed') return 'danger';
  // A transfer the client does not confirm is a wait the viewer has to look at, not a healthy
  // download: the badge wears the warning tone even though the state says `published`.
  if (transfer !== null && transfer !== undefined) {
    if (transfer.kind === 'absent' || transfer.kind === 'stalled') return 'warning';
    if (transfer.kind === 'arrived') return 'warning';
    if (transfer.kind === 'undetermined') return 'neutral';
  }
  return queueStateTone(item.state);
};

/** Queue state badge text (PT-BR; the API keeps the English machine state). */
export const queueStateLabel = (state: QueueState): string => {
  switch (state) {
    case 'queued':
      return 'Na fila';
    case 'published':
      // `published` is "handed to the download client", not "bytes are moving": nothing writes the
      // separate `downloading` state, and a published row can sit with no torrent in the client at
      // all. Only the client's own sample may say "Baixando" (`queueRowStateLabel`).
      return 'Aguardando';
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
    case 'swapped':
      // A swap is the tracker doing its job, not a failure: the label says "trocado", never "falhou".
      return 'Trocado';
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
    case 'swapped':
      // Muted: history, not an error, and not something in flight either.
      return 'neutral';
  }
};

const pad2 = (value: number): string => String(value).padStart(2, '0');

/**
 * `S01E03` for one episode, `S01E01-E03` for a pack (task T26.2). The row leads with this instead
 * of the title, because the download is one episode first and a series second — and because a pack
 * must say which span it covers before the user opens it. An empty episode list means the whole
 * season, so the row says `S01` rather than printing a dangling separator.
 */
export const queueEpisodesLabel = (season: number, episodes: number[]): string => {
  const sorted = [...episodes].sort((left, right) => left - right);
  const seasonLabel = `S${pad2(season)}`;
  if (sorted.length === 0) return seasonLabel;

  const first = `${seasonLabel}E${pad2(sorted[0] ?? 0)}`;
  if (sorted.length === 1) return first;
  return `${first}-E${pad2(sorted[sorted.length - 1] ?? 0)}`;
};

/**
 * The subtitle chip's text, in the same weight as the timeline entries it sits beside (T26.2).
 * Only the delivered case carries a time: a skip or a failure is a verdict, not a moment; a status
 * the api cannot emit (the type still names `translating`) says nothing at all (T27).
 */
export const queueTranslationLabel = (translation: QueueTranslationDTO): string => {
  switch (translation.status) {
    case 'ok':
      return `Traduzido ${queueTimelineTime(translation.at)}`;
    case 'skipped':
      return 'Tradução pulada';
    case 'failure':
      return 'Tradução falhou';
    case 'deferred':
      return 'Tradução adiada';
    default:
      return '';
  }
};

/**
 * What the chip's `title` says on hover (T27): the delivery moment and the translator's own reason,
 * facts first and separated by `·`. The api sends no measured share (contracts §QueueItemDTO:
 * "the api never sends `progress` or `translating`"), so there is none to print.
 */
export const queueTranslationTitle = (translation: QueueTranslationDTO): string => {
  const parts = [translation.at];
  if (translation.reason !== null && translation.reason !== '') parts.push(translation.reason);
  return parts.join(' · ');
};

/** Indexer name as the row shows it: the feed's `nyaa` becomes `Nyaa`. */
export const queueIndexerLabel = (indexer: string): string =>
  indexer === '' ? indexer : indexer.charAt(0).toUpperCase() + indexer.slice(1);

/**
 * `HH:MM` in the viewer's local timezone for a timeline entry. An unparsable timestamp falls back
 * to the raw string rather than printing `NaN:NaN`; the full ISO value stays in the `title`.
 */
export const queueTimelineTime = (at: string): string => {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};
