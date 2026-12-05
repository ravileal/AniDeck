import {
  canCancel,
  canDeleteQueueFiles,
  canPauseQueueItem,
  canResumeQueueItem,
  canRetry,
} from '../../api/queue';
import { isInFlight } from './queueRowState';
import type { QueueRowAction, QueueRowKind, QueueRowState } from './queueRowState';

/**
 * What each row kind may draw (plan §2.2, the table `tv/episode/actions.ts` proved).
 *
 * The row renders whatever this module grants and nothing else, so the markup cannot grow a button
 * the state does not own, and two call sites cannot disagree about the same download. The grant is
 * still filtered by the api's own predicates — `canPauseQueueItem`, `canDeleteQueueFiles` and
 * friends — because a kind is a screen word while those are the wire contract. `files` is
 * information, not an action: it stays reachable on a settled row (T9.20) and its disabled state
 * (busy, no infohash) is a property of the button, not of the row.
 */

type ActionSet = readonly QueueRowAction[];

/**
 * The kinds and the verbs they can possibly own. `failed` is deliberately generous: it is both a
 * download that gave up (`retry`, payload cleanup) and a preparation the player refused while the
 * item is still `published`/`downloading` (cancel, pause) — the predicates below pick one.
 */
export const QUEUE_ROW_GRANTS: Readonly<Record<QueueRowKind, ActionSet>> = Object.freeze({
  // Names a torrent the client has not started: it can still be called off, paused, inspected.
  queued: ['cancel', 'pause', 'files'],
  // The player is still accepting the torrent: same in-flight verbs, and watchable while it lands.
  preparing: ['play', 'cancel', 'pause', 'files'],
  // The client holds it in its download queue: jump to the front, or drop it from the queue.
  waiting: ['jump', 'removeQueue', 'files'],
  downloading: ['play', 'cancel', 'pause', 'files'],
  // The pause marker on an in-flight row: pause is gone, resume takes its place.
  paused: ['play', 'cancel', 'resume', 'files'],
  // Bytes landed, importer placing: past the point of cancelling.
  importing: ['play', 'files'],
  // Placed: watch it, inspect it, clean the payload — with or without its library file (T0.3).
  imported: ['play', 'files', 'deleteFiles'],
  files_removed: ['play', 'files', 'deleteFiles'],
  failed: ['retry', 'cancel', 'pause', 'files', 'deleteFiles'],
  cancelled: ['files', 'deleteFiles'],
  swapped: ['files', 'deleteFiles'],
});

/** The row names a torrent *and* has video behind it: in flight, being placed, or already placed. */
const playable = (row: QueueRowState): boolean =>
  row.infoHash !== null &&
  (isInFlight(row.item.state) || row.item.state === 'importing' || row.item.state === 'imported');

/**
 * The api's answer for one verb on this row. `files` and `history` are screen facts (the handler
 * was passed, the row swapped); everything else asks `api/queue.ts`, the same predicates the page
 * uses, never a copy of them.
 */
const allowed = (row: QueueRowState, action: QueueRowAction): boolean => {
  switch (action) {
    case 'play':
      return playable(row);
    case 'history':
      return row.swapped;
    case 'retry':
      return canRetry(row.item.state);
    case 'files':
      return row.offers.files === true;
    case 'pause':
      // A player-side download is refused by the api: hide the button instead of offering it (T43).
      return (
        row.offers.pause === true && row.offers.playerSide !== true && canPauseQueueItem(row.item)
      );
    case 'resume':
      return row.offers.resume === true && canResumeQueueItem(row.item);
    case 'cancel':
      return canCancel(row.item.state);
    case 'jump':
      // Only a waiting row with a torrent to name to the client can be moved to the front.
      return row.waiting && row.infoHash !== null;
    case 'removeQueue':
      // Remove-from-queue is the existing cancel: the same in-flight states, no new route.
      return canCancel(row.item.state);
    case 'deleteFiles':
      return (
        row.offers.deleteFiles === true &&
        row.offers.playerSide !== true &&
        canDeleteQueueFiles(row.item, row.offers.importMode)
      );
  }
};

/** The verbs of one row, kind first and predicate second — the only place a permission is decided. */
export function actionsFor(row: QueueRowState): ActionSet {
  const granted = QUEUE_ROW_GRANTS[row.kind].filter((action) => allowed(row, action));
  // A swapped chain keeps its history reachable whatever the row is doing now (T28.4).
  return row.swapped ? [...granted, 'history'] : granted;
}

/** Whether one verb is allowed — the same table, never a second predicate. */
export function allows(row: QueueRowState, action: QueueRowAction): boolean {
  return actionsFor(row).includes(action);
}
