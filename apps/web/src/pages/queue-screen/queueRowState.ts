import {
  canCancel,
  isPausedQueueItem,
  queueEpisodesLabel,
  queueIndexerLabel,
  queueRowStateLabel,
  queueRowStateTone,
  queueStateLabel,
  queueTimelineTime,
  queueTranslationLabel,
  queueTranslationTitle,
  torrentFileName,
} from '../../api/queue';
import { progressLabel } from '../../api/queueStream';
import { isWaitingInQueue, transferOf } from '../../api/transfer';
import type { TransferVerdict } from '../../api/transfer';
import { queueSwapReasonLabel, queueSwapTitle } from '../../api/queueSwap';
import { formatBytes } from '../../api/releases';
import type {
  ImportMode,
  QueueItemDTO,
  QueueState,
  QueueSwapDTO,
  TorrentProgressDTO,
} from '../../api/types';
import { hasRemovedFiles, rowLabel, rowTone } from './removedFiles';

/**
 * The one state a queue row renders (the pattern proven by `tv/episode/state.ts`).
 *
 * Why this file exists: the row used to decide itself eight times with independent booleans
 * (`retryable`, `cancellable`, `pausable`, `resumable`, `deletable`, `playable`, `swapped`,
 * `inFlight`) across a 290-line JSX function — cyclomatic 56, the worst metric in the repo. Here
 * the facts are derived once, from the api's own predicates, and the row reads a **kind** plus the
 * sentences it prints; `queueRowActions.ts` owns what each kind grants.
 *
 * The union makes two defects unrepresentable: a row that offers an action the `api/queue.ts`
 * predicate would refuse, and a label that disagrees with the state (badge, bar and verbs all
 * derive from the same phase).
 *
 * The module is pure: no React, no fetch, no DOM.
 */

/** What the row is doing, with the api's `phase` folded in the way the badge already reads it. */
export const QUEUE_ROW_KINDS = [
  'queued',
  'preparing',
  'waiting',
  'downloading',
  'paused',
  'importing',
  'imported',
  'files_removed',
  'failed',
  'cancelled',
  'swapped',
] as const;

export type QueueRowKind = (typeof QUEUE_ROW_KINDS)[number];

/** The verbs a row can draw. Order lives in the component, not here. */
export const QUEUE_ROW_ACTION_LIST = [
  'jump',
  'play',
  'history',
  'retry',
  'files',
  'pause',
  'resume',
  'cancel',
  'removeQueue',
  'deleteFiles',
] as const;

export type QueueRowAction = (typeof QUEUE_ROW_ACTION_LIST)[number];

/**
 * Which handlers the screen passed. A screen (or a test) that offers none of them renders exactly
 * the row it did before any of them existed; `importMode` only narrows the payload cleanup (T43).
 */
export interface QueueRowOffers {
  files?: boolean;
  pause?: boolean;
  resume?: boolean;
  deleteFiles?: boolean;
  importMode?: ImportMode;
  /** The api answered `player_side_download`: pause and payload cleanup are hidden, not refused. */
  playerSide?: boolean;
}

/** One placed file, already humanised. */
export interface QueueRowFile {
  key: string;
  name: string;
  size: string;
  path: string;
}

/** One state the item walked, already humanised (`Na fila 03:00`). */
export interface QueueRowTimelineEntry {
  key: string;
  text: string;
  at: string;
}

/** The bar's half of the row: `percent: null` is "no sample yet", never "0 %". */
export interface QueueRowProgress {
  percent: number | null;
  label: string;
  stale: boolean;
}

/** The release the row came from, named as the row prints it. */
export interface QueueRowSource {
  indexer: string;
  title: string;
  pageUrl: string | null;
}

export interface QueueRowState {
  kind: QueueRowKind;
  /** The row's subject, so the action components hand the same object the page handed them. */
  item: QueueItemDTO;
  /** What the client's own sample proves about the transfer (`transferOf`). */
  transfer: TransferVerdict;
  label: string;
  tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
  /** The client holds the torrent in its download queue and the row was not jumped yet. */
  waiting: boolean;
  /** The user already jumped this row: it is a normal download again. */
  jumped: boolean;
  swapped: boolean;
  /** The dropped-torrent chip, when the tracker replaced an earlier torrent (T28.4). */
  swapChip: { label: string; title: string } | null;
  infoHash: string | null;
  episodesLabel: string;
  seriesId: number;
  seriesTitle: string;
  idShort: string;
  /** `null` when the api named no release: then there is no size to print either. */
  sizeLabel: string | null;
  retriesLabel: string | null;
  progress: QueueRowProgress | null;
  files: readonly QueueRowFile[];
  source: QueueRowSource | null;
  timeline: readonly QueueRowTimelineEntry[];
  translation: { text: string; title: string } | null;
  error: string | null;
  offers: QueueRowOffers;
}

/** The api's legacy `state` read as the row's kind; `phase` overrides it in `kindOf`. */
const LEGACY_KIND: Readonly<Record<QueueState, QueueRowKind>> = Object.freeze({
  queued: 'queued',
  published: 'downloading',
  downloading: 'downloading',
  importing: 'importing',
  imported: 'imported',
  failed: 'failed',
  cancelled: 'cancelled',
  swapped: 'swapped',
});

/** A placed row splits on the removal marker the api always sends (T0.3); every other state does not. */
const settledKind = (item: QueueItemDTO): QueueRowKind =>
  hasRemovedFiles(item) ? 'files_removed' : LEGACY_KIND[item.state];

/**
 * The kind, in the order the badge decides it: a paused in-flight row is "Pausado" first, then the
 * player's preparation leg, then the state the api reports.
 */
const kindOf = (item: QueueItemDTO): QueueRowKind => {
  if (isPausedQueueItem(item) && canCancel(item.state)) return 'paused';
  if (item.phase === 'preparing') return 'preparing';
  if (item.phase === 'failed' && item.state !== 'failed') return 'failed';
  return settledKind(item);
};

/**
 * Whether the row's torrent is in the download client right now. The api hands the item to the hub
 * and marks it `published` — nothing in the queue ever writes the separate `downloading` state — so
 * gating the bar on `downloading` alone leaves the screen mute for every real download.
 */
export const isInFlight = (state: QueueState): boolean =>
  state === 'published' || state === 'downloading';

/** A file's size is what the importer placed; before that, the torrent total, labelled as the pack. */
const sizeLabelOf = (item: QueueItemDTO): string | null => {
  if (item.source === null) return null;
  const files = item.files ?? [];
  if (files.length === 0) return `${formatBytes(item.source.size)} (pacote)`;
  return formatBytes(files.reduce((sum, file) => sum + file.size, 0));
};

const progressOf = (
  item: QueueItemDTO,
  sample: TorrentProgressDTO | undefined,
  stale: boolean,
): QueueRowProgress | null => {
  if (!isInFlight(item.state)) return null;
  if (sample === undefined) return { percent: null, label: 'aguardando amostra', stale };
  return { percent: sample.percent, label: progressLabel(sample), stale };
};

const filesOf = (item: QueueItemDTO): QueueRowFile[] =>
  (item.files ?? []).map((file) => ({
    key: `${file.episode}-${file.path}`,
    name: torrentFileName(file.name),
    size: formatBytes(file.size),
    path: file.path,
  }));

const timelineOf = (item: QueueItemDTO): QueueRowTimelineEntry[] =>
  item.timeline.map((entry) => ({
    key: `${entry.state}-${entry.at}`,
    text: `${queueStateLabel(entry.state)} ${queueTimelineTime(entry.at)}`,
    at: entry.at,
  }));

const sourceOf = (item: QueueItemDTO): QueueRowSource | null =>
  item.source === null
    ? null
    : {
        indexer: queueIndexerLabel(item.source.indexer),
        title: item.source.title,
        pageUrl: item.source.pageUrl,
      };

/** The swap chip, when the tracker dropped a previous torrent: no swap, no chip and no history. */
const swapChipOf = (swap: QueueSwapDTO | null): { label: string; title: string } | null =>
  swap === null
    ? null
    : { label: queueSwapReasonLabel(swap.reason), title: queueSwapTitle(swap.reason, swap.at) };

/**
 * T71: the player's refusal lives on `prepareError` — the download row itself never failed, so
 * `lastError` says nothing about it. Both print the same way, and an empty string prints nothing.
 */
const errorOf = (item: QueueItemDTO): string | null => {
  const sentence = item.prepareError ?? item.lastError;
  return sentence === null || sentence === '' ? null : sentence;
};

export interface QueueRowInput {
  item: QueueItemDTO;
  offers?: QueueRowOffers;
  /** Live sample of this row's torrent, joined on `item.source.infoHash` (T24.1). */
  progress?: TorrentProgressDTO;
  /** Whether the page judged that sample stale or the upstream not live. */
  progressStale?: boolean;
}

export function deriveQueueRowState(input: QueueRowInput): QueueRowState {
  const { item } = input;
  const offers = input.offers ?? {};
  const swap = item.swap ?? null;
  const attempts = item.attempts;
  const translation = item.translation;

  // The badge's only proof of transfer. A stale sample (or a dead upstream) is not proof of absence
  // either, which is why the trust flag travels with it instead of being folded into `progress`.
  const transfer = transferOf({
    state: item.state,
    phase: item.phase ?? null,
    sample: input.progress,
    clientKnown: input.progressStale !== true,
  });

  // The shared predicate: an in-flight row the client holds in its queue, not jumped yet. A jumped
  // or started row is a normal download and keeps its own kind.
  const waiting =
    (item.state === 'queued' || item.state === 'published' || item.state === 'downloading') &&
    item.jumpedAt == null &&
    isWaitingInQueue(transfer);
  const jumped = item.jumpedAt != null;

  return {
    kind: waiting ? 'waiting' : kindOf(item),
    item,
    transfer,
    label: rowLabel(item, queueRowStateLabel(item, transfer)),
    tone: rowTone(item, queueRowStateTone(item, transfer)),
    waiting,
    jumped,
    swapped: swap !== null && swap.count > 0,
    swapChip: swap === null || swap.count === 0 ? null : swapChipOf(swap),
    infoHash: item.source?.infoHash ?? null,
    episodesLabel: queueEpisodesLabel(item.season, item.episodes),
    seriesId: item.series.id,
    seriesTitle: item.series.title,
    idShort: item.id.slice(0, 8),
    sizeLabel: sizeLabelOf(item),
    retriesLabel: attempts > 1 ? `Retentativas: ${attempts - 1}` : null,
    progress: progressOf(item, input.progress, input.progressStale === true),
    files: filesOf(item),
    source: sourceOf(item),
    timeline: timelineOf(item),
    translation:
      translation === null
        ? null
        : { text: queueTranslationLabel(translation), title: queueTranslationTitle(translation) },
    error: errorOf(item),
    offers,
  };
}
