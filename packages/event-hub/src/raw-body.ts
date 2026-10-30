import type { NestApplicationOptions, NestMiddleware } from '@nestjs/common';

/**
 * Keeps the raw request bytes around so HMAC verification sees exactly what the hub signed
 * (task T4.1). Re-serializing the parsed JSON changes the bytes and always fails verification.
 *
 * `rawBodyOptions` is what `main.ts` passes to `NestFactory.create`:
 *
 * ```ts
 * const app = await NestFactory.create(AppModule, rawBodyOptions);
 * ```
 *
 * Nest implements `rawBody: true` with an Express `verify` hook on the JSON body parser, so the
 * parsed body and `request.rawBody` (a `Buffer`) are both available — no second parse.
 */
export const rawBodyOptions = {
  rawBody: true,
} as const satisfies NestApplicationOptions;

/** Minimal request shape the subscriber base needs; compatible with Express' `Request`. */
export interface SubscriberRequest {
  body?: unknown;
  /** Populated by Nest when `rawBodyOptions` is used. */
  rawBody?: Buffer | string;
  headers: Record<string, string | string[] | undefined>;
}

/**
 * Fallback for applications built without `rawBodyOptions` that mount `express.raw` on the
 * subscriber route: promotes a `Buffer` body to `rawBody` so the verifier sees the bytes.
 *
 * It never re-serializes JSON — a missing raw body stays missing, and the controller rejects the
 * delivery (401) while a secret is configured.
 */
export class RawBodyMiddleware implements NestMiddleware<SubscriberRequest, unknown> {
  use(request: SubscriberRequest, _response: unknown, next: (error?: unknown) => void): void {
    if (request.rawBody === undefined && Buffer.isBuffer(request.body)) {
      request.rawBody = request.body;
    }
    next();
  }
}

/** Reads the raw bytes from a Nest request, or `undefined` when they were not retained. */
export function readRawBody(request: SubscriberRequest): Buffer | undefined {
  const raw = request.rawBody;
  if (Buffer.isBuffer(raw)) return raw;
  if (typeof raw === 'string') return Buffer.from(raw);
  return Buffer.isBuffer(request.body) ? request.body : undefined;
}
