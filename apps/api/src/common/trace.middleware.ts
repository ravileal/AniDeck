import type { NextFunction, Request, Response } from 'express';
import { runWithTraceparent } from '../trace/trace-context.js';

/**
 * Middleware global: guarda o `traceparent` do inbound no AsyncLocalStorage para
 * os call sites outbound (fetchWithTrace). Ausente = contexto vazio (sintese OFF).
 */
export function traceMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const raw = req.headers.traceparent;
  const traceparent = Array.isArray(raw) ? raw[0] : raw;
  if (!traceparent) {
    next();
    return;
  }
  runWithTraceparent(traceparent, next);
}
