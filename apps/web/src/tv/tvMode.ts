/**
 * TV mode detection (task T37, F1).
 *
 * The same React bundle serves the desktop and the television: a 10-foot UI is a *mode* of the
 * shell, never a second build. Two signals turn it on, exactly like the player already does on the
 * TV — an explicit `?tv=1` (what the webOS shell appends to the tracker URL, and what a developer
 * types when testing at 1920×1080) and the webOS user agent (so a sideloaded `.ipk` that forgets the
 * query still lands on the shelf instead of the mouse layout).
 *
 * Pure on purpose: the shell reads `location.search` and `navigator.userAgent` once and hands them
 * here, which makes the decision testable without a DOM and keeps `App.tsx` free of UA sniffing
 * scattered across components.
 */

/** webOS (and its NetCast ancestor) user agents: `Web0S` is the one that ships with a zero. */
export const TV_USER_AGENT = /Web0S|webOS|NetCast/i;

export interface TvModeSignals {
  /** `location.search` verbatim, with or without the leading `?`. */
  search: string;
  /** `navigator.userAgent`; empty on a runtime that does not expose one. */
  userAgent: string;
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
export function detectTvMode({ search, userAgent }: TvModeSignals): boolean {
  return hasTvQuery(search) || TV_USER_AGENT.test(userAgent);
}
