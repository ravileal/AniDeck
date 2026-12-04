import { Inject, Injectable, Logger } from '@nestjs/common';
import type { NestMiddleware } from '@nestjs/common';
import { request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders, OutgoingHttpHeaders, RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { NextFunction, Request, Response } from 'express';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { PLAYER_PROXY_PATH, isLocalhostAlias } from './player-base.js';

/**
 * `/player/*` — the player, on the api's own origin (T36, T38).
 *
 * `PLAYER_URL=http://player.localhost` names a vhost of the ingress. Every browser resolves
 * `*.localhost` to *its own* loopback (RFC 6761), so only a browser running on the host of the
 * stack ever reaches that vhost; on the TV the player's `mount` painted and then waited at
 * `readyState: 0` for the library's own two-minute retry budget, with nothing on screen saying why.
 *
 * The api is the address the viewer already reached (`anime.localhost`, `192.168.1.12:8481`, a
 * reverse proxy), and it can reach the player on the compose network (`PLAYER_INTERNAL_URL`), so it
 * serves the player under `/player`. The web then mounts the library with `baseUrl: "/player"` —
 * same origin as the app — and the HLS playlist, the segments, the thumbnails and the player's own
 * JSON API all travel through here.
 *
 * The proxy is a transparent pipe on purpose: method, query (the token lives there), the
 * `X-Player-Token` header, `Range` and the response's own status/headers go through untouched. It
 * is mounted before the static ingress, which would otherwise answer `/player/api/...` with
 * `index.html`.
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

/** The upstream path of one request: the `/player` prefix removed, the query kept verbatim. */
export const playerUpstreamPath = (url: string): string | null => {
  const queryAt = url.indexOf('?');
  const path = queryAt === -1 ? url : url.slice(0, queryAt);
  const query = queryAt === -1 ? '' : url.slice(queryAt);
  if (path !== PLAYER_PROXY_PATH && !path.startsWith(`${PLAYER_PROXY_PATH}/`)) return null;
  const rest = path.slice(PLAYER_PROXY_PATH.length);
  return `${rest === '' ? '/' : rest}${query}`;
};

/** Absolute upstream URL of one proxied request, or `null` when the internal base is unusable. */
export const playerUpstreamUrl = (internalUrl: string, path: string): string | null => {
  const base = internalUrl.replace(/\/+$/, '');
  if (base === '') return null;
  return `${base}${path}`;
};

const forwardable = (headers: IncomingHttpHeaders): OutgoingHttpHeaders => {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(name.toLowerCase())) continue;
    out[name] = value;
  }
  return out;
};

@Injectable()
export class PlayerProxyMiddleware implements NestMiddleware {
  private readonly logger = new Logger('PlayerProxy');
  /** `true` only for a `*.localhost` public base: the one shape the api has to serve itself. */
  private readonly enabled: boolean;
  private readonly internalUrl: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.internalUrl = config.playerInternalUrl;
    this.enabled = config.playerEnabled && isPlayerLocalhostAlias(config.playerUrl);
  }

  use(req: Request, res: Response, next: NextFunction): void {
    const path = this.enabled ? playerUpstreamPath(req.url) : null;
    if (path === null) {
      next();
      return;
    }

    const target = playerUpstreamUrl(this.internalUrl, path);
    if (target === null) {
      this.fail(res, 'PLAYER_INTERNAL_URL is empty');
      return;
    }

    let url: URL;
    try {
      url = new URL(target);
    } catch {
      this.fail(res, `PLAYER_INTERNAL_URL is not a URL: ${this.internalUrl}`);
      return;
    }

    const options: RequestOptions = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
      method: req.method,
      headers: { ...forwardable(req.headers), host: url.host },
    };
    // No timeout: a segment of a file still being remuxed legitimately takes seconds, and the
    // client's own abort is what ends the request.
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const upstream = send(options, (up) => {
      res.writeHead(up.statusCode ?? 502, forwardable(up.headers));
      up.pipe(res);
    });

    upstream.on('error', (error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      this.fail(res, `player did not answer: ${reason}`);
    });
    // The viewer closing the player must close the upstream too, or a paused segment keeps a
    // socket to the player open for the rest of the session.
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  }

  /** The sentence every refusal is: a JSON error the web can read, never a hung socket. */
  private fail(res: Response, reason: string): void {
    this.logger.warn(reason);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'player_unreachable' }));
  }
}

/** `true` when `PLAYER_URL` names a `*.localhost` vhost the api has to serve itself. */
const isPlayerLocalhostAlias = (playerUrl: string): boolean => {
  try {
    return isLocalhostAlias(new URL(playerUrl).hostname);
  } catch {
    return false;
  }
};
