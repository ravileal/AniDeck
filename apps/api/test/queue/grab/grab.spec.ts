import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { QueueState } from '../../../src/db/types.js';
import type { GrabTestApp } from './helpers.js';
import { createGrabTestApp, GrabPublisher, INFO_HASH, seedRelease } from './helpers.js';

/**
 * `POST /api/v1/queue` against the real AppModule and a real in-memory SQLite database (task
 * T4.2). Covers the fresh grab, the idempotent replay, the 404, the hub-down path and the exact
 * `snake_case` payloads/transition rows the hub and the audit trail depend on.
 */

interface TransitionBody {
  from: QueueState | null;
  to: QueueState;
  eventId: number | null;
  at: string;
}

interface QueueBody {
  id: string;
  seriesId: number;
  releaseId: number | null;
  season: number;
  episodes: number[];
  state: QueueState;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  transitions: TransitionBody[];
}

const openApps: GrabTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (options: Parameters<typeof createGrabTestApp>[0] = {}) => {
  const app = await createGrabTestApp(options);
  openApps.push(app);
  return app;
};

const postGrab = (app: GrabTestApp['app'], body: Record<string, unknown>) =>
  request(app.getHttpServer()).post('/api/v1/queue').send(body);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('POST /api/v1/queue — fresh grab', () => {
  it('inserts the row, publishes both events and records their ids', async () => {
    const { app, db, publisher } = await boot();
    const { series, release } = await seedRelease(db);

    const response = await postGrab(app, { releaseId: release.id }).expect(202);
    const body = response.body as QueueBody;

    expect(body.id).toMatch(UUID_RE);
    expect(body).toMatchObject({
      seriesId: series.id,
      releaseId: release.id,
      season: 1,
      episodes: [1],
      state: 'published',
      attempts: 0,
      lastError: null,
    });
    expect(body.createdAt).toMatch(ISO_RE);
    expect(body.updatedAt).toMatch(ISO_RE);

    expect(body.transitions).toEqual([
      { from: null, to: 'queued', eventId: null, at: expect.stringMatching(ISO_RE) },
      { from: 'queued', to: 'published', eventId: 100, at: expect.stringMatching(ISO_RE) },
      { from: 'published', to: 'published', eventId: 101, at: expect.stringMatching(ISO_RE) },
    ]);

    const [queued, grabbed] = publisher.calls;
    if (queued === undefined || grabbed === undefined) {
      throw new Error('expected one download.queued and one episode.grabbed publish');
    }

    expect(publisher.topics()).toEqual(['download.queued', 'episode.grabbed']);
    expect(queued.options).toEqual({ idempotencyKey: body.id });
    expect(grabbed.options).toEqual({ idempotencyKey: `${body.id}:grabbed` });
    expect(queued.payload).toEqual({
      download_id: body.id,
      title: release.title,
      magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
      torrent_url: null,
      info_hash: INFO_HASH,
      series_id: series.id,
      series_title: 'Yagate Kimi ni Naru',
      dir: '/library/Yagate Kimi ni Naru',
      season: 1,
      episodes: [1],
      active_episodes: [1],
      narrow_to_episodes: false,
      indexer: 'nyaa',
      size: release.size,
      quality: '1080p',
    });
    expect(grabbed.payload).toEqual({
      event: 'Grab',
      title: 'Yagate Kimi ni Naru',
      series_id: series.id,
      season: 1,
      episodes: [1],
      download_id: body.id,
      path: null,
    });

    // The wire contract is snake_case; a camelCase key would silently break the subscriber.
    for (const payload of [queued.payload, grabbed.payload]) {
      expect(Object.keys(payload).every((key) => /^[a-z][a-z0-9_]*$/.test(key))).toBe(true);
    }
    expect(Array.isArray((queued.payload as { episodes: unknown }).episodes)).toBe(true);
    expect(
      (queued.payload as { episodes: unknown[] }).episodes.every(
        (episode) => typeof episode === 'number',
      ),
    ).toBe(true);

    // The persisted audit trail is the one returned in the response.
    await expect(db.queue.listTransitions(body.id)).resolves.toEqual(body.transitions);
  });

  it('takes episodes from the body or parsed release but season from the series (spec 65)', async () => {
    const { app, db, publisher } = await boot();
    const { release } = await seedRelease(db, {
      parsed: { resolution: '720p', season: 2, episodes: [5, 6] },
    });

    const fromParsed = await postGrab(app, { releaseId: release.id }).expect(202);
    expect(fromParsed.body).toMatchObject({ season: 1, episodes: [5, 6] });
    expect(publisher.calls[0]?.payload).toMatchObject({
      season: 1,
      episodes: [5, 6],
      quality: '720p',
    });

    const { app: second, db: secondDb, publisher: secondPublisher } = await boot();
    const { release: secondRelease } = await seedRelease(secondDb);

    const overridden = await postGrab(second, {
      releaseId: secondRelease.id,
      season: 3,
      episodes: [7, 8],
    }).expect(202);
    expect(overridden.body).toMatchObject({ season: 3, episodes: [7, 8] });
    expect(secondPublisher.calls[0]?.payload).toMatchObject({ season: 3, episodes: [7, 8] });
  });

  it('uses the guid as torrent_url when the release has no infohash', async () => {
    const { app, db, publisher } = await boot();
    const { release } = await seedRelease(db, {
      indexer: 'tokyotosho',
      infoHash: null,
      guid: 'https://www.tokyotosho.info/details.php?id=42',
    });

    await postGrab(app, { releaseId: release.id }).expect(202);

    expect(publisher.calls[0]?.payload).toMatchObject({
      magnet: null,
      info_hash: null,
      torrent_url: 'https://www.tokyotosho.info/details.php?id=42',
    });
  });
});

describe('POST /api/v1/queue — idempotency', () => {
  it('answers 200 on the second POST, reuses the row and publishes nothing', async () => {
    const { app, db, publisher } = await boot();
    const { release } = await seedRelease(db);

    const first = await postGrab(app, { releaseId: release.id }).expect(202);
    const firstBody = first.body as QueueBody;

    const second = await postGrab(app, { releaseId: release.id, season: 9 }).expect(200);
    const secondBody = second.body as QueueBody;

    expect(secondBody.id).toBe(firstBody.id);
    expect(secondBody).toMatchObject({
      state: 'published',
      season: 1,
      episodes: [1],
      lastError: null,
    });
    expect(secondBody.transitions).toEqual(firstBody.transitions);

    // Only the first POST published: the hub sees exactly one download.queued/episode.grabbed.
    expect(publisher.topics()).toEqual(['download.queued', 'episode.grabbed']);
    await expect(db.queue.count()).resolves.toBe(1);
  });
});

describe('POST /api/v1/queue — errors and outages', () => {
  it('answers 404 release_not_found and writes nothing', async () => {
    const { app, db, publisher } = await boot();

    const response = await postGrab(app, { releaseId: 999 }).expect(404);

    expect(response.body).toEqual({ error: 'release_not_found' });
    expect(publisher.calls).toHaveLength(0);
    await expect(db.queue.count()).resolves.toBe(0);
  });

  it('keeps the row queued with lastError when the hub is down', async () => {
    const { app, db, publisher } = await boot();
    publisher.setDownAll();
    const { release } = await seedRelease(db);

    const response = await postGrab(app, { releaseId: release.id }).expect(202);
    const body = response.body as QueueBody;

    expect(body).toMatchObject({ state: 'queued', lastError: 'hub_unavailable', attempts: 0 });
    expect(body.transitions).toEqual([
      { from: null, to: 'queued', eventId: null, at: expect.stringMatching(ISO_RE) },
      { from: 'queued', to: 'queued', eventId: null, at: expect.stringMatching(ISO_RE) },
    ]);

    // The grab is not announced when the download never reached the hub; retry republishes it.
    expect(publisher.topics()).toEqual(['download.queued']);
    await expect(db.queue.count()).resolves.toBe(1);
  });

  it('treats a throwing publisher as an outage instead of a 5xx', async () => {
    const publisher = new GrabPublisher().setThrowing('download.queued');
    const { app, db } = await boot({ publisher });
    const { release } = await seedRelease(db);

    const response = await postGrab(app, { releaseId: release.id }).expect(202);
    expect(response.body).toMatchObject({ state: 'queued', lastError: 'hub_unavailable' });
  });

  it('stays published with lastError when only episode.grabbed fails', async () => {
    const { app, db, publisher } = await boot();
    publisher.setDown('episode.grabbed');
    const { release } = await seedRelease(db);

    const response = await postGrab(app, { releaseId: release.id }).expect(202);
    const body = response.body as QueueBody;

    expect(body).toMatchObject({ state: 'published', lastError: 'hub_unavailable' });
    expect(body.transitions.map((transition) => transition.eventId)).toEqual([null, 100, null]);
    expect(publisher.topics()).toEqual(['download.queued', 'episode.grabbed']);
  });

  it('rejects a missing/non-positive releaseId, season or episodes', async () => {
    const { app, db } = await boot();
    const { release } = await seedRelease(db);

    await postGrab(app, {}).expect(400);
    await postGrab(app, { releaseId: 0 }).expect(400);
    await postGrab(app, { releaseId: release.id, season: 0 }).expect(400);
    await postGrab(app, { releaseId: release.id, episodes: [] }).expect(400);
    await postGrab(app, { releaseId: release.id, episodes: ['1'] }).expect(400);

    await expect(db.queue.count()).resolves.toBe(0);
  });
});
