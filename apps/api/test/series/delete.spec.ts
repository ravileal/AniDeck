import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { SeriesTestApp } from './helpers.js';
import { RecordingPublisher, YAGATE, createSeriesTestApp } from './helpers.js';

/**
 * `DELETE /api/v1/series/:id` (task T2.2): database cascade, optional file unlink restricted to
 * LIBRARY_PATH, `file.removed` per unlinked file and `series.removed` last.
 */

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (options: Parameters<typeof createSeriesTestApp>[0] = {}) => {
  const app = await createSeriesTestApp(options);
  openApps.push(app);
  return app;
};

const addYagate = async (app: SeriesTestApp['app']): Promise<void> => {
  await request(app.getHttpServer())
    .post('/api/v1/series')
    .send({ anilistId: YAGATE.anilistId })
    .expect(201);
};

const writeFile = (path: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'video');
};

describe('DELETE /api/v1/series/:id', () => {
  it('removes the series and episodes and publishes series.removed', async () => {
    const { app, publisher, db, libraryPath } = await boot();
    await addYagate(app);

    const response = await request(app.getHttpServer()).delete('/api/v1/series/1').expect(200);

    expect(response.body).toEqual({ deletedFiles: 0 });
    expect(await db.series.findById(1)).toBeNull();
    expect(await db.episodes.countBySeries(1)).toBe(0);
    await request(app.getHttpServer()).get('/api/v1/series/1').expect(404);
    await request(app.getHttpServer()).get('/api/v1/series/1/episodes').expect(404);

    expect(publisher.events.at(-1)).toEqual({
      topic: 'series.removed',
      payload: {
        event: 'SeriesDelete',
        title: 'Yagate Kimi ni Naru',
        series_id: 1,
        path: join(libraryPath, 'Yagate Kimi ni Naru'),
        deleted_files: false,
      },
      options: { idempotencyKey: 'series:1:removed' },
    });
    expect(publisher.topics()).toEqual(['media.added', 'series.removed']);
  });

  it('keeps files on disk when deleteFiles is false', async () => {
    const { app, publisher, db, libraryPath } = await boot();
    await addYagate(app);

    const [episode] = await db.episodes.listBySeries(1);
    const path = join(libraryPath, 'Yagate Kimi ni Naru', 'S01E01.mkv');
    writeFile(path);
    await db.episodes.saveFile({ episodeId: episode!.id, path, size: 5 });

    const response = await request(app.getHttpServer())
      .delete('/api/v1/series/1?deleteFiles=false')
      .expect(200);

    expect(response.body).toEqual({ deletedFiles: 0 });
    expect(existsSync(path)).toBe(true);
    expect(publisher.topics()).toEqual(['media.added', 'series.removed']);
  });

  it('unlinks files inside LIBRARY_PATH and refuses paths outside it', async () => {
    const { app, publisher, db, libraryPath } = await boot();
    await addYagate(app);

    const episodes = await db.episodes.listBySeries(1);
    const insideOne = join(libraryPath, 'Yagate Kimi ni Naru', 'S01E01.mkv');
    const insideTwo = join(libraryPath, 'Yagate Kimi ni Naru', 'S01E02.mkv');
    const outsideDir = mkdtempSync(join(tmpdir(), 'anime-tracker-outside-'));
    const outside = join(outsideDir, 'S01E03.mkv');
    writeFile(insideOne);
    writeFile(insideTwo);
    writeFile(outside);

    const fileOne = await db.episodes.saveFile({
      episodeId: episodes[0]!.id,
      path: insideOne,
      size: 5,
    });
    await db.episodes.saveFile({ episodeId: episodes[1]!.id, path: insideTwo, size: 5 });
    await db.episodes.saveFile({ episodeId: episodes[2]!.id, path: outside, size: 5 });

    try {
      const response = await request(app.getHttpServer())
        .delete('/api/v1/series/1?deleteFiles=true')
        .expect(200);
      // The answer counts the files this call unlinked — the outside path is refused, not counted.
      expect(response.body).toEqual({ deletedFiles: 2 });
    } catch (error) {
      rmSync(outsideDir, { recursive: true, force: true });
      throw error;
    }

    expect(existsSync(insideOne)).toBe(false);
    expect(existsSync(insideTwo)).toBe(false);
    expect(existsSync(outside)).toBe(true);
    expect(await db.episodes.countBySeries(1)).toBe(0);
    expect(await db.episodes.findFile(episodes[0]!.id)).toBeNull();

    expect(publisher.topics()).toEqual([
      'media.added',
      'file.removed',
      'file.removed',
      'series.removed',
    ]);
    expect(publisher.events[1]).toEqual({
      topic: 'file.removed',
      payload: {
        event: 'EpisodeFileDelete',
        title: 'Yagate Kimi ni Naru',
        series_id: 1,
        season: 1,
        episodes: [1],
        path: insideOne,
        info_hash: null,
        download_id: null,
        // No covering queue row: nothing to keep, and the executor skips a null hash anyway.
        torrent_path: null,
        torrent_path: null,
        torrent_action: 'remove',
      },
      options: { idempotencyKey: `file:${fileOne.id}:removed` },
    });
    expect(publisher.events.at(-1)).toMatchObject({
      topic: 'series.removed',
      payload: { event: 'SeriesDelete', series_id: 1, deleted_files: true },
    });

    rmSync(outsideDir, { recursive: true, force: true });
  });

  it('answers 404 for an unknown id', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer()).delete('/api/v1/series/999').expect(404);
    expect(response.body).toEqual({ error: 'not_found' });
  });
});

describe('best-effort publishing', () => {
  it('keeps the create when the hub fails, and still answers 201', async () => {
    const publisher = new RecordingPublisher(new Error('hub is down'));
    const { app } = await boot({ publisher });

    const response = await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);

    expect(response.body).toMatchObject({ id: 1, anilistId: 101573 });
    expect(publisher.topics()).toEqual(['media.added']);
    const list = await request(app.getHttpServer()).get('/api/v1/series').expect(200);
    expect(list.body).toHaveLength(1);
  });

  it('keeps the delete when the hub fails, and still answers 200', async () => {
    const publisher = new RecordingPublisher(new Error('hub is down'));
    const { app } = await boot({ publisher });
    await addYagate(app);

    const response = await request(app.getHttpServer()).delete('/api/v1/series/1').expect(200);
    expect(response.body).toEqual({ deletedFiles: 0 });
    await request(app.getHttpServer()).get('/api/v1/series/1').expect(404);
  });
});
