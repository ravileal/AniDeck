import type { INestApplication } from '@nestjs/common';
import { DeliveryVerifier, SubscriberController } from '@ravileal/anime-tracker-event-hub';
import type { AppTopic, DeliveryMeta, SubscriberResult } from '@ravileal/anime-tracker-event-hub';
import { resolveEventHubOptions } from '@ravileal/anime-tracker-event-hub';
import type { SubscriberRequest } from '@ravileal/anime-tracker-event-hub';
import { signPayload } from '@ravileal/event-hub';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { DATABASE_CONTEXT } from '../../src/db/nest.providers.js';
import type { DatabaseContext } from '../../src/db/index.js';
import { createTestApp } from '../helpers.js';
import { seedQueueItem } from '../queue/helpers.js';

/**
 * The envelope the hub signs for every subscriber (docs/contracts.md, "hub subscriber contract").
 *
 * Four routes consume it — `airing.scan`, `download.completed`, `subtitle.status` and
 * `torrent.watchdog.tick` — and each one fails differently when the envelope drifts: a 400 on the
 * event header makes the hub retry a delivery it can never fix, a 401 on a good signature makes
 * every retry fail the same way, and a body the api answers instead of the documented one paints a
 * made-up run on the hub dashboard. The four payloads here are deliberately inert (an unknown
 * download, a file nobody imported, a schedule tick with no series), so the assertions are about
 * the envelope and never about a domain outcome the spec would have to fake.
 */

const SECRET = 'subscriber-contract-secret';
const EVENT_ID = '4242';

interface Topic {
  readonly name: string;
  readonly body: Record<string, unknown>;
  /** The 200 body docs/contracts.md documents for this route. */
  readonly answer: Record<string, unknown>;
}

const AIRING_ANSWER = {
  scanned: 0,
  changed: 0,
  unchanged: 0,
  skipped: 0,
  due: [],
  failed: [],
  grabbed: [],
  grabFailed: [],
  skippedAuto: { autoDownloadOff: 0, inFlight: 0, retry: 0, capped: 0 },
};

const TOPICS: readonly Topic[] = [
  { name: 'airing.scan', body: { reason: 'schedule' }, answer: AIRING_ANSWER },
  {
    name: 'download.completed',
    body: { event: 'torrent-done', hash: 'f'.repeat(40) },
    answer: { ok: true, imported: false, reason: 'unknown_download' },
  },
  {
    name: 'subtitle.status',
    body: { status: 'ok', file: '/animes/Nobody/Nobody - S01E09.mkv' },
    answer: { ok: true, recorded: false },
  },
  {
    name: 'torrent.watchdog.tick',
    body: { reason: 'schedule' },
    answer: { ok: true, skipped: false, inFlight: 0, probed: 0, swaps: 0 },
  },
];

const openApps: INestApplication[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (env: Record<string, string> = {}): Promise<INestApplication> => {
  const { app } = await createTestApp({
    env: { HUB_SUBSCRIBER_SECRET: SECRET, TORRENT_WATCHDOG: '0', ...env },
  });
  openApps.push(app);
  return app;
};

interface DeliveryOptions {
  /** `null` omits the header entirely; a string replaces the default event id. */
  event?: string | null;
  attempt?: string;
  /** `null`/absent omits the signature header. */
  signature?: string | null;
  /** Raw bytes on the wire; the signature covers exactly these. */
  raw?: string;
}

const deliver = (app: INestApplication, topic: Topic, options: DeliveryOptions = {}) => {
  const raw = options.raw ?? JSON.stringify(topic.body);
  const builder = request(app.getHttpServer()).post(`/api/v1/events/${topic.name}`).type('json');
  if (options.event !== null) builder.set('X-Event-Hub-Event', options.event ?? EVENT_ID);
  if (options.attempt !== undefined) builder.set('X-Event-Hub-Attempt', options.attempt);
  if (options.signature !== null && options.signature !== undefined) {
    builder.set('X-Event-Hub-Signature', options.signature);
  }
  return builder.send(raw);
};

const signed = (topic: Topic, raw?: string): string =>
  signPayload(SECRET, raw ?? JSON.stringify(topic.body));

describe.each(TOPICS)('POST /api/v1/events/$name', (topic) => {
  it('answers 400 when X-Event-Hub-Event is missing', async () => {
    const app = await boot();

    const response = await deliver(app, topic, {
      event: null,
      signature: signed(topic),
    }).expect(400);

    expect(response.body).toMatchObject({ statusCode: 400 });
  });

  it('answers 400 when X-Event-Hub-Event is not a numeric event id', async () => {
    const app = await boot();

    const response = await deliver(app, topic, {
      event: 'event-42',
      signature: signed(topic),
    }).expect(400);

    expect(response.body).toMatchObject({ statusCode: 400 });
  });

  it('answers 401 when the signature was computed over other bytes', async () => {
    const app = await boot();

    const response = await deliver(app, topic, {
      signature: signPayload(SECRET, JSON.stringify({ ...topic.body, tampered: true })),
    }).expect(401);

    expect(response.body).toMatchObject({ statusCode: 401 });
  });

  it('answers 401 when the signature header is absent while a secret is set', async () => {
    const app = await boot();

    await deliver(app, topic, { signature: null }).expect(401);
  });

  it('accepts the delivery signed over the exact body and answers the documented body', async () => {
    const app = await boot();

    const response = await deliver(app, topic, { signature: signed(topic) }).expect(200);

    expect(response.body).toEqual(topic.answer);
  });

  it('accepts an unsigned delivery when the secret is empty', async () => {
    const app = await boot({ HUB_SUBSCRIBER_SECRET: '' });

    const response = await deliver(app, topic, { signature: null }).expect(200);

    expect(response.body).toEqual(topic.answer);
  });
});

/** Records the meta the base class derived from the delivery headers. */
class MetaProbe extends SubscriberController<Record<string, unknown>> {
  readonly calls: DeliveryMeta[] = [];

  constructor(verifier: DeliveryVerifier, topic: AppTopic) {
    super(verifier, topic);
  }

  protected async handle(
    _payload: Record<string, unknown>,
    meta: DeliveryMeta,
  ): Promise<SubscriberResult> {
    this.calls.push(meta);
    return { ok: true };
  }
}

describe.each(TOPICS)('the delivery meta of $name', (topic) => {
  const deliverTo = (attempt?: string): { meta: DeliveryMeta[]; send: () => Promise<unknown> } => {
    const verifier = new DeliveryVerifier(resolveEventHubOptions({ subscriberSecret: SECRET }));
    const probe = new MetaProbe(verifier, topic.name as AppTopic);
    const meta = probe.calls;
    return {
      meta,
      send: () =>
        probe.receive({
          body: topic.body,
          rawBody: Buffer.from(JSON.stringify(topic.body)),
          headers: {
            'x-event-hub-event': EVENT_ID,
            ...(attempt === undefined ? {} : { 'x-event-hub-attempt': attempt }),
            'x-event-hub-signature': signed(topic),
          },
        } as SubscriberRequest),
    };
  };

  it('defaults X-Event-Hub-Attempt to 1', async () => {
    const delivery = deliverTo();

    await delivery.send();

    expect(delivery.meta[0]).toEqual({ eventId: 4242, attempt: 1, topic: topic.name });
  });

  it('passes a retry attempt through unchanged', async () => {
    const delivery = deliverTo('3');

    await delivery.send();

    expect(delivery.meta[0]).toMatchObject({ attempt: 3, eventId: 4242 });
  });
});

describe('a replayed delivery of the same event', () => {
  it('answers already_imported and adds no transition the second time', async () => {
    const app = await boot();
    const db = app.get<DatabaseContext>(DATABASE_CONTEXT);
    const { item } = await seedQueueItem(db, { state: 'imported' });
    const topic = TOPICS[1]!;
    const body = { ...topic.body, download_id: item.id, name: 'Nobody - 01' };
    const raw = JSON.stringify(body);

    const first = await deliver(app, topic, { signature: signed(topic, raw), raw }).expect(200);
    expect(first.body).toEqual({ ok: true, imported: true, reason: 'already_imported' });

    const before = await request(app.getHttpServer()).get(`/api/v1/queue/${item.id}`).expect(200);
    expect(before.body.state).toBe('imported');

    // The hub retries the SAME event id with attempt 2 when the response was lost.
    const second = await deliver(app, topic, {
      signature: signed(topic, raw),
      raw,
      attempt: '2',
    }).expect(200);

    expect(second.body).toEqual({ ok: true, imported: true, reason: 'already_imported' });
    const after = await request(app.getHttpServer()).get(`/api/v1/queue/${item.id}`).expect(200);
    expect(after.body.transitions).toEqual(before.body.transitions);
  });
});
