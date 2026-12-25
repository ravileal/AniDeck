import type { ClientRequest } from 'node:http';
import type { Request } from 'express';

/**
 * Hands one proxied request's body to the upstream request.
 *
 * Nest registers its JSON/urlencoded parser before module middleware, so the parser has already
 * drained the stream by the time the proxy runs; `rawBodyOptions` keeps the exact bytes in
 * `req.rawBody`. Piping an ended stream never ends the upstream request, so the player got an
 * empty body and answered 400 (the seek call repeated forever) while the browser hung. Replay the
 * captured bytes when they exist; only genuinely unparsed requests are streamed.
 */
export const forwardRequestBody = (req: Request, upstream: ClientRequest): void => {
  const rawBody = (req as Request & { rawBody?: Buffer | string }).rawBody;
  if (rawBody !== undefined) {
    upstream.end(rawBody);
    return;
  }
  if (req.readableEnded) {
    upstream.end();
    return;
  }
  req.pipe(upstream);
};
