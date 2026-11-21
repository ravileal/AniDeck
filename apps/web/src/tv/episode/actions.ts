import type { EpisodeCardKind, EpisodeCardState } from './state';

/**
 * The allowed actions per state, as data (plan §2.2) — the only place a permission is decided.
 *
 * The card renders whatever this table grants and nothing else, so a screen cannot grow a button
 * the state does not own, and two screens cannot disagree about the same row. A component that
 * needs a boolean like `canDelete` is a component that will one day compute it differently; that is
 * how the live screen ended up with rows offering no control at all.
 *
 * `retry` is its own verb, not a synonym of `play`: a `failed` row's control means "try that
 * episode again", which is a different request from opening a file the player already proved.
 */

export const EPISODE_CARD_ACTION_LIST = [
  'play',
  'download',
  'cancel',
  'delete',
  'undo',
  'retry',
] as const;

export type EpisodeCardAction = (typeof EPISODE_CARD_ACTION_LIST)[number];

/** What a state grants. Read-only on purpose: the table is shared, the caller only reads it. */
export type EpisodeCardActionSet = readonly EpisodeCardAction[];

const NONE: EpisodeCardActionSet = Object.freeze([] as EpisodeCardAction[]);
const PLAY: EpisodeCardActionSet = Object.freeze(['play'] as EpisodeCardAction[]);
const DOWNLOAD: EpisodeCardActionSet = Object.freeze(['download'] as EpisodeCardAction[]);
const CANCEL: EpisodeCardActionSet = Object.freeze(['cancel'] as EpisodeCardAction[]);
const PLAY_CANCEL: EpisodeCardActionSet = Object.freeze(['play', 'cancel'] as EpisodeCardAction[]);
const PLAY_DELETE: EpisodeCardActionSet = Object.freeze(['play', 'delete'] as EpisodeCardAction[]);
const RETRY_DELETE: EpisodeCardActionSet = Object.freeze([
  'retry',
  'delete',
] as EpisodeCardAction[]);
const UNDO: EpisodeCardActionSet = Object.freeze(['undo'] as EpisodeCardAction[]);

/**
 * One rule per kind. Most kinds grant a fixed set; the three whose fields change the answer
 * (`downloading`, `removing`, `failed`) narrow their own state instead of leaking a boolean to the
 * card.
 */
export const EPISODE_CARD_ACTIONS: Readonly<
  Record<EpisodeCardKind, (state: EpisodeCardState) => EpisodeCardActionSet>
> = Object.freeze({
  // Not aired: nothing to do, the card prints the date.
  upcoming: () => NONE,
  // Aired with nothing to grab: download would fail with the same answer again.
  unavailable: () => NONE,
  // The one action that leaves this state.
  missing: () => DOWNLOAD,
  /**
   * A file nobody answered for yet (T83 §1): the file's own verbs, and no failure. `play` is honest
   * the moment the answer lands (the screen re-asks `/playback` when it is pressed before that), and
   * the trash is the approved rule for a file on disk.
   */
  unanswered: () => PLAY_DELETE,
  // Queued and not yet accepted by the player: it can still be called off, and it can be watched
  // while it lands when the player already serves it (`playable`, T64).
  preparing: (state) =>
    state.kind === 'preparing' && state.playable === true ? PLAY_CANCEL : CANCEL,
  // Watching while it downloads is the point (T64); cancelling is only legal while the queue says so.
  downloading: (state) => {
    if (state.kind !== 'downloading') return PLAY;
    const playable = state.playable === true;
    if (state.cancelable !== true) return playable ? PLAY : NONE;
    return playable ? PLAY_CANCEL : CANCEL;
  },
  // The file is the state: open it, or delete it in two presses.
  downloaded: () => PLAY_DELETE,
  // T70: the undo window is the only answer; while the delete is in flight, nothing is.
  removing: (state) => (state.kind === 'removing' && state.undoOpen === true ? UNDO : NONE),
  /**
   * A queue row that gave up offers the download that fixes it — `retry` and `download` are the same
   * `POST …/watch`, and two controls in one corner is a row that cannot be drawn.
   *
   * A file the player refuses is the other failure: there is nothing to download over it, so the
   * row keeps its **trash** (the file is on disk, and the approved rule is "file → Excluir") and
   * offers the retry that reads `/playback` again.
   */
  failed: (state) =>
    state.kind === 'failed' && state.retryable === true ? DOWNLOAD : RETRY_DELETE,
});

/** The granted actions of one state. */
export function actionsFor(state: EpisodeCardState): EpisodeCardActionSet {
  const rule = EPISODE_CARD_ACTIONS[state.kind];
  return rule(state);
}

/** Whether one verb is allowed on this state — the same table, never a second predicate. */
export function allows(state: EpisodeCardState, action: EpisodeCardAction): boolean {
  return actionsFor(state).includes(action);
}
