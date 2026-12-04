/**
 * The player origin the client may be given (T36, reused by the T37 F5 thumbnails).
 *
 * `PLAYER_URL` is the public address of the player, and there are three deployments it has to
 * survive:
 *
 * 1. **`127.0.0.1:<port>`** — the compose default: the player publishes its own port, so it only
 *    works for a browser running on the host of the stack. The request's own host replaces the
 *    loopback one (same scheme, same port), so the LAN address the operator already uses for the
 *    api is the one the player gets.
 * 2. **`<name>.localhost`** — a name-based ingress (`player.localhost` in nginx). Every browser
 *    resolves `*.localhost` to its own loopback (RFC 6761), so on the TV or on any other machine
 *    that is *that* machine, which runs no player. Measured on the live stack: the player mounted
 *    and sat at `readyState: 0` until the library's own retry budget ran out, with no error on
 *    screen. The api reaches the player on the compose network, so it serves it under its own
 *    origin instead (`/player`, see `player.proxy.ts`) and the answer carries that path — the
 *    address the viewer already reached the app on is then the address of the player, everywhere.
 * 3. **A real public domain** — an ingress or a published host. Respected verbatim.
 *
 * An empty base stays empty — the caller decides what "no player configured" means.
 */

/** Same-origin path the api serves the player under; also the base it hands to the web. */
export const PLAYER_PROXY_PATH = '/player';

/**
 * A browser-loopback alias (`player.localhost`, `anime.localhost`). The bare `localhost` is not one:
 * that is the compose default that publishes its own port and keeps the loopback rewrite.
 */
export const isLocalhostAlias = (hostname: string): boolean => hostname.endsWith('.localhost');

export const resolvePlayerBase = (playerUrl: string, origin?: string): string => {
  // Trailing slashes never survive: every caller appends a `/path` of its own.
  const base = playerUrl.replace(/\/+$/, '');
  if (base === '') return '';
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return base;
  }
  if (isLocalhostAlias(url.hostname)) return PLAYER_PROXY_PATH;
  if (!isLoopbackHost(url.hostname)) return base;
  const host = hostOf(origin);
  if (host === '') return base;
  url.hostname = host;
  return url.toString().replace(/\/+$/, '');
};

/** `127.0.0.1`, `localhost`, `[::1]` — the names that mean "the machine I am on". */
const isLoopbackHost = (hostname: string): boolean =>
  hostname === '127.0.0.1' ||
  hostname === 'localhost' ||
  hostname === '::1' ||
  hostname === '[::1]';

/** Host part of the request's `Host` header; loopback and empty mean "não sei" -> `''`. */
const hostOf = (origin?: string): string => {
  if (origin === undefined || origin === '') return '';
  const first = origin.split(',')[0]?.trim() ?? '';
  // `[::1]:8481` keeps its brackets; every other host is `name` or `name:port`.
  const host = first.startsWith('[')
    ? first.slice(0, first.indexOf(']') + 1) || first
    : (first.split(':')[0] ?? '');
  if (host === '' || isLoopbackHost(host)) return '';
  return host;
};
