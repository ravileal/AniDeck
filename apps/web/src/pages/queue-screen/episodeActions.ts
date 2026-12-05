import { isEpisodeWatched } from '../../api/series';
import { isWaitingInQueue } from '../../api/transfer';
import type { TransferVerdict } from '../../api/transfer';
import type { EpisodeDTO, EpisodeStatus } from '../../api/types';
import { playerFailureReason } from './episodeStatus';
import { failureOf, playOf } from './episodeCellSlots';
import type { EpisodeFailureSlot, EpisodePlaySlot } from './episodeCellSlots';

/**
 * The one state the episode row's `Ação` cell renders (the pattern `tv/episode/state.ts` proved).
 *
 * The cell used to answer the same question five times inside a 264-line function — cyclomatic 35 —
 * with a `watch` ternary, a four-branch primary verb in an IIFE, a `removed` early return and three
 * `hasFile`/`id` checks around the icons. Here the row is one `kind`; `EPISODE_PRIMARY` says which
 * verb that kind owns, and the component renders that verb and nothing else. A synthetic row (no
 * id) cannot grow a monitor button, and a preparation failure cannot fall through to `Baixar`.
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

export interface EpisodeActionsInput {
  episode: EpisodeDTO;
  code: string;
  seriesTitle: string;
  /** The series already ended: no row of it waits for the calendar (T27). */
  finished: boolean;
  /** Another row has an action in flight. */
  disabled: boolean;
  /** This row has an action in flight. */
  busy: boolean;
  /** This row's `DELETE …/file` is in flight (T64): the row stays put and nothing answers. */
  removing: boolean;
  /** The file is gone and the undo window is open: the mark is the whole cell (T54/T68). */
  removed: boolean;
  /** The trash is armed: the first press asked, the second one deletes (T64). */
  armed: boolean;
  /** The client's own verdict (`transferOf`); the only proof the download is waiting in its queue. */
  transfer: TransferVerdict | null;
}

export interface EpisodeActionsState {
  kind: EpisodeCellKind;
  episode: EpisodeDTO;
  code: string;
  seriesTitle: string;
  watched: boolean;
  /** Another row's write is in flight (the row's own busy state is `busy`). */
  disabled: boolean;
  /** Every verb is dead while another row writes, this one writes, or its file is being removed. */
  locked: boolean;
  busy: boolean;
  removing: boolean;
  armed: boolean;
  /**
   * `▶ Assistir`, when the api says there is something to play (T36). `preparing` says the player
   * has not answered for this row yet: the button draws the turning border and no words (T85).
   */
  play: EpisodePlaySlot | null;
  /** The row's one state verb — from the table, never from a second condition. */
  primary: EpisodePrimaryVerb;
  /** A synthetic row has no id: it cannot be watched, monitored or marked. */
  identified: boolean;
  /** T47: the player's own sentence, for the badge-like tooltips. */
  hint: string | null;
  /**
   * T85: the row failed, and the api's own reason behind it (`null` when it sent none). Where the
   * play button would sit, a failure now shows the **info** control that explains it; the download
   * slot already turned into `Tentar novamente` (`primary: 'retry'`).
   */
  failure: EpisodeFailureSlot | null;
  /** The download is waiting in the client's queue and was not jumped yet. */
  waiting: boolean;
}

/** T47: the file is in the library but the player could not open it — never "pronto". */
const prepareFailed = (episode: EpisodeDTO): boolean =>
  episode.playback?.state === 'player_unavailable';

/** The status axis, for the rows that have neither a file nor a preparation failure. */
const STATUS_KIND: Readonly<Record<EpisodeStatus, EpisodeCellKind>> = Object.freeze({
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
  },
);

/**
 * A `downloading` row the client holds in its queue (status 3, or the api's pre-client phase) and
 * that the user did not jump yet. A jumped row is no longer waiting: after the jump it is a normal
 * download again.
 */
const isWaitingDownload = (episode: EpisodeDTO, transfer: TransferVerdict | null): boolean =>
  episode.status === 'downloading' &&
  isWaitingInQueue(transfer) &&
  (episode.download?.jumpedAt ?? null) === null;

const kindOf = (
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
  const kind = STATUS_KIND[episode.status];
  // An aired `upcoming`/`untracked` row (or any row of a closed series) is a download to make,
  // exactly as a `ready` row is (T26.3/T27).
  return kind === 'quiet' && (episode.aired === true || finished) ? 'grab' : kind;
};

export function deriveEpisodeActionsState(input: EpisodeActionsInput): EpisodeActionsState {
  const { episode, code, seriesTitle } = input;
  const waiting = isWaitingDownload(episode, input.transfer);
  const kind = kindOf(episode, input.finished, input.removed, waiting);
  return {
    kind,
    episode: input.episode,
    code: input.code,
    seriesTitle: input.seriesTitle,
    watched: isEpisodeWatched(input.episode),
    disabled: input.disabled,
    locked: input.disabled || input.busy || input.removing,
    busy: input.busy,
    removing: input.removing,
    armed: input.armed,
    // A waiting download has nothing to watch: the player slot stays empty until the client starts
    // the torrent (the jump only changes the icons, never the bytes on disk).
    play: waiting ? null : playOf(episode, seriesTitle, code),
    primary: EPISODE_PRIMARY[kind],
    identified: episode.id !== null,
    hint: playerFailureReason(episode.playback?.reason),
    failure: failureOf(episode),
    waiting,
  };
}
