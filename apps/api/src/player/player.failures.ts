import type { Logger } from '@nestjs/common';
import type { EpisodeFilePlayback } from '../db/types.js';
import { describe } from './player.errors.js';

/**
 * What one failed player call means — the failure vocabulary of `PlayerPort`.
 *
 * It lives beside the port instead of inside `player.port.ts`, which stays the contract (tokens and
 * interfaces) and re-exports this module. `player.errors.ts` is a different question: it is the HTTP
 * answer the routes give the viewer (404/502/503), not the player's answer to the api.
 *
 * The split that matters, and the reason this module exists:
 *
 * - the player did not answer at all (transport error, timeout, 5xx) → `PlayerUnreachableError`, an
 *   outage the playback route answers with a 502;
 * - the player answered 404 for the pair → `PlayerUnknownTorrentError`: it does not carry that file,
 *   which is a fact about the file, not an outage;
 * - the player answered 403 `outside_library` / 409 → `PlayerRefusedError`: it is up and refuses
 *   *this path*, typically because the api and the player mount the library at different places. That
 *   is a misconfiguration an operator can fix, and reporting it as `player_unreachable` sends them
 *   after an outage that never happened;
 * - the player answered 503 → `PlayerNotReadyError`: the probe is still pending, the normal state of
 *   a file the player is fetching.
 */

/**
 * The player has the pair but cannot probe it yet: it answers `503` while a file is still being
 * fetched/segmented. That is the normal state of a torrent the "assistir enquanto baixa" route has
 * just handed over, so it is a *pending* verdict — never an outage, never a 502.
 */
export class PlayerNotReadyError extends Error {
  constructor(
    readonly hash: string,
    readonly index: number,
  ) {
    super(`player is not ready to probe ${hash}/${index}`);
    this.name = 'PlayerNotReadyError';
  }
}

/**
 * The player answered 404 for the pair: it does not have that torrent (or file) right now. This is
 * *not* an outage — it is an episode the player cannot stream, and the playback route says so with
 * `mode:"none"` instead of failing the request.
 */
export class PlayerUnknownTorrentError extends Error {
  constructor(readonly hash: string) {
    super(`player does not have torrent ${hash}`);
    this.name = 'PlayerUnknownTorrentError';
  }
}

/**
 * The player is up and answered, but it refuses this file (403 `outside_library`, 409).
 *
 * The usual cause is a misconfiguration, not an outage: the api and the player mount the library at
 * different paths, so the player validates a ref that is real on the api's side against its own —
 * narrower — library root and rejects it. `reason` is the player's own code and `path` the path it
 * named, so the log line points at the mount instead of at a player that never went down.
 */
export class PlayerRefusedError extends Error {
  constructor(
    /** The player's code for the refusal (`outside_library`, …); `''` when it sent none. */
    readonly reason: string,
    /** The path the player named in the answer; `''` when it named none. */
    readonly path: string,
  ) {
    super(
      `player refused the file${reason === '' ? '' : `: ${reason}`}${path === '' ? '' : ` (${path})`}`,
    );
    this.name = 'PlayerRefusedError';
  }
}

/** Transport error, timeout or a non-2xx answer: the player is unreachable (→ 502). */
export class PlayerUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlayerUnreachableError';
  }
}

/**
 * Why the player could not open one library file (T47).
 *
 * A downloaded file and a file the player can actually read are two different facts: the importer
 * puts the bytes in place, the player has to prove it can open them. This verdict is the second
 * fact, and it is what keeps "arquivo no lugar" from being shown as "pronto para assistir".
 */
export type PlayerFileProbeReason =
  /** The player did not answer at all (transport error, timeout, 5xx). */
  | 'player_unreachable'
  /** The player answered 404 for the ref: the path is not one it can open. */
  | 'player_refused'
  /** The recorded path is not a regular file inside `LIBRARY_PATH`. */
  | 'file_missing';

/** Outcome of one "can the player open this file" probe. */
export interface PlayerFileVerdict {
  ok: boolean;
  /** `null` only when `ok`; else the machine reason the episode row shows. */
  reason: PlayerFileProbeReason | null;
}

/** Identity of one library file the verdict belongs to (spec 58: path + size + mtime). */
export interface PlayerFileIdentity {
  /** Canonical real path inside `LIBRARY_PATH`. */
  path: string;
  size: number;
  mtimeMs: number;
}

/** The verdict of a probe that succeeded (or one that could not be made at all). */
export const playerFileOk = (): PlayerFileVerdict => ({ ok: true, reason: null });

/**
 * Whether a persisted playback record was recorded against this exact file identity. A changed
 * path, size or mtime is a changed file: the old verdict cannot speak for it (spec 58).
 *
 * The `mtimeMs` comparison rounds both sides to whole milliseconds before comparing (spec 60) —
 * this is the single point of decision for that rule. A persisted `mtimeMs` travels through a
 * storage round-trip that can lose the last float64 bit: measured in production as exactly
 * ±0.000244140625 ms (1 ULP at the 2^40 magnitude of an epoch-ms timestamp), which strict `===`
 * read as a changed file and demoted `ready` rows to `unverified`. Comparing at the millisecond
 * granularity the storage and the file clock can honestly state absorbs every such deviation (the
 * measured one is ~0.00024 ms), while a real replacement — mtime moving by seconds, or `size`/`path`
 * changing — still invalidates the verdict. New verdicts record an integral `mtimeMs`
 * (`fileIdentityOf`) so they round-trip without loss; pre-fraction rows stay valid through this
 * rule until the next re-probe rewrites them clean.
 */
export const playbackIdentityMatches = (
  playback: EpisodeFilePlayback | null | undefined,
  identity: PlayerFileIdentity,
): boolean =>
  playback !== null &&
  playback !== undefined &&
  playback.path === identity.path &&
  playback.size === identity.size &&
  playback.mtimeMs !== null &&
  Math.round(playback.mtimeMs) === Math.round(identity.mtimeMs);

/** The public verdict a valid persisted playback record represents; `null` means unverified. */
export const verdictFromPlayback = (
  playback: EpisodeFilePlayback | null | undefined,
  identity: PlayerFileIdentity,
): PlayerFileVerdict | null => {
  if (playback === null || playback === undefined || !playbackIdentityMatches(playback, identity)) {
    return null;
  }
  if (playback.state === 'ready') return { ok: true, reason: null };
  if (playback.state === 'player_unavailable') {
    const reason: PlayerFileProbeReason =
      playback.reason === 'player_refused'
        ? 'player_refused'
        : playback.reason === 'file_missing'
          ? 'file_missing'
          : 'player_unreachable';
    return { ok: false, reason };
  }
  return null;
};

/**
 * Settles the playback record to persist for one probed file (spec 58), the canonical rule:
 *
 * - `null` identity/verdict (no file, player disabled, or `file_missing`) clears the verdict;
 * - `file_missing` never persists `player_unavailable` (the row is `no_file` from the stat);
 * - a file already `ready` with the SAME identity never regresses on a transient failed probe
 *   (`player_unreachable` only; a refusal is a fact about this file and replaces `ready`);
 * - a changed file (identity differs) starts from the new probe's answer, invalidating the old one.
 */
export const settleFilePlayback = (
  previous: EpisodeFilePlayback | null | undefined,
  identity: PlayerFileIdentity | null,
  verdict: PlayerFileVerdict | null,
): EpisodeFilePlayback | null => {
  if (identity === null || verdict === null) return null;
  if (!verdict.ok) {
    if (verdict.reason === 'file_missing') return null;
    if (
      verdict.reason === 'player_unreachable' &&
      previous?.state === 'ready' &&
      playbackIdentityMatches(previous, identity)
    ) {
      return previous;
    }
    return {
      state: 'player_unavailable',
      reason: verdict.reason ?? 'player_unreachable',
      path: identity.path,
      size: identity.size,
      mtimeMs: identity.mtimeMs,
    };
  }
  return {
    state: 'ready',
    reason: null,
    path: identity.path,
    size: identity.size,
    mtimeMs: identity.mtimeMs,
  };
};

/**
 * The verdict of one failed probe, from the error the port threw.
 *
 * `PlayerNotReadyError` (503, probe pending) is deliberately **not** a failure: the player is up and
 * merely has not segmented the file yet, and playback already handles that as a note. A 404 and a
 * 403/409 are both refusals — the player named a file it will not serve — and only a player that did
 * not answer at all is `player_unreachable`.
 */
export const playerFileVerdict = (error?: unknown): PlayerFileVerdict => {
  if (error === undefined || error === null) return playerFileOk();
  if (error instanceof PlayerNotReadyError) return playerFileOk();
  if (error instanceof PlayerRefusedError) return { ok: false, reason: 'player_refused' };
  if (error instanceof PlayerUnknownTorrentError) return { ok: false, reason: 'player_refused' };
  return { ok: false, reason: 'player_unreachable' };
};

/**
 * Records the note a failed library probe leaves on the playback answer, and answers `true` when the
 * failure is a fact about that file rather than an outage.
 *
 * `false` is the documented 502: the player did not answer and the caller raises
 * `playerUnreachable`. Every `true` is a playback that still works, with the reason in `notes`:
 * `subtitle_pending` (503), `library_file_unknown` (404) or `player_refused:<code>` (403/409, whose
 * log line names the path the player rejected — where a misconfigured mount is actually read).
 */
export const probeFailureNoted = (
  error: unknown,
  path: string,
  notes: string[],
  logger: Logger,
): boolean => {
  if (error instanceof PlayerNotReadyError) {
    notes.push('subtitle_pending');
    return true;
  }
  if (error instanceof PlayerRefusedError) {
    notes.push(error.reason === '' ? 'player_refused' : `player_refused:${error.reason}`);
    logger.warn(`player refused ${path}: ${describe(error)}`);
    return true;
  }
  if (error instanceof PlayerUnknownTorrentError) {
    notes.push('library_file_unknown');
    return true;
  }
  return false;
};

/**
 * A 403/409 answer as a refusal, keeping the player's own `error` and `path`.
 *
 * Best effort by design: the status alone already proves the player is up and refusing, so an
 * unreadable body answers a refusal with empty details instead of an outage.
 */
const asRefused = async (response: Response): Promise<PlayerRefusedError> => {
  let body: unknown = {};
  try {
    body = (await response.json()) as unknown;
  } catch {
    body = {};
  }
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const code = typeof record.error === 'string' ? record.error : '';
  const path = typeof record.path === 'string' ? record.path : '';
  return new PlayerRefusedError(code, path);
};

/**
 * The error a probe answer deserves, or `null` when it is a 2xx the caller can parse.
 *
 * One place for the whole split, so the two read routes cannot drift: 404 is a pair the player does
 * not carry, 503 a probe still pending, 403/409 a refusal of the path (with the player's own code),
 * and everything else — 5xx included — an outage.
 */
export const probeFailure = async (
  response: Response,
  identity: string,
  index: number,
): Promise<Error | null> => {
  if (response.status === 404) return new PlayerUnknownTorrentError(identity);
  if (response.status === 503) return new PlayerNotReadyError(identity, index);
  if (response.status === 403 || response.status === 409) return asRefused(response);
  if (!response.ok) {
    return new PlayerUnreachableError(`player answered ${response.status} for subtitle-info`);
  }
  return null;
};
