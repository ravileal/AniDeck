import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { ConsoleLogger, Inject, Injectable } from '@nestjs/common';
import type { NestMiddleware } from '@nestjs/common';
import { static as expressStatic } from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { APP_CONFIG } from './config/config.module.js';
import type { AppConfig } from './config/config.js';

/**
 * Single-ingress static serving (task T1.3, decision recorded in docs/runbook.md).
 *
 * The api process is the only HTTP server: it owns `/api/*`, `/health` and `/config`, and serves the
 * built web bundle at `/` with an SPA fallback. No nginx, no second node server — same rule as
 * couple-finance.
 *
 * Why a Nest middleware instead of `app.useStaticAssets()`/`app.use()` in `main.ts`: Nest registers
 * its own not-found handler at the end of the router during `init()`, so anything mounted on the
 * Express instance afterwards never runs. Middleware applied through `MiddlewareConsumer` is mounted
 * *before* the router, which is exactly where a static handler belongs — the reserved paths below
 * defer to the controllers, everything else is the web bundle.
 */

/** Body returned by `GET /` when the web build is absent (contracts: static ingress). */
export const WEB_BUILD_MISSING = Object.freeze({ error: 'web_build_missing' });

/** Routes the SPA fallback must never answer: the api surface keeps its own routing and 404s. */
export const RESERVED_PREFIXES: readonly string[] = Object.freeze(['/api', '/health', '/config']);

export const isApiPath = (pathname: string): boolean =>
  pathname === '/api' || pathname.startsWith('/api/');

/** True for the api surface (`/api`, `/health`, `/config` and their sub-paths). */
export const isReservedPath = (pathname: string): boolean =>
  RESERVED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

/**
 * SPA routes are GET/HEAD requests outside the api whose last segment has no file extension.
 * `/assets/index-abc123.js` and `/favicon.ico` keep their 404 instead of silently returning HTML.
 */
export const isSpaRoute = (method: string, pathname: string): boolean => {
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (isReservedPath(pathname)) return false;
  const lastSegment = pathname.slice(pathname.lastIndexOf('/') + 1);
  return !lastSegment.includes('.');
};

/** Absolute path of the bundle the api serves; relative paths resolve against the process cwd. */
export const resolveWebDist = (webDist: string, cwd: string = process.cwd()): string =>
  isAbsolute(webDist) ? webDist : resolve(cwd, webDist);

/** Logger surface the middleware needs; tests pass a silent one. */
export interface StaticIngressLogger {
  warn(message: string): void;
}

/**
 * Builds the Express middleware chain for a bundle directory: static files first, then the SPA
 * fallback (`index.html`, or `404 {"error":"web_build_missing"}` when the build is absent).
 * Pure function of the directory, so it can be unit tested without Nest.
 */
export const createStaticIngress = (
  webDist: string,
  logger: StaticIngressLogger,
): RequestHandler => {
  const root = resolveWebDist(webDist);
  const indexFile = join(root, 'index.html');

  if (!existsSync(indexFile)) {
    logger.warn(
      `web build not found at ${root}; GET / will answer 404 {"error":"web_build_missing"}. ` +
        'Build the web app or point WEB_DIST at a built bundle.',
    );
  }

  const serveBundle = expressStatic(root, {
    index: 'index.html',
    fallthrough: true,
    redirect: false,
  });

  return (request: Request, response: Response, next: NextFunction): void => {
    if (isReservedPath(request.path)) {
      next();
      return;
    }
    serveBundle(request, response, () => {
      if (!isSpaRoute(request.method, request.path)) {
        next();
        return;
      }
      if (!existsSync(indexFile)) {
        response.status(404).json({ ...WEB_BUILD_MISSING });
        return;
      }
      // `root` + a relative name is the form Express 5 resolves correctly; an absolute path alone
      // is re-joined against an undefined root by `send` and ends as a 404.
      response.sendFile('index.html', { root }, (error?: Error) => {
        if (error) next(error);
      });
    });
  };
};

/**
 * Applies the static ingress to every path; `AppModule.configure()` mounts it before the router.
 * The class only exists so Nest can inject `APP_CONFIG` — the logic is `createStaticIngress`.
 */
@Injectable()
export class StaticIngressMiddleware implements NestMiddleware {
  private readonly handler: RequestHandler;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.handler = createStaticIngress(config.webDist, new ConsoleLogger('StaticIngress'));
  }

  use(request: Request, response: Response, next: NextFunction): void {
    this.handler(request, response, next);
  }
}
