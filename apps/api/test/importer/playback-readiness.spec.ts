import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { QueueEventService } from '../../src/queue/queue.events.js';
import { PlayerUnreachableError, PlayerUnknownTorrentError } from '../../src/player/player.port.js';
import type {
  PlayerPort,
  PlayerSubtitleInfo,
  PlayerTorrent,
} from '../../src/player/player.port.js';
import type { ImporterTestApp } from './helpers.js';
import {
  createImporterTestApp,
  expectedTargetPath,
  INFO_HASH,
  RELEASE_TITLE,
  SERIES_TITLE,
  seedImport,
  writeDownload,
} from './helpers.js';

/**
 * Spec 58 — episode playback readiness (backend/DB/API).
 *
 * The disk truth (`episode_files` + `episodes.has_file`) and the playback truth (`ready`) are two
 * facts. A player outage during import must keep the file, but the API must never paint it ready;
 * the verdict is persisted in SQLite so a restart cannot turn silence into success.
 */

class ProbePlayer implements PlayerPort {
  localAnswer: 'ok' | 'unreachable' | 'refused' = 'ok';
  localCalls = 0;

  async listTorrents(): Promise<PlayerTorrent[]> {
    return [];
  }

  async addTorrent(): Promise<boolean> {
    return false;
  }

  async subtitleInfo(): Promise<PlayerSubtitleInfo> {
    return { tracks: [], ptbr: false, source: 'none' };
  }

  async localSubtitleInfo(): Promise<PlayerSubtitleInfo> {
    this.localCalls += 1;
    if (this.localAnswer === 'unreachable') {
      throw new PlayerUnreachableError('connect ECONNREFUSED');
    }
    if (this.localAnswer === 'refused') {
      throw new PlayerUnknownTorrentError('ref');
    }
    return { tracks: [], ptbr: false, source: 'none' };
  }

  async enableLiveTranslation(): Promise<null> {
    return null;
  }

  async stopLibrarySession(): Promise<boolean> {
    return true;
  }

  async purgeTorrentIndex(): Promise<boolean> {
    return true;
  }
}

const openApps: ImporterTestApp[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Workspace {
  root: string;
  dbPath: string;
  library: string;
  downloads: string;
}

const workspace = (): Workspace => {
  const root = mkdtempSync(join(tmpdir(), 'anideck-readiness-'));
  tempDirs.push(root);
  const dbPath = join(root, 'anideck.db');
  const library = join(root, 'library');
  const downloads = join(root, 'downloads');
  mkdirSync(library, { recursive: true });
  mkdirSync(downloads, { recursive: true });
  return { root, dbPath, library, downloads };
};

const boot = async (ws: Workspace, player: ProbePlayer): Promise<ImporterTestApp> => {
  const app = await createImporterTestApp({
    dbPath: ws.dbPath,
    libraryPath: ws.library,
    downloadsPath: ws.downloads,
    player,
    env: {
      PLAYER_ENABLED: '1',
      PLAYER_URL: 'http://player.test:8498',
      PLAYER_TOKEN: 'tok',
    },
  });
  openApps.push(app);
  return app;
};

const closeApp = async (app: ImporterTestApp): Promise<void> => {
  const index = openApps.indexOf(app);
  if (index !== -1) openApps.splice(index, 1);
  await app.close();
};

const completion = (downloadId: string, dir: string, name = RELEASE_TITLE) => ({
  event: 'torrent-done',
  info_hash: INFO_HASH.toUpperCase(),
  name,
  dir,
  download_id: downloadId,
});

const postCompletion = (app: ImporterTestApp, body: Record<string, unknown>) =>
  request(app.app.getHttpServer())
    .post('/api/v1/events/download.completed')
    .set('X-Event-Hub-Event', '9101')
    .send(body);

const whenIdle = (app: ImporterTestApp): Promise<void> => app.app.get(QueueEventService).whenIdle();

const episodeRows = async (app: ImporterTestApp, seriesId: number) => {
  const response = await request(app.app.getHttpServer())
    .get(`/api/v1/series/${seriesId}/episodes`)
    .expect(200);
  return response.body as Array<Record<string, unknown>>;
};

const playbackOf = (row: Record<string, unknown> | undefined) =>
  row?.['playback'] as { state: string; reason: string | null } | undefined;

describe('58 — import keeps disk truth and persists a failed playback verdict', () => {
  it('persists player_unavailable across a restart, retries to ready, and clears on delete', async () => {
    const ws = workspace();
    const player = new ProbePlayer();
    player.localAnswer = 'unreachable';
    let app = await boot(ws, player);

    const { series, item } = await seedImport(app.db);
    await writeDownload(app.downloads, RELEASE_TITLE, 'episode payload bytes');

    const response = await postCompletion(app, completion(item.id, join(app.downloads, 'anime')));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, imported: false, reason: 'accepted' });
    await whenIdle(app);

    const target = expectedTargetPath(ws.library, series);
    expect(existsSync(target)).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('episode payload bytes');

    const episode = (await app.db.episodes.listBySeries(series.id))[0];
    expect(episode).toMatchObject({ hasFile: true });
    const queueItem = await app.db.queue.findById(item.id);
    expect(queueItem).toMatchObject({ state: 'imported' });
    expect(app.publisher.topics()).toEqual(['media.imported']);

    const [fileRow] = await app.db.knex('episode_files').select('*');
    expect(fileRow).toMatchObject({
      path: target,
      size: Buffer.byteLength('episode payload bytes'),
      playback_state: 'player_unavailable',
      playback_reason: 'player_unreachable',
      playback_path: target,
      playback_size: Buffer.byteLength('episode payload bytes'),
    });
    expect(typeof fileRow).toBe('object');
    expect((fileRow as { playback_mtime?: number }).playback_mtime).toEqual(expect.any(Number));

    const before = await episodeRows(app, series.id);
    expect(playbackOf(before[0])).toEqual({
      state: 'player_unavailable',
      reason: 'player_unreachable',
    });
    expect(before[0]).toMatchObject({ hasFile: true, status: 'failed' });
    expect(playbackOf(before[0])?.state).not.toBe('ready');

    // Restart: a new app over the same SQLite file reads the persisted verdict, never silence-as-ready.
    await closeApp(app);
    const restartedPlayer = new ProbePlayer();
    restartedPlayer.localAnswer = 'unreachable';
    app = await boot(ws, restartedPlayer);
    const afterRestart = await episodeRows(app, series.id);
    expect(playbackOf(afterRestart[0])).toEqual({
      state: 'player_unavailable',
      reason: 'player_unreachable',
    });
    expect(playbackOf(afterRestart[0])?.state).not.toBe('ready');

    // Retry: the player is back; the playback read writes ready and the episode list reflects it.
    restartedPlayer.localAnswer = 'ok';
    const playback = await request(app.app.getHttpServer())
      .get(`/api/v1/episodes/${episode?.id}/playback`)
      .expect(200);
    expect(playback.body).toMatchObject({ enabled: true, mode: 'file' });

    const afterRetry = await episodeRows(app, series.id);
    expect(playbackOf(afterRetry[0])).toEqual({ state: 'ready', reason: null });
    expect(afterRetry[0]).toMatchObject({ hasFile: true, status: 'imported' });
    const [readyRow] = await app.db.knex('episode_files').select('*');
    expect(readyRow).toMatchObject({ playback_state: 'ready', playback_reason: null });

    // Delete: disk row, has_file and persisted verdict all leave together.
    await request(app.app.getHttpServer())
      .delete(`/api/v1/series/${series.id}/episodes/1/1/file`)
      .expect(204);
    expect(await app.db.episodes.findFile(episode?.id ?? 0)).toBeNull();
    expect((await app.db.episodes.findById(episode?.id ?? 0))?.hasFile).toBe(false);
    const afterDelete = await episodeRows(app, series.id);
    expect(playbackOf(afterDelete[0])).toEqual({ state: 'no_file', reason: null });
    expect(afterDelete[0]).toMatchObject({ hasFile: false });
  });

  it('legacy row without verdict is unverified (not ready) and bytes/has_file survive; probe OK becomes ready', async () => {
    const ws = workspace();
    const player = new ProbePlayer();
    const app = await boot(ws, player);
    const series = await app.db.series.create({
      anilistId: 555_001,
      titleRomaji: `${SERIES_TITLE} legacy`,
      format: 'TV',
      rootFolder: join(ws.library, `${SERIES_TITLE} legacy`),
      episodesTotal: 1,
      monitored: true,
    });
    const [episode] = await app.db.episodes.createMany(series.id, [
      { season: 1, number: 1, title: 'Legacy' },
    ]);
    if (episode === undefined) throw new Error('seed did not create episode 1');

    const directory = join(ws.library, series.titleRomaji);
    mkdirSync(directory, { recursive: true });
    const path = join(directory, 'legacy - S01E01.mkv');
    writeFileSync(path, 'legacy bytes');
    const size = statSync(path).size;
    await app.db.episodes.saveFile({
      episodeId: episode.id,
      path,
      sourcePath: path,
      method: 'copy',
      size,
    });
    await app.db.episodes.setHasFile(episode.id, true);

    const legacy = await episodeRows(app, series.id);
    expect(playbackOf(legacy[0])).toEqual({ state: 'unverified', reason: null });
    expect(legacy[0]).toMatchObject({ hasFile: true, status: 'failed' });
    expect(playbackOf(legacy[0])?.state).not.toBe('ready');
    expect(readFileSync(path, 'utf8')).toBe('legacy bytes');
    expect((await app.db.episodes.findById(episode.id))?.hasFile).toBe(true);

    player.localAnswer = 'ok';
    const playback = await request(app.app.getHttpServer())
      .get(`/api/v1/episodes/${episode.id}/playback`)
      .expect(200);
    expect(playback.body).toMatchObject({ enabled: true, mode: 'file' });

    const ready = await episodeRows(app, series.id);
    expect(playbackOf(ready[0])).toEqual({ state: 'ready', reason: null });
    expect(ready[0]).toMatchObject({ hasFile: true, status: 'imported' });
    const [fileRow] = await app.db.knex('episode_files').select('*');
    expect(fileRow).toMatchObject({ playback_state: 'ready', playback_reason: null });
  });

  it('pack import gives a verdict only to the placed episode; siblings stay no_file/has_file=0', async () => {
    const ws = workspace();
    const app = await boot(ws, new ProbePlayer());
    const { series, item } = await seedImport(app.db, {
      episodes: [2, 3, 4],
      releaseOverrides: {
        parsed: { resolution: '1080p', season: 1, episodes: [2, 3, 4], isSeasonPack: true },
      },
    });
    await app.db.episodes.createMany(series.id, [
      { season: 1, number: 2 },
      { season: 1, number: 3 },
      { season: 1, number: 4 },
    ]);

    const packName = 'Pack Only E03';
    const packDir = join(ws.downloads, 'anime', packName);
    mkdirSync(packDir, { recursive: true });
    writeFileSync(join(packDir, `${SERIES_TITLE} - 03 [1080p].mkv`), 'ep3 bytes');

    const response = await postCompletion(
      app,
      completion(item.id, join(ws.downloads, 'anime'), packName),
    );
    expect(response.status).toBe(200);
    await whenIdle(app);

    const rows = await episodeRows(app, series.id);
    const byNumber = new Map(rows.map((row) => [row['number'], row]));
    expect(byNumber.get(3)).toMatchObject({ hasFile: true, status: 'imported' });
    expect(playbackOf(byNumber.get(3))).toEqual({ state: 'ready', reason: null });
    for (const number of [2, 4]) {
      expect(byNumber.get(number)).toMatchObject({ hasFile: false, file: null });
      expect(playbackOf(byNumber.get(number))).toEqual({ state: 'no_file', reason: null });
    }

    const fileRows = (await app.db.knex('episode_files').select('*')) as Array<{
      episode_id: number;
      playback_state: string;
    }>;
    expect(fileRows).toHaveLength(1);
    const episodes = await app.db.episodes.listBySeries(series.id);
    const ep3 = episodes.find((row) => row.number === 3);
    expect(fileRows[0]).toMatchObject({ episode_id: ep3?.id, playback_state: 'ready' });
    expect(app.publisher.topics()).toEqual(['media.imported']);
  });
});

describe('58 — playback identity invalidation and anti-regression', () => {
  it('ready with the same path/size/mtime does not regress on a transient probe failure', async () => {
    const ws = workspace();
    const player = new ProbePlayer();
    const app = await boot(ws, player);
    const { series, item } = await seedImport(app.db);
    await writeDownload(app.downloads, RELEASE_TITLE, 'stable bytes');
    await postCompletion(app, completion(item.id, join(app.downloads, 'anime'))).expect(200);
    await whenIdle(app);

    const episode = (await app.db.episodes.listBySeries(series.id))[0];
    expect(playbackOf((await episodeRows(app, series.id))[0])).toEqual({
      state: 'ready',
      reason: null,
    });
    const [readyRow] = await app.db.knex('episode_files').select('*');
    expect(readyRow).toMatchObject({ playback_state: 'ready' });

    // A fresh process has no probe cache: the transient player outage must not rewrite ready.
    await closeApp(app);
    const restartedPlayer = new ProbePlayer();
    restartedPlayer.localAnswer = 'unreachable';
    const restarted = await boot(ws, restartedPlayer);
    await request(restarted.app.getHttpServer())
      .get(`/api/v1/episodes/${episode?.id}/playback`)
      .expect(502);

    const afterFailure = await episodeRows(restarted, series.id);
    expect(playbackOf(afterFailure[0])).toEqual({ state: 'ready', reason: null });
    expect(playbackOf(afterFailure[0])?.state).not.toBe('player_unavailable');
    const [stillReady] = await restarted.db.knex('episode_files').select('*');
    expect(stillReady).toMatchObject({ playback_state: 'ready' });
    expect(stillReady.playback_mtime).toBe(readyRow.playback_mtime);
  });

  it('a replaced file invalidates the old verdict and a missing file becomes no_file/file_missing', async () => {
    const ws = workspace();
    const player = new ProbePlayer();
    const app = await boot(ws, player);
    const { series, item } = await seedImport(app.db);
    await writeDownload(app.downloads, RELEASE_TITLE, 'original bytes');
    await postCompletion(app, completion(item.id, join(app.downloads, 'anime'))).expect(200);
    await whenIdle(app);

    const episode = (await app.db.episodes.listBySeries(series.id))[0];
    const path = expectedTargetPath(ws.library, series);
    expect((await episodeRows(app, series.id))[0]?.['playback']).toEqual({
      state: 'ready',
      reason: null,
    });

    // Same path, different mtime/size: old verdict must not apply.
    writeFileSync(path, 'replaced bytes with another size');
    const future = new Date(Date.now() + 60_000);
    utimesSync(path, future, future);
    const replaced = await episodeRows(app, series.id);
    expect(playbackOf(replaced[0])).toEqual({ state: 'unverified', reason: null });
    expect(replaced[0]).toMatchObject({ hasFile: true, status: 'failed' });

    // Re-probe OK under the new identity writes ready again.
    await request(app.app.getHttpServer())
      .get(`/api/v1/episodes/${episode?.id}/playback`)
      .expect(200);
    expect(playbackOf((await episodeRows(app, series.id))[0])).toEqual({
      state: 'ready',
      reason: null,
    });

    // Same content/size but a different mtime is still a changed identity.
    const later = new Date(Date.now() + 120_000);
    utimesSync(path, later, later);
    expect(playbackOf((await episodeRows(app, series.id))[0])).toEqual({
      state: 'unverified',
      reason: null,
    });

    // Re-probe OK, then the file disappears behind the api: no_file + file_missing, verdict ignored.
    await request(app.app.getHttpServer())
      .get(`/api/v1/episodes/${episode?.id}/playback`)
      .expect(200);
    expect(playbackOf((await episodeRows(app, series.id))[0])).toEqual({
      state: 'ready',
      reason: null,
    });
    rmSync(path);
    const missing = await episodeRows(app, series.id);
    expect(playbackOf(missing[0])).toEqual({ state: 'no_file', reason: 'file_missing' });
    expect(playbackOf(missing[0])?.state).not.toBe('ready');

    const playback = await request(app.app.getHttpServer())
      .get(`/api/v1/episodes/${episode?.id}/playback`)
      .expect(200);
    expect(playback.body).toMatchObject({ enabled: false, mode: 'none', reason: 'file_missing' });
    const [cleared] = await app.db.knex('episode_files').select('*');
    expect(cleared).toMatchObject({ playback_state: 'unverified', playback_reason: null });
  });
});
