/**
 * TV mode detection (task T37, F1).
 *
 * The same React bundle serves the desktop and the television: a 10-foot UI is a *mode* of the
 * shell, never a second build. Three signals turn it on, exactly like the player already does on
 * the TV — the `/tv` route itself (the 10-foot shelf only lives there, so a browser preview of
 * `http://host/tv` must not need a magic query to look like a television), an explicit `?tv=1`
 * (what the webOS shell appends to the tracker URL, and what a developer types when testing at
 * 1920×1080) and the webOS user agent (so a sideloaded `.ipk` that forgets the query still lands
 * on the shelf instead of the mouse layout).
 *
 * The route is the primary signal because it is the one the user can see in the address bar: the
 * desktop screens keep their header, and `/tv/*` — the shelf and the TV series screen — always
 * comes up without it, whether the URL carries `?tv=1` or not.
 *
 * Pure on purpose: the shell reads `location.pathname`, `location.search` and
 * `navigator.userAgent` once and hands them here, which makes the decision testable without a DOM
 * and keeps `App.tsx` free of UA sniffing scattered across components.
 */

/** webOS (and its NetCast ancestor) user agents: `Web0S` is the one that ships with a zero. */
export const TV_USER_AGENT = /Web0S|webOS|NetCast/i;

export interface TvModeSignals {
  /** `location.search` verbatim, with or without the leading `?`. */
  search: string;
  /** `navigator.userAgent`; empty on a runtime that does not expose one. */
  userAgent: string;
  /** `location.pathname`; absent on callers that only care about the query and the UA. */
  pathname?: string;
}

/**
 * `/tv` and everything under it is the 10-foot shelf — the route alone is enough. Matched on the
 * path segment, so a future `/tvshows` would not be swallowed by accident.
 */
export function isTvRoute(pathname: string | undefined): boolean {
  if (pathname === undefined || pathname === '') return false;
  return pathname === '/tv' || pathname.startsWith('/tv/');
}

/** `?tv=1` (also `true`), the switch the TV shell appends and the quick manual check. */
export function hasTvQuery(search: string): boolean {
  const normalised = search.startsWith('?') ? search.slice(1) : search;
  if (normalised === '') return false;
  const value = new URLSearchParams(normalised).get('tv');
  if (value === null) return false;
  const flag = value.trim().toLowerCase();
  return flag === '1' || flag === 'true';
}

/** Whether this client should be served the 10-foot layout. */
export function detectTvMode({ search, userAgent, pathname }: TvModeSignals): boolean {
  return isTvRoute(pathname) || hasTvQuery(search) || TV_USER_AGENT.test(userAgent);
}
