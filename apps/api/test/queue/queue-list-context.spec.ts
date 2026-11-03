import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { QueueState, QueueTransition } from '../../src/db/types.js';
import type { QueueTestApp } from './helpers.js';
import { createQueueTestApp, seedQueueItem } from './helpers.js';
import { seedRelease } from './grab/helpers.js';

/**
 * T9.12 acceptance: a queue row names the anime, the release it came from and the timeline it
 * walked. The list is the endpoint the UI polls, so it must carry all three without a per-row
 * query; the detail/grab/retry/cancel answers carry the same shape.
 */

interface TimelineBody {
  state: QueueState;
  at: string;
}

interface SourceBody {
  indexer: string;
  title: string;
  pageUrl: string | null;
  infoHash: string | null;
  size: number;
  category: string | null;
}

interface QueueBody {
  id: string;
  state: QueueState;
  series: { id: number; title: string };
  source: SourceBody | null;
  timeline: TimelineBody[];
  translation: null;
  transitions?: unknown[];
}

const openApps: QueueTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (options: Parameters<typeof createQueueTestApp>[0] = {}) => {
  const app = await createQueueTestApp(options);
  openApps.push(app);
  return app;
};

/** The expectation the spec states: first transition into each state, chronological. */
const expectedTimeline = (transitions: QueueTransition[]): TimelineBody[] => {
  const seen = new Set<QueueState>();
  const timeline: TimelineBody[] = [];
  for (const transition of transitions) {
    if (seen.has(transition.to)) continue;
    seen.add(transition.to);
    timeline.push({ state: transition.to, at: transition.at });
  }
  return timeline;
};

const listOne = async (app: QueueTestApp, id: string): Promise<QueueBody> => {
  const response = await request(app.getHttpServer()).get('/api/v1/queue').expect(200);
  const body = response.body as QueueBody[];
  const row = body.find((item) => item.id === id);
  if (row === undefined) throw new Error(`queue item ${id} missing from the list`);
  return row;
};

describe('GET /api/v1/queue — row context', () => {
  it('returns the series title, the release provenance and the walked timeline', async () => {
    const { app, db } = await boot();
    const seeded = await seedQueueItem(db, { state: 'importing' });

    const row = await listOne(app, seeded.item.id);

    expect(row.series).toEqual({
      id: seeded.series.id,
      title: seeded.series.titleRomaji,
    });
    expect(row.source).toEqual({
      indexer: 'nyaa',
      title: seeded.release.title,
      pageUrl: seeded.release.guid,
      infoHash: seeded.release.infoHash,
      size: seeded.release.size,
      category: seeded.release.category,
    });
    expect(row.source?.pageUrl).toMatch(/^https:\/\/nyaa\.si\/view\/\d+$/);

    const transitions = await db.queue.listTransitions(seeded.item.id);
    expect(row.timeline).toEqual(expectedTimeline(transitions));
    expect(row.timeline.map((entry) => entry.state)).toEqual([
      'queued',
      'published',
      'downloading',
      'importing',
    ]);
    expect(row.translation).toBeNull();
  });

  it('answers pageUrl null for a guid that is not an absolute http(s) URL', async () => {
    const { app, db } = await boot();
    const seeded = await seedQueueItem(db, {
      releaseOverrides: { guid: 'urn:btih:abc', infoHash: null },
    });

    const row = await listOne(app, seeded.item.id);

    expect(row.source?.pageUrl).toBeNull();
    expect(row.source?.infoHash).toBeNull();
    // The rest of the provenance is still the verbatim release.
    expect(row.source?.title).toBe(seeded.release.title);
    expect(row.source?.indexer).toBe('nyaa');
  });

  it('keeps the first transition timestamp for queued after a retry and a duplicate publish', async () => {
    const { app, db } = await boot();
    const seeded = await seedQueueItem(db, { state: 'failed', lastError: 'target_exists' });
    const first = (await db.queue.listTransitions(seeded.item.id))[0];
    if (first === undefined) throw new Error('seeded item has no creation transition');

    await request(app.getHttpServer()).post(`/api/v1/queue/${seeded.item.id}/retry`).expect(202);
    // The grab writes two `published → published` audit rows carrying hub event ids.
    await db.queue.transition(seeded.item.id, 'published', { eventId: 901 });
    await db.queue.transition(seeded.item.id, 'published', { eventId: 902 });

    const transitions = await db.queue.listTransitions(seeded.item.id);
    const row = await listOne(app, seeded.item.id);

    // Creation row, `failed → queued` and the retry's `queued → queued` audit row.
    expect(transitions.filter((entry) => entry.to === 'queued')).toHaveLength(3);
    expect(transitions.filter((entry) => entry.to === 'published')).toHaveLength(2);
    expect(row.timeline).toEqual(expectedTimeline(transitions));
    expect(row.timeline[0]).toEqual({ state: 'queued', at: first.at });
    expect(row.timeline.map((entry) => entry.state)).toEqual(['queued', 'failed', 'published']);
  });
});

describe('queue endpoints — same enriched shape', () => {
  it('fills series/source/timeline on detail, retry and cancel', async () => {
    const { app, db } = await boot();
    const failed = await seedQueueItem(db, { state: 'failed' });
    const published = await seedQueueItem(db, { state: 'published' });

    const detail = await request(app.getHttpServer())
      .get(`/api/v1/queue/${failed.item.id}`)
      .expect(200);
    expect((detail.body as QueueBody).series.title).toBe(failed.series.titleRomaji);
    expect((detail.body as QueueBody).source?.indexer).toBe('nyaa');
    expect((detail.body as QueueBody).timeline.map((entry) => entry.state)).toEqual([
      'queued',
      'failed',
    ]);

    const retried = await request(app.getHttpServer())
      .post(`/api/v1/queue/${failed.item.id}/retry`)
      .expect(202);
    expect((retried.body as QueueBody).series.title).toBe(failed.series.titleRomaji);
    expect((retried.body as QueueBody).source?.pageUrl).toBe(failed.release.guid);
    expect((retried.body as QueueBody).timeline.map((entry) => entry.state)).toEqual([
      'queued',
      'failed',
    ]);

    const cancelled = await request(app.getHttpServer())
      .post(`/api/v1/queue/${published.item.id}/cancel`)
      .expect(202);
    expect((cancelled.body as QueueBody).series.title).toBe(published.series.titleRomaji);
    expect((cancelled.body as QueueBody).source?.title).toBe(published.release.title);
    expect((cancelled.body as QueueBody).timeline.map((entry) => entry.state)).toEqual([
      'queued',
      'published',
      'cancelled',
    ]);
  });

  it('fills the same fields on the fresh 202 and the idempotent 200 of POST /queue', async () => {
    const { app, db } = await boot();
    const { series, release } = await seedRelease(db);

    const fresh = await request(app.getHttpServer())
      .post('/api/v1/queue')
      .send({ releaseId: release.id })
      .expect(202);
    const freshBody = fresh.body as QueueBody;

    expect(freshBody.series).toEqual({ id: series.id, title: series.titleRomaji });
    expect(freshBody.source).toEqual({
      indexer: 'nyaa',
      title: release.title,
      pageUrl: release.guid,
      infoHash: release.infoHash,
      size: release.size,
      category: release.category,
    });
    expect(freshBody.timeline.map((entry) => entry.state)).toEqual(['queued', 'published']);
    expect(freshBody.translation).toBeNull();

    const replay = await request(app.getHttpServer())
      .post('/api/v1/queue')
      .send({ releaseId: release.id })
      .expect(200);
    const replayBody = replay.body as QueueBody;

    expect(replayBody.id).toBe(freshBody.id);
    expect(replayBody.series).toEqual(freshBody.series);
    expect(replayBody.source).toEqual(freshBody.source);
    expect(replayBody.timeline).toEqual(freshBody.timeline);
  });
});
