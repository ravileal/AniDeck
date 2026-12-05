import type { TransferVerdict } from '../../api/transfer';
import type { QueuePhase, QueueState } from '../../api/types';
import { upcomingNote } from './copy';

/**
 * The one state union the episode card renders (`docs/plans/episode-item-refactor.md` §2.1).
 *
 * The screen used to decide the same row four times with independent booleans, and two defects were
 * products of that: **a ghost playable row** (the playback answer was cached and never invalidated
 * when the episode lost its file, so a deleted episode still said `data-playable="true"` — here
 * `downloaded` needs `hasFile` *and* a playable answer), and **a row with zero controls** (every
 * member below has an allowed action or a reason, and the card prints the reason always).
 *
 * The module is pure: no React, no fetch, no DOM, no clock but the `now` the caller passes.
 */

/** Where playback stopped, as the api derives it (never recomputed here). */
export interface EpisodeProgress {
  positionSeconds: number;
  durationSeconds: number;
  watched: boolean;
}

/** `upcoming` — not aired; `unavailable` — aired, nothing to fetch; the rest speak for themselves. */
export { EPISODE_CARD_KINDS, type EpisodeCardKind } from './episodeKinds';

export type EpisodeCardState =
  /**
   * Not aired yet: no action, the date is the whole card. `note` is the sentence the card prints —
   * `Em breve · 27/11` — so no screen has to append a date or repeat the badge in the aria (T83 §2).
   */
  | { kind: 'upcoming'; airDate: string | null; note: string; monitored: boolean }
  /** Aired, but the tracker has nothing to fetch it from (no release, or a row it does not hold). */
  | { kind: 'unavailable'; reason: 'no_release' }
  /** Aired, no file, nothing in flight: the only thing to do is download. */
  | { kind: 'missing' }
  /**
   * A file on disk nobody has asked the player about yet (T83 §1).
   *
   * The absence of an answer is not a refusal: the reviewed bundle painted
   * `Falhou: player_unavailable` on every file row of a season while its reads were on the wire
   * (160 of 160 rows, 26–75 ms), and for as long as a failed read went unanswered (87 rows). This
   * member is the neutral row: the file's own verbs, and no sentence about the player at all.
   */
  | { kind: 'unanswered' }
  /**
   * A queue row the player has not accepted yet (T71). `note` is the api's sentence, when it has one,
   * and `playable` is the same fact `downloaded` gets from the file: an in-flight row is only
   * watchable when the player really serves it (`mode:"live"`, T64).
   */
  | { kind: 'preparing'; note?: string; playable: boolean }
  /**
   * Bytes moving, or the file being placed: `cancelable` is false once the queue is past that point.
   *
   * `transfer` is what the download client's own sample says (`transferOf`). The state alone never
   * proves a transfer — a `published` row can sit with no torrent in the client at all — so the
   * card's sentence comes from this verdict, never from the kind. `undetermined` when no sample was
   * available: "no evidence" must not print as "downloading".
   */
  | {
      kind: 'downloading';
      percent: number;
      cancelable: boolean;
      playable: boolean;
      transfer: TransferVerdict;
    }
  /** A file on disk the player proved it can open. `progress` is the api's row, verbatim. */
  | { kind: 'downloaded'; progress?: EpisodeProgress }
  /** The removal owns the card for its whole length (T70): write, proof, read and undo window. */
  | { kind: 'removing'; undoOpen: boolean; busy: boolean }
  /** Something broke. `retryable` says whether another download can change the outcome. */
  | { kind: 'failed'; reason: string; retryable: boolean };

/** The episode fields this derivation reads: a structural subset of `EpisodeDTO`/`TvEpisode`. */
export interface EpisodeCardEpisode {
  /** `null` for a synthetic row derived from releases — the tracker holds no row to download. */
  id: number | null;
  /** Api `isAired`. An api that predates the field sends `undefined`, read as "assume aired". */
  aired: boolean;
  /** The calendar date of the episode, as the api sends it (`null` when it has none). */
  airDate: string | null;
  /** Whether the tracker will grab this episode when it airs (`episodes.monitored`). */
  monitored: boolean;
  hasFile: boolean;
  /** The queue row covering this episode, when there is one (`EpisodeDownloadRefDTO`). */
  download?: EpisodeDownloadRef | null;
  progress?: EpisodeProgress | null;
}

/** The queue row as the card needs it: the derived phase plus the api's own failure sentences. */
export interface EpisodeDownloadRef {
  queueItemId: string;
  state: QueueState;
  /** The derived phase (T71); `null`/absent on an api that predates it — `state` answers then. */
  phase?: QueuePhase | null;
  /** Why the player's preparation failed (`player_unavailable`, …), when the phase is `failed`. */
  prepareError?: string | null;
  /** Why the download ended (T40), when the api carries it on the episode row. */
  lastError?: string | null;
}

/** The api's playback answer, reduced to the two facts that decide playability. */
export interface EpisodePlaybackAnswer {
  /** `false` is the api saying it cannot serve this at all. */
  enabled: boolean;
  /** `file` needs the library file on disk; `live` is playable while the torrent still downloads. */
  mode: 'live' | 'file' | 'none';
  /** Why there is nothing to play (`no_release`, `player_refused`, `file_missing`, …). */
  reason?: string | null;
}

/** The removal the screen currently owns for a card (T70). */
export interface EpisodeRemovalFlags {
  /** The write, the proof, the read that paints the answer *and* the undo window all wear this. */
  active: boolean;
  /** The undo window is open: `Desfazer` is the only control the card answers. */
  undoOpen?: boolean;
  /** The DELETE has not settled yet: nothing on the card is interactive. */
  busy?: boolean;
}

export interface EpisodeCardInput {
  episode: EpisodeCardEpisode;
  /** `null` when the api was not asked, or knows nothing: never treated as "playable". */
  playback: EpisodePlaybackAnswer | null;
  removal?: EpisodeRemovalFlags | null;
  /** Last sample of the queue stream for this episode's download, 0–100. */
  downloadPercent?: number | null;
  /**
   * The client's verdict for this episode's torrent (`transferOf`). Absent means nobody could judge
   * it, which the card reads as `undetermined` — never as proof of a download.
   */
  transfer?: TransferVerdict | null;
  /** A sentence the api sends with the current wait (T71's `Preparando o player…`). */
  note?: string | null;
  /** The device clock in ms — a parameter, so the calendar is testable. */
  now: number;
}

/** Why a row that is only described by its legacy `state` sits at the phase it sits at. */
const LEGACY_PHASE: Readonly<Record<QueueState, QueuePhase>> = Object.freeze({
  queued: 'queued',
  published: 'queued',
  downloading: 'downloading',
  importing: 'importing',
  imported: 'imported',
  failed: 'failed',
  cancelled: 'cancelled',
  swapped: 'swapped',
});

/** `true` when `airDate` is a parseable date still ahead of `now` — an absent date is not future. */
const isAheadOf = (airDate: string | null, now: number): boolean => {
  if (airDate === null) return false;
  const at = Date.parse(airDate);
  return Number.isFinite(at) && at > now;
};

/** The answer, when it is an answer at all: `enabled` and a mode that serves something. */
const playableAnswer = (playback: EpisodePlaybackAnswer | null): EpisodePlaybackAnswer | null => {
  if (playback === null || playback.enabled !== true) return null;
  return playback.mode === 'none' ? null : playback;
};

/**
 * Whether an episode with **no file yet** can be watched while it lands (T64).
 *
 * Only a `live` answer counts there: `file` describes a file on disk, so a `file` answer read before
 * a deletion is exactly the stale answer the union exists to refuse. The fileless rows that answer
 * `live` (translation pending import) are the ones the viewer can really stream.
 */
const watchableInFlight = (hasFile: boolean, answer: EpisodePlaybackAnswer | null): boolean =>
  answer !== null && (hasFile || answer.mode === 'live');

const phaseOf = (download: EpisodeDownloadRef): QueuePhase =>
  download.phase ?? LEGACY_PHASE[download.state];

/** A percent the paint can use: whole, inside 0–100, `0` when the sample is unusable. */
const percentOf = (value: number | null | undefined): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
};

/** The api's own words for the failure, or a code the card can still print. */
const failureReasonOf = (download: EpisodeDownloadRef): string => {
  const named = download.prepareError?.trim() || download.lastError?.trim();
  return named === undefined || named === '' ? 'download_failed' : named;
};

/**
 * 1. The removal owns the card for its whole length. Halfway through the read the file is already
 * gone, and that is exactly the moment the card used to blink into `missing` and back.
 */
const removalStep = (removal: EpisodeRemovalFlags | null | undefined): EpisodeCardState | null => {
  if (removal === null || removal === undefined || removal.active !== true) return null;
  return { kind: 'removing', undoOpen: removal.undoOpen === true, busy: removal.busy === true };
};

/**
 * 2. The calendar first: an episode that has not aired is not a defect and has nothing to offer.
 * `aired === false` only — an api that predates the flag must not turn every row into a date.
 */
const calendarStep = (episode: EpisodeCardEpisode, now: number): EpisodeCardState | null => {
  if (episode.aired !== false && !isAheadOf(episode.airDate, now)) return null;
  // The sentence is derived here, with the date, so the screen appends nothing and the aria reads
  // it once (T83 §2). A row the api calls unaired with no future date keeps its plain sentence.
  return {
    kind: 'upcoming',
    airDate: episode.airDate,
    note: isAheadOf(episode.airDate, now) ? upcomingNote(episode.airDate) : 'ainda não foi ao ar',
    monitored: episode.monitored === true,
  };
};

/**
 * 3–5. Everything a **file on disk** decides, together, because the three answers only make sense
 * as a set: `downloaded` needs the file *and* a playable answer (a cached "yes" that outlived the
 * file is not playable); a file nobody answered for is **not** a failure (T83 §1) — that is a fact
 * about the screen, never a verdict about the player; and a file with a **negative** answer is the
 * failure, with the backend's own reason and no retry (another download cannot fix a player that
 * refuses the file on disk).
 */
const fileStep = (
  input: EpisodeCardInput,
  answer: EpisodePlaybackAnswer | null,
): EpisodeCardState | null => {
  const { episode, playback } = input;
  if (episode.hasFile !== true) return null;
  if (answer !== null) {
    return episode.progress === null || episode.progress === undefined
      ? { kind: 'downloaded' }
      : { kind: 'downloaded', progress: episode.progress };
  }
  if (playback === null) return { kind: 'unanswered' };
  const reason = playback.reason?.trim();
  return {
    kind: 'failed',
    reason: reason === undefined || reason === '' ? 'player_unavailable' : reason,
    retryable: false,
  };
};

/**
 * 6–7. What the queue row says, in the phase's own order: a row that gave up says why and offers
 * the attempt again; bytes moving are cancelable; `importing` is a full bar the queue would refuse
 * to cancel; `queued`/`preparing` carry the api's sentence when it has one.
 *
 * `playable` is the same question `downloaded` answers from the file: without a file, only a live
 * answer makes the row watchable now.
 */
const queueStep = (input: EpisodeCardInput, playable: boolean): EpisodeCardState | null => {
  const download = input.episode.download ?? null;
  if (download === null) return null;
  const phase = phaseOf(download);
  if (phase === 'failed')
    return { kind: 'failed', reason: failureReasonOf(download), retryable: true };
  if (phase === 'downloading') {
    return {
      kind: 'downloading',
      percent: percentOf(input.downloadPercent),
      cancelable: true,
      playable,
      // No verdict available is `undetermined`: the state does not prove a transfer either.
      transfer: input.transfer ?? { kind: 'undetermined', percent: null },
    };
  }
  if (phase === 'importing')
    // Every byte is here and the importer owns the row: the honest verdict is `arrived`, so the
    // sentence says "concluído · aguardando importação" instead of claiming a transfer.
    return {
      kind: 'downloading',
      percent: 100,
      cancelable: false,
      playable,
      transfer: { kind: 'arrived', percent: 100 },
    };
  if (phase !== 'queued' && phase !== 'preparing') return null;
  const note = input.note?.trim();
  return note === undefined || note === ''
    ? { kind: 'preparing', playable }
    : { kind: 'preparing', note, playable };
};

/**
 * 8. Aired, unqueued, nothing on disk and the api says there is nothing to grab — the indexers
 * answered no release, or the row is synthetic (the tracker holds no episode to download).
 */
const nothingToGrabStep = (
  episode: EpisodeCardEpisode,
  playback: EpisodePlaybackAnswer | null,
): EpisodeCardState | null =>
  episode.id === null || playback?.reason === 'no_release'
    ? { kind: 'unavailable', reason: 'no_release' }
    : null;

/**
 * The decision, in the order the plan's table reads: removal owns the card, the calendar comes
 * before any download decision, a proved file beats a queue row, and everything else is what the
 * queue says (or `missing`, which always has the download action).
 *
 * Each step answers `null` when it has nothing to say, so the order above is the only thing this
 * function states — the branches live with the facts they read.
 */
export function deriveEpisodeCardState(input: EpisodeCardInput): EpisodeCardState {
  const { episode, playback } = input;
  const answer = playableAnswer(playback);

  return (
    removalStep(input.removal) ??
    calendarStep(episode, input.now) ??
    fileStep(input, answer) ??
    queueStep(input, watchableInFlight(episode.hasFile === true, answer)) ??
    nothingToGrabStep(episode, playback) ?? { kind: 'missing' }
  );
}

export { isEpisodeCardKind, isEpisodeCardState } from './stateGuards';
