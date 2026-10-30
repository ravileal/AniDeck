import { BadRequestException, HttpCode, Post, Req, UnauthorizedException } from '@nestjs/common';
import { HEADERS } from '@ravileal/event-hub';
import type { DeliveryVerifier } from './delivery-verifier.js';
import { readRawBody } from './raw-body.js';
import type { SubscriberRequest } from './raw-body.js';
import type { AppTopic, DeliveryMeta, SubscriberResult } from './types.js';

const headerValue = (headers: SubscriberRequest['headers'], name: string): string | undefined => {
  const raw = headers[name.toLowerCase()] ?? headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === undefined || value.length === 0 ? undefined : value;
};

const parsePositiveInteger = (value: string | undefined): number | null => {
  if (value === undefined || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

/**
 * Base class for HMAC-verified hub subscribers (task T4.1).
 *
 * A later task only has to declare the route and implement `handle`:
 *
 * ```ts
 * @Controller('api/v1/events/download.completed')
 * export class DownloadCompletedController extends SubscriberController {
 *   constructor(verifier: DeliveryVerifier) {
 *     super(verifier, 'download.completed');
 *   }
 *
 *   protected async handle(payload: unknown, meta: DeliveryMeta) { ... }
 * }
 * ```
 *
 * Contract enforced here:
 * - `X-Event-Hub-Event` must be a numeric event id (400 otherwise);
 * - `X-Event-Hub-Signature` is verified over the RAW body; a missing/invalid signature is 401 while
 *   a secret is configured, and everything is accepted while it is not;
 * - the handler runs before the response: 200 is returned only after `handle` resolved, so the hub
 *   retries (non-2xx) when the work failed and never before it finished;
 * - `X-Event-Hub-Attempt` is passed through in `meta` (1-based, hub retries on failure).
 *
 * Because the hub retries, `handle` must be idempotent — that is the subscriber's job (T4.3).
 */
export abstract class SubscriberController<TPayload = unknown> {
  protected constructor(
    private readonly verifier: DeliveryVerifier,
    private readonly topic: AppTopic,
  ) {}

  @Post()
  @HttpCode(200)
  async receive(@Req() request: SubscriberRequest): Promise<Record<string, unknown>> {
    if (this.verifier.enabled) {
      const signature = headerValue(request.headers, HEADERS.deliverySignature);
      if (!this.verifier.verify(readRawBody(request), signature)) {
        throw new UnauthorizedException('invalid_event_hub_signature');
      }
    }

    const eventId = parsePositiveInteger(headerValue(request.headers, HEADERS.deliveryEvent));
    if (eventId === null) {
      throw new BadRequestException('missing_event_hub_event_header');
    }

    const attempt =
      parsePositiveInteger(headerValue(request.headers, HEADERS.deliveryAttempt)) ?? 1;
    const meta: DeliveryMeta = { eventId, attempt, topic: this.topic };

    const result = await this.handle(request.body as TPayload, meta);
    return result === undefined ? { ok: true } : result;
  }

  /** Runs the domain work for one delivery; must be idempotent (the hub retries). */
  protected abstract handle(payload: TPayload, meta: DeliveryMeta): Promise<SubscriberResult>;
}
