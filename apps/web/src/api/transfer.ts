import { QUEUE_PHASES } from './types';
import type { QueuePhase, QueueState, TorrentProgressDTO } from './types';

/**
 * Whether a download is *really* transferring, judged from the two facts that can prove it.
 *
 * The queue's own `state` never proves transfer: the api marks a row `published` as soon as it
 * hands the torrent to the download client, and nothing writes the separate `downloading` state, so
 * `published` covers "the client never got it", "the client has it paused", "the client finished it
 * and the import never happened" and "bytes are moving" with the same word. The only evidence that
 * bytes move is the client's own sample — `download.progress`, joined by `source.infoHash`, carrying
 * `rateDownload` and `leftBytes`.
 *
 * So every screen that used to print "Baixando" off the state alone asks this module instead. A row
 * without a sample is `undetermined` (nobody can claim anything) or, when the upstream is live and
 * the sample simply does not name the torrent, `absent` — the client does not hold it at all.
 *
 * Pure: no React, no fetch, no clock.
 */

/**
 * Transmission's `TR_STATUS_DOWNLOAD_WAIT`: the client holds the torrent but has not started it —
 * the only proof that it is waiting in the client's download queue. `rateDownload` is never used
 * for this: a paused torrent keeps an old rate, so a read rate says nothing about waiting.
 */
export const TRANSMISSION_DOWNLOAD_WAIT = 3;

/** What the evidence says a row is doing, transfer-wise. */
export const TRANSFER_KINDS = [
  'queued',
  'moving',
  'stalled',
  'arrived',
  'absent',
  'undetermined',
  'not_started',
  'settled',
] as const;

export type TransferKind = (typeof TRANSFER_KINDS)[number];

export interface TransferVerdict {
  kind: TransferKind;
  /**
   * The client's own share, `0`–`100`, only where a sample proves it. `null` means "not known", never
   * "zero". Screens must not paint a percentage from anything else.
   */
  percent: number | null;
}

/** The two fields of a queue row this judgement reads (a structural subset of `QueueItemDTO`). */
export interface TransferFacts {
  state: QueueState;
  /** The api's derived phase (T71). Absent on an api that predates it — the state answers then. */
  phase?: QueuePhase | null;
  /** The client's last sample of this row's torrent, joined on `source.infoHash`. */
  sample?: TorrentProgressDTO | null;
  /**
   * `true` only when the progress upstream is live *and* its last sample is fresh: then the sample
   * list is the client's whole torrent list, so a torrent missing from it proves absence. `false`
   * means "we could not ask", which is not the same answer.
   */
  clientKnown?: boolean;
}

/** Phases that mean the bytes are the download client's problem (or already past it). */
const SETTLED_PHASES: ReadonlySet<QueuePhase | null> = new Set([
  'importing',
  'imported',
  'failed',
  'cancelled',
  'swapped',
]);

/** Nothing has been handed over yet: `queued` and the player's own `preparing` leg. */
const NOT_STARTED_PHASES: ReadonlySet<QueuePhase | null> = new Set(['queued', 'preparing']);

/**
 * The phase a row carries when the api predates T71. `published` is deliberately **absent**: it is
 * written when the torrent is handed over and covers a torrent the client never got, a paused one,
 * a finished one and a moving one. Reading it as a wait printed "Fila de download" over rows
 * nobody proved were waiting.
 */
const LEGACY_PHASE: Partial<Record<QueueState, QueuePhase>> = Object.freeze({
  queued: 'queued',
  downloading: 'downloading',
  importing: 'importing',
  imported: 'imported',
  failed: 'failed',
  cancelled: 'cancelled',
  swapped: 'swapped',
});

/** The phase the row really carries: the api's own word, else what its old `state` proves. */
const phaseOf = (facts: TransferFacts): QueuePhase | null => {
  const phase = facts.phase ?? null;
  if (phase !== null && (QUEUE_PHASES as readonly string[]).includes(phase)) return phase;
  return LEGACY_PHASE[facts.state] ?? null;
};

/** A share the paint can use: whole, inside 0–100. */
const shareOf = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(100, Math.max(0, Math.round(value)))
    : null;

/**
 * The one judgement. Order matters: a settled row is settled whatever its old torrent is doing (a
 * seeding torrent at 100 % is not a download), and only a row the client should be fetching gets a
 * sample verdict.
 *
 * The api's `queued`/`preparing` phase is a statement about *handing the torrent over*, and it is
 * only the whole truth while the client has nothing to say. As soon as a sample names the torrent,
 * the client's own status is the fact: a `published` row the client is running reads `Baixando`, one
 * the client holds in its download queue reads `Fila de download`. Gating on the phase first made
 * every bulk-grabbed row (`prepareState: null` → phase `queued`) mute forever.
 */
export function transferOf(facts: TransferFacts): TransferVerdict {
  const phase = phaseOf(facts);
  if (SETTLED_PHASES.has(phase)) return { kind: 'settled', percent: null };

  const sample = facts.sample ?? null;
  if (sample === null) {
    if (NOT_STARTED_PHASES.has(phase)) return { kind: 'not_started', percent: null };
    return { kind: facts.clientKnown === true ? 'absent' : 'undetermined', percent: null };
  }

  const percent = shareOf(sample.percent);
  // Status 3 is the client's own word for "queued, not started". A finished torrent (nothing left)
  // is `arrived` even if the code lags at 3 — the client already has every byte.
  if (sample.status === TRANSMISSION_DOWNLOAD_WAIT && sample.leftBytes > 0) {
    return { kind: 'queued', percent };
  }
  // The client already has every byte: the transfer is over and whatever is missing is the import.
  if (sample.leftBytes <= 0 || (percent !== null && percent >= 100)) {
    return { kind: 'arrived', percent: percent ?? 100 };
  }
  // A sample with nothing left to fetch is `arrived`. Below that, a stopped torrent (status 0)
  // keeps an old rate, so its rate must not make it look like a transfer; only a sample the client
  // reports as downloading may be `moving`. A peerless torrent also keeps its percent and reports 0.
  if (sample.status !== 0 && sample.rateDownload > 0) return { kind: 'moving', percent };
  return { kind: 'stalled', percent };
}

/** The short label a badge prints for a verdict; `null` where the state's own word is the truth. */
export function transferBadge(verdict: TransferVerdict | null | undefined): string | null {
  if (verdict === null || verdict === undefined) return null;
  switch (verdict.kind) {
    case 'queued':
      return 'Fila de download';
    case 'moving':
      return 'Baixando';
    case 'stalled':
      return 'Parado';
    case 'arrived':
      return 'Concluído';
    case 'absent':
      return 'Torrent ausente';
    case 'undetermined':
      return 'Sem confirmação';
    case 'not_started':
    case 'settled':
      return null;
  }
}

/**
 * The sentence a row prints when the state alone would have said "Baixando". `settled` and
 * `not_started` answer `null`: their own state word (`Importado`, `Preparando`) is already true.
 */
export function transferSentence(verdict: TransferVerdict | null | undefined): string | null {
  if (verdict === null || verdict === undefined) return null;
  const percent = verdict.percent;
  switch (verdict.kind) {
    case 'queued':
      // The position in the queue is the fact, not the bytes: printing the percent would suggest
      // the torrent is moving.
      return 'Fila de download';
    case 'moving':
      return percent === null ? 'Baixando' : `Baixando ${percent}%`;
    case 'stalled':
      return percent === null ? 'Não está baixando' : `Não está baixando · parado em ${percent}%`;
    case 'arrived':
      return 'Download concluído · aguardando importação';
    case 'absent':
      return 'Não está baixando · o torrent não está no cliente';
    case 'undetermined':
      return 'Sem confirmação do cliente de download';
    case 'not_started':
    case 'settled':
      return null;
  }
}

/** `true` only for a verdict that proves bytes are coming down right now. */
export const isMoving = (verdict: TransferVerdict | null | undefined): boolean =>
  verdict?.kind === 'moving';

/**
 * The share the download button's arc may paint, or `null` when the row must keep its plain glyph.
 *
 * Only a transfer the client has not finished has a share to show: `moving` and `stalled` are the
 * two verdicts with bytes still to fetch (a stalled one keeps the share it already reached), while
 * `queued`/`not_started` are a wait with no progress to draw, `arrived` is a download that ended
 * at 100 % — the ring would keep claiming "baixando" over a finished torrent — and the settled
 * kinds are not a download at all. The ring and the badge read this same verdict, so the two can
 * never disagree about whether the row is downloading.
 */
export const ringPercent = (verdict: TransferVerdict | null | undefined): number | null =>
  verdict !== null &&
  verdict !== undefined &&
  (verdict.kind === 'moving' || verdict.kind === 'stalled') &&
  verdict.percent !== null
    ? verdict.percent
    : null;

/**
 * Whether the download is waiting in a queue. `queued` is the client's own status 3; `not_started`
 * is the api's `queued`/`preparing` phase (the torrent is not in the client yet). `undetermined`
 * and `absent` are NOT waiting: nobody proved anything, or the client does not hold the torrent.
 */
export const isWaitingInQueue = (verdict: TransferVerdict | null | undefined): boolean =>
  verdict?.kind === 'queued' || verdict?.kind === 'not_started';
