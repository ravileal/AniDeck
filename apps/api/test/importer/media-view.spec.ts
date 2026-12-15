import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { ImporterTestApp } from './helpers.js';
import { sha256File } from '../../src/importer/files.service.js';
import { QueueEventService } from '../../src/queue/queue.events.js';
import {
  createImporterTestApp,
  EPISODE_TITLE,
  INFO_HASH,
  RELEASE_TITLE,
  seedImport,
  SERIES_TITLE,
} from './helpers.js';

/**
 * The media view, end to end through the real `download.completed` subscriber.
 *
 * In-place mode is the production mode and the one that needs this feature: the library file keeps
 * the torrent's name (so the torrent keeps seeding), and `MEDIA_LINKS_DIR` gets a canonical
 * `SxxExx` hardlink to it. The source must come out of the import byte-identical and same-inode;
 * with the variable unset the import must create nothing at all.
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

const completion = (downloadId: string, dir: string) => ({
  event: 'torrent-done',
  info_hash: INFO_HASH.toUpperCase(),
  name: RELEASE_TITLE,
  dir,
  download_id: downloadId,
});

const postCompletion = (app: ImporterTestApp, body: Record<string, unknown>) =>
  request(app.app.getHttpServer())
    .post('/api/v1/events/download.completed')
    .set('X-Event-Hub-Event', '9101')
    .type('json')
    .send(JSON.stringify(body));

/** Drains the subscriber's background import — the tests' clock since the claim went async. */
const whenIdle = async (app: ImporterTestApp): Promise<void> => {
  await app.app.get(QueueEventService).whenIdle();
};

/** One in-place torrent: the downloader wrote it straight into `<library>/<Series>/<torrent>/`. */
const seedTorrent = async (app: ImporterTestApp) => {
  const { series, item } = await seedImport(app.db);
  const seriesDir = path.join(app.library, series.titleRomaji);
  const torrentDir = path.join(seriesDir, RELEASE_TITLE);
  const source = path.join(torrentDir, `${SERIES_TITLE} - 01 [1080p].mkv`);
  await mkdir(torrentDir, { recursive: true });
  await writeFile(source, 'in-place payload');
  return { series, item, seriesDir, source };
};

const linkPathFor = (app: ImporterTestApp, seriesTitle: string): string =>
  path.join(app.mediaLinks, seriesTitle, `${seriesTitle} - S01E01 - ${EPISODE_TITLE}.mkv`);

describe('in-place import with MEDIA_LINKS_DIR', () => {
  it('hardlinks the canonical SxxExx name and leaves the library file untouched', async () => {
    const app = await boot({ mediaLinks: true, env: { ANIME_INPLACE: '1' } });
    const { series, item, seriesDir, source } = await seedTorrent(app);

    const before = await stat(source);
    const beforeHash = await sha256File(source);

    const response = await postCompletion(app, completion(item.id, seriesDir)).expect(200);
    expect(response.body).toEqual({ ok: true, imported: false, reason: 'accepted' });
    await whenIdle(app);

    const linkPath = linkPathFor(app, series.titleRomaji);
    expect(existsSync(linkPath)).toBe(true);

    const [after, linkStat] = await Promise.all([stat(source), stat(linkPath)]);
    // A hardlink shares the inode: same bytes, same inode, same mtime, and nlink grew to 2.
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.nlink).toBe(2);
    expect(linkStat.ino).toBe(before.ino);
    expect(await readFile(linkPath, 'utf8')).toBe('in-place payload');
    expect(await sha256File(source)).toBe(beforeHash);

    // The library still holds exactly the downloader's file; the row still points at it.
    expect(await readdir(path.dirname(source))).toEqual([path.basename(source)]);
    const [episode] = await app.db.episodes.listBySeries(series.id, { season: 1 });
    expect(episode?.file).toMatchObject({ path: source, sourcePath: source });
  });

  it('creates nothing when MEDIA_LINKS_DIR is unset', async () => {
    const app = await boot({ env: { ANIME_INPLACE: '1' } });
    const { item, seriesDir, source } = await seedTorrent(app);

    await postCompletion(app, completion(item.id, seriesDir)).expect(200);
    await whenIdle(app);

    expect(existsSync(app.mediaLinks)).toBe(false);
    expect(await readdir(app.library, { recursive: true })).toEqual([
      path.basename(seriesDir),
      path.join(path.basename(seriesDir), RELEASE_TITLE),
      path.join(path.basename(seriesDir), RELEASE_TITLE, path.basename(source)),
    ]);
  });

  it('is idempotent: a second delivery keeps the one hardlink', async () => {
    const app = await boot({ mediaLinks: true, env: { ANIME_INPLACE: '1' } });
    const { item, seriesDir, source } = await seedTorrent(app);
    const linkPath = linkPathFor(app, (await app.db.series.findById(item.seriesId))!.titleRomaji);

    await postCompletion(app, completion(item.id, seriesDir)).expect(200);
    await whenIdle(app);
    await postCompletion(app, completion(item.id, seriesDir)).expect(200);

    expect((await stat(source)).nlink).toBe(2);
    expect(await readdir(path.dirname(linkPath))).toEqual([path.basename(linkPath)]);
  });
});
