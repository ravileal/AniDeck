import type { TransferKind } from '../../../../api/transfer';
import type { EpisodeCardState } from '../../state';
import type { EpisodeCardFocus } from '../types';

/**
 * The one flattened action state of an episode card (T1, tv-action-service plan).
 *
 * The card used to be read as kind × focus (confirming, armed, pending per verb), and every screen
 * re-derived the same combination. This object is that combination, already resolved: one
 * discriminating `state` plus the episode's own data, so the fixed table in
 * `media-item/double-button/stateActionConfig.ts` can answer "what may be pressed here" by lookup
 * instead of by a fresh predicate per screen.
 *
 * `playable`/`cancelable`/`monitored`/`percent`/`transferKind` describe the underlying
 * `EpisodeCardState` (they are facts about the episode); whether a slot may be pressed is the
 * table's business — narrowed in `preparing`/`downloading` by `playable`/`cancelable`, exactly as
 * `actionsFor` already narrowed them. Pure: no React, no fetch, no clock.
 */
export const EPISODE_ACTION_STATES = [
  'upcoming',
  'unavailable',
  'missing',
  'download-pending',
  'preparing',
  'downloading',
  'cancel-confirming',
  'cancel-pending',
  'downloaded',
  'unanswered',
  'delete-armed',
  'failed',
  /** A failure with a real file on disk: the corner is the trash, not the info (S8.1). */
  'failed-with-file',
  /** The same row while the trash's second press is armed. */
  'failed-delete-armed',
  'removing',
  'monitor-pending',
  'watch-pending',
] as const;

export type EpisodeActionStateName = (typeof EPISODE_ACTION_STATES)[number];

export interface EpisodeActionState {
  state: EpisodeActionStateName;
  key: string;
  code: string;
  title: string;
  seriesTitle?: string;
  /** 0–100 of the download, or `null` where there is no download share to speak of. */
  percent: number | null;
  transferKind?: TransferKind;
  /**
   * The download client's own share (`transfer.percent`), kept apart from the queue `percent`
   * because the status tag's evidence is judged from the sample alone (`statusTag.ts`): a queue
   * percent with no sample never prints `baixando N%`.
   */
  transferPercent?: number | null;
  playable: boolean;
  cancelable: boolean;
  monitored: boolean;
  /** The last monitor press failed — the monitor corner wears the danger tone (`corners.tsx`). */
  monitorError: boolean;
  /** The failure code (`failed`) or the absence code (`unavailable`), when the kind carries one. */
  reason?: string;
  /**
   * Whether the failed episode really has a file on disk (S8.1). Read from the card's own `hasFile`
   * in `dataOf` and used by the evaluator through `allows` — never a second permission predicate.
   */
  hasFile?: boolean;
  /**
   * The kind the state was derived from, kept so a derived state can still speak for its origin
   * (a `watch-pending` row wears its origin's tag and orb). Contract: `watch-pending` is only
   * valid when built via `deriveActionState`, which always fills `origin`; a hand-built
   * `watch-pending` without one falls back to the table's base tag/orb in `getCardConfig`.
   */
  origin?: EpisodeCardState['kind'];
  /** Where the ring stands, as the screen resolved it — paints the `data-*-focused` markers. */
  subfocus?: EpisodeCardFocus['subfocus'];
}

export interface DeriveActionStateInput {
  card: EpisodeCardState;
  focus?: EpisodeCardFocus;
  key: string;
  code: string;
  title: string;
  seriesTitle?: string;
}

/** The episode's own facts, read off the card kind once, before any focus overlay is applied. */
function dataOf(
  card: EpisodeCardState,
): Omit<
  EpisodeActionState,
  'state' | 'key' | 'code' | 'title' | 'seriesTitle' | 'origin' | 'monitorError' | 'subfocus'
> {
  switch (card.kind) {
    case 'upcoming':
      return {
        percent: null,
        playable: false,
        cancelable: false,
        monitored: card.monitored === true,
      };
    case 'unavailable':
      return {
        percent: null,
        playable: false,
        cancelable: false,
        monitored: false,
        reason: card.reason,
      };
    case 'missing':
      return { percent: null, playable: false, cancelable: false, monitored: false };
    case 'unanswered':
      // Spec 58: neutral verification/retry row — never playable, never success.
      return { percent: null, playable: false, cancelable: false, monitored: false };
    case 'preparing':
      return {
        percent: null,
        playable: card.playable === true,
        cancelable: true,
        monitored: false,
      };
    case 'downloading':
      return {
        percent: card.percent,
        transferKind: card.transfer.kind,
        transferPercent: card.transfer.percent,
        playable: card.playable === true,
        cancelable: card.cancelable === true,
        monitored: false,
      };
    case 'downloaded':
      return { percent: null, playable: true, cancelable: false, monitored: false };
    case 'removing':
      return { percent: null, playable: false, cancelable: false, monitored: false };
    case 'failed':
      return {
        percent: null,
        playable: false,
        cancelable: false,
        monitored: false,
        reason: card.reason,
        hasFile: card.hasFile === true,
      };
  }
}

/**
 * Folds `EpisodeCardState` + `EpisodeCardFocus` into the single action state.
 *
 * Precedence, in the plan's order: the removal owns the card; a failure speaks for itself; a watch
 * already in flight outranks the question a cancel is asking; an in-flight verb wait outranks a
 * stale confirming question; then the confirming question; the armed trash; and finally the kind
 * itself. A wait only counts while it is actually waiting (`queuing`/`waiting`) — an `error` or
 * `none` pending is the past press settling, not a row in flight, so it falls through to the kind.
 */
/** Whether a press is still in flight — an `error`/`none` pending is a settled press, not a wait. */
export const isWaiting = (focus: EpisodeCardFocus): boolean =>
  focus.pending === 'queuing' || focus.pending === 'waiting';

/** A watch already in flight outranks every other overlay except removal and failure. */
function watchPendingState(focus: EpisodeCardFocus): EpisodeActionStateName | null {
  return isWaiting(focus) && focus.pendingAction === 'watch' ? 'watch-pending' : null;
}

/** Each verb's own wait, named by the verb that produced it. */
function verbPendingState(focus: EpisodeCardFocus): EpisodeActionStateName | null {
  if (!isWaiting(focus)) return null;
  switch (focus.pendingAction) {
    case 'cancel':
      return 'cancel-pending';
    case 'download':
      return 'download-pending';
    case 'monitor':
      return 'monitor-pending';
    default:
      return null;
  }
}

export function deriveActionState(input: DeriveActionStateInput): EpisodeActionState {
  const { card, focus = {}, key, code, title, seriesTitle } = input;
  const watchPending = watchPendingState(focus);
  const verbPending = verbPendingState(focus);

  let state: EpisodeActionStateName;
  if (card.kind === 'removing' || focus.removing === true) state = 'removing';
  // A failure speaks for itself, but a failure with a file still honours the trash's armed window —
  // otherwise the second press could never reach the delete handler (S8.1).
  else if (card.kind === 'failed') {
    if (card.hasFile === true)
      state = focus.armed === true ? 'failed-delete-armed' : 'failed-with-file';
    else state = 'failed';
  } else if (watchPending !== null) state = watchPending;
  else if (verbPending !== null) state = verbPending;
  else if (focus.confirming === true) state = 'cancel-confirming';
  else if (focus.armed === true) state = 'delete-armed';
  else state = card.kind;

  const derived: EpisodeActionState = {
    state,
    key,
    code,
    title,
    ...(seriesTitle === undefined ? {} : { seriesTitle }),
    ...dataOf(card),
    origin: card.kind,
    monitorError: focus.pending === 'error' && focus.pendingAction === 'monitor',
    subfocus: focus.subfocus ?? null,
  };
  return derived;
}
