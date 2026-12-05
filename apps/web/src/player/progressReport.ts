/**
 * The progress report of the in-app player (T38).
 *
 * Before the player was a library, the deep link carried `&report=<url>` and the player did the
 * `POST` itself, cross-origin, with its own `X-Player-Token`. Mounted inside the tracker the player
 * reports through `onReport({position, duration})` and the app writes the same route from its own
 * origin — same body (`{positionSeconds,durationSeconds}`), same header, so the api has exactly one
 * progress writer and the TV's "assistido" verdict keeps a single source.
 *
 * `POST /api/v1/episodes/:id/progress` answers `204` (or `503 player_token_unset` on a stack without
 * a player token). A report is a fact, not a request the viewer waits on: this never throws, and a
 * failure is only counted, never painted over the video.
 */

export interface ProgressReport {
  position: number;
  duration: number;
}

export interface ReportTarget {
  /** The episode whose progress is written; `null` when the row has no persisted episode. */
  episodeId: number | null;
  /** The player's session token — the route's `X-Player-Token`. Empty when the stack has none. */
  token: string;
  /** Origin of the tracker (the api serves the bundle); `''` is accepted and means same origin. */
  origin?: string;
}

/** Path of the report route; exported so a test can assert the exact URL. */
export const progressPath = (episodeId: number): string => `/api/v1/episodes/${episodeId}/progress`;

/**
 * The api's position floor, mirrored here so a play-and-leave of a few seconds does not even
 * reach the network. The server remains the source of truth (another client may post directly);
 * this side just stops the early report at the door. Strict on 10 s, matching A2.
 */
export const PROGRESS_FLOOR_SECONDS = 10;

/**
 * Writes one report. Resolves `true` when the api accepted it, `false` on every other outcome
 * (no episode, no token, below the position floor, network down, 4xx/5xx) — never rejects.
 */
export async function reportProgress(
  target: ReportTarget,
  report: ProgressReport,
  init: { fetchImpl?: typeof fetch } = {},
): Promise<boolean> {
  if (target.episodeId === null || !Number.isFinite(target.episodeId)) return false;
  if (target.token === '') return false;
  if (!Number.isFinite(report.position) || !Number.isFinite(report.duration)) return false;
  if (report.position <= PROGRESS_FLOOR_SECONDS) return false;

  const origin = (target.origin ?? '').replace(/\/+$/, '');
  const doFetch = init.fetchImpl ?? fetch;
  try {
    const response = await doFetch(`${origin}${progressPath(target.episodeId)}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-player-token': target.token,
      },
      body: JSON.stringify({
        positionSeconds: report.position,
        durationSeconds: report.duration,
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}
