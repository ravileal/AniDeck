import type { QueueItemDTO, QueuePhase, QueueState } from '../api/types';
import type { TvDownloadSnapshot } from './tvSeriesApi';

/**
 * Readiness of one "assistir enquanto baixa" episode, derived from the queue the api pushes
 * (T38.1).
 *
 * The screen used to ask `GET …/download` every 4 s. The same two facts — the row's state and
 * whether the importer already placed this episode's file — are already in every `event: queue`
 * frame, so the wait is answered by the stream and this module is the only place that translates
 * a queue row into the snapshot the verdict function reads.
 *
 * The row is `QueueItemDTO` verbatim: the api and the browser are the same application, and a
 * second shape here would be a second place to keep in step with the contract.
 */

/** One row of an `event: queue` frame, as `apps/web/src/api/types.ts` spells it. */
export type QueueSnapshotRow = QueueItemDTO;

/** The episode the screen is waiting for. */
export interface WatchTarget {
  seriesId: number;
  season: number;
  episode: number;
}

/** States after which the row will not move again by itself. */
const TERMINAL_STATES: ReadonlySet<QueueState> = new Set<QueueState>([
  'failed',
  'cancelled',
  'swapped',
]);

/** Whether the importer placed this episode's library file under the row (`files` is `[]` until). */
const rowHasFile = (row: QueueSnapshotRow, episode: number): boolean =>
  Array.isArray(row.files) && row.files.some((file) => file.episode === episode);

/** Whether the row answers for this series/season/episode at all. */
const rowCovers = (row: QueueSnapshotRow, target: WatchTarget): boolean =>
  row.series?.id === target.seriesId &&
  row.season === target.season &&
  Array.isArray(row.episodes) &&
  row.episodes.includes(target.episode);

/** The api's failure reason, trimmed; `null` for a blank, a missing field or a pre-T40 api. */
const rowError = (row: QueueSnapshotRow): string | null => {
  const value = row.lastError;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
};

/** Why the player's preparation failed (T71); `null` while it did not, or on a pre-T71 api. */
const rowPrepareError = (row: QueueSnapshotRow): string | null => {
  const value = row.prepareError;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
};

/** The phase the row answers with; the state is the fallback for an api without the field. */
const rowPhase = (row: QueueSnapshotRow): QueuePhase | null => row.phase ?? null;

/**
 * The snapshot for `target`, or `null` when no pushed row answers for it.
 *
 * `null` means exactly what the REST 404 `no_download` means: nothing is downloading for that
 * episode yet, which the verdict reads as "still waiting", never as a failure.
 *
 * One episode can be covered by more than one row — a retry, a swap, or a season pack next to a
 * single — so the answer never depends on the order of the list: a row that already has the file
 * wins, then a row still in flight, and only then a terminal row (which is a failure only when
 * nothing else is still trying).
 */
export function downloadSnapshotFromQueue(
  rows: readonly QueueSnapshotRow[],
  target: WatchTarget,
): TvDownloadSnapshot | null {
  const covering = rows.filter((row) => rowCovers(row, target));
  if (covering.length === 0) return null;

  const chosen =
    covering.find((row) => rowHasFile(row, target.episode)) ??
    covering.find((row) => !TERMINAL_STATES.has(row.state)) ??
    covering[0];
  if (chosen === undefined) return null;

  return {
    state: chosen.state ?? null,
    // T71: the phase is the row's own answer about the player's preparation; the state alone can
    // no longer tell `preparing` from `downloading`, because the add may still be running while the
    // download client already moves the row.
    phase: rowPhase(chosen),
    hasFile: rowHasFile(chosen, target.episode),
    // The reason travels with the snapshot (T40): the verdict decides *that* the wait ended, this
    // says *why*, and the screen prints it instead of one blanket sentence.
    lastError: rowError(chosen),
    prepareError: rowPrepareError(chosen),
  };
}
