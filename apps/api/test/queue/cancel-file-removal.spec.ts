import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { EpisodeFile, QueueItem, QueueState, Series } from '../../src/db/types.js';
import type { DatabaseContext } from '../../src/db/index.js';
import { CANCEL_REMOVAL } from '../../src/queue/queue.cancel.providers.js';
import type { CancelRemoval } from '../../src/queue/queue.cancel.providers.js';
import type { TransmissionPort } from '../../src/queue/transmission.port.js';
import type { ImporterTestApp } from '../importer/helpers.js';
import {
  INFO_HASH as IMPORT_INFO_HASH,
  createImporterTestApp,
  seedImport,
  writeDownload,
} from '../importer/helpers.js';
import { QueueEventService } from '../../src/queue/queue.events.js';
import type { QueueTestApp } from './helpers.js';
import { createQueueTestApp, seedQueueItem } from './helpers.js';
import { INFO_HASH } from './grab/helpers.js';

/**
 * Cancel owns exactly the library files its own row imported (T65).
 *
 * `episode_files` now records the queue row behind every file, so a cancel inside the import window
 * can take its own half-written file back. The regression this pins is the other direction: an old
 * branch guessed from the series roster (`series/season/episodes[]`) and would delete a file a
 * *different* row imported — a pack grab keeps the parser's whole range, so two rows routinely name
 * the same episode.
 */

const openApps: QueueTestApp[] = [];
const openImporterApps: ImporterTestApp[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(openImporterApps.splice(0).map((app) => app.close()));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Torrent client that records the removals cancel asks for and never answers with a torrent. */
class RecordingTransmission implements TransmissionPort {
  readonly removed: { hash: string; deleteLocalData: boolean }[] = [];

  async listFiles(): Promise<never[]> {
    return [];
  }

  async selectFiles(): Promise<void> {}

  async removeTorrent(infoHash: string, deleteLocalData: boolean): Promise<void> {
    this.removed.push({ hash: infoHash, deleteLocalData });
  }

  async stopTorrent(): Promise<void> {}

  async startTorrent(): Promise<void> {}

  async moveToTop(): Promise<boolean> {
    return true;
  }
}

interface CancelApp {
  app: QueueTestApp;
  library: string;
}

const boot = async (): Promise<CancelApp> => {
  const library = await mkdtemp(path.join(os.tmpdir(), 'anime-cancel-'));
  tempDirs.push(library);
  const app = await createQueueTestApp({
    env: { LIBRARY_PATH: library },
    transmission: new RecordingTransmission(),
  });
  openApps.push(app);
  return { app, library };
};

const PATH_TO: Readonly<Record<QueueState, readonly QueueState[]>> = {
  queued: [],
  published: ['published'],
  downloading: ['published', 'downloading'],
  importing: ['published', 'downloading', 'importing'],
  imported: ['published', 'downloading', 'importing', 'imported'],
  failed: ['failed'],
  cancelled: ['cancelled'],
  swapped: ['published', 'swapped'],
};

/** A second row on an existing series, walked through the transitions its state needs. */
const seedRowOnSeries = async (
  db: DatabaseContext,
  series: Series,
  releaseId: number,
  episodes: readonly number[],
  state: QueueState,
): Promise<QueueItem> => {
  let item = await db.queue.create({
    seriesId: series.id,
    releaseId,
    season: 1,
    episodes: [...episodes],
    magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
    torrentUrl: null,
    infoHash: INFO_HASH,
  });
  for (const next of PATH_TO[state]) {
    const updated = await db.queue.transition(item.id, next, { lastError: null });
    if (updated === null) throw new Error(`queue item ${item.id} disappeared while seeding`);
    item = updated;
  }
  return item;
};

interface SeededFile {
  episodeId: number;
  target: string;
  file: EpisodeFile;
}

/** Writes a real library file and the `episode_files` row that attributes it to `queueItemId`. */
const seedLibraryFile = async (
  db: DatabaseContext,
  library: string,
  series: Series,
  number: number,
  queueItemId: string | null,
): Promise<SeededFile> => {
  const [episode] = await db.episodes.createMany(series.id, [{ season: 1, number }]);
  if (episode === undefined) throw new Error('episode was not created');
  const folder = path.join(library, series.titleRomaji);
  await mkdir(folder, { recursive: true });
  const target = path.join(folder, `episode ${number}.mkv`);
  await writeFile(target, `bytes of episode ${number}`);
  const file = await db.episodes.saveFile({
    episodeId: episode.id,
    path: target,
    sourcePath: `pack/episode ${number}.mkv`,
    method: 'copy',
    size: 42,
    queueItemId,
  });
  await db.episodes.setHasFile(episode.id, true);
  return { episodeId: episode.id, target, file };
};

const fileRemovedEvents = (app: QueueTestApp) =>
  app.publisher.calls.filter((call) => call.topic === 'file.removed');

const existsOnDisk = async (target: string): Promise<boolean> => {
  try {
    await readFile(target);
    return true;
  } catch {
    return false;
  }
};

describe('POST /api/v1/queue/:id/cancel — the library files of that row only (T65)', () => {
  it('a pack row cancelled does NOT delete an episode another row imported', async () => {
    const { app, library } = await boot();
    const { series, release, item: imported } = await seedQueueItem(app.db, { state: 'imported' });
    const seeded = await seedLibraryFile(app.db, library, series, 1, imported.id);
    // A pack grab keeps the parser's whole range, so row B names episode 1 as well.
    const pack = await seedRowOnSeries(app.db, series, release.id, [1, 2, 3], 'published');

    await request(app.app.getHttpServer()).post(`/api/v1/queue/${pack.id}/cancel`).expect(202);

    // Roster guessing (the old branch) deleted this file because row B named episode 1.
    expect(
      await existsOnDisk(seeded.target),
      'the old roster-guessing branch deleted a file another row imported: attribution must keep it',
    ).toBe(true);
    const episodes = await app.db.episodes.listBySeries(series.id);
    expect(episodes.find((row) => row.number === 1)?.hasFile).toBe(true);
    expect(episodes.find((row) => row.number === 1)?.file?.queueItemId).toBe(imported.id);
    expect(fileRemovedEvents(app)).toHaveLength(0);
    await expect(app.db.queue.findById(pack.id)).resolves.toMatchObject({
      state: 'cancelled',
      removedEpisodes: [],
    });
  });

  it('a row cancelled inside the import window removes its own file', async () => {
    const { app, library } = await boot();
    const { series, release } = await seedQueueItem(app.db, { state: 'imported' });
    const row = await seedRowOnSeries(app.db, series, release.id, [1, 2], 'published');
    const seeded = await seedLibraryFile(app.db, library, series, 1, row.id);
    await app.db.episodes.setWatched(seeded.episodeId, true);
    await app.db.progress.upsert({
      episodeId: seeded.episodeId,
      positionSeconds: 12,
      durationSeconds: 1_440,
    });

    await request(app.app.getHttpServer()).post(`/api/v1/queue/${row.id}/cancel`).expect(202);

    expect(
      await existsOnDisk(seeded.target),
      'the cancelled row still owns its half-imported file',
    ).toBe(false);
    const episode = (await app.db.episodes.listBySeries(series.id)).find((row) => row.number === 1);
    expect(episode?.file).toBeNull();
    expect(episode?.hasFile).toBe(false);
    // The cancel removes the file it half-imported, not the user's own "assistido" marker: only
    // the episode-file delete (lane api-episode-lifecycle) clears `watched`.
    expect(episode?.watched).toBe(true);
    await expect(app.db.progress.find(seeded.episodeId)).resolves.toBeNull();

    const published = fileRemovedEvents(app);
    expect(published).toHaveLength(1);
    expect(published[0]?.payload).toMatchObject({
      event: 'EpisodeFileDelete',
      path: seeded.target,
      torrent_path: seeded.file.sourcePath,
      info_hash: INFO_HASH,
      download_id: row.id,
      season: 1,
      episodes: [1],
      torrent_action: 'remove',
    });
    expect(published[0]?.options.idempotencyKey).toBe(`file:${seeded.file.id}:removed`);
    await expect(app.db.queue.findById(row.id)).resolves.toMatchObject({
      state: 'cancelled',
      removedEpisodes: [1],
    });
  });

  it('never removes a file whose origin is unknown (queue_item_id null), even when the roster matches', async () => {
    const { app, library } = await boot();
    const { series, release } = await seedQueueItem(app.db, { state: 'imported' });
    const legacy = await seedLibraryFile(app.db, library, series, 1, null);
    const pack = await seedRowOnSeries(app.db, series, release.id, [1], 'published');

    await request(app.app.getHttpServer()).post(`/api/v1/queue/${pack.id}/cancel`).expect(202);

    expect(await existsOnDisk(legacy.target), 'a file of unknown origin is never removed').toBe(
      true,
    );
    const episode = (await app.db.episodes.listBySeries(series.id)).find((row) => row.number === 1);
    expect(episode?.file?.queueItemId).toBeNull();
    expect(fileRemovedEvents(app)).toHaveLength(0);
  });

  it('is idempotent: a second cancel and a second removal publish nothing new', async () => {
    const { app, library } = await boot();
    const { series, release } = await seedQueueItem(app.db, { state: 'imported' });
    const row = await seedRowOnSeries(app.db, series, release.id, [1], 'published');
    const seeded = await seedLibraryFile(app.db, library, series, 1, row.id);

    await request(app.app.getHttpServer()).post(`/api/v1/queue/${row.id}/cancel`).expect(202);
    await request(app.app.getHttpServer()).post(`/api/v1/queue/${row.id}/cancel`).expect(409);
    expect(fileRemovedEvents(app)).toHaveLength(1);

    const removal = app.app.get<CancelRemoval>(CANCEL_REMOVAL);
    const stored = await app.db.queue.findById(row.id);
    if (stored === null) throw new Error('the cancelled row disappeared');
    await expect(removal(stored)).resolves.toBe(0);
    expect(await existsOnDisk(seeded.target)).toBe(false);
    expect(fileRemovedEvents(app)).toHaveLength(1);
  });
});

describe('the importer attributes every file it writes to its queue row (T65)', () => {
  it('stamps the item id on the episode_files row the import inserts', async () => {
    const app = await createImporterTestApp();
    openImporterApps.push(app);
    const { series, item } = await seedImport(app.db, { state: 'downloading' });
    const { directory } = await writeDownload(app.downloads, 'origin', 'video bytes');

    await request(app.app.getHttpServer())
      .post('/api/v1/events/download.completed')
      .set('X-Event-Hub-Event', '9201')
      .type('json')
      .send(
        JSON.stringify({
          event: 'torrent-done',
          info_hash: IMPORT_INFO_HASH.toUpperCase(),
          name: 'pack',
          dir: directory,
          download_id: item.id,
        }),
      )
      .expect(200);
    await app.app.get(QueueEventService).whenIdle();

    const [episode] = await app.db.episodes.listBySeries(series.id);
    expect(episode?.file?.queueItemId).toBe(item.id);
  });
});
