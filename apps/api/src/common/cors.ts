import type { INestApplication } from '@nestjs/common';
import type { AppConfig } from '../config/config.js';
import { translatorCuesCorsDelegate } from '../translation/translator-cues.http.js';

/**
 * Cross-origin policy for the single HTTP ingress (`CORS_ORIGINS`, see `config.ts`).
 *
 * Why the api answers CORS at all: the player is a separate origin (`http://192.168.1.12:8498`)
 * and the progress routes are called *from the player's page*, not from the tracker's bundle. The
 * browser therefore sends a preflight (`OPTIONS`) before `POST …/progress` — it carries
 * `Content-Type: application/json` and the non-safelisted `X-Player-Token` — and a 404 there means
 * the `POST` is never sent, so the position never lands and the 15 % rule never sees it.
 *
 * Defaults (checked by `test/cors.spec.ts`):
 *
 * - **`CORS_ORIGINS` unset/empty** → every origin is echoed back (`origin: true`, never `*`).
 *   Chosen because the token — not the origin — is the credential: `X-Player-Token` is a per-stack
 *   secret, `credentials` stays `false` (no cookie is ever read), and the TV / player may reach the
 *   api through any LAN address or hostname, so an allowlist default would break them without
 *   adding protection. Narrowing is one env var away.
 * - **`CORS_ORIGINS=http://a:1,http://b:2`** → only those origins are echoed; any other origin gets
 *   no `Access-Control-Allow-Origin`, which the browser reports as a CORS error. The request still
 *   reaches the handler server-side (CORS is a browser gate, not authorization).
 *
 * `Vary: Origin` is emitted by the `cors` middleware for both shapes, so a shared cache can never
 * serve one origin's preflight answer to another.
 */

/** The exact options object `INestApplication.enableCors` accepts (no deep import of Nest's type). */
export type CorsSettings = NonNullable<Parameters<INestApplication['enableCors']>[0]>;

/** Methods the player and the web UI actually use; `OPTIONS` is what the preflight is made of. */
export const CORS_METHODS: readonly string[] = Object.freeze([
  'GET',
  'POST',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

/**
 * Request headers allowed across origins. `X-Player-Token` is the progress gate (see
 * `progress/player-auth.ts`); `Content-Type` is there because `application/json` is not a
 * safelisted value, which is exactly what makes the preflight mandatory.
 */
export const CORS_ALLOWED_HEADERS: readonly string[] = Object.freeze([
  'Content-Type',
  'X-Player-Token',
]);

/** Preflight cache in seconds; the browser reuses one `OPTIONS` per route per origin. */
export const CORS_MAX_AGE_SECONDS = 600;

/**
 * `cors` package options derived from the typed config.
 *
 * `origin: true` (not `'*'`) so the answer echoes the caller — the shape a browser accepts for a
 * request carrying a custom header — and so an origin allowlist and "any origin" share one format.
 */
export const corsOptions = (config: Pick<AppConfig, 'corsOrigins'>): CorsSettings => ({
  origin: config.corsOrigins.length === 0 ? true : [...config.corsOrigins],
  methods: [...CORS_METHODS],
  allowedHeaders: [...CORS_ALLOWED_HEADERS],
  // No cookies are involved anywhere in the api (the token is an explicit header), so echoing a
  // credential-bearing response is never offered to the browser.
  credentials: false,
  maxAge: CORS_MAX_AGE_SECONDS,
  // A preflight answers 204 itself and never reaches the router: `POST …/progress` has no OPTIONS
  // handler and Nest would 404 it.
  preflightContinue: false,
  optionsSuccessStatus: 204,
});

/** Applies the policy to the running app; live cues opt out inside the delegate. */
export const enableCors = (
  app: Pick<INestApplication, 'enableCors'>,
  config: Pick<AppConfig, 'corsOrigins'>,
): void => {
  app.enableCors(translatorCuesCorsDelegate(corsOptions(config)));
};
