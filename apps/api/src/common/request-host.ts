import type { IncomingMessage } from 'node:http';

/**
 * The `Host` the browser used to reach the api, or `undefined` when it says nothing.
 *
 * `X-Forwarded-Host` wins over `Host` (an ingress in front of the api rewrites the latter). The
 * value is used for one thing only: fixing a loopback `PLAYER_URL` so a client that did not open the
 * api on the host running the stack still gets a player address it can reach.
 */
export const requestHost = (request: IncomingMessage): string | undefined => {
  const forwarded = request.headers['x-forwarded-host'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : (forwarded ?? request.headers.host);
  return typeof raw === 'string' && raw !== '' ? raw : undefined;
};
