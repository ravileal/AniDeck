import { playerSrc } from '../../api/playback';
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
import { failureCopy } from './copy';
import type { EpisodeCardAction } from './actions';
import { deriveEpisodeCardState } from './state';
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

/** The verbs a still can paint. `play` is the still's own OK, the other three are its corners. */
export type EpisodeControl = 'play' | 'download' | 'cancel' | 'delete';

/** The old name of `EpisodeCardAction`, kept for the screen's imports. */
export type { EpisodeCardAction };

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
}

/**
 * The state union's view of an episode: a structural subset, so a field the api adds never has to
 * be threaded through here.
 */
const cardEpisodeOf = (episode: TvEpisode) => ({
  id: episode.id,
  aired: episode.aired === true,
  airDate: episode.airDate,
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

/**
 * The still's sentence, in the words the TV already approved (Onda 0), derived from the union.
 *
 * `null` where the still deliberately prints nothing: a downloaded row is described by its circle,
 * a row the removal owns by its band, and a file nobody has answered for yet by nothing at all —
 * the reviewer's `Falhou: player_unavailable` came from this function inventing a verdict.
 *
 * Two rules the reviewed bundle broke:
 *
 * - **A failure prints a sentence, never a code** (T83 §4): `Falhou: player_unavailable` became
 *   "O player não conseguiu abrir este episódio.", and the code itself only travels as `data-*`.
 * - **An in-flight row always says it is downloading** (T83 §5): the note used to be suppressed as
 *   soon as play was offered, so two rows of the same state read differently on the same screen.
 */
export function stillNote(
  state: EpisodeCardState,
  episode: Pick<TvEpisode, 'id'>,
  playback: PlaybackDTO | null,
): string | null {
  switch (state.kind) {
    case 'upcoming':
      // The one sentence of a row that has not aired, date included (T83 §2).
      return state.note;
    case 'downloaded':
    case 'removing':
    case 'unanswered':
      return null;
    case 'unavailable':
      return playback?.reason?.trim() || 'sem arquivo';
    case 'missing':
      // The still's own hint: OK on a known episode is "assistir enquanto baixa".
      return episode.id === null
        ? playback?.reason?.trim() || 'sem arquivo'
        : 'Assistir enquanto baixa';
    case 'preparing':
    case 'downloading':
      // Whether or not the row can be watched while it lands, it is still downloading.
      return 'Baixando…';
    case 'failed':
      return failureCopy(state.reason);
  }
}

/** The union's grants, in the still's vocabulary. `retry` shares the action corner with `download`. */
const controlsOf = (state: EpisodeCardState): EpisodeControl[] => {
  const granted = actionsFor(state);
  const controls: EpisodeControl[] = [];
  if (granted.includes('play')) controls.push('play');
  if (granted.includes('cancel')) controls.push('cancel');
  else if (granted.includes('download') || granted.includes('retry')) controls.push('download');
  if (granted.includes('delete')) controls.push('delete');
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
  const hasFile = episode.hasFile === true;
  const answer = answerOf(episode, playback);
  const state = deriveEpisodeCardState({
    episode: cardEpisodeOf(episode),
    playback: answer,
    removal: options.removal ?? null,
    downloadPercent: options.downloadPercent ?? null,
    now,
  });

  const controls = controlsOf(state);
  const playable = controls.includes('play');
  const cancelable = controls.includes('cancel');
  const download = episode.download ?? null;
  const upcoming = isUpcoming(episode.airDate, now);
  const aired = episode.aired === true;
  const known = episode.id !== null;

  return {
    key: episodeKey(episode),
    code: episodeCode(episode.season, episode.number),
    title:
      episode.title === null || episode.title.trim() === ''
        ? `Episódio ${episode.number}`
        : episode.title.trim(),
    season: episode.season,
    number: episode.number,
    episodeId: episode.id,
    thumbUrl: episode.thumbUrl,
    card: state,
    playable,
    controls,
    canWatchNow: !playable && aired && known && !upcoming,
    // Onda 0's own definition: the row is actionable when it is aired, known and not playable. It is
    // a fact about the episode, not about which corner happens to be painted (`Cancelar` wins it).
    downloadable: !playable && aired && known && !upcoming,
    upcoming,
    hasFile,
    // No answer yet (T83 §1): the row may grant `play`, but there is no URL to build from nothing.
    playerUrl: playable && playback !== null ? playerSrc(playback) : null,
    answer: playback,
    progress: episode.progress,
    stateLabel: playable ? progressLabel(episode.progress) : null,
    cancelItemId: cancelable && download !== null ? download.queueItemId : null,
    percent: playable ? progressPercent(episode.progress) : null,
    downloadPercent: options.downloadPercent ?? null,
    orb: episodeOrb({ airDate: episode.airDate, progress: episode.progress, now }),
    // T46 §2 + T84 §1: the badge is the union's, not the api's `hasFile` — see `sealOf`.
    seal: sealOf(state, playable, playback?.subtitle?.state ?? null),
    note: stillNote(state, episode, playback),
    synthetic: episode.synthetic === true,
  };
}
