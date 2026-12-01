import { isEpisodeWatched } from '../../api/series';
import type { EpisodeDTO, EpisodeStatus } from '../../api/types';
import { playerFailureReason } from './episodeStatus';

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
  'downloading',
  'failed',
  'grab',
  'quiet',
] as const;

export type EpisodeCellKind = (typeof EPISODE_CELL_KINDS)[number];

/** The row's state verb. `none` means the trash/watched/monitor icons are the whole cell. */
export const EPISODE_PRIMARY_VERBS = ['none', 'grab', 'retryPrepare', 'cancel', 'retry'] as const;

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
  /** Download share for the play button's filled border (T64). */
  progressPercent: number | null;
}

export interface EpisodeActionsState {
  kind: EpisodeCellKind;
  episode: EpisodeDTO;
  code: string;
  seriesTitle: string;
  watched: boolean;
  /** Another row's write is in flight (the row's own busy state is `busy`). */
  disabled: boolean;
  /** Every verb but the trash is dead while another row writes or this one is being removed. */
  locked: boolean;
  busy: boolean;
  removing: boolean;
  armed: boolean;
  /** `▶ Assistir`, when the api says there is something to play. */
  play: { id: number; title: string; code: string; progressPercent: number | null } | null;
  /** The row's one state verb — from the table, never from a second condition. */
  primary: EpisodePrimaryVerb;
  /** A synthetic row has no id: it cannot be watched, monitored or marked. */
  identified: boolean;
  /** T47: the player's own sentence, for the badge-like tooltips. */
  hint: string | null;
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
    downloading: 'cancel',
    failed: 'retry',
    grab: 'grab',
    quiet: 'none',
  },
);

const kindOf = (episode: EpisodeDTO, finished: boolean, removed: boolean): EpisodeCellKind => {
  if (removed) return 'removed';
  if (prepareFailed(episode)) return 'preparation-failed';
  if (episode.hasFile) return 'file';
  if (episode.id === null) return 'synthetic';
  const kind = STATUS_KIND[episode.status];
  // An aired `upcoming`/`untracked` row (or any row of a closed series) is a download to make,
  // exactly as a `ready` row is (T26.3/T27).
  return kind === 'quiet' && (episode.aired === true || finished) ? 'grab' : kind;
};

/**
 * `▶ Assistir` leads the cell for a row that has something to play: an imported file or a download
 * in flight. A failed preparation is not playable — the api would answer `enabled:false` anyway —
 * and a row with no id has nothing to open (T36/T45/T47).
 */
const playOf = (
  episode: EpisodeDTO,
  seriesTitle: string,
  code: string,
  progressPercent: number | null,
): EpisodeActionsState['play'] => {
  if (episode.id === null) return null;
  if (prepareFailed(episode)) return null;
  if (!episode.hasFile && episode.status !== 'downloading') return null;
  return {
    id: episode.id,
    title: `${seriesTitle} ${code}`.trim(),
    code,
    progressPercent: episode.status === 'downloading' ? progressPercent : null,
  };
};

export function deriveEpisodeActionsState(input: EpisodeActionsInput): EpisodeActionsState {
  const { episode, code, seriesTitle } = input;
  const kind = kindOf(episode, input.finished, input.removed);
  return {
    kind,
    episode,
    code,
    seriesTitle,
    watched: isEpisodeWatched(episode),
    disabled: input.disabled,
    locked: input.disabled || input.removing,
    busy: input.busy,
    removing: input.removing,
    armed: input.armed,
    play: playOf(episode, seriesTitle, code, input.progressPercent),
    primary: EPISODE_PRIMARY[kind],
    identified: episode.id !== null,
    hint: playerFailureReason(episode.playback?.reason),
  };
}
