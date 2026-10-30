import 'reflect-metadata';
import { BadRequestException, Logger, UnauthorizedException } from '@nestjs/common';
import { signPayload } from '@ravileal/event-hub';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeliveryVerifier } from '../src/delivery-verifier.js';
import { resolveEventHubOptions } from '../src/options.js';
import type { SubscriberRequest } from '../src/raw-body.js';
import { RawBodyMiddleware, readRawBody } from '../src/raw-body.js';
import { SubscriberController } from '../src/subscriber.controller.js';
import type { DeliveryMeta, SubscriberResult } from '../src/types.js';

const secret = 'subscriber-secret';
const payload = { event: 'torrent-done', hash: 'abc', download_id: 'd-1' };
const rawBody = JSON.stringify(payload);

const verifier = (subscriberSecret: string): DeliveryVerifier =>
  new DeliveryVerifier(resolveEventHubOptions({ subscriberSecret }));

class RecordingSubscriber extends SubscriberController<typeof payload> {
  readonly calls: Array<{ payload: typeof payload; meta: DeliveryMeta }> = [];
  gate: Promise<void> | undefined;
  result: SubscriberResult = { ok: true };

  constructor(deliveryVerifier: DeliveryVerifier) {
    super(deliveryVerifier, 'download.completed');
  }

  protected async handle(received: typeof payload, meta: DeliveryMeta): Promise<SubscriberResult> {
    this.calls.push({ payload: received, meta });
    if (this.gate !== undefined) await this.gate;
    return this.result;
  }
}

const makeRequest = (
  options: {
    body?: unknown;
    raw?: string;
    signature?: string | null;
    event?: string | null;
    attempt?: string | null;
  } = {},
): SubscriberRequest => {
  const raw = options.raw ?? JSON.stringify(options.body ?? payload);
  const headers: SubscriberRequest['headers'] = {};

  if (options.event !== null) headers['x-event-hub-event'] = options.event ?? '9';
  if (options.attempt !== null) headers['x-event-hub-attempt'] = options.attempt ?? '2';
  if (options.signature !== undefined && options.signature !== null) {
    headers['x-event-hub-signature'] = options.signature;
  }

  return { body: options.body ?? payload, rawBody: Buffer.from(raw), headers };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SubscriberController', () => {
  it('accepts a valid signature, calls handle and returns its result', async () => {
    const subscriber = new RecordingSubscriber(verifier(secret));
    const signature = signPayload(secret, rawBody);

    const response = await subscriber.receive(makeRequest({ signature }));

    expect(response).toEqual({ ok: true });
    expect(subscriber.calls).toHaveLength(1);
    expect(subscriber.calls[0]?.payload).toEqual(payload);
    expect(subscriber.calls[0]?.meta).toEqual({
      eventId: 9,
      attempt: 2,
      topic: 'download.completed',
    });
  });

  it('rejects a tampered body with 401 and never calls handle', async () => {
    const subscriber = new RecordingSubscriber(verifier(secret));
    const signature = signPayload(secret, rawBody);
    const tampered = { ...payload, download_id: 'd-2' };

    const error = await subscriber
      .receive(makeRequest({ body: tampered, raw: JSON.stringify(tampered), signature }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getStatus()).toBe(401);
    expect(subscriber.calls).toHaveLength(0);
  });

  it('rejects a missing signature with 401 while a secret is configured', async () => {
    const subscriber = new RecordingSubscriber(verifier(secret));

    const error = await subscriber
      .receive(makeRequest({ signature: null }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect(subscriber.calls).toHaveLength(0);
  });

  it('accepts deliveries without a signature when no secret is configured', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const subscriber = new RecordingSubscriber(verifier(''));

    await expect(subscriber.receive(makeRequest({ signature: null }))).resolves.toEqual({
      ok: true,
    });
    expect(subscriber.calls).toHaveLength(1);
  });

  it('returns 200 only after the handler resolved', async () => {
    const subscriber = new RecordingSubscriber(verifier(secret));
    let release!: () => void;
    subscriber.gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    let settled = false;
    const pending = subscriber.receive(makeRequest({ signature: signPayload(secret, rawBody) }));
    void pending.then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);

    release();
    await expect(pending).resolves.toEqual({ ok: true });
    expect(settled).toBe(true);
  });

  it('rejects a missing event id header with 400', async () => {
    const subscriber = new RecordingSubscriber(verifier(secret));

    const error = await subscriber
      .receive(makeRequest({ event: null, signature: signPayload(secret, rawBody) }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getStatus()).toBe(400);
  });

  it('defaults the attempt to 1 when the header is absent', async () => {
    const subscriber = new RecordingSubscriber(verifier(secret));

    await subscriber.receive(
      makeRequest({ attempt: null, signature: signPayload(secret, rawBody) }),
    );

    expect(subscriber.calls[0]?.meta.attempt).toBe(1);
  });

  it('returns the handler body when it is an object (T4.3 shape)', async () => {
    const subscriber = new RecordingSubscriber(verifier(secret));
    subscriber.result = { ok: true, imported: true, reason: 'already_imported' };

    await expect(
      subscriber.receive(makeRequest({ signature: signPayload(secret, rawBody) })),
    ).resolves.toEqual({ ok: true, imported: true, reason: 'already_imported' });
  });
});

describe('raw body helpers', () => {
  it('prefers request.rawBody over the parsed body', () => {
    const request = makeRequest();
    expect(readRawBody(request)?.toString()).toBe(rawBody);
  });

  it('falls back to a Buffer body (express.raw route)', () => {
    const raw = Buffer.from(rawBody);
    expect(readRawBody({ body: raw, headers: {} })?.toString()).toBe(rawBody);
  });

  it('returns undefined when no raw bytes were retained', () => {
    expect(readRawBody({ body: payload, headers: {} })).toBeUndefined();
  });

  it('RawBodyMiddleware promotes a Buffer body to rawBody', () => {
    const raw = Buffer.from(rawBody);
    const request: SubscriberRequest = { body: raw, headers: {} };
    const next = vi.fn();

    new RawBodyMiddleware().use(request, {}, next);

    expect(request.rawBody).toBe(raw);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
