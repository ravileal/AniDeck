import 'reflect-metadata';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { EVENT_PUBLISHER, rawBodyOptions } from '@ravileal/anideck-event-hub';
import { AppModule } from '../../src/app.module.js';
import { createValidationPipe } from '../../src/common/validation.js';
import { loadConfig } from '../../src/config/config.js';
import type { AppConfig } from '../../src/config/config.js';
import { APP_CONFIG } from '../../src/config/config.module.js';
import { DATABASE_CONTEXT } from '../../src/db/nest.providers.js';
import type { DatabaseContext } from '../../src/db/index.js';
import type { NewRelease, QueueItem, QueueState, Release, Series } from '../../src/db/types.js';
import { PLAYER_PORT } from '../../src/player/player.port.js';
import type { PlayerPort } from '../../src/player/player.port.js';
import { missingWebDist } from '../helpers.js';
import { GrabPublisher, INFO_HASH } from '../queue/grab/helpers.js';

/**
 * Harness for the T6.2 importer specs: the real `AppModule` (so the real `ImporterService` is the
 * `IMPORT_PORT` binding), a real in-memory SQLite database, and a recording publisher. The
 * library/downloads roots are real temporary directories, never paths in the repository.
 */

export { INFO_HASH };
export const SERIES_TITLE = 'Yagate Kimi ni Naru';
export const EPISODE_TITLE = 'The Rose Prince';
export const RELEASE_TITLE = '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [ABCD1234]';

export interface ImporterTestApp {
  app: NestExpressApplication;
  config: AppConfig;
  db: DatabaseContext;
  publisher: GrabPublisher;
  root: string;
  downloads: string;
  library: string;
  /** The media-view root; it is only passed to `loadConfig` when the test opts in. */
  mediaLinks: string;
  close(): Promise<void>;
}

export interface ImporterTestOptions {
  publisher?: GrabPublisher;
  /** Extra environment for `loadConfig` (e.g. `HUB_SUBSCRIBER_SECRET`). */
  env?: Record<string, string | undefined>;
  /** Set `MEDIA_LINKS_DIR` to `<root>/media-links` (the directory itself is not created). */
  mediaLinks?: boolean;
  /** File-backed database path when a spec needs the state to survive a restart. */
  dbPath?: string;
  /** Reuse an existing library root (e.g. a second app after a restart). */
  libraryPath?: string;
  /** Reuse an existing downloads root (e.g. a second app after a restart). */
  downloadsPath?: string;
  /** Replacement for `PLAYER_PORT`; the real HTTP client is never reached in specs. */
  player?: PlayerPort;
}

export const createImporterTestApp = async (
  options: ImporterTestOptions = {},
): Promise<ImporterTestApp> => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'anime-importer-events-'));
  const downloads = options.downloadsPath ?? path.join(root, 'downloads');
  const library = options.libraryPath ?? path.join(root, 'animes');
  const mediaLinks = path.join(root, 'media-links');
  const dbPath = options.dbPath ?? ':memory:';
  await Promise.all([mkdir(downloads, { recursive: true }), mkdir(library, { recursive: true })]);

  process.env.DB_PATH = dbPath;
  const config = loadConfig({
    DB_PATH: dbPath,
    LIBRARY_PATH: library,
    DOWNLOADS_PATH: downloads,
    WEB_DIST: missingWebDist(),
    HUB_URL: 'http://127.0.0.1:8095',
    // The watchdog interval is harmless but pointless in a test app: keep it off.
    TORRENT_WATCHDOG: '0',
    IMPORT_MODE: 'copy',
    ...(options.mediaLinks === true ? { MEDIA_LINKS_DIR: mediaLinks } : {}),
    ...options.env,
  });
  const publisher = options.publisher ?? new GrabPublisher();

  const builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(EVENT_PUBLISHER)
    .useValue(publisher);
  if (options.player !== undefined) {
    builder.overrideProvider(PLAYER_PORT).useValue(options.player);
  }
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>(rawBodyOptions);
  app.useGlobalPipes(createValidationPipe());
  await app.init();

  return {
    app,
    config,
    db: app.get<DatabaseContext>(DATABASE_CONTEXT),
    publisher,
    root,
    downloads,
    library,
    mediaLinks,
    async close(): Promise<void> {
      await app.close();
      await rm(root, { recursive: true, force: true });
    },
  };
};

/** Legal one-step chain from a fresh `queued` row to the state the test needs. */
const PATH_TO: Readonly<Record<QueueState, readonly QueueState[]>> = {
  queued: [],
  published: ['published'],
  downloading: ['published', 'downloading'],
  importing: ['published', 'downloading', 'importing'],
  imported: ['published', 'downloading', 'importing', 'imported'],
  failed: ['failed'],
  cancelled: ['cancelled'],
};

export interface SeededImport {
  series: Series;
  release: Release;
  item: QueueItem;
}

let seriesCounter = 0;

/** One series (with episode 1 titled), one accepted release and a queue item already in flight. */
export const seedImport = async (
  db: DatabaseContext,
  options: {
    state?: QueueState;
    releaseOverrides?: Partial<NewRelease>;
    /** Episode numbers the queue row carries; defaults to `[1]`. */
    episodes?: readonly number[];
  } = {},
): Promise<SeededImport> => {
  seriesCounter += 1;
  const series = await db.series.create({
    anilistId: 200_000 + seriesCounter,
    titleRomaji: `${SERIES_TITLE} ${seriesCounter}`,
    format: 'TV',
    rootFolder: `/library/${SERIES_TITLE} ${seriesCounter}`,
    episodesTotal: 13,
    monitored: true,
  });
  await db.episodes.createMany(series.id, [{ season: 1, number: 1, title: EPISODE_TITLE }]);

  const [release] = await db.releases.insertMany([
    {
      seriesId: series.id,
      indexer: 'nyaa',
      title: RELEASE_TITLE,
      guid: `https://nyaa.si/view/${2_100_000 + seriesCounter}`,
      infoHash: INFO_HASH,
      size: 1_234_567_890,
      seeders: 42,
      category: 'Anime - English-translated',
      parsed: { resolution: '1080p', season: 1, episodes: [1], group: 'SubsPlease' },
      score: 55,
      verdict: 'accepted',
      reasons: ['resolution_1080p'],
      ...options.releaseOverrides,
    },
  ]);
  if (release === undefined) throw new Error('release insert returned no row');

  let item = await db.queue.create({
    seriesId: series.id,
    releaseId: release.id,
    season: 1,
    episodes: [...(options.episodes ?? [1])],
    magnet: `magnet:?xt=urn:btih:${INFO_HASH}`,
    torrentUrl: null,
    infoHash: INFO_HASH,
  });
  for (const next of PATH_TO[options.state ?? 'downloading']) {
    const updated = await db.queue.transition(item.id, next, {
      lastError: next === 'failed' ? 'previous_failure' : null,
    });
    if (updated === null) throw new Error(`queue item ${item.id} disappeared while seeding`);
    item = updated;
  }

  return {
    series,
    release,
    item,
  };
};

/** Expected flat library path for episode 1 (contracts §Import contract). */
export const expectedTargetPath = (library: string, series: Series): string =>
  path.join(library, series.titleRomaji, `${series.titleRomaji} - S01E01 - ${EPISODE_TITLE}.mkv`);

/** Expected flat library path for any episode; a seeded episode title wins over the fallback. */
export const expectedEpisodePath = (
  library: string,
  series: Series,
  episodeNumber: number,
  title = `Episode ${episodeNumber}`,
): string =>
  path.join(
    library,
    series.titleRomaji,
    `${series.titleRomaji} - S01E${String(episodeNumber).padStart(2, '0')} - ${title}.mkv`,
  );

/** Writes the torrent directory with one episode file and returns both paths. */
export const writeDownload = async (
  downloads: string,
  dirName: string,
  content: string,
): Promise<{ directory: string; file: string }> => {
  const directory = path.join(downloads, 'anime', dirName);
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, `${RELEASE_TITLE}.mkv`);
  await writeFile(file, content);
  return { directory, file };
};

/**
 * Writes a multi-episode pack: one numbered file per episode, named the way an indexer names a
 * season pack. The numbers are written in the order given, so a caller can author the files out of
 * episode order and still expect events in episode order.
 */
export const writeEpisodePack = async (
  downloads: string,
  dirName: string,
  episodeNumbers: readonly number[],
): Promise<{ directory: string; files: Record<number, string> }> => {
  const directory = path.join(downloads, 'anime', dirName);
  await mkdir(directory, { recursive: true });
  const files: Record<number, string> = {};
  for (const episodeNumber of episodeNumbers) {
    const label = String(episodeNumber).padStart(2, '0');
    const file = path.join(directory, `${SERIES_TITLE} - ${label} [1080p].mkv`);
    await writeFile(file, `payload for episode ${label}`);
    files[episodeNumber] = file;
  }
  return { directory, files };
};
