import { isWaitingInQueue } from '../../api/transfer';
import type { TransferVerdict } from '../../api/transfer';
import type { EpisodeDTO } from '../../api/types';

/**
 * Which kind one episode row is, and which verb that kind owns.
 *
 * Split out of `episodeActions.ts` because it is the *table*: the kinds, the status axis, the one
 * predicate for "waiting in the client's queue" and the one function that reads them. The state
 * union's shape and the derivation of the cell's flags stay in `episodeActions.ts`; nothing here
 * knows about React or about the component that renders the verb.
 */

/** What the row is, as the cell reads it. */
export const EPISODE_CELL_KINDS = [
  'removed',
  'preparation-failed',
  'file',
  'synthetic',
  'queued-download',
  'downloading',
  'failed',
  'grab',
  'quiet',
  // A `status` this build never learned: the row keeps its own controls and shows no state verb.
  'unknown',
] as const;

export type EpisodeCellKind = (typeof EPISODE_CELL_KINDS)[number];

/** The row's state verb. `none` means the trash/watched/monitor icons are the whole cell. */
export const EPISODE_PRIMARY_VERBS = [
  'none',
  'grab',
  'retryPrepare',
  'cancel',
  'retry',
  'jump',
] as const;

export type EpisodePrimaryVerb = (typeof EPISODE_PRIMARY_VERBS)[number];

/** T47: the file is in the library but the player could not open it — never "pronto". */
const prepareFailed = (episode: EpisodeDTO): boolean =>
  episode.playback?.state === 'player_unavailable';

/** The status axis, for the rows that have neither a file nor a preparation failure. */
const STATUS_KIND: Readonly<Record<string, EpisodeCellKind>> = Object.freeze({
  downloading: 'downloading',
  failed: 'failed',
  ready: 'grab',
  imported: 'grab',
  upcoming: 'quiet',
  untracked: 'quiet',
});

/** Which verb each kind owns. `quiet` is the future row: the stopwatch icon is its only control. */
export const EPISODE_PRIMARY: Readonly<Record<EpisodeCellKind, EpisodePrimaryVerb>> = Object.freeze(
  {
    removed: 'none',
    'preparation-failed': 'retryPrepare',
    // The trash below the row owns the delete, so the primary slot stays empty for a file (T44).
    file: 'none',
    synthetic: 'grab',
    // A waiting download offers the jump; after the jump it returns to `downloading`/`cancel`.
    'queued-download': 'jump',
    downloading: 'cancel',
    failed: 'retry',
    grab: 'grab',
    quiet: 'none',
    unknown: 'none',
  },
);

/**
 * A `downloading` row the client holds in its queue (status 3, or the api's pre-client phase) and
 * that the user did not jump yet. A jumped row is no longer waiting: after the jump it is a normal
 * download again.
 */
export const isWaitingDownload = (episode: EpisodeDTO, transfer: TransferVerdict | null): boolean =>
  episode.status === 'downloading' &&
  isWaitingInQueue(transfer) &&
  (episode.download?.jumpedAt ?? null) === null;

/** The row's kind for its status; a status this build does not know is `unknown`, never a crash. */
const statusKind = (status: string): EpisodeCellKind => STATUS_KIND[status] ?? 'unknown';

export const kindOf = (
  episode: EpisodeDTO,
  finished: boolean,
  removed: boolean,
  waiting: boolean,
): EpisodeCellKind => {
  if (removed) return 'removed';
  if (prepareFailed(episode)) return 'preparation-failed';
  if (episode.hasFile) return 'file';
  if (episode.id === null) return 'synthetic';
  if (waiting) return 'queued-download';
  const kind = statusKind(episode.status);
  // An aired `upcoming`/`untracked` row (or any row of a closed series) is a download to make,
  // exactly as a `ready` row is (T26.3/T27). `unknown` is not promoted: nobody can name that row's
  // state, so it is not a promise to grab.
  return kind === 'quiet' && (episode.aired === true || finished) ? 'grab' : kind;
};
