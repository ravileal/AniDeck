import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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

/**
 * A file the library scan accepts as an episode: the scan's threshold is 20 MiB, so a sparse file
 * of exactly that size costs no disk and no time.
 */
const writeEpisodeFile = (path: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  const handle = openSync(path, 'w');
  ftruncateSync(handle, 20 * 1024 * 1024);
  closeSync(handle);
};

describe('DELETE /api/v1/series/:id', () => {
  it('removes the series and episodes and publishes series.removed', async () => {
    const { app, publisher, db, libraryPath } = await boot();
    await addYagate(app);

    const response = await request(app.getHttpServer()).delete('/api/v1/series/1').expect(200);

    expect(response.body).toMatchObject({
      deletedFiles: 0,
      deletedPayloads: 0,
      torrentsRemoved: [],
      torrentsFailed: [],
    });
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

    expect(response.body).toMatchObject({
      deletedFiles: 0,
      deletedPayloads: 0,
      torrentsRemoved: [],
      torrentsFailed: [],
    });
    expect(existsSync(path)).toBe(true);
    expect(publisher.topics()).toEqual(['media.added', 'series.removed']);
  });

  it('unlinks files inside LIBRARY_PATH and refuses paths outside it', async () => {
    const { app, publisher, db, libraryPath } = await boot();
    await addYagate(app);

    const episodes = await db.episodes.listBySeries(1);
    const insideOne = join(libraryPath, 'Yagate Kimi ni Naru', 'S01E01.mkv');
    const insideTwo = join(libraryPath, 'Yagate Kimi ni Naru', 'S01E02.mkv');
    const outsideDir = mkdtempSync(join(tmpdir(), 'anideck-outside-'));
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
      // The answer counts the files this call unlinked — the outside path is refused, not counted.
      expect(response.body).toMatchObject({ deletedFiles: 2 });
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
        torrent_delete_data: false,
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
    expect(response.body).toMatchObject({
      deletedFiles: 0,
      deletedPayloads: 0,
      torrentsRemoved: [],
      torrentsFailed: [],
    });
    await request(app.getHttpServer()).get('/api/v1/series/1').expect(404);
  });
});

/**
 * T96 — "deletar um anime" has to be true for both origins of `episode_files`.
 *
 * The torrent origin keeps three copies of the fact: the library file, the payload under
 * `DOWNLOADS_PATH` and the torrent in the client. The scan origin keeps two: the library file and
 * the row. The specs seed those shapes and check the endpoint's own answer, the disk, and the
 * client port — never a SQL query written here.
 */
describe('DELETE /api/v1/series/:id — both file origins (T96)', () => {
  const HASH = '0123456789abcdef0123456789abcdef01234567';

  const seedTorrent = async (
    app: SeriesTestApp,
    options: { episodes: number[]; payloadPaths: string[] },
  ): Promise<{ libraryPaths: string[] }> => {
    const [release] = await app.db.releases.upsertMany([
      {
        seriesId: 1,
        indexer: 'nyaa',
        title: '[Subs] Yagate Kimi ni Naru S01 (1080p)',
        guid: 'fixture-yagate-pack',
        infoHash: HASH,
        size: 40 * 1024 * 1024,
        seeders: 12,
        category: '1_2',
        score: 80,
        verdict: 'accepted',
      },
    ]);
    await app.db.queue.create({
      seriesId: 1,
      releaseId: release!.id,
      season: 1,
      episodes: options.episodes,
      infoHash: HASH,
      magnet: `magnet:?xt=urn:btih:${HASH}`,
      state: 'imported',
    });

    const episodes = await app.db.episodes.listBySeries(1);
    const libraryPaths: string[] = [];
    for (const [index, number] of options.episodes.entries()) {
      const episode = episodes.find((row) => row.number === number)!;
      const libraryPath = join(app.libraryPath, 'Yagate Kimi ni Naru', `S01E0${number}.mkv`);
      const payloadPath = options.payloadPaths[index]!;
      writeFile(libraryPath);
      writeFile(payloadPath);
      await app.db.episodes.saveFile({
        episodeId: episode.id,
        path: libraryPath,
        sourcePath: payloadPath,
        method: 'copy',
        size: 5,
      });
      libraryPaths.push(libraryPath);
    }
    return { libraryPaths };
  };

  it('removes the torrent payload, the torrent and the emptied folders', async () => {
    const app = await boot();
    await addYagate(app.app);
    const packDir = join(app.downloadsPath, 'anime', 'Yagate.Kimi.ni.Naru.S01.1080p');
    const payloads = [
      join(packDir, '[Subs] Yagate - 01.mkv'),
      join(packDir, '[Subs] Yagate - 02.mkv'),
    ];
    const { libraryPaths } = await seedTorrent(app, { episodes: [1, 2], payloadPaths: payloads });

    const response = await request(app.app.getHttpServer())
      .delete('/api/v1/series/1?deleteFiles=true')
      .expect(200);

    expect(response.body).toEqual({
      deletedFiles: 2,
      deletedPayloads: 2,
      torrentsRemoved: [HASH],
      torrentsFailed: [],
    });
    for (const path of [...libraryPaths, ...payloads]) expect(existsSync(path)).toBe(false);
    // `rmdir` walked the library folder and the pack folder away, and stopped at the shared one.
    expect(existsSync(join(app.libraryPath, 'Yagate Kimi ni Naru'))).toBe(false);
    expect(existsSync(packDir)).toBe(false);
    expect(existsSync(join(app.downloadsPath, 'anime'))).toBe(true);

    // The client was asked once for the pack, without `delete-local-data`: the two paths above
    // already named every file this delete owns.
    expect(app.transmission.removed).toEqual([{ infoHash: HASH, deleteLocalData: false }]);
    expect(await app.db.queue.listBySeriesWithContext(1)).toEqual([]);
  });

  it('removes a scan-adopted series and its folder without touching the neighbour', async () => {
    const app = await boot();
    const adoptedFolder = join(app.libraryPath, 'Scan Only Show');
    const adoptedFiles = [
      join(adoptedFolder, '[Subs] Scan Only Show - 01 [1080p].mkv'),
      join(adoptedFolder, '[Subs] Scan Only Show - 02 [1080p].mkv'),
    ];
    for (const path of adoptedFiles) writeEpisodeFile(path);
    // A file the scan never registered: the delete must not take the whole folder with it.
    writeFile(join(adoptedFolder, 'notes.txt'));
    const neighbour = join(app.libraryPath, 'Neighbour Show', '[Subs] Neighbour Show - 01.mkv');
    writeEpisodeFile(neighbour);

    const scan = await request(app.app.getHttpServer())
      .post('/api/v1/library/scan')
      .send({ adopt: true })
      .expect(200);
    expect(scan.body.registered).toBe(3);
    const adopted = scan.body.adopted.find(
      (entry: { title: string }) => entry.title === 'Scan Only Show',
    );
    expect(adopted).toMatchObject({ metadataPending: true });

    const response = await request(app.app.getHttpServer())
      .delete(`/api/v1/series/${adopted.seriesId}?deleteFiles=true`)
      .expect(200);
    expect(response.body).toMatchObject({
      deletedFiles: 2,
      deletedPayloads: 0,
      torrentsRemoved: [],
      torrentsFailed: [],
    });

    for (const path of adoptedFiles) expect(existsSync(path)).toBe(false);
    expect(existsSync(join(adoptedFolder, 'notes.txt'))).toBe(true);
    expect(existsSync(neighbour)).toBe(true);
    // No torrent behind a scanned row: the client is never asked.
    expect(app.transmission.removed).toEqual([]);

    // The round trip: a rescan does not resurrect the series, and the neighbour stays registered.
    const rescan = await request(app.app.getHttpServer())
      .post('/api/v1/library/scan')
      .send({ adopt: true })
      .expect(200);
    expect(rescan.body.adopted).toEqual([]);
    const list = await request(app.app.getHttpServer()).get('/api/v1/series').expect(200);
    expect(list.body.map((series: { titleRomaji: string }) => series.titleRomaji)).toEqual([
      'Neighbour Show',
    ]);
    await request(app.app.getHttpServer()).get(`/api/v1/series/${adopted.seriesId}`).expect(404);
  });

  it('answers 200 when the file is already gone, and a second delete is a 404, never a 500', async () => {
    const app = await boot();
    await addYagate(app.app);
    const [episode] = await app.db.episodes.listBySeries(1);
    const missing = join(app.libraryPath, 'Yagate Kimi ni Naru', 'S01E01.mkv');
    // The row outlives its file: a manual cleanup, a cancelled copy, a restored database.
    await app.db.episodes.saveFile({ episodeId: episode!.id, path: missing, size: 5 });

    const response = await request(app.app.getHttpServer())
      .delete('/api/v1/series/1?deleteFiles=true')
      .expect(200);
    expect(response.body).toMatchObject({ deletedFiles: 1, deletedPayloads: 0 });

    await request(app.app.getHttpServer()).delete('/api/v1/series/1?deleteFiles=true').expect(404);
  });

  it('reports a torrent the client refused instead of failing the delete', async () => {
    const app = await boot();
    await addYagate(app.app);
    const payloads = [join(app.downloadsPath, 'anime', 'pack', 'a.mkv')];
    const { libraryPaths } = await seedTorrent(app, { episodes: [1], payloadPaths: payloads });
    app.transmission.failures.add(HASH);

    const response = await request(app.app.getHttpServer())
      .delete('/api/v1/series/1?deleteFiles=true')
      .expect(200);

    // The database and the disk agree; what stayed behind is named, with its reason.
    expect(response.body).toEqual({
      deletedFiles: 1,
      deletedPayloads: 1,
      torrentsRemoved: [],
      torrentsFailed: [{ infoHash: HASH, error: `client refused ${HASH}` }],
    });
    expect(existsSync(libraryPaths[0]!)).toBe(false);
    expect(existsSync(payloads[0]!)).toBe(false);
    expect(await app.db.series.findById(1)).toBeNull();
  });
});
