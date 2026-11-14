/**
 * The player origin the client may be given (T36, reused by the T37 F5 thumbnails).
 *
 * `PLAYER_URL` is the public address of the player. When it is configured as `127.0.0.1` — the
 * compose default — it only works for a browser running on the host of the stack: any other machine
 * resolves that loopback to itself and the iframe (or the `<img>` of a thumbnail) answers "refused to
 * connect". In that case the request's own host replaces it (same scheme, same port), so the LAN
 * address the operator is already using for the api is the one the player gets.
 *
 * A non-loopback base is respected verbatim: that is the deploy with a domain or an ingress. An
 * empty base stays empty — the caller decides what "no player configured" means.
 */
export const resolvePlayerBase = (playerUrl: string, origin?: string): string => {
  // Trailing slashes never survive: every caller appends a `/path` of its own.
  const base = playerUrl.replace(/\/+$/, '');
  if (base === '') return '';
  const host = hostOf(origin);
  if (host === '') return base;
  try {
    const url = new URL(base);
    const loopback =
      url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1';
    if (!loopback) return base;
    url.hostname = host;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return base;
  }
};

/** Host part of the request's `Host` header; loopback and empty mean "não sei" -> `''`. */
const hostOf = (origin?: string): string => {
  if (origin === undefined || origin === '') return '';
  const first = origin.split(',')[0]?.trim() ?? '';
  const host = first.split(':')[0] ?? '';
  if (host === '' || host === '127.0.0.1' || host === 'localhost' || host === '::1') return '';
  return host;
};
