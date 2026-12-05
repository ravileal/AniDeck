import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { QueueState } from '../../src/db/types.js';
import type { TransmissionPort } from '../../src/queue/transmission.port.js';
import type { QueueTestApp } from './helpers.js';
import { createQueueTestApp, seedQueueItem } from './helpers.js';
import { INFO_HASH } from './grab/helpers.js';

/**
 * `DELETE /api/v1/queue/:id` (dismiss-row): the explicit way out for a row that can never move
 * again. `failed` and `cancelled` rows had no verb at all — `cancel` answers 409 for both and
 * `DELETE :id/file` removes the payload but keeps the row — so a broken download sat in the queue
 * forever.
 *
 * The rules the endpoint must honour, each pinned below: only the two settled states are
 * dismissable (`wrong_state` for the rest, which have their own verb); nothing is deleted from disk
 * — not the torrent, not the payload, not the library file the row imported — the row is simply
 * forgotten; and a second call is a 404, not a second effect.
 */

interface RecordingTransmission extends TransmissionPort {
  readonly removeTorrentCalls: { infoHash: string; deleteLocalData: boolean }[];
  readonly otherCalls: string[];
}

/** Every client operation records itself; `removeTorrent` is the one a dismiss must never reach. */
const recordingTransmission = (): RecordingTransmission => {
  const removeTorrentCalls: { infoHash: string; deleteLocalData: boolean }[] = [];
  const otherCalls: string[] = [];
  return {
    removeTorrentCalls,
    otherCalls,
    async listFiles() {
      otherCalls.push('listFiles');
      return [];
    },
    async listTorrentHashes() {
      otherCalls.push('listTorrentHashes');
      return [];
    },
    async selectFiles() {
      otherCalls.push('selectFiles');
    },
    async removeTorrent(infoHash, deleteLocalData) {
      removeTorrentCalls.push({ infoHash, deleteLocalData });
    },
    async stopTorrent() {
      otherCalls.push('stopTorrent');
    },
    async startTorrent() {
      otherCalls.push('startTorrent');
    },
    async moveToTop() {
      otherCalls.push('moveToTop');
      return false;
    },
  };
};

const openApps: QueueTestApp[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const boot = async (
  options: Parameters<typeof createQueueTestApp>[0] = {},
): Promise<QueueTestApp> => {
  const app = await createQueueTestApp(options);
  openApps.push(app);
  return app;
};

describe('DELETE /api/v1/queue/:id', () => {
  it.each(['failed', 'cancelled'] as const)(
    'removes a %s row from the queue and answers 204',
    async (state) => {
      const { app, db } = await boot();
      const { item } = await seedQueueItem(db, { state });

      await request(app.getHttpServer()).delete(`/api/v1/queue/${item.id}`).expect(204);

      await expect(db.queue.findById(item.id)).resolves.toBeNull();
      // The transition history goes with the row (the FK cascades); nothing is left pointing at it.
      await expect(
        db.knex('queue_item_transitions').where('queue_item_id', item.id),
      ).resolves.toEqual([]);
    },
  );

  it.each(['queued', 'published', 'downloading', 'importing', 'imported'] as const)(
    'refuses a %s row with 409 wrong_state and keeps it',
    async (state: QueueState) => {
      const { app, db } = await boot();
      const { item } = await seedQueueItem(db, { state });

      const response = await request(app.getHttpServer())
        .delete(`/api/v1/queue/${item.id}`)
        .expect(409);

      expect(response.body).toEqual({ error: 'wrong_state' });
      await expect(db.queue.findById(item.id)).resolves.toMatchObject({ id: item.id, state });
    },
  );

  it('touches neither the torrent nor the library file the row imported', async () => {
    const library = await mkdtemp(join(tmpdir(), 'queue-dismiss-'));
    tempDirs.push(library);
    const libraryFile = join(library, 'S01E01.mkv');
    await writeFile(libraryFile, 'an episode that must survive');

    const transmission = recordingTransmission();
    const { app, db } = await boot({ env: { LIBRARY_PATH: library }, transmission });
    const { item, series } = await seedQueueItem(db, { state: 'failed' });

    // The row already imported one file: dismissing it must leave the library exactly as it was.
    const [episodeId] = await db.knex('episodes').insert({
      series_id: series.id,
      season: 1,
      number: 1,
      has_file: 1,
    });
    await db.knex('episode_files').insert({
      episode_id: episodeId,
      path: libraryFile,
      size: 27,
      imported_at: '2026-12-01T00:00:00.000Z',
      queue_item_id: item.id,
    });

    await request(app.getHttpServer()).delete(`/api/v1/queue/${item.id}`).expect(204);

    expect(transmission.removeTorrentCalls).toEqual([]);
    expect(transmission.otherCalls).toEqual([]);
    expect(existsSync(libraryFile)).toBe(true);
    await expect(db.knex('episode_files').where('episode_id', episodeId)).resolves.toHaveLength(1);
    await expect(db.knex('episodes').where('id', episodeId).first()).resolves.toMatchObject({
      has_file: 1,
    });
  });

  it('is idempotent: the second call answers 404 and does nothing else', async () => {
    const transmission = recordingTransmission();
    const { app, db, publisher } = await boot({ transmission });
    const { item } = await seedQueueItem(db, { state: 'failed' });

    await request(app.getHttpServer()).delete(`/api/v1/queue/${item.id}`).expect(204);
    const second = await request(app.getHttpServer())
      .delete(`/api/v1/queue/${item.id}`)
      .expect(404);

    expect(second.body).toEqual({ error: 'not_found' });
    expect(transmission.removeTorrentCalls).toEqual([]);
    expect(publisher.calls).toEqual([]);
  });

  it('answers 404 not_found for an unknown id', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer())
      .delete('/api/v1/queue/00000000-0000-4000-8000-000000000000')
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });

  it('forgets a row whose torrent was never added (no infohash) without asking the client', async () => {
    const transmission = recordingTransmission();
    const { app, db } = await boot({ transmission });
    const { item } = await seedQueueItem(db, { state: 'failed', infoHash: null });

    await request(app.getHttpServer()).delete(`/api/v1/queue/${item.id}`).expect(204);

    await expect(db.queue.findById(item.id)).resolves.toBeNull();
    expect(transmission.removeTorrentCalls).toEqual([]);
    expect(transmission.otherCalls).toEqual([]);
  });
});
