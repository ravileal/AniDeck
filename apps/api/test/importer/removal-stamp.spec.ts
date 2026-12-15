import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { ImporterTestApp } from './helpers.js';
import { QueueEventService } from '../../src/queue/queue.events.js';
import {
  INFO_HASH,
  RELEASE_TITLE,
  createImporterTestApp,
  seedImport,
  writeDownload,
} from './helpers.js';

/**
 * T52 — the removal stamp stops growing.
 *
 * "File removed" is stamped on the queue rows that imported an episode so the playback refuses the
 * player's finished torrent of an episode whose library file was deleted. Nothing ever cleared it,
 * so on a re-grab the newest row could still carry the stamp and the freshly imported file would be
 * refused as if it had been deleted. The real import (the `download.completed` subscriber with the
 * real `ImporterService`, a real database and real temporary trees) is what this spec drives.
 */

const openApps: ImporterTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (): Promise<ImporterTestApp> => {
  const app = await createImporterTestApp();
  openApps.push(app);
  return app;
};

const completion = (downloadId: string, dir: string) => ({
  event: 'torrent-done',
  info_hash: INFO_HASH.toUpperCase(),
  name: RELEASE_TITLE,
  dir,
  download_id: downloadId,
});

describe('download.completed clears the removal stamp of the episode it imports (T52)', () => {
  it('drops the stamp once the file is back on disk', async () => {
    const app = await boot();
    const { series, item } = await seedImport(app.db, { state: 'downloading' });

    // The episode was deleted before this re-grab; the row that imported it carries the stamp.
    await app.db.queue.markEpisodeRemoved(item.id, 1);
    expect((await app.db.queue.findById(item.id))?.removedEpisodes).toEqual([1]);

    const { directory } = await writeDownload(app.downloads, 'stamp', 'video');
    await request(app.app.getHttpServer())
      .post('/api/v1/events/download.completed')
      .set('X-Event-Hub-Event', '9101')
      .type('json')
      .send(JSON.stringify(completion(item.id, directory)))
      .expect(200);
    await app.app.get(QueueEventService).whenIdle();

    const [episode] = await app.db.episodes.listBySeries(series.id);
    expect(episode?.hasFile).toBe(true);
    expect(episode?.file?.path).toBe(
      path.join(
        app.library,
        series.titleRomaji,
        `${series.titleRomaji} - S01E01 - The Rose Prince.mkv`,
      ),
    );
    // The stamp that made the playback refuse this file is gone with it.
    expect((await app.db.queue.findById(item.id))?.removedEpisodes).toEqual([]);
  });
});
