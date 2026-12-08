/**
 * The vocabulary the play/watch flow derives its rules from.
 *
 * Two lists used to be written by hand in four modules and had already drifted. They answer
 * different questions and are named after the question, not after how they look:
 *
 * - `LIVE_DOWNLOAD_STATES` — the download is still on its way, so an episode with no file may be
 *   played while the bytes land. `importing` belongs here: the bytes are all here, the importer has
 *   not placed the file yet.
 * - `GRAB_ACTIVE_STATES` — the release still occupies a queue row, so a second grab is refused.
 *   `importing` is deliberately absent: the row that imported a file stays behind after a delete,
 *   and treating it as "already queued" made a re-download impossible (T53).
 */
import type { QueueState } from './queue-state.js';

export const LIVE_DOWNLOAD_STATES = [
  'queued',
  'published',
  'downloading',
  'importing',
] as const satisfies readonly QueueState[];

export type LiveDownloadState = (typeof LIVE_DOWNLOAD_STATES)[number];

export const isLiveDownloadState = (state: unknown): boolean =>
  typeof state === 'string' && (LIVE_DOWNLOAD_STATES as readonly string[]).includes(state);

export const GRAB_ACTIVE_STATES = [
  'queued',
  'published',
  'downloading',
] as const satisfies readonly QueueState[];

export type GrabActiveState = (typeof GRAB_ACTIVE_STATES)[number];

export const isGrabActiveState = (state: unknown): boolean =>
  typeof state === 'string' && (GRAB_ACTIVE_STATES as readonly string[]).includes(state);

/** The two facts a playback answer carries about whether something can be opened. */
export interface PlaybackVerdict {
  readonly enabled: boolean;
  readonly mode: 'live' | 'file' | 'none';
}

/** "There is something to open": the flag and a mode that names a stream, in every consumer. */
export const isPlayableAnswer = (answer: PlaybackVerdict | null): answer is PlaybackVerdict =>
  answer !== null && answer.enabled === true && answer.mode !== 'none';

/**
 * Whether an episode can be opened **now**.
 *
 * A `file` answer for a fileless row is the stale answer the card used to paint as playable after a
 * delete (`imported` with no file): only `live` can carry an episode whose file has not landed.
 */
export const isWatchableNow = (hasFile: boolean, answer: PlaybackVerdict | null): boolean =>
  isPlayableAnswer(answer) && (hasFile || answer.mode === 'live');
