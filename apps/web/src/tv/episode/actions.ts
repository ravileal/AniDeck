import type { EpisodeCardKind, EpisodeCardState } from './state';

/**
 * The allowed actions per state, as data (plan §2.2) — the only place a permission is decided.
 *
 * The card renders whatever this table grants and nothing else, so a screen cannot grow a button the
 * state does not own. `retry` is its own verb, not a synonym of `play`: a `failed` row's control
 * means "try that episode again", a different request from opening a file the player proved.
 */

export const EPISODE_CARD_ACTION_LIST = [
  'play',
  'download',
  'cancel',
  'delete',
  'info',
  'retry',
  'monitor',
] as const;

export type EpisodeCardAction = (typeof EPISODE_CARD_ACTION_LIST)[number];

/** What a state grants. Read-only on purpose: the table is shared, the caller only reads it. */
export type EpisodeCardActionSet = readonly EpisodeCardAction[];

const NONE: EpisodeCardActionSet = Object.freeze([] as EpisodeCardAction[]);
const PLAY: EpisodeCardActionSet = Object.freeze(['play'] as EpisodeCardAction[]);
const DOWNLOAD: EpisodeCardActionSet = Object.freeze(['download'] as EpisodeCardAction[]);
const CANCEL: EpisodeCardActionSet = Object.freeze(['cancel'] as EpisodeCardAction[]);
const MONITOR: EpisodeCardActionSet = Object.freeze(['monitor'] as EpisodeCardAction[]);
const PLAY_CANCEL: EpisodeCardActionSet = Object.freeze(['play', 'cancel'] as EpisodeCardAction[]);
const PLAY_DELETE: EpisodeCardActionSet = Object.freeze(['play', 'delete'] as EpisodeCardAction[]);
/** Spec 58: an unverified file is neutral — re-verify (retry), or delete from disk. No play. */
const RETRY_DELETE: EpisodeCardActionSet = Object.freeze([
  'retry',
  'delete',
] as EpisodeCardAction[]);
/** A failure offers **two** controls: the card's own OK is the retry, the corner is the info. */
const INFO_RETRY: EpisodeCardActionSet = Object.freeze(['info', 'retry'] as EpisodeCardAction[]);
/**
 * A failure that owns a file adds the file's own verb (S8.1). The retry still re-reads the playback
 * answer — it is the card's own OK — but the trash is the only control that can free the file.
 */
const INFO_RETRY_DELETE: EpisodeCardActionSet = Object.freeze([
  'info',
  'retry',
  'delete',
] as EpisodeCardAction[]);

/**
 * One rule per kind. Most kinds grant a fixed set; the three whose fields change the answer
 * (`downloading`, `removing`, `failed`) narrow their own state instead of leaking a boolean to the
 * card.
 */
export const EPISODE_CARD_ACTIONS: Readonly<
  Record<EpisodeCardKind, (state: EpisodeCardState) => EpisodeCardActionSet>
> = Object.freeze({
  // Not aired: nothing to watch or grab, but the viewer may still opt in or out of the grab.
  upcoming: () => MONITOR,
  // Aired with nothing to grab: download would fail with the same answer again.
  unavailable: () => NONE,
  // The one action that leaves this state.
  missing: () => DOWNLOAD,
  /**
   * Spec 58: a file on disk not yet proven playable (`unverified`, or a failed/pending `/playback`
   * read). Neutral, never success: retry re-verifies playback and refreshes the verdict; delete
   * stays available for the file on disk. No play until ready + enabled:true.
   */
  unanswered: () => RETRY_DELETE,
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
  /**
   * T85: the removal owns the card and there is **nothing to press** — the notice is information,
   * not a second chance. A row that could undo would contradict the sentence it is showing.
   */
  removing: () => NONE,
  /**
   * A queue row that gave up offers the download that fixes it — `retry` and `download` are the same
   * `POST …/watch`, and two controls in one corner is a row that cannot be drawn.
   *
   * The failure is two controls plus, when the episode really has a file, the trash that frees it
   * (S8.1): the card's own OK is the retry (a file the player refused is re-read), and the single
   * small corner is the info that explains it — or the trash when the file is on disk. The verb is
   * decided here, from the state's own `hasFile`, never by a second predicate in a skin.
   */
  failed: (state) =>
    state.kind === 'failed' && state.hasFile === true ? INFO_RETRY_DELETE : INFO_RETRY,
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
