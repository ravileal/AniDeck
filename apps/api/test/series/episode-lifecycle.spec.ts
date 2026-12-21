import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isGrabActiveState } from '@ravileal/anideck-domain';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { ParsedReleaseData } from '../../src/db/types.js';
import { reconcileMissingTorrents, TORRENT_MISSING } from '../../src/queue/queue.reconcile.js';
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

const boot = async (
  options: { playerEnabled?: boolean; playerUrl?: string } = {},
): Promise<SeriesTestApp> => {
  const app = await createSeriesTestApp(options);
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

  const metadata = statSync(path);
  await app.db.episodes.saveFile({
    episodeId: first.id,
    path,
    sourcePath: path,
    size: metadata.size,
    playback: {
      state: 'ready',
      reason: null,
      path,
      size: metadata.size,
      mtimeMs: metadata.mtimeMs,
    },
  });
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
const seedRelease = async (
  app: SeriesTestApp,
  seriesId: number,
  infoHash: string,
  title = '[SubsPlease] Yagate Kimi ni Haru - 01 (1080p) [REGRAB].mkv',
) => {
  const [release] = await app.db.releases.insertMany([
    {
      seriesId,
      indexer: 'nyaa',
      title,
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
    // Spec 58 / M-4: a ready verdict is only advertised with playback configured.
    const app = await boot({ playerEnabled: true, playerUrl: 'https://player.example' });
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
      thumbUrl: null,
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

  it('retires a live row when the delete takes its torrent away (A2)', async () => {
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

      // ANTES: the episode reads the live row as its download, with no removal stamp.
      const before = await episodeRow(app, seriesId);
      expect(before?.download).toMatchObject({ queueItemId: live.id, state });
      expect(await app.db.queue.findById(live.id)).toMatchObject({
        state,
        downloadRemovedAt: null,
      });

      await request(app.app.getHttpServer())
        .delete(`/api/v1/series/${seriesId}/episodes/1/1/file`)
        .expect(204);

      // DURANTE: the event tells the executor to drop that torrent and names its row.
      const removed = app.publisher.events.filter((event) => event.topic === 'file.removed');
      expect(removed).toHaveLength(1);
      expect(removed[0]?.payload).toMatchObject({
        torrent_action: 'remove',
        info_hash: OTHER_HASH,
        download_id: live.id,
      });

      // DEPOIS: the row is history — stamped and terminal — no longer an active download.
      const afterRow = await app.db.queue.findById(live.id);
      expect(afterRow).toMatchObject({ state: 'cancelled', lastError: 'torrent_removed' });
      expect(afterRow?.downloadRemovedAt).not.toBeNull();
      expect(isGrabActiveState(afterRow?.state)).toBe(false);
      expect((await app.db.queue.listTransitions(live.id)).at(-1)).toMatchObject({
        from: state,
        to: 'cancelled',
      });
      // S71: the retired row no longer names the deleted episode, so the episode reads no
      // download at all instead of pointing at the cancelled history row.
      expect(afterRow?.episodes).toEqual([]);
      const after = await episodeRow(app, seriesId);
      expect(after?.download ?? null).toBeNull();
      expect(after?.thumbUrl ?? null).toBeNull();
      // The settled row that owned the deleted file is still purged with it.
      expect(await app.db.queue.findById(imported)).toBeNull();
    }
  });

  it('re-grabs on /watch after the torrent was removed, leaving the old row untouched', async () => {
    const app = await boot();
    const { seriesId } = await seedEpisodeWithFile(app);
    const old = await app.db.queue.create({
      seriesId,
      season: 1,
      episodes: [1],
      infoHash: OTHER_HASH,
      state: 'published',
    });
    // The watch route selects from served releases, so this row must name the actual series.
    const release = await seedRelease(
      app,
      seriesId,
      HASH,
      `[SubsPlease] ${YAGATE.titleRomaji} - 01 (1080p) [REGRAB].mkv`,
    );
    expect(release.id).toBeGreaterThan(0);

    // ANTES: the episode points at the live row and no download was queued in this app.
    const before = await episodeRow(app, seriesId);
    expect(before?.download).toMatchObject({ queueItemId: old.id, state: 'published' });
    expect(app.publisher.events.filter((event) => event.topic === 'download.queued')).toHaveLength(
      0,
    );

    await request(app.app.getHttpServer())
      .delete(`/api/v1/series/${seriesId}/episodes/1/1/file`)
      .expect(204);

    // DURANTE: the row is retired by the delete, before any watchdog could call it missing.
    const retired = await app.db.queue.findById(old.id);
    expect(retired).toMatchObject({ state: 'cancelled', lastError: 'torrent_removed' });
    expect(retired?.downloadRemovedAt).not.toBeNull();
    expect(app.publisher.events.at(-1)?.payload).toMatchObject({
      torrent_action: 'remove',
      download_id: old.id,
    });
    const transitionsAfterDelete = await app.db.queue.listTransitions(old.id);

    // DEPOIS: watch answers 202 with a fresh row, not a preparation of the retired one.
    const watched = await request(app.app.getHttpServer())
      .post(`/api/v1/series/${seriesId}/episodes/1/1/watch`)
      .expect(202);
    expect(watched.body).toMatchObject({ state: 'preparing', playback: null });
    expect(typeof watched.body.queueItemId).toBe('string');
    expect(watched.body.queueItemId).not.toBe(old.id);

    const queued = app.publisher.events.filter((event) => event.topic === 'download.queued');
    expect(queued).toHaveLength(1);
    expect(queued[0]?.payload).toMatchObject({
      download_id: watched.body.queueItemId,
      episodes: [1],
    });
    expect(app.publisher.events.some((event) => event.topic === 'episode.grabbed')).toBe(true);
    expect(await app.db.queue.findById(watched.body.queueItemId as string)).toMatchObject({
      episodes: [1],
    });
    // Negative: the retired row kept its stamp and received no preparation or new transition.
    expect(await app.db.queue.findById(old.id)).toMatchObject({
      state: 'cancelled',
      lastError: 'torrent_removed',
    });
    expect((await app.db.queue.findById(old.id))?.downloadRemovedAt).toBe(
      retired?.downloadRemovedAt,
    );
    expect(await app.db.queue.listTransitions(old.id)).toEqual(transitionsAfterDelete);
    expect(
      queued.some(
        (event) =>
          event.payload && (event.payload as { download_id?: string }).download_id === old.id,
      ),
    ).toBe(false);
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

describe('torrent_missing is still the verdict without a DELETE', () => {
  it('fails an in-flight row whose hash the client does not hold (A2)', async () => {
    const app = await boot();
    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);
    const seriesId = created.body.id as number;
    const row = await app.db.queue.create({
      seriesId,
      season: 1,
      episodes: [1],
      infoHash: HASH,
      state: 'published',
    });

    // ANTES: the row is in flight and no delete ever touched it.
    expect(await app.db.queue.findById(row.id)).toMatchObject({
      state: 'published',
      lastError: null,
      downloadRemovedAt: null,
    });
    expect(app.publisher.events.filter((event) => event.topic === 'file.removed')).toHaveLength(0);

    // DURANTE: the client answers with no torrents at all; that is a verdict, not an outage.
    const report = await reconcileMissingTorrents(
      { queue: app.db.queue, transmission: app.transmission, config: app.config },
      new Date(Date.now() + 3_600_000),
    );

    // DEPOIS: the honest verdict is torrent_missing, not a delete-driven retirement.
    expect(report).toMatchObject({ ok: true, failed: 1 });
    expect(await app.db.queue.findById(row.id)).toMatchObject({
      state: 'failed',
      lastError: TORRENT_MISSING,
    });
    expect((await app.db.queue.findById(row.id))?.downloadRemovedAt).toBeNull();
    expect(app.publisher.events.filter((event) => event.topic === 'file.removed')).toHaveLength(0);
  });
});
