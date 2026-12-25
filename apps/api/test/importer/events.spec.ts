import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { signPayload } from '@ravileal/event-hub';
import type { AppTopic, PublishOptions, PublishResult } from '@ravileal/anideck-event-hub';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImporterTestApp } from './helpers.js';
import { sha256File } from '../../src/importer/files.service.js';
import { ImporterCore } from '../../src/importer/index.js';
import { QueueEventService } from '../../src/queue/queue.events.js';
import { GrabPublisher } from '../queue/grab/helpers.js';
import {
  createImporterTestApp,
  expectedEpisodePath,
  expectedTargetPath,
  INFO_HASH,
  RELEASE_TITLE,
  seedImport,
  SERIES_TITLE,
  writeDownload,
  writeEpisodePack,
} from './helpers.js';

/**
 * T6.2 acceptance: the real `download.completed` subscriber (HMAC base + queue state machine) with
 * the real `ImporterService`, a real SQLite database and real temporary download/library trees.
 *
 * Every assertion is a contract from docs/contracts.md §Import contract: files land under the flat
 * romaji path, `episode_files` / `episodes.has_file` follow, `media.imported` is published once,
 * a repeat delivery is a no-op, `download_dir_missing` and `target_exists` stay retryable while
 * `no_video_files` blocks the infohash, and a bad HMAC is a 401 that imports nothing.
 */

const openApps: ImporterTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (options: Parameters<typeof createImporterTestApp>[0] = {}) => {
  const app = await createImporterTestApp(options);
  openApps.push(app);
  return app;
};

const completion = (downloadId: string, dir: string, overrides: Record<string, unknown> = {}) => ({
  event: 'torrent-done',
  // The real hub route maps transmission's `/hash` to `info_hash` (events.json); `hash` is the
  // contracts example and must keep working too, so this suite covers the hub shape.
  info_hash: INFO_HASH.toUpperCase(),
  name: RELEASE_TITLE,
  dir,
  download_id: downloadId,
  ...overrides,
});

interface PostOptions {
  raw?: string;
  signature?: string;
  eventId?: string;
}

const postCompletion = (
  app: ImporterTestApp,
  body: Record<string, unknown>,
  options: PostOptions = {},
) => {
  const raw = options.raw ?? JSON.stringify(body);
  const builder = request(app.app.getHttpServer())
    .post('/api/v1/events/download.completed')
    .set('X-Event-Hub-Event', options.eventId ?? '9001')
    .type('json');
  if (options.signature !== undefined) builder.set('X-Event-Hub-Signature', options.signature);
  return builder.send(raw);
};

/** Drains the subscriber's background import — the tests' clock since the claim went async. */
const whenIdle = async (app: ImporterTestApp): Promise<void> => {
  await app.app.get(QueueEventService).whenIdle();
};

/** The synchronous claim answer of an eligible delivery; the outcome lands on the row after. */
const ACCEPTED = { ok: true, imported: false, reason: 'accepted' };

const listFiles = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(fullPath)));
    else files.push(fullPath);
  }
  return files.sort();
};

const blockedRows = (app: ImporterTestApp) => app.db.knex('blocklist').select('*');

const episodeFileRows = (app: ImporterTestApp) =>
  app.db.knex('episode_files').select('*').orderBy('id');

/** A real observation point between placement (write) and persistence (DB), never a mock of the behaviour. */
interface DuringPlacement {
  readonly numbers: number[];
  readonly conflicts: readonly { path: string; reason: string }[];
  readonly placed: number[];
  readonly rows: number;
  readonly onDisk: string[];
}

const observePlacement = (
  app: ImporterTestApp,
  filesOnDisk: readonly string[],
): { during: () => DuringPlacement | undefined; restore: () => void } => {
  let during: DuringPlacement | undefined;
  const core = app.app.get(ImporterCore);
  const original = core.place.bind(core);
  const spy = vi.spyOn(core, 'place').mockImplementation(async (plan, options) => {
    const result = await original(plan, options);
    during = {
      numbers: plan.episodes.map((episode) => episode.episodeNumber),
      conflicts: [...result.conflicts],
      placed: result.placed.map((file) => file.episodeNumber),
      rows: (await episodeFileRows(app)).length,
      onDisk: filesOnDisk.filter((file) => existsSync(file)),
    };
    return result;
  });
  return { during: () => during, restore: () => spy.mockRestore() };
};

describe('POST /api/v1/events/download.completed — real importer', () => {
  it('imports a finished torrent, writes episode_files/has_file and publishes media.imported once', async () => {
    const app = await boot();
    const { series, release, item } = await seedImport(app.db);
    const download = await writeDownload(app.downloads, RELEASE_TITLE, 'episode payload one');

    // Transmission reports its parent download dir (`TR_TORRENT_DIR`); the named child is the
    // torrent folder and must win over every other finished download under `anime/`.
    const response = await postCompletion(
      app,
      completion(item.id, path.join(app.downloads, 'anime')),
    ).expect(200);

    expect(response.body).toEqual(ACCEPTED);
    await whenIdle(app);

    const targetPath = expectedTargetPath(app.library, series);
    expect(existsSync(targetPath)).toBe(true);
    const [sourceBytes, targetBytes] = await Promise.all([
      readFile(download.file),
      readFile(targetPath),
    ]);
    expect(targetBytes.equals(sourceBytes)).toBe(true);

    const [episode] = await app.db.episodes.listBySeries(series.id, { season: 1 });
    expect(episode).toMatchObject({ number: 1, hasFile: true });
    expect(episode?.file).toMatchObject({
      episodeId: episode?.id,
      path: targetPath,
      size: sourceBytes.length,
      quality: '1080p',
      releaseGroup: 'SubsPlease',
    });

    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'imported',
      lastError: null,
    });
    const transitions = await app.db.queue.listTransitions(item.id);
    expect(transitions.slice(-2)).toEqual([
      { from: 'downloading', to: 'importing', eventId: null, at: expect.any(String) },
      { from: 'importing', to: 'imported', eventId: null, at: expect.any(String) },
    ]);

    expect(app.publisher.topics().filter((topic) => topic === 'media.imported')).toEqual([
      'media.imported',
    ]);
    // One event per file: a single-file import carries episode 1 in its own key (T13.1).
    expect(app.publisher.calls[0]?.options).toEqual({ idempotencyKey: `import:${item.id}:1` });
    expect(app.publisher.calls[0]?.payload).toEqual({
      event: 'Download',
      title: series.titleRomaji,
      series_id: series.id,
      season: 1,
      episodes: [1],
      path: targetPath,
      download_id: item.id,
    });
    expect(release.infoHash).toBe(INFO_HASH);

    const onDisk = await listFiles(app.library);
    console.log(`find ${app.library} -type f`);
    for (const file of onDisk) console.log(file);
    console.log(`sha256 target ${await sha256File(targetPath)}  ${targetPath}`);
  });

  it('imports one single-file torrent without sweeping sibling downloads from the parent dir', async () => {
    const app = await boot();
    const { series, item } = await seedImport(app.db);
    const parent = path.join(app.downloads, 'anime');
    await mkdir(parent, { recursive: true });
    const sourceName = `${RELEASE_TITLE}.mkv`;
    const sourcePath = path.join(parent, sourceName);
    await writeFile(sourcePath, 'single file payload');
    await mkdir(path.join(parent, 'another finished torrent'), { recursive: true });
    await writeFile(path.join(parent, 'another finished torrent', 'sibling - 02.mkv'), 'other');

    const body = completion(item.id, parent, { name: sourceName });
    const response = await postCompletion(app, body).expect(200);

    expect(response.body).toEqual(ACCEPTED);
    await whenIdle(app);
    const targetPath = expectedTargetPath(app.library, series);
    expect(await listFiles(app.library)).toEqual([targetPath]);
    expect(await readFile(targetPath, 'utf8')).toBe('single file payload');
  });

  it('treats a repeated delivery as a no-op: 200 already_imported, same file, one media.imported', async () => {
    const app = await boot();
    const { series, item } = await seedImport(app.db);
    const download = await writeDownload(app.downloads, 'Yagate Kimi ni Naru - 01', 'same bytes');

    await postCompletion(app, completion(item.id, download.directory)).expect(200);
    await whenIdle(app);
    const targetPath = expectedTargetPath(app.library, series);
    const before = await readFile(targetPath);

    const second = await postCompletion(app, completion(item.id, download.directory)).expect(200);

    expect(second.body).toEqual({ ok: true, imported: true, reason: 'already_imported' });
    expect(app.publisher.topics().filter((topic) => topic === 'media.imported')).toEqual([
      'media.imported',
    ]);
    expect(await listFiles(app.library)).toEqual([targetPath]);
    expect((await readFile(targetPath)).equals(before)).toBe(true);

    const transitions = await app.db.queue.listTransitions(item.id);
    expect(transitions.filter((row) => row.to === 'imported')).toHaveLength(1);
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({ state: 'imported' });
  });

  it('keeps download_dir_missing retryable: no blocklist row, a later delivery imports', async () => {
    const app = await boot();
    const { series, item } = await seedImport(app.db);

    const missing = await postCompletion(
      app,
      completion(item.id, path.join(app.downloads, 'nope')),
    ).expect(200);

    expect(missing.body).toEqual(ACCEPTED);
    await whenIdle(app);
    // Deferred, not failed: the completion fired before the payload landed, so the row goes
    // back to downloading and a later delivery (recovery/watchdog) imports it.
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'downloading',
      lastError: 'download_dir_missing',
    });
    expect(await blockedRows(app)).toEqual([]);

    const download = await writeDownload(app.downloads, 'Yagate Kimi ni Naru - 01', 'late file');

    const retried = await postCompletion(app, completion(item.id, download.directory)).expect(200);

    expect(retried.body).toEqual(ACCEPTED);
    await whenIdle(app);
    expect(existsSync(expectedTargetPath(app.library, series))).toBe(true);
    expect(await blockedRows(app)).toEqual([]);
  });

  it('keeps target_exists retryable: no blocklist row, a re-grab is allowed and the import lands once the clash is gone', async () => {
    const app = await boot();
    const { series, release, item } = await seedImport(app.db);
    const download = await writeDownload(
      app.downloads,
      'Yagate Kimi ni Naru - 01',
      'incoming bytes',
    );

    const targetPath = expectedTargetPath(app.library, series);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, 'different bytes already in the library');

    const response = await postCompletion(app, completion(item.id, download.directory)).expect(200);

    expect(response.body).toEqual(ACCEPTED);
    await whenIdle(app);
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'target_exists',
    });
    // Never overwrites, and never turns the clash into a permanent refusal (T25.1): the user
    // resolves it by deleting the file from the series screen and grabbing the release again.
    expect(await readFile(targetPath, 'utf8')).toBe('different bytes already in the library');
    expect(await blockedRows(app)).toEqual([]);

    const regrab = await request(app.app.getHttpServer())
      .post('/api/v1/queue')
      .send({ releaseId: release.id })
      .expect(202);

    expect(regrab.body).toMatchObject({ releaseId: release.id });
    expect(regrab.body.id).not.toBe(item.id);

    await unlink(targetPath);

    const retried = await postCompletion(
      app,
      completion(regrab.body.id, download.directory),
    ).expect(200);

    expect(retried.body).toEqual(ACCEPTED);
    await whenIdle(app);
    expect(await readFile(targetPath, 'utf8')).toBe('incoming bytes');
    await expect(app.db.queue.findById(regrab.body.id)).resolves.toMatchObject({
      state: 'imported',
    });
    expect(await blockedRows(app)).toEqual([]);
  });

  it('blocks no_video_files: an empty torrent directory never becomes a library entry', async () => {
    const app = await boot();
    const { item } = await seedImport(app.db);
    const directory = path.join(app.downloads, 'anime', 'Yagate Kimi ni Naru - 01');
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'readme.txt'), 'no episode here');

    await postCompletion(app, completion(item.id, directory)).expect(200);
    await whenIdle(app);

    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'no_video_files',
    });
    expect(await blockedRows(app)).toEqual([
      expect.objectContaining({ info_hash: INFO_HASH, reason: 'no_video_files' }),
    ]);
  });

  it('rejects a bad HMAC with 401 and imports nothing', async () => {
    const app = await boot({ env: { HUB_SUBSCRIBER_SECRET: 'sandbox-secret' } });
    const { series, item } = await seedImport(app.db);
    const download = await writeDownload(app.downloads, 'Yagate Kimi ni Naru - 01', 'secret bytes');
    const body = completion(item.id, download.directory);

    const response = await postCompletion(app, body, {
      raw: JSON.stringify(body),
      signature: signPayload('sandbox-secret', 'a different body'),
    }).expect(401);

    expect(response.body).toMatchObject({ statusCode: 401 });
    expect(app.publisher.calls).toHaveLength(0);
    expect(existsSync(expectedTargetPath(app.library, series))).toBe(false);
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'downloading',
    });
  });
});

/**
 * In-place mode (`ANIME_INPLACE=1`): the torrent is downloaded into `<LIBRARY_PATH>/<Series>/`, so
 * the import must only record the path the downloader chose — no copy, no rename, no season folder.
 * With the flag off the very same payload keeps failing `download_dir_missing`, exactly as before.
 */
describe('download.completed — in-place import (ANIME_INPLACE)', () => {
  const seedTorrentInLibrary = async (app: ImporterTestApp) => {
    const { series, item } = await seedImport(app.db);
    const seriesDir = path.join(app.library, series.titleRomaji);
    const torrentDir = path.join(seriesDir, RELEASE_TITLE);
    const source = path.join(torrentDir, `${SERIES_TITLE} - 01 [1080p].mkv`);
    await mkdir(torrentDir, { recursive: true });
    await writeFile(source, 'in-place payload');
    return { series, item, seriesDir, source };
  };

  it('records the downloaded file where it is and publishes media.imported', async () => {
    const app = await boot({ env: { ANIME_INPLACE: '1' } });
    const { series, item, seriesDir, source } = await seedTorrentInLibrary(app);

    const response = await postCompletion(app, completion(item.id, seriesDir)).expect(200);

    expect(response.body).toEqual(ACCEPTED);
    await whenIdle(app);
    // The library grew by exactly the file the downloader wrote: nothing was renamed or copied.
    expect(await listFiles(app.library)).toEqual([source]);
    expect(await readFile(source, 'utf8')).toBe('in-place payload');

    const [episode] = await app.db.episodes.listBySeries(series.id, { season: 1 });
    expect(episode).toMatchObject({ number: 1, hasFile: true });
    expect(episode?.file).toMatchObject({
      path: source,
      sourcePath: source,
      size: 'in-place payload'.length,
      quality: '1080p',
      releaseGroup: 'SubsPlease',
    });
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'imported',
      lastError: null,
    });

    const importedEvents = app.publisher.calls.filter((call) => call.topic === 'media.imported');
    expect(importedEvents).toHaveLength(1);
    expect(importedEvents[0]?.payload).toEqual({
      event: 'Download',
      title: series.titleRomaji,
      series_id: series.id,
      season: 1,
      episodes: [1],
      path: source,
      download_id: item.id,
    });
  });

  it('keeps download_dir_missing when ANIME_INPLACE=0, even though the file is in the library', async () => {
    const app = await boot({ env: { ANIME_INPLACE: '0' } });
    const { item, seriesDir, source } = await seedTorrentInLibrary(app);

    const response = await postCompletion(app, completion(item.id, seriesDir)).expect(200);

    expect(response.body).toEqual(ACCEPTED);
    await whenIdle(app);
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'downloading',
      lastError: 'download_dir_missing',
    });
    // Transient: still no blocklist row, and the downloaded file was left alone.
    expect(await blockedRows(app)).toEqual([]);
    expect(await listFiles(app.library)).toEqual([source]);
  });
});

/** `media.imported` calls only: the subscriber also publishes queue-state events. */
const mediaImported = (app: ImporterTestApp) =>
  app.publisher.calls.filter((call) => call.topic === 'media.imported');

/** Publisher that rejects the first `media.imported` publish and accepts every later one. */
class RejectsFirstPublisher extends GrabPublisher {
  private failuresLeft = 1;

  override async publish<T>(
    topic: AppTopic,
    payload: T,
    options: PublishOptions,
  ): Promise<PublishResult> {
    if (topic === 'media.imported' && this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      throw new Error('hub exploded on the first file');
    }
    return super.publish(topic, payload, options);
  }
}

describe('media.imported — one event per imported file (T13.1)', () => {
  it('publishes one media.imported per file of a two-file pack, each with its own path and episode', async () => {
    const app = await boot();
    // The queue item asks for both episodes of the pack: only those numbers may be imported.
    const { series, item } = await seedImport(app.db, { episodes: [1, 2] });
    // Authored out of episode order on purpose: events must come out in episode order anyway.
    const pack = await writeEpisodePack(app.downloads, 'Yagate Kimi ni Naru - 01-02', [2, 1]);

    const response = await postCompletion(app, completion(item.id, pack.directory)).expect(200);
    expect(response.body).toEqual(ACCEPTED);
    await whenIdle(app);

    const firstPath = expectedTargetPath(app.library, series);
    const secondPath = expectedEpisodePath(app.library, series, 2);
    expect(await listFiles(app.library)).toEqual([firstPath, secondPath]);

    expect(mediaImported(app).map((call) => call.payload)).toEqual([
      {
        event: 'Download',
        title: series.titleRomaji,
        series_id: series.id,
        season: 1,
        episodes: [1],
        path: firstPath,
        download_id: item.id,
      },
      {
        event: 'Download',
        title: series.titleRomaji,
        series_id: series.id,
        season: 1,
        episodes: [2],
        path: secondPath,
        download_id: item.id,
      },
    ]);

    const episodes = await app.db.episodes.listBySeries(series.id, { season: 1 });
    expect(episodes.map((episode) => [episode.number, episode.hasFile])).toEqual([
      [1, true],
      [2, true],
    ]);
    expect(episodes.map((episode) => episode.file?.path)).toEqual([firstPath, secondPath]);
  });

  it('gives every file its own idempotency key so the hub cannot collapse a pack', async () => {
    const app = await boot();
    const { item } = await seedImport(app.db, { episodes: [1, 2] });
    const pack = await writeEpisodePack(app.downloads, 'Yagate Kimi ni Naru - 01-02', [1, 2]);

    await postCompletion(app, completion(item.id, pack.directory)).expect(200);
    await whenIdle(app);

    const keys = mediaImported(app).map((call) => call.options.idempotencyKey);
    expect(keys).toEqual([`import:${item.id}:1`, `import:${item.id}:2`]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('maps the unnumbered file of a season pack onto the parsed episodes (T9.19)', async () => {
    const app = await boot();
    const { series, item } = await seedImport(app.db, {
      episodes: [1, 2],
      releaseOverrides: {
        title: `${SERIES_TITLE} Batch 01-02`,
        parsed: {
          resolution: '1080p',
          season: 1,
          episodes: [1, 2],
          isSeasonPack: true,
          group: 'SubsPlease',
        },
      },
    });
    const directory = path.join(app.downloads, 'anime', `${SERIES_TITLE} Batch 01-02`);
    await mkdir(directory, { recursive: true });
    // One file names its episode, the other does not: only a pack may place the second one.
    await writeFile(path.join(directory, `${SERIES_TITLE} - 01 [1080p].mkv`), 'episode one');
    await writeFile(path.join(directory, `${SERIES_TITLE} [Bonus].mkv`), 'episode two');

    const response = await postCompletion(app, completion(item.id, directory)).expect(200);
    expect(response.body).toEqual(ACCEPTED);
    await whenIdle(app);

    expect(await listFiles(app.library)).toEqual([
      expectedTargetPath(app.library, series),
      expectedEpisodePath(app.library, series, 2),
    ]);
    const episodes = await app.db.episodes.listBySeries(series.id, { season: 1 });
    expect(episodes.map((episode) => [episode.number, episode.hasFile])).toEqual([
      [1, true],
      // The plan only creates the file row; the queue row keeps its own episode list.
      [2, true],
    ]);
  });

  it('keeps publishing after the hub rejects the first file, and the import still succeeds', async () => {
    const publisher = new RejectsFirstPublisher();
    const app = await boot({ publisher });
    const { series, item } = await seedImport(app.db, { episodes: [1, 2] });
    const pack = await writeEpisodePack(app.downloads, 'Yagate Kimi ni Naru - 01-02', [1, 2]);

    const response = await postCompletion(app, completion(item.id, pack.directory)).expect(200);

    expect(response.body).toEqual(ACCEPTED);
    await whenIdle(app);
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'imported',
      lastError: null,
    });

    // The DB rows are durable even though the first publish threw.
    const episodes = await app.db.episodes.listBySeries(series.id, { season: 1 });
    expect(episodes.map((episode) => [episode.number, episode.hasFile])).toEqual([
      [1, true],
      [2, true],
    ]);

    const delivered = mediaImported(app);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.payload).toMatchObject({
      episodes: [2],
      path: expectedEpisodePath(app.library, series, 2),
    });
    expect(delivered[0]?.options).toEqual({ idempotencyKey: `import:${item.id}:2` });
  });
});

describe('download.completed — only the requested episodes, no orphan file (S9)', () => {
  it('imports E10 alone from an E09/E10/E11 pack and never consults the divergent E11 target', async () => {
    const app = await boot();
    const { series, item } = await seedImport(app.db, {
      episodes: [10],
      releaseOverrides: {
        parsed: { resolution: '1080p', season: 1, episodes: [10], group: 'SubsPlease' },
      },
    });
    await app.db.episodes.createMany(series.id, [
      { season: 1, number: 9, title: 'Episode Nine' },
      { season: 1, number: 10, title: 'Episode Ten' },
      { season: 1, number: 11, title: 'Episode Eleven' },
    ]);
    const pack = await writeEpisodePack(app.downloads, 'pack-09-11', [9, 10, 11]);
    const nineTarget = expectedEpisodePath(app.library, series, 9, 'Episode Nine');
    const tenTarget = expectedEpisodePath(app.library, series, 10, 'Episode Ten');
    const elevenTarget = expectedEpisodePath(app.library, series, 11, 'Episode Eleven');
    await mkdir(path.dirname(elevenTarget), { recursive: true });
    await writeFile(elevenTarget, 'a different E11 already in the library');
    const elevenBytes = await readFile(elevenTarget);

    // ANTES — the unrequested E11 clash is on disk, nothing is attributed to any episode yet.
    expect(await episodeFileRows(app)).toEqual([]);
    expect(existsSync(nineTarget)).toBe(false);
    expect(existsSync(tenTarget)).toBe(false);
    expect(existsSync(elevenTarget)).toBe(true);
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({ state: 'downloading' });

    const observation = observePlacement(app, [nineTarget, tenTarget, elevenTarget]);
    const response = await postCompletion(app, completion(item.id, pack.directory)).expect(200);
    await whenIdle(app);
    observation.restore();

    // DURANTE — placement saw E10 only: bytes written, no conflict, persistence not started.
    expect(observation.during()).toEqual({
      numbers: [10],
      conflicts: [],
      placed: [10],
      rows: 0,
      onDisk: [tenTarget, elevenTarget],
    });

    // DEPOIS — success: only E10 is copied and attributed; E09/E11 are untouched.
    expect(response.body).toEqual(ACCEPTED);
    expect((await readFile(tenTarget)).equals(await readFile(pack.files[10]!))).toBe(true);
    expect(existsSync(nineTarget)).toBe(false);
    expect((await readFile(elevenTarget)).equals(elevenBytes)).toBe(true);
    const rows = await episodeFileRows(app);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ path: tenTarget });
    const episodes = await app.db.episodes.listBySeries(series.id, { season: 1 });
    expect(episodes.map((episode) => [episode.number, episode.hasFile])).toEqual([
      [1, false],
      [9, false],
      [10, true],
      [11, false],
    ]);
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'imported',
      lastError: null,
    });
    expect(await blockedRows(app)).toEqual([]);
    expect(mediaImported(app).map((call) => call.payload.episodes)).toEqual([[10]]);
  });

  it('skips an already identical E10 and ignores the divergent E11 of the same pack', async () => {
    const app = await boot();
    const { series, item } = await seedImport(app.db, {
      episodes: [10],
      releaseOverrides: {
        parsed: { resolution: '1080p', season: 1, episodes: [10], group: 'SubsPlease' },
      },
    });
    await app.db.episodes.createMany(series.id, [
      { season: 1, number: 10, title: 'Episode Ten' },
      { season: 1, number: 11, title: 'Episode Eleven' },
    ]);
    const pack = await writeEpisodePack(app.downloads, 'pack-skip-10', [9, 10, 11]);
    const tenTarget = expectedEpisodePath(app.library, series, 10, 'Episode Ten');
    const elevenTarget = expectedEpisodePath(app.library, series, 11, 'Episode Eleven');
    await mkdir(path.dirname(tenTarget), { recursive: true });
    await writeFile(tenTarget, await readFile(pack.files[10]!));
    await writeFile(elevenTarget, 'a different E11 already in the library');
    const tenBefore = await readFile(tenTarget);
    const elevenBefore = await readFile(elevenTarget);

    // ANTES — E10 is already on disk byte-for-byte; E11 diverges but was never requested.
    expect(await episodeFileRows(app)).toEqual([]);
    const observation = observePlacement(app, [tenTarget, elevenTarget]);
    const response = await postCompletion(app, completion(item.id, pack.directory)).expect(200);
    await whenIdle(app);
    observation.restore();

    // DURANTE — E10 hashes as an idempotent skip; no conflict is raised for E11.
    expect(observation.during()).toEqual({
      numbers: [10],
      conflicts: [],
      placed: [],
      rows: 0,
      onDisk: [tenTarget, elevenTarget],
    });

    // DEPOIS — success, the identical bytes survive untouched, and only E10 is attributed.
    expect(response.body).toEqual(ACCEPTED);
    expect((await readFile(tenTarget)).equals(tenBefore)).toBe(true);
    expect((await readFile(elevenTarget)).equals(elevenBefore)).toBe(true);
    const rows = await episodeFileRows(app);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ path: tenTarget });
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'imported',
      lastError: null,
    });
    expect(await blockedRows(app)).toEqual([]);
    expect(mediaImported(app).map((call) => call.payload.episodes)).toEqual([[10]]);
  });

  it('writes no file and no episode_files row when a later requested episode conflicts', async () => {
    const app = await boot();
    const { series, item } = await seedImport(app.db, {
      episodes: [1, 2],
      releaseOverrides: {
        parsed: { resolution: '1080p', season: 1, episodes: [1, 2], group: 'SubsPlease' },
      },
    });
    await app.db.episodes.createMany(series.id, [{ season: 1, number: 2, title: 'Episode Two' }]);
    const pack = await writeEpisodePack(app.downloads, 'pack-01-02', [1, 2]);
    const firstTarget = expectedTargetPath(app.library, series);
    const secondTarget = expectedEpisodePath(app.library, series, 2, 'Episode Two');
    await mkdir(path.dirname(secondTarget), { recursive: true });
    await writeFile(secondTarget, 'a different E02 already in the library');
    const secondBytes = await readFile(secondTarget);

    // ANTES — the first target is free, the second one clashes, no row exists.
    expect(existsSync(firstTarget)).toBe(false);
    expect((await readFile(secondTarget)).equals(secondBytes)).toBe(true);
    expect(await episodeFileRows(app)).toEqual([]);
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({ state: 'downloading' });

    const observation = observePlacement(app, [firstTarget, secondTarget]);
    const response = await postCompletion(app, completion(item.id, pack.directory)).expect(200);
    await whenIdle(app);
    observation.restore();

    // DURANTE — both episodes were planned, the clash was found before anything was written.
    expect(observation.during()).toEqual({
      numbers: [1, 2],
      conflicts: [{ path: secondTarget, reason: 'target_exists' }],
      placed: [],
      rows: 0,
      onDisk: [secondTarget],
    });

    // DEPOIS — target_exists stays honest and retryable; no orphan E01 and no row for it.
    expect(response.body).toEqual(ACCEPTED);
    await expect(app.db.queue.findById(item.id)).resolves.toMatchObject({
      state: 'failed',
      lastError: 'target_exists',
    });
    expect(existsSync(firstTarget)).toBe(false);
    expect((await readFile(secondTarget)).equals(secondBytes)).toBe(true);
    expect(await episodeFileRows(app)).toEqual([]);
    expect(await listFiles(app.library)).toEqual([secondTarget]);
    expect(await blockedRows(app)).toEqual([]);
    expect(mediaImported(app)).toEqual([]);
  });
});
