import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { ParsedReleaseData } from '../../src/db/types.js';
import type { SeriesTestApp } from './helpers.js';
import { YAGATE, createSeriesTestApp } from './helpers.js';

/**
 * Lane api-episode-lifecycle — "excluir o arquivo apaga **todos** os dados do EP".
 *
 * The measured contract: the file row, the playback progress, the watched marker, the playback
 * verdict, the queue/torrent row the episode came from and the blocklist that would refuse the next
 * grab all leave in the same delete; the episode row itself stays (`has_file=0`) so the scan and a
 * new download start clean. The specs drive the real `AppModule`, a real SQLite database and a real
 * file under the temp library, and read the answer back through the same screens the user sees.
 */

const HASH = '0123456789abcdef0123456789abcdef01234567';
const OTHER_HASH = 'fedcba9876543210fedcba9876543210fedcba98';

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (): Promise<SeriesTestApp> => {
  const app = await createSeriesTestApp();
  openApps.push(app);
  return app;
};

interface SeededEpisode {
  seriesId: number;
  episodeId: number;
  path: string;
}

/** Adds Yagate and gives episode 1 a real file, exactly as the importer would. */
const seedEpisodeWithFile = async (app: SeriesTestApp): Promise<SeededEpisode> => {
  const created = await request(app.app.getHttpServer())
    .post('/api/v1/series')
    .send({ anilistId: YAGATE.anilistId })
    .expect(201);
  const seriesId = created.body.id as number;

  const list = await request(app.app.getHttpServer())
    .get(`/api/v1/series/${seriesId}/episodes`)
    .expect(200);
  const first = list.body[0] as { id: number };

  const directory = join(app.libraryPath, YAGATE.titleRomaji);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'S01E01.mkv');
  writeFileSync(path, 'video');

  await app.db.episodes.saveFile({ episodeId: first.id, path, sourcePath: path, size: 5 });
  await app.db.episodes.setHasFile(first.id, true);
  return { seriesId, episodeId: first.id, path };
};

/** The queue row that imported episode 1, settled as `imported` and carrying its own hash. */
const seedImportedRow = async (
  app: SeriesTestApp,
  seriesId: number,
  infoHash = HASH,
): Promise<string> => {
  let item = await app.db.queue.create({ seriesId, season: 1, episodes: [1], infoHash });
  for (const next of ['published', 'downloading', 'importing', 'imported'] as const) {
    const updated = await app.db.queue.transition(item.id, next, {});
    if (updated !== null) item = updated;
  }
  return item.id;
};

/** A release the re-grab can point at, so `POST /api/v1/queue` is the real route. */
const seedRelease = async (app: SeriesTestApp, seriesId: number, infoHash: string) => {
  const [release] = await app.db.releases.insertMany([
    {
      seriesId,
      indexer: 'nyaa',
      title: '[SubsPlease] Yagate Kimi ni Haru - 01 (1080p) [REGRAB].mkv',
      guid: 'https://nyaa.si/view/2000001',
      infoHash,
      size: 1_234_567_890,
      seeders: 42,
      category: 'Anime - English-translated',
      parsed: { resolution: '1080p', season: 1, episodes: [1], subs: 'eng' } as ParsedReleaseData,
      score: 55,
      verdict: 'accepted',
      reasons: ['resolution_1080p'],
    },
  ]);
  if (release === undefined) throw new Error('release insert returned no row');
  return release;
};

const blocklistRows = (app: SeriesTestApp, infoHash: string) =>
  app.db.knex('blocklist').where('info_hash', infoHash).first();

const episodeRow = async (app: SeriesTestApp, seriesId: number, number = 1) => {
  const list = await request(app.app.getHttpServer())
    .get(`/api/v1/series/${seriesId}/episodes`)
    .expect(200);
  return (list.body as Record<string, unknown>[]).find((row) => row.number === number);
};

describe('DELETE episode file clears every fact of the episode', () => {
  it('drops file, progress and the watched marker, and the read never brings them back (A1/A5)', async () => {
    const app = await boot();
    const { seriesId, episodeId, path } = await seedEpisodeWithFile(app);
    await app.db.episodes.setWatched(episodeId, true);
    await app.db.progress.upsert({ episodeId, positionSeconds: 600, durationSeconds: 1_440 });

    // BEFORE: the card has bytes, a timing, the ✓ and the file row.
    const before = await episodeRow(app, seriesId);
    expect(before).toMatchObject({
      id: episodeId,
      hasFile: true,
      watched: true,
      progress: { positionSeconds: 600, durationSeconds: 1_440, watched: false },
      file: { path },
      playback: { state: 'ready', reason: null },
    });

    await request(app.app.getHttpServer())
      .delete(`/api/v1/series/${seriesId}/episodes/1/1/file`)
      .expect(204);

    // DURING: the delete published the one `file.removed` of the file row.
    expect(app.publisher.events.filter((event) => event.topic === 'file.removed')).toHaveLength(1);
    expect(app.publisher.events.at(-1)).toMatchObject({
      topic: 'file.removed',
      payload: { episodes: [1], info_hash: null, torrent_action: 'remove' },
    });

    // AFTER: the bytes, the rows and the marker are gone; the episode row stays.
    expect(existsSync(path)).toBe(false);
    expect(await app.db.episodes.findFile(episodeId)).toBeNull();
    expect(await app.db.progress.find(episodeId)).toBeNull();
    expect(await app.db.episodes.findById(episodeId)).toMatchObject({
      hasFile: false,
      watched: false,
      file: null,
    });

    const after = await episodeRow(app, seriesId);
    expect(after).toMatchObject({
      id: episodeId,
      hasFile: false,
      watched: false,
      progress: null,
      file: null,
      download: null,
      pack: null,
      playback: { state: 'no_file', reason: null },
    });
    // Nothing stale is painted: no timing and no file field survived in the serialized row.
    expect(after).not.toHaveProperty('progress.positionSeconds');

    const detail = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}`)
      .expect(200);
    const detailRow = (detail.body.episodes as Record<string, unknown>[]).find(
      (row) => row.number === 1,
    );
    expect(detailRow).toMatchObject({ hasFile: false, watched: false, progress: null });
  });

  it('deletes the queue row, its history and the episode blocklist, keeping unrelated refusals (A2)', async () => {
    const app = await boot();
    const { seriesId } = await seedEpisodeWithFile(app);
    const itemId = await seedImportedRow(app, seriesId);
    await app.db.queue.markEpisodeRemoved(itemId, 1);
    await app.db.knex('blocklist').insert([
      {
        info_hash: HASH,
        series_id: seriesId,
        release_id: null,
        reason: 'size_mismatch',
        created_at: '2026-12-01T00:00:00.000Z',
      },
      {
        info_hash: OTHER_HASH,
        series_id: seriesId,
        release_id: null,
        reason: 'no_video_files',
        created_at: '2026-12-01T00:00:00.000Z',
      },
    ]);

    // BEFORE: the row, its transitions and both refusals exist.
    expect(await app.db.queue.findById(itemId)).toMatchObject({ removedEpisodes: [1] });
    expect(await app.db.queue.listTransitions(itemId)).toHaveLength(5);
    expect(await blocklistRows(app, HASH)).toBeDefined();
    expect(await blocklistRows(app, OTHER_HASH)).toBeDefined();

    await request(app.app.getHttpServer())
      .delete(`/api/v1/series/${seriesId}/episodes/1/1/file`)
      .expect(204);

    // AFTER: the row and everything hanging off it are gone, and so is the hash that blocked it.
    expect(await app.db.queue.findById(itemId)).toBeNull();
    expect(await app.db.knex('queue_item_transitions').where('queue_item_id', itemId)).toHaveLength(
      0,
    );
    expect(await blocklistRows(app, HASH)).toBeUndefined();
    // Negative: a refusal of another release is not this episode's data and stays.
    expect(await blocklistRows(app, OTHER_HASH)).toBeDefined();
    await request(app.app.getHttpServer()).get(`/api/v1/queue/${itemId}`).expect(404);
    const queue = await request(app.app.getHttpServer()).get('/api/v1/queue').expect(200);
    expect(queue.body).toEqual([]);
  });

  it('trims a settled pack row instead of deleting the row that still owns other episodes (A2)', async () => {
    const app = await boot();
    const { seriesId } = await seedEpisodeWithFile(app);
    let pack = await app.db.queue.create({ seriesId, season: 1, episodes: [1, 2], infoHash: HASH });
    for (const next of ['published', 'downloading', 'importing', 'imported'] as const) {
      const updated = await app.db.queue.transition(pack.id, next, {});
      if (updated !== null) pack = updated;
    }
    await app.db.queue.markEpisodeRemoved(pack.id, 1);

    await request(app.app.getHttpServer())
      .delete(`/api/v1/series/${seriesId}/episodes/1/1/file`)
      .expect(204);

    const remaining = await app.db.queue.findById(pack.id);
    expect(remaining).toMatchObject({ episodes: [2], removedEpisodes: [] });
    // Negative: the row was not thrown away with the file it partially owned.
    expect(await app.db.queue.listTransitions(pack.id)).toHaveLength(5);
  });

  it('deletes a failed, cancelled or swapped row that names the episode (A2)', async () => {
    for (const state of ['failed', 'cancelled', 'swapped'] as const) {
      const app = await boot();
      const { seriesId } = await seedEpisodeWithFile(app);
      const row = await app.db.queue.create({
        seriesId,
        season: 1,
        episodes: [1],
        infoHash: HASH,
        state,
      });

      await request(app.app.getHttpServer())
        .delete(`/api/v1/series/${seriesId}/episodes/1/1/file`)
        .expect(204);

      expect(
        await app.db.queue.findById(row.id),
        `${state} must be purged with the file`,
      ).toBeNull();
      expect(await app.db.queue.listTransitions(row.id)).toHaveLength(0);
    }
  });

  it('keeps a live row of the same episode: purge is for settled history only (A2)', async () => {
    for (const state of ['queued', 'published', 'downloading', 'importing'] as const) {
      const app = await boot();
      const { seriesId } = await seedEpisodeWithFile(app);
      const imported = await seedImportedRow(app, seriesId);
      const live = await app.db.queue.create({
        seriesId,
        season: 1,
        episodes: [1],
        infoHash: OTHER_HASH,
        state,
      });

      await request(app.app.getHttpServer())
        .delete(`/api/v1/series/${seriesId}/episodes/1/1/file`)
        .expect(204);

      // The settled row that owned the deleted file goes...
      expect(await app.db.queue.findById(imported)).toBeNull();
      // ...while the download in flight is not the delete's to cancel.
      expect(
        await app.db.queue.findById(live.id),
        `a live ${state} row must survive the episode-file delete`,
      ).toMatchObject({ state, episodes: [1], removedEpisodes: [] });
      expect(await app.db.queue.listTransitions(live.id)).toHaveLength(1);
    }
  });

  it('starts the new download from zero, without the previous row stamps or errors (A3)', async () => {
    const app = await boot();
    const { seriesId, episodeId } = await seedEpisodeWithFile(app);
    const oldId = await seedImportedRow(app, seriesId);
    await app.db.queue.markEpisodeRemoved(oldId, 1);
    await app.db.knex('queue_items').where('id', oldId).update({
      last_error: 'old download failed',
      prepare_error: 'player_unavailable',
    });
    await app.db.progress.upsert({ episodeId, positionSeconds: 900, durationSeconds: 1_440 });
    // The very torrent the old row left behind is the one that was refused; the delete must
    // unblock that hash, not some other release's.
    await app.db.knex('blocklist').insert({
      info_hash: HASH,
      series_id: seriesId,
      release_id: null,
      reason: 'size_mismatch',
      created_at: '2026-12-01T00:00:00.000Z',
    });

    await request(app.app.getHttpServer())
      .delete(`/api/v1/series/${seriesId}/episodes/1/1/file`)
      .expect(204);

    // The real grab route, pointing at the same hash that was blocked before the delete.
    const release = await seedRelease(app, seriesId, HASH);
    const grabbed = await request(app.app.getHttpServer())
      .post('/api/v1/queue')
      .send({ releaseId: release.id })
      .expect(202);

    expect(grabbed.body).toMatchObject({
      episodes: [1],
      attempts: 0,
      lastError: null,
      prepareError: null,
      removedEpisodes: [],
      state: 'published',
    });
    expect(grabbed.body.id).not.toBe(oldId);
    // Negative: the old row and its stamps are not readable anywhere.
    expect(await app.db.queue.findById(oldId)).toBeNull();
    expect(await app.db.progress.find(episodeId)).toBeNull();

    // The new file lands on the same episode and the card starts at 0: no old timing, no ✓.
    await app.db.episodes.saveFile({ episodeId, path: '/library/regrab.mkv', size: 5 });
    await app.db.episodes.setHasFile(episodeId, true);
    expect(await episodeRow(app, seriesId)).toMatchObject({
      hasFile: true,
      watched: false,
      progress: null,
    });
  });
});
