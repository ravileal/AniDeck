import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http';

/**
 * The headers of the two hops the `/player` proxy owns.
 *
 * Forwarding is deliberately transparent — method, query, `Range` and the upstream's status are the
 * player's business — with one addition: the configured `PLAYER_TOKEN`.
 *
 * The player builds `master.m3u8?token=...`, but the child URIs inside it (`index.m3u8`,
 * `index_vtt.m3u8`, the segments) are relative. Resolving one against the master's URL drops the
 * query, so the browser asked for a child with no token at all and the player answered `401`;
 * hls.js keeps the element at `readyState: 0` in that case, and the viewer got the watchdog's retry
 * button instead of video. The token therefore travels on the hop the browser never looks at: every
 * proxied request that arrives without a credential of its own gains `X-Player-Token`. A `?token=`
 * the player itself handed out, or a header the caller already set, is left exactly as it came.
 */

/** Headers that describe one hop and must not be forwarded (RFC 7230 §6.1). */
const HOP_BY_HOP: ReadonlySet<string> = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
]);

/** The header the player reads its token from when the query does not carry one. */
export const PLAYER_TOKEN_HEADER = 'x-player-token';

/** The query parameter the player's own URLs carry its token in. */
const PLAYER_TOKEN_PARAM = 'token';

const forwardable = (headers: IncomingHttpHeaders): OutgoingHttpHeaders => {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(name.toLowerCase())) continue;
    out[name] = value;
  }
  return out;
};

/** `true` when the query already carries a non-empty token (the master playlist's shape). */
const queryCarriesToken = (search: string): boolean => {
  if (search === '') return false;
  for (const pair of search.split(/[?&]/)) {
    const eq = pair.indexOf('=');
    const name = eq === -1 ? pair : pair.slice(0, eq);
    const value = eq === -1 ? '' : pair.slice(eq + 1);
    if (name === PLAYER_TOKEN_PARAM && value !== '') return true;
  }
  return false;
};

const asText = (value: OutgoingHttpHeaders[string]): string => {
  if (Array.isArray(value)) return value.join(', ');
  return value === undefined ? '' : String(value);
};

/** `true` when this request must not have the configured token added. */
const hasOwnToken = (headers: OutgoingHttpHeaders, search: string): boolean =>
  asText(headers[PLAYER_TOKEN_HEADER]) !== '' || queryCarriesToken(search);

/**
 * The headers of the request to the player: the client's own (minus the hop-by-hop ones) addressed
 * to `target`, plus the configured token when the client brought none.
 */
export const requestHeaders = (
  incoming: IncomingHttpHeaders,
  target: URL,
  playerToken: string,
): OutgoingHttpHeaders => {
  const headers: OutgoingHttpHeaders = { ...forwardable(incoming), host: target.host };
  if (playerToken === '' || hasOwnToken(headers, target.search)) return headers;
  return { ...headers, [PLAYER_TOKEN_HEADER]: playerToken };
};

/** The headers of the answer to the client: the player's, minus the hop-by-hop ones. */
export const responseHeaders = (upstream: IncomingHttpHeaders): OutgoingHttpHeaders =>
  forwardable(upstream);
