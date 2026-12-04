import type { PlaybackMode } from '../api/types';

/**
 * Whether the player the api named can be reached at all, and whether it ever starts.
 *
 * Measured on the live stack: `PLAYER_URL` was `http://player.localhost`, which every browser
 * resolves to its *own* loopback (RFC 6761). On the TV that address is the TV, so the library
 * mounted, the HLS request failed, `video.readyState` stayed `0` and nothing on screen said why —
 * the screen sat with a spinner until the library's own 60×2 s retry budget ran out. The route
 * must not depend on the library's deadline for that sentence, so it asks two questions of its
 * own:
 *
 * 1. **Is the origin there?** One `no-cors` request, short budget. A dead host rejects at once; a
 *    reachable player answers an opaque response even with a wrong token, which is exactly the
 *    distinction this needs (the token is the api's business, not the route's).
 * 2. **Did it start?** The `<video>` the library paints must leave `readyState: 0`. A file on disk
 *    has no excuse for staying there; a torrent still downloading does, so its budget is longer —
 *    waiting is legitimate, an endless spinner is not.
 */

/** Reachability budget: a LAN hop that has not answered in four seconds is down. */
export const PLAYER_PROBE_TIMEOUT_MS = 4_000;

/** Budget for a library file: the manifest is local, so a silent player is a broken one. */
export const PLAYER_READY_TIMEOUT_MS = 12_000;

/** Budget for a torrent still downloading: no data yet is a legitimate reason to wait. */
export const PLAYER_LIVE_READY_TIMEOUT_MS = 60_000;

export const PLAYER_UNREACHABLE_MESSAGE =
  'Não foi possível conectar ao player. Verifique se ele está no ar e tente de novo.';

export const PLAYER_STUCK_MESSAGE = 'O player não começou a reproduzir. Tente de novo.';

/** `/api/health` of the player a base points at; a relative base stays on this origin. */
export const playerHealthUrl = (baseUrl: string): string =>
  `${baseUrl.replace(/\/+$/, '')}/api/health`;

export interface PlayerProbeOptions {
  timeoutMs?: number;
  /** Injected by the tests; the screens use the global `fetch`. */
  fetchImpl?: typeof fetch;
}

/**
 * `true` when the player origin answers. `no-cors` on purpose: the body is unreadable cross-origin
 * and uninteresting — only "did a socket answer" is being asked, and a dead origin rejects.
 */
export async function playerReachable(
  baseUrl: string,
  options: PlayerProbeOptions = {},
): Promise<boolean> {
  const { timeoutMs = PLAYER_PROBE_TIMEOUT_MS, fetchImpl = fetch } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetchImpl(playerHealthUrl(baseUrl), {
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The `<video>` state that means "the player has something": data buffered or the clock moved. */
export const playbackStarted = (
  video: Pick<HTMLVideoElement, 'readyState' | 'currentTime'> | null,
): boolean => video !== null && (video.readyState > 0 || video.currentTime > 0);

/** How long this kind of episode may sit at `readyState: 0` before the screen says so. */
export const readyBudgetMs = (mode: PlaybackMode): number =>
  mode === 'live' ? PLAYER_LIVE_READY_TIMEOUT_MS : PLAYER_READY_TIMEOUT_MS;

/** `true` when a mounted player has outlived its budget without leaving `readyState: 0`. */
export const playerStalled = (elapsedMs: number, mode: PlaybackMode): boolean =>
  elapsedMs >= readyBudgetMs(mode);
