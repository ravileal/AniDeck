import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import { ImportPublisher } from '../../src/importer/importer.publish.js';
import { TranslationStatus } from '../../src/translation/translation.status.js';
import { QueueFilesService } from '../../src/queue/queue.files.service.js';
import type { TransmissionPort } from '../../src/queue/transmission.port.js';
import { createGrabTestApp, seedRelease } from '../queue/grab/helpers.js';
import type { GrabTestApp } from '../queue/grab/helpers.js';
import { YAGATE, createSeriesTestApp } from '../series/helpers.js';
import type { SeriesTestApp } from '../series/helpers.js';
import { isValid, validate } from './schema.js';
import { fromRoot, readJson } from './source.js';

/**
 * The 12 payloads of the hub contract, validated against the schemas in `contracts/hub/topics/`.
 *
 * Eight of them are published by this api, and for those the sample is not hand-written: the spec
 * drives the real publish path (the grab route, the pack-file service, the import publisher, the
 * series add and both delete routes) and validates whatever reached the `EventPublisherPort`. That
 * is the only way a rename at the publish site can fail here — a hand-written fixture would keep
 * passing after the publisher moved on.
 *
 * The other four are produced outside the api (the hub's transmission producer and two activities,
 * and the sampler command), so their sample is the fixture under
 * `test/contract/fixtures/payloads/` — the same document the reader specs consume. `subtitle.status`
 * moved from the translator to the api's translation control plane, so its sample is captured from
 * the real `TranslationStatus.publish` path too.
 *
 * Versioning rule, asserted below: the schemas are additive. An extra optional field is legal
 * (nothing is `additionalProperties: false`), a renamed required field is not.
 */

/** Topics this api publishes; every one must be captured from a real call below. */
const PUBLISHED = [
  'download.queued',
  'episode.grabbed',
  'download.files-selected',
  'media.added',
  'media.imported',
  'series.removed',
  'file.removed',
  'subtitle.status',
] as const;

/** Topics produced outside the api; their sample is the committed fixture. */
const CONSUMED = [
  'download.completed',
  'airing.scan',
  'torrent.watchdog.tick',
  'download.progress',
] as const;

const TOPICS: readonly string[] = [...PUBLISHED, ...CONSUMED];
const FIXTURES = 'apps/api/test/contract/fixtures/payloads';

/** Payloads captured from the real publish sites, in the order they were published. */
const captured = new Map<string, unknown[]>();

const record = (topic: string, payload: unknown): void => {
  captured.set(topic, [...(captured.get(topic) ?? []), payload]);
};

/** Payload of the single publish on `topic` in a publisher's log, or a named failure. */
const only = (log: readonly { topic: string; payload: unknown }[], topic: string): unknown => {
  const calls = log.filter((event) => event.topic === topic);
  if (calls.length !== 1) {
    throw new Error(`${topic}: expected exactly one publish, captured ${calls.length}`);
  }
  return calls[0]!.payload;
};

/** A transmission that knows one two-file torrent; the service only reads the file list. */
const transmission: TransmissionPort = {
  listFiles: async () => [
    { index: 0, name: 'S01E01.mkv', size: 5, bytesCompleted: 5, wanted: true },
    { index: 1, name: 'S01E02.mkv', size: 5, bytesCompleted: 5, wanted: true },
  ],
  selectFiles: async () => undefined,
  removeTorrent: async () => undefined,
  stopTorrent: async () => undefined,
  startTorrent: async () => undefined,
  moveToTop: async () => true,
};

let grab: GrabTestApp | null = null;
let series: SeriesTestApp | null = null;

beforeAll(async () => {
  grab = await createGrabTestApp();
  const seeded = await seedRelease(grab.db);
  const server = grab.app.getHttpServer();

  // A fresh grab publishes download.queued then episode.grabbed.
  const first = await request(server)
    .post('/api/v1/queue')
    .send({ releaseId: seeded.release.id })
    .expect(202);
  const item = await grab.db.queue.findById((first.body as { id: string }).id);
  if (item === null) throw new Error('the grab route answered a row that does not exist');

  record('download.queued', only(grab.publisher.calls, 'download.queued'));
  record('episode.grabbed', only(grab.publisher.calls, 'episode.grabbed'));

  // A second grab of the live pack adds an episode: the `episodes` shape of the selection event.
  await request(server)
    .post('/api/v1/queue')
    .send({ releaseId: seeded.release.id, episodes: [2] })
    .expect(200);

  // The `files` shape, through the service the route uses (its own reader is a network client).
  const files = new QueueFilesService(grab.db.queue, transmission, grab.publisher);
  await files.select(item.id, [0]);

  // media.imported, one event per placed file.
  await new ImportPublisher(grab.publisher).publish(seeded.series, item, [
    {
      path: '/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Something.mkv',
      episodeNumber: 1,
    },
  ]);

  for (const payload of grab.publisher.calls) {
    if (payload.topic === 'download.files-selected') record(payload.topic, payload.payload);
  }
  record(
    'media.imported',
    only(
      grab.publisher.calls.filter((call) => call.topic === 'media.imported'),
      'media.imported',
    ),
  );

  await grab.close();
  grab = null;

  // media.added, file.removed and series.removed, from the real tracking endpoints.
  series = await createSeriesTestApp();
  const tracking = series.app.getHttpServer();
  await request(tracking).post('/api/v1/series').send({ anilistId: YAGATE.anilistId }).expect(201);
  record('media.added', only(series.publisher.events, 'media.added'));

  const [episode] = await series.db.episodes.listBySeries(1);
  if (episode === undefined) throw new Error('the tracked series has no episodes');
  const path = join(series.libraryPath, 'Yagate Kimi ni Naru', 'S01E01.mkv');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'video');
  await series.db.episodes.saveFile({ episodeId: episode.id, path, size: 5 });

  await request(tracking)
    .delete(`/api/v1/series/1/episodes/${episode.season}/${episode.number}/file`)
    .expect(204);
  record('file.removed', only(series.publisher.events, 'file.removed'));

  await request(tracking).delete('/api/v1/series/1').expect(200);
  record('series.removed', only(series.publisher.events, 'series.removed'));

  await series.close();
  series = null;

  // subtitle.status: captured from the real control-plane publish site, not a hand-written sample.
  const translationCalls: { topic: string; payload: unknown }[] = [];
  const publisher = {
    publish: async (topic: string, payload: unknown) => {
      translationCalls.push({ topic, payload });
      return { eventId: 1, duplicate: false };
    },
  } as unknown as EventPublisherPort;
  const status = new TranslationStatus({
    publisher,
    queueEvents: null,
    secret: '',
    logger: { warn: () => undefined, error: () => undefined },
  });
  await status.publish(
    {
      id: 'job-1',
      path: '/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Something.mkv',
    },
    'ok',
    'fallback_lines=9/10',
    { seconds: 12.3, tvdbId: 123456, idempotencyKey: 'translation:job-1:ok' },
  );
  record('subtitle.status', only(translationCalls, 'subtitle.status'));
}, 60_000);

afterAll(async () => {
  await grab?.close();
  await series?.close();
});

const schemaOf = (topic: string): Record<string, unknown> =>
  readJson<Record<string, unknown>>(`contracts/hub/topics/${topic}.v1.schema.json`);

/** Captured sample(s) for a published topic, or the committed fixture for a foreign one. */
const samplesFor = (topic: string): unknown[] => {
  const samples = captured.get(topic);
  if (samples !== undefined && samples.length > 0) return samples;
  if ((PUBLISHED as readonly string[]).includes(topic)) {
    throw new Error(`${topic}: the publish path produced nothing (capture failed)`);
  }
  return [readJson<unknown>(`${FIXTURES}/${topic}.json`)];
};

describe('contracts/hub/topics — one schema per payload', () => {
  it('covers exactly the twelve topics the api and the hub exchange', () => {
    const files = readdirSync(fromRoot('contracts/hub/topics'))
      .filter((name) => name.endsWith('.v1.schema.json'))
      .map((name) => name.replace('.v1.schema.json', ''))
      .sort();
    expect(files).toEqual([...TOPICS].sort());
  });

  it.each(TOPICS)('validates %s against its v1 schema', (topic) => {
    const schema = schemaOf(topic);
    const samples = samplesFor(topic);
    expect(samples.length).toBeGreaterThan(0);
    for (const sample of samples) {
      expect(validate(schema, sample)).toEqual([]);
    }
  });

  it('validates both shapes of download.files-selected from real calls', () => {
    const samples = samplesFor('download.files-selected') as Record<string, unknown>[];
    expect(samples).toHaveLength(2);
    const shapes = samples.map((sample) => ('files' in sample ? 'files' : 'episodes')).sort();
    expect(shapes).toEqual(['episodes', 'files']);
  });
});

describe('contracts/hub/topics — the versioning rule', () => {
  it('accepts an optional field the schema does not know (additive change)', () => {
    const schema = schemaOf('download.queued');
    const [sample] = samplesFor('download.queued') as Record<string, unknown>[];
    expect(isValid(schema, { ...sample, translated_title: 'Yagate Kimi ni Naru' })).toBe(true);
  });

  it('refuses a renamed required field (breaking change)', () => {
    const schema = schemaOf('download.queued');
    const [sample] = samplesFor('download.queued') as Record<string, unknown>[];
    const { narrow_to_episodes: narrowing, ...rest } = sample!;
    const renamed = { ...rest, narrowToEpisodes: narrowing };
    const issues = validate(schema, renamed).map((issue) => issue.path);
    expect(issues).toContain('$.narrow_to_episodes');
  });

  it('accepts download.files-selected with and without season, and refuses season below 1', () => {
    const schema = schemaOf('download.files-selected');
    const base = { download_id: 'x', info_hash: 'y', episodes: [1] };
    expect(validate(schema, base)).toEqual([]);
    expect(validate(schema, { ...base, season: 2 })).toEqual([]);
    expect(validate(schema, { ...base, season: 0 }).length).toBeGreaterThan(0);
    expect(validate(schema, { ...base, season: 1.5 }).length).toBeGreaterThan(0);
  });

  it('refuses a payload that carries neither of the two mutually exclusive selections', () => {
    const schema = schemaOf('download.files-selected');
    const both = { download_id: 'x', info_hash: 'y', files: [0], episodes: [1] };
    expect(validate(schema, both).length).toBeGreaterThan(0);
    expect(validate(schema, { download_id: 'x', info_hash: 'y' }).length).toBeGreaterThan(0);
    expect(validate(schema, { download_id: 'x', info_hash: 'y', files: [0] })).toEqual([]);
  });

  it('accepts the deferred subtitle status and its reason (additive)', () => {
    const schema = schemaOf('subtitle.status');
    const [sample] = samplesFor('subtitle.status') as Record<string, unknown>[];
    expect(isValid(schema, { ...sample, status: 'deferred', reason: 'no_space' })).toBe(true);
    expect(JSON.stringify(schema)).toContain('deferred');
  });

  it('captures the AniDeck-produced subtitle.status payload and validates it against the schema', () => {
    const schema = schemaOf('subtitle.status');
    const [sample] = samplesFor('subtitle.status') as Record<string, unknown>[];
    expect(sample).toMatchObject({
      event: 'translation',
      source: 'anideck',
      status: 'ok',
      file: '/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Something.mkv',
      path: '/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Something.mkv',
      reason: 'fallback_lines=9/10',
      seconds: 12.3,
      tvdb_id: 123456,
    });
    expect(validate(schema, sample)).toEqual([]);
  });

  it('documents every subtitle.status status and reason the control plane emits', () => {
    const schema = schemaOf('subtitle.status');
    const text = JSON.stringify(schema);
    expect(text).toContain('AniDeck');
    expect(text).toContain('anideck');
    expect(text).toContain('source');
    const [sample] = samplesFor('subtitle.status') as Record<string, unknown>[];
    const statuses = ['ok', 'skipped', 'deferred', 'failure', 'translating'];
    for (const status of statuses) {
      expect(isValid(schema, { ...sample, status })).toBe(true);
      expect(text).toContain(status);
    }
    const reasonsByStatus: Record<string, string[]> = {
      ok: ['fallback_lines=9/10'],
      skipped: ['has_pt', 'no_translatable_subtitle', 'original_replaced'],
      deferred: ['no_space', 'retry_wait'],
      failure: ['qa_systemic', 'timeout', 'mux_failed', 'unexpected'],
      translating: [''],
    };
    for (const [status, reasons] of Object.entries(reasonsByStatus)) {
      for (const reason of reasons) {
        expect(isValid(schema, { ...sample, status, reason })).toBe(true);
        if (reason !== '') {
          const documented = reason.startsWith('fallback_lines=') ? 'fallback_lines=N/M' : reason;
          expect(text).toContain(documented);
        }
      }
    }
    expect(text).toContain('fallback_lines=N/M');
  });

  it('keeps subtitle.status additive and free-text compatible with legacy translator payloads', () => {
    const schema = schemaOf('subtitle.status');
    const [sample] = samplesFor('subtitle.status') as Record<string, unknown>[];
    expect(isValid(schema, { ...sample, source: 'translator', eventType: 'Translation' })).toBe(
      true,
    );
    expect(isValid(schema, { ...sample, reason: 'custom_reason', extra: true })).toBe(true);
    expect(isValid(schema, { ...sample, reason: null, status: 'skipped' })).toBe(true);
    const { path: _path, ...withoutPath } = sample;
    expect(isValid(schema, withoutPath)).toBe(true);
    expect(isValid(schema, { event: 'translation', status: 'ok', path: sample['path'] })).toBe(
      true,
    );
  });
});
