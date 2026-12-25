import type { QueuePhase, QueueState, TorrentHealthVerdict } from './core';

/**
 * The queue: one row, its source, its timeline, the live torrent samples the stream relays, the swap
 * history of a chain, the bulk download report.
 */

/** One row of `QueueItemDTO.transitions`. */
export interface QueueTransitionDTO {
  from: QueueState | null;
  to: QueueState;
  eventId: number | null;
  at: string;
}

/** `QueueItemDTO.series` — the FK guarantees the row exists (T9.12). */
export interface QueueSeriesDTO {
  id: number;
  title: string;
}

/** `QueueItemDTO.source` — provenance of the release the download came from. */
export interface QueueSourceDTO {
  indexer: string;
  title: string;
  /** `releases.guid` when absolute http(s); `null` for relative or `urn:` guids. */
  pageUrl: string | null;
  infoHash: string | null;
  size: number;
  category: string | null;
}

/** One `QueueItemDTO.timeline` entry: the first transition into that state. */
export interface QueueTimelineEntryDTO {
  state: QueueState;
  at: string;
}

/**
 * One torrent of the hub's live `download.progress` sample, as `GET /api/v1/queue/stream`
 * relays it (task T24.1). The api translates the hub's snake_case wire payload and lowercases
 * `infoHash`, which is the key the row joins on against `QueueSourceDTO.infoHash`.
 */
export interface TorrentProgressDTO {
  /** Lowercase, same casing as `QueueSourceDTO.infoHash`; the join key. */
  infoHash: string;
  name: string;
  /** Transmission's percent done, `0`–`100`. */
  percent: number;
  rateDownload: number;
  rateUpload: number;
  /** `null` means "no estimate", which is different from "zero seconds left". */
  etaSeconds: number | null;
  /** Transmission status code: `4` downloading, `5`/`6` seeding (used by `progressLabel`). */
  status: number;
  leftBytes: number;
  totalBytes: number;
  downloadedBytes: number;
  downloadDir: string;
  error: number;
  errorString: string;
}

/** Payload of one `download.progress` sample (`snapshot` and `progress` frames). */
export interface DownloadProgressDTO {
  source: string;
  /** When the hub sampled Transmission; the only truth for freshness (T24.1). */
  sampledAt: string;
  count: number;
  torrents: TorrentProgressDTO[];
}

/**
 * `event: queue` body (T29.1): the queue screen's only source of rows.
 *
 * `revision` grows by one per build on the api, so a client that receives a frame from an older
 * read (it can happen around a connect) keeps the newer one instead of painting backwards.
 */
export interface QueueSnapshotDTO {
  revision: number;
  generatedAt: string;
  count: number;
  items: QueueItemDTO[];
}

/** `event: snapshot|progress` body: the api's envelope around one hub sample. */
export interface ProgressEnvelopeDTO {
  topic: string;
  seq: number;
  receivedAt: string;
  payload: DownloadProgressDTO;
}

/** One file of a torrent pack (`GET /api/v1/queue/:id/files`, task T9.20). */
export interface TorrentFileDTO {
  index: number;
  name: string;
  size: number;
  bytesCompleted: number;
  wanted: boolean;
}

/** Answer of `POST /api/v1/queue/:id/files` — the selection that was published. */
export interface QueueFilesResultDTO {
  downloadId: string;
  files: number[];
}

/**
 * One library file the importer placed for a queue item (task T26.2). `size` is that single file,
 * not the torrent: a 12-episode pack placed as 12 files arrives as 12 entries.
 */
export interface QueueFileInfoDTO {
  episode: number;
  /** `basename(path)` of the library file. */
  name: string;
  /** Bytes of that one file. */
  size: number;
  path: string;
}

/** How the subtitle pass ended for one download (task T26.2): the api's verdicts. */
export type QueueTranslationStatus = 'ok' | 'skipped' | 'failure' | 'deferred';

/**
 * What the subtitle pipeline did with the downloaded file. `null` until it has run, or when the
 * api does not track it — the row then says nothing instead of guessing.
 */
export interface QueueTranslationDTO {
  status: QueueTranslationStatus;
  /** ISO-8601 UTC of the delivery. */
  at: string;
  reason: string | null;
}

/**
 * The last swap that touched a queue row (T28.4); `null` for a row that never swapped. The row keeps
 * the chain's current torrent — this only carries why the previous one was dropped.
 */
export interface QueueSwapDTO {
  /** How many torrents the chain dropped before the current one; `> 0` enables the history. */
  count: number;
  /** The watchdog's reason, stored verbatim (`QueueSwapReason` names the vocabulary it writes). */
  reason: string;
  /** ISO-8601 UTC of the last swap. */
  at: string;
}

/** `QueueItemDTO`; `id` doubles as `download_id` in hub events. */
export interface QueueItemDTO {
  id: string;
  seriesId: number;
  releaseId: number | null;
  season: number;
  episodes: number[];
  state: QueueState;
  /** T71: the derived phase (`queued`/`preparing`/`downloading`/…), always answered. */
  phase: QueuePhase;
  /** Why the player's preparation failed, or `null`. */
  prepareError: string | null;
  attempts: number;
  lastError: string | null;
  /** When the payload of this row was deleted from the download client (T43); `null` = never. */
  downloadRemovedAt: string | null;
  /** When the user paused this download (T43); `null` when it is not paused. */
  pausedAt: string | null;
  /** Higher first in `GET /queue`; `0` means the row was never jumped. */
  queuePriority: number;
  /** ISO-8601 UTC of the last jump; `null` when the row was never jumped. */
  jumpedAt: string | null;
  createdAt: string;
  updatedAt: string;
  series: QueueSeriesDTO;
  source: QueueSourceDTO | null;
  timeline: QueueTimelineEntryDTO[];
  /** Library files the importer placed; `[]` until it placed one. */
  files: QueueFileInfoDTO[];
  /** Episodes whose library file was deleted after the import (T25.1); `[]` when none. */
  removedEpisodes: number[];
  translation: QueueTranslationDTO | null;
  transitions?: QueueTransitionDTO[];
  /** Identity of the swap chain (T28.4); the row's own id when it is the chain root. */
  chainId: string;
  /** Last swap of this row's chain; `null` when it never swapped. */
  swap: QueueSwapDTO | null;
}

/** Probe facts the api recorded when it judged one torrent (T28.4). */
export interface QueueHistoryHealthDTO {
  verdict: TorrentHealthVerdict;
  /** ISO-8601 UTC of the probe. */
  checkedAt: string;
  /** Connected peers at the probe (`0` when the client did not report a count). */
  peersConnected: number;
  /** The probe's own explanation — it carries tracker seeds when the tracker announced them. */
  reason: string;
}

/** One torrent the chain consulted (`GET /api/v1/queue/:id/history`, T28.4). */
export interface QueueHistoryItemDTO {
  id: string;
  state: QueueState;
  infoHash: string | null;
  title: string;
  /** `null` when the row's release is gone (`ON DELETE SET NULL`), as the api sends it. */
  indexer: string | null;
  season: number;
  episodes: number[];
  /** 0-based position in the chain, so the modal can order it the way it happened. */
  swapIndex: number;
  /** Why this torrent was dropped; `null` while it is the chain's current one. */
  swapReason: string | null;
  createdAt: string;
  updatedAt: string;
  health: QueueHistoryHealthDTO | null;
}

/** One side of a swap: the torrent that was dropped or the one that replaced it. */
export interface QueueHistoryTorrentDTO {
  downloadId: string | null;
  infoHash: string | null;
  title: string;
  /** `null` for a torrent the api has no release row for. */
  indexer: string | null;
}

/** The probe result behind one swap decision. */
export interface QueueSwapDetailsDTO {
  /** The probe's verdict token, or the swap's own reason when the snapshot had none. */
  verdict: string;
  peersConnected: number;
  /** How long the dropped torrent had been idle, in seconds. */
  ageSeconds: number;
}

/** One swap of the chain, oldest first as the api returns it. */
export interface QueueHistorySwapDTO {
  id: string;
  at: string;
  reason: string;
  from: QueueHistoryTorrentDTO;
  /** `null` when no candidate was left to swap into (the chain ended). */
  to: QueueHistoryTorrentDTO | null;
  details: QueueSwapDetailsDTO | null;
}

/** `GET /api/v1/queue/:id/history` (T28.4). `chainId` is internal and never rendered. */
export interface QueueHistoryDTO {
  chainId: string;
  items: QueueHistoryItemDTO[];
  swaps: QueueHistorySwapDTO[];
}

/** One side of a swap: the history torrent without the row id the feed names once, on the entry. */
export type QueueSwapSide = Pick<QueueHistoryTorrentDTO, 'infoHash' | 'title' | 'indexer'>;

/** One row of `GET /api/v1/queue/swaps` — a swap with enough context to open its chain. */
export interface QueueSwapFeedEntryDTO {
  id: string;
  at: string;
  reason: string;
  seriesId: number;
  seriesTitle: string;
  season: number;
  episodes: number[];
  chainId: string;
  downloadId: string;
  from: QueueSwapSide;
  /** `null` when the chain ended for lack of a candidate. */
  to: QueueSwapSide | null;
}

/** `GET /api/v1/queue/swaps?sinceHours=&limit=` (T28.4). */
export interface QueueSwapFeedDTO {
  sinceHours: number;
  count: number;
  swaps: QueueSwapFeedEntryDTO[];
}

/** `POST /api/v1/queue` body; idempotent per `releaseId` while active. */
export interface CreateQueueItemInput {
  releaseId: number;
  season?: number;
  episodes?: number[];
}

/** `GET /api/v1/queue?state=` query. */
export interface ListQueueQuery {
  state?: QueueState;
}

/** Verbatim hub payload accepted by `POST /api/v1/events/download.completed` (snake_case). */
export interface DownloadCompletedPayload {
  event: 'torrent-done';
  hash: string;
  name: string;
  dir: string;
  download_id: string;
}

/** Response of `POST /api/v1/events/download.completed`. */
export interface CompletionOutcomeDTO {
  ok: true;
  imported: boolean;
}
