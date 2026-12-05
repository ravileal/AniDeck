import { playerSrc } from '../../api/playback';
import { isMoving } from '../../api/transfer';
import type { TransferVerdict } from '../../api/transfer';
import type { PlaybackDTO } from '../../api/types';
import {
  episodeCode,
  episodeKey,
  episodeOrb,
  isUpcoming,
  LIBRARY_SEAL,
  progressLabel,
  progressPercent,
  subtitleSeal,
} from '../seriesNavigation';
import type { EpisodeOrb } from '../seriesNavigation';
import type { TvEpisode, TvEpisodeProgress } from '../tvSeriesApi';
import { actionsFor } from './actions';
import type { EpisodeCardAction } from './actions';
import { deriveEpisodeCardState } from './state';
import { stillNote } from './stillNote';
import type { EpisodeCardState, EpisodePlaybackAnswer, EpisodeRemovalFlags } from './state';

/**
 * One row of the season, as the still paints it — and the one place its card state is decided
 * (`docs/plans/episode-item-refactor.md`, onda 3).
 *
 * Why the row is a pure function: the screen used to compute the same row four times with
 * independent booleans (`playable`, `canWatchNow`, `downloadable`, `cancelItemId` plus a removal
 * condition), and the live TV showed what that produces — a deleted episode still `playable`, and
 * seven rows with no control at all. Here every one of those fields is a *reading* of the single
 * union in `state.ts` and of the action table in `actions.ts`; there is no second decision, so the
 * row cannot disagree with the card that renders it.
 *
 * The legacy fields (`playable`, `controls`, `cancelItemId`, `note`, …) stay because the TV ring,
 * the queue-percent join and the keyboard rules speak that vocabulary; they are derived, never
 * spelled out twice.
 */

/** The verbs a still can paint. `play` is the still's own OK, the others are its corners. */
export type EpisodeControl = 'play' | 'download' | 'cancel' | 'delete' | 'info' | 'monitor';

/** The old name of `EpisodeCardAction`, kept for the screen's imports. */
export type { EpisodeCardAction };
export { stillNote } from './stillNote';

/** One episode, as the list renders it. */
export interface TvEpisodeRow {
  key: string;
  code: string;
  title: string;
  season: number;
  number: number;
  episodeId: number | null;
  thumbUrl: string | null;
  /** The single source of truth of this row, as `deriveEpisodeCardState` answered it. */
  card: EpisodeCardState;
  /** `true` when the api's playback can be opened right now, **and** there is something behind it. */
  playable: boolean;
  /** The controls the still paints, in the old vocabulary: `play` + one corner verb + the trash. */
  controls: readonly EpisodeControl[];
  /** `true` when pressing OK starts `POST …/watch` (aired, known to the tracker, not playable yet). */
  canWatchNow: boolean;
  /** `true` when the row offers the `Baixar` corner: aired, known, and nothing in flight. */
  downloadable: boolean;
  /** `true` when this episode's `airDate` is still ahead of the device clock (`Em breve`). */
  upcoming: boolean;
  hasFile: boolean;
  /** The built player URL; `null` when there is nothing to open. */
  playerUrl: string | null;
  /** The api's answer this row was painted from, when one applies to its identity. */
  answer: PlaybackDTO | null;
  /** The api's progress row for this episode, verbatim (`null` when never started). */
  progress: TvEpisodeProgress | null;
  /** `assistido` / `faltam 12 min`, from the api's `progress` — spoken, never printed. */
  stateLabel: string | null;
  /** `queue_items.id` of the in-flight download the row can cancel, else `null`. */
  cancelItemId: string | null;
  /** 0–100 of the still's progress bar (the watched share). */
  percent: number | null;
  /** 0–100 of the download in flight, as the queue stream sampled it — `null` when nothing moves. */
  downloadPercent: number | null;
  orb: EpisodeOrb;
  seal: { label: string; tone: 'success' | 'warning' | 'neutral' } | null;
  /** What the still says when it has no verb to offer: the approved TV copy, or `null`. */
  note: string | null;
  /** `true` when the row is a synthetic release row the tracker holds no episode for. */
  synthetic: boolean;
}

/** The removal the screen owns for a row (T70), or `null` when it owns none. */
export type RowRemoval = EpisodeRemovalFlags | null;

export interface EpisodeRowOptions {
  removal?: RowRemoval;
  /** The queue stream's last sample for this episode, 0–100. */
  downloadPercent?: number | null;
  /**
   * The download client's verdict for this episode's torrent. The card's sentence and its ring read
   * it; without it the row says "sem confirmação" instead of claiming a download.
   */
  transfer?: TransferVerdict | null;
}

/**
 * The state union's view of an episode: a structural subset, so a field the api adds never has to
 * be threaded through here.
 */
const cardEpisodeOf = (episode: TvEpisode) => ({
  id: episode.id,
  aired: episode.aired === true,
  airDate: episode.airDate,
  monitored: episode.monitored === true,
  hasFile: episode.hasFile === true,
  download: episode.download ?? null,
  progress: episode.progress,
});

/**
 * The api's answer, reduced to what decides playability.
 *
 * One reduction is deliberate: for a **persisted** episode the `no_release` sentence is not turned
 * into `unavailable`. The approved rule on the live TV is that a row with no file and no download
 * offers `Baixar` — the indexers answering `no_release` once is a fact about that attempt, not a
 * property of an episode the tracker holds, and the viewer must be able to ask again. `unavailable`
 * is left for rows the screen cannot download at all (the synthetic ones, no id).
 */
const answerOf = (
  episode: TvEpisode,
  playback: PlaybackDTO | null,
): EpisodePlaybackAnswer | null => {
  if (playback === null) return null;
  const reason = playback.reason ?? null;
  const kept = reason === 'no_release' && episode.id !== null ? null : reason;
  return { enabled: playback.enabled === true, mode: playback.mode, reason: kept };
};

/** The union's grants, in the still's vocabulary. */
const controlsOf = (state: EpisodeCardState): EpisodeControl[] => {
  const granted = actionsFor(state);
  const controls: EpisodeControl[] = [];
  if (granted.includes('play')) controls.push('play');
  if (granted.includes('cancel')) controls.push('cancel');
  else if (granted.includes('download')) controls.push('download');
  if (granted.includes('info')) controls.push('info');
  if (granted.includes('delete')) controls.push('delete');
  // `retry` is not a corner any more (the card's own OK is the retry), so it adds nothing here.
  if (granted.includes('monitor')) controls.push('monitor');
  return controls;
};
/**
 * The still's seal, as a reading of the resolved state (T84 §1).
 *
 * It used to be read from the api's raw `hasFile`, which is how 133 rows of one measured load
 * printed the success badge `pronto para assistir` **directly above** "O arquivo deste episódio não
 * está mais no disco.": the api still claimed a file the player had already answered `file_missing`
 * for. A badge is a statement about what the row offers, so it comes from the same union the
 * sentence does:
 *
 * - `downloaded` — the file is on disk *and* the player proved it opens it: the success badge.
 * - `unanswered` — the file is on disk and nobody has answered yet. That is not a failure (T83 §1),
 *   so the row keeps the badge it always had; the absence of an answer is not a denial.
 * - `preparing`/`downloading` — no file of its own yet: only a stream that really plays carries a
 *   seal (`ao vivo`).
 * - every other kind (a negative answer, a removal, a date, nothing to watch) carries none: the
 *   row's own sentence is the whole truth there.
 */
const sealOf = (
  state: EpisodeCardState,
  playable: boolean,
  subtitle: PlaybackDTO['subtitle']['state'] | null,
): { label: string; tone: 'success' | 'warning' | 'neutral' } | null => {
  switch (state.kind) {
    case 'downloaded':
    case 'unanswered':
      return LIBRARY_SEAL;
    case 'preparing':
    case 'downloading':
      return playable ? subtitleSeal(subtitle) : null;
    default:
      return null;
  }
};

/** The row's visible name: the api's own title, or `Episódio N` when it has none. */
const rowTitleOf = (episode: TvEpisode): string => {
  const title = episode.title === null ? '' : episode.title.trim();
  return title === '' ? `Episódio ${episode.number}` : title;
};

/** Everything the row paints that is a *reading* of its union state and of the api's answer. */
interface RowFacts {
  controls: EpisodeControl[];
  playable: boolean;
  upcoming: boolean;
  actionable: boolean;
  playerUrl: string | null;
  stateLabel: string | null;
  cancelItemId: string | null;
  percent: number | null;
  downloadPercent: number | null;
}

const rowFactsOf = ({
  episode,
  state,
  playback,
  options,
  now,
}: {
  episode: TvEpisode;
  state: EpisodeCardState;
  playback: PlaybackDTO | null;
  options: EpisodeRowOptions;
  now: number;
}): RowFacts => {
  const controls = controlsOf(state);
  const playable = controls.includes('play');
  const cancelable = controls.includes('cancel');
  const download = episode.download ?? null;
  const upcoming = isUpcoming(episode.airDate, now);
  // Onda 0's own definition: the row is actionable when it is aired, known and not playable. It is a
  // fact about the episode, not about which corner happens to be painted (`Cancelar` wins it).
  const actionable = !playable && episode.aired === true && episode.id !== null && !upcoming;

  return {
    controls,
    playable,
    upcoming,
    actionable,
    // No answer yet (T83 §1): the row may grant `play`, but there is no URL to build from nothing.
    playerUrl: playable && playback !== null ? playerSrc(playback) : null,
    stateLabel: playable ? progressLabel(episode.progress) : null,
    cancelItemId: cancelable && download !== null ? download.queueItemId : null,
    percent: playable ? progressPercent(episode.progress) : null,
    // The ring is the download's only while bytes really move: a stalled row keeps its circle.
    downloadPercent:
      options.transfer !== null && options.transfer !== undefined && !isMoving(options.transfer)
        ? null
        : (options.downloadPercent ?? null),
  };
};

/**
 * The row of one episode.
 *
 * `playback` must already be the answer that applies to **this** identity (see
 * `episodePlayback.ts`); a stale answer that the caller failed to drop can no longer paint a
 * playable row, because `downloaded` requires the file and an in-flight row requires a live answer.
 */
export function episodeRow(
  episode: TvEpisode,
  playback: PlaybackDTO | null,
  now: number = Date.now(),
  options: EpisodeRowOptions = {},
): TvEpisodeRow {
  const state = deriveEpisodeCardState({
    episode: cardEpisodeOf(episode),
    playback: answerOf(episode, playback),
    removal: options.removal ?? null,
    downloadPercent: options.downloadPercent ?? null,
    transfer: options.transfer ?? null,
    now,
  });
  const facts = rowFactsOf({ episode, state, playback, options, now });

  return {
    key: episodeKey(episode),
    code: episodeCode(episode.season, episode.number),
    title: rowTitleOf(episode),
    season: episode.season,
    number: episode.number,
    episodeId: episode.id,
    thumbUrl: episode.thumbUrl,
    card: state,
    playable: facts.playable,
    controls: facts.controls,
    canWatchNow: facts.actionable,
    downloadable: facts.actionable,
    upcoming: facts.upcoming,
    hasFile: episode.hasFile === true,
    playerUrl: facts.playerUrl,
    answer: playback,
    progress: episode.progress,
    stateLabel: facts.stateLabel,
    cancelItemId: facts.cancelItemId,
    percent: facts.percent,
    downloadPercent: facts.downloadPercent,
    orb: episodeOrb({ airDate: episode.airDate, progress: episode.progress, now }),
    // T46 §2 + T84 §1: the badge is the union's, not the api's `hasFile` — see `sealOf`.
    seal: sealOf(state, facts.playable, playback?.subtitle?.state ?? null),
    note: stillNote(state, episode, playback),
    synthetic: episode.synthetic === true,
  };
}
