import { json } from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { INestApplication } from '@nestjs/common';

/**
 * HTTP wiring of `POST /api/v1/translator/cues` (Task 5).
 *
 * The translator accepts bodies up to 4 MiB (`MAX_BODY_BYTES`) while Nest's default JSON parser
 * rejects anything over 100 kb. A route-scoped parser mounted before the Nest parser raises the
 * limit for `/cues` only and maps oversized/malformed bodies to the translator's own 413/400 JSON
 * shape with the translator CORS headers; every other route keeps the 100 kb default.
 */
export const TRANSLATOR_CUES_PATH = '/api/v1/translator/cues';
export const TRANSLATOR_CUES_TIMEOUT_MS = 30_000;
export const TRANSLATOR_CUES_BODY_LIMIT_BYTES = 4 * 1024 * 1024;

export const applyTranslatorCuesCors = (response: Response): void => {
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
};

export const isTranslatorCuesBody = (body: unknown): body is { cues: unknown[] } =>
  typeof body === 'object' && body !== null && Array.isArray((body as { cues?: unknown }).cues);

/**
 * Per-request delegate for the global `cors` middleware: only the live-cues route (both `POST`
 * and `OPTIONS`) is skipped entirely so the controller's translator-identical headers are not
 * shadowed or narrowed by `CORS_ORIGINS`; every other route keeps the configured policy.
 */
export const translatorCuesCorsDelegate =
  (options: Record<string, unknown>) =>
  (
    request: { path?: string; url?: string },
    callback: (error: Error | null, options: Record<string, unknown>) => void,
  ): void => {
    const path = request.path ?? request.url?.split('?')[0] ?? '';
    callback(null, path === TRANSLATOR_CUES_PATH ? { origin: false } : options);
  };

const isPayloadTooLarge = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { type?: unknown; status?: unknown; statusCode?: unknown };
  return (
    candidate.type === 'entity.too.large' ||
    candidate.status === 413 ||
    candidate.statusCode === 413
  );
};

export const installTranslatorCuesBodyParser = (app: Pick<INestApplication, 'use'>): void => {
  const parser = json({ limit: TRANSLATOR_CUES_BODY_LIMIT_BYTES });
  // Wrap so Nest's `isMiddlewareApplied('jsonParser')` check does not mistake this route-scoped
  // parser for the global one and skip registering the default parser for the other routes.
  const cuesJsonParser: typeof parser = (request, response, next) =>
    parser(request, response, next);
  app.use(TRANSLATOR_CUES_PATH, cuesJsonParser);
  app.use(
    TRANSLATOR_CUES_PATH,
    (error: unknown, _request: Request, response: Response, next: NextFunction): void => {
      if (response.headersSent) {
        next(error);
        return;
      }
      applyTranslatorCuesCors(response);
      if (isPayloadTooLarge(error)) {
        response
          .status(413)
          .json({ error: 'corpo grande demais', limit: TRANSLATOR_CUES_BODY_LIMIT_BYTES });
        return;
      }
      if (error instanceof SyntaxError) {
        response.status(400).json({ error: 'json invalido' });
        return;
      }
      next(error);
    },
  );
};
