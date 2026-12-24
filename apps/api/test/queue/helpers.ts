import 'reflect-metadata';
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
import { runMigrations } from '../../src/db/index.js';
import type { NewRelease, QueueItem, QueueState, Release, Series } from '../../src/db/types.js';
import { PLAYER_PORT } from '../../src/player/player.port.js';
import type { PlayerPort } from '../../src/player/player.port.js';
import { IMPORT_PORT } from '../../src/queue/importer.port.js';
import { QueueEventService } from '../../src/queue/queue.events.js';
import { TRANSMISSION_PORT } from '../../src/queue/transmission.port.js';
import type { TransmissionPort } from '../../src/queue/transmission.port.js';
import type {
  DownloadCompletedPayload,
  ImportResult,
  ImporterPort,
} from '../../src/queue/importer.port.js';
import {
  RELEASE_DESCRIPTION_FETCHER,
  type ReleaseDescriptionFetcher,
} from '../../src/releases/release-descriptions.service.js';
import { RELEASES_SEARCH_PORT } from '../../src/releases/releases.providers.js';
import type { ReleaseSearchPort } from '../../src/releases/releases.port.js';
import { missingWebDist } from '../helpers.js';
import { GrabPublisher, INFO_HASH } from './grab/helpers.js';

/**
 * Harness for the T4.3 queue specs: the real `AppModule`, a real in-memory SQLite database, a
 * recording publisher and a recording importer. Nothing here opens a socket or contacts the hub.
 *
 * `rawBodyOptions` is passed to `createNestApplication` for the same reason `main.ts` must pass it
 * in production: the subscriber base verifies the HMAC over the exact request bytes.
 */

export interface ImportCall {
  item: QueueItem;
  payload: DownloadCompletedPayload;
}

/** Importer stub that counts calls and can be told to return `imported:false` or throw. */
export class RecordingImporter implements ImporterPort {
  readonly calls: ImportCall[] = [];
  result: ImportResult = { imported: true, files: [] };
  failure: Error | null = null;
  private gatePromise: Promise<void> | null = null;
  private releaseGate: (() => void) | null = null;

  /** The next `import` call blocks until `releaseImport` — the DURANTE observation point. */
  gateNextImport(): void {
    this.gatePromise = new Promise<void>((resolve) => {
      this.releaseGate = resolve;
    });
  }

  /** Lets a gated import (see `gateNextImport`) run to completion. */
  releaseImport(): void {
    const release = this.releaseGate;
    this.releaseGate = null;
    this.gatePromise = null;
    release?.();
  }

  async import(item: QueueItem, payload: DownloadCompletedPayload): Promise<ImportResult> {
    this.calls.push({ item, payload });
    if (this.gatePromise !== null) await this.gatePromise;
    if (this.failure !== null) throw this.failure;
    return { ...this.result, files: [...this.result.files] };
  }
}

export interface QueueTestApp {
  app: NestExpressApplication;
  config: AppConfig;
  db: DatabaseContext;
  publisher: GrabPublisher;
  importer: RecordingImporter;
  /** The subscriber seam under test; `whenIdle()` is the tests' clock for background imports. */
  events: QueueEventService;
  close(): Promise<void>;
}

export interface QueueTestOptions {
  publisher?: GrabPublisher;
  importer?: RecordingImporter;
  /** Extra environment for `loadConfig` (e.g. `HUB_SUBSCRIBER_SECRET`). */
  env?: Record<string, string | undefined>;
  /**
   * The torrent client the transition routes drive (T43). Omitted, the real HTTP adapter is used;
   * a spec that asserts `torrent-stop`/`torrent-remove` passes a recording stub instead.
   */
  transmission?: TransmissionPort;
  /**
   * The player's own torrent client the pause path asks (T43). `null` is a stack without a player;
   * omitted leaves the real adapter in place.
   */
  player?: PlayerPort | null;
  /**
   * Optional fake release search port. When provided, overrides the real indexer search port.
   * Use a port that returns empty results to prevent refresh from hanging on real indexers.
   */
  searchPort?: ReleaseSearchPort;
  /**
   * Optional fake release description fetcher (spec 64). When provided, overrides the real page
   * reader so a refresh never touches the network; omitted keeps the production fetcher.
   */
  descriptionFetcher?: ReleaseDescriptionFetcher;
}

/** A fake search port that returns empty results instantly (prevents refresh from hanging). */
export const emptySearchPort: ReleaseSearchPort = {
  async search() {
    return [];
  },
};

export const createQueueTestApp = async (options: QueueTestOptions = {}): Promise<QueueTestApp> => {
  const dbPath = ':memory:';
  // The T1.1 database factory reads DB_PATH itself; keep it in sync with the overridden config.
  process.env.DB_PATH = dbPath;

  const config = loadConfig({
    DB_PATH: dbPath,
    LIBRARY_PATH: '/library',
    WEB_DIST: missingWebDist(),
    HUB_URL: 'http://127.0.0.1:8095',
    // The watchdog interval is harmless but pointless in a test app: keep it off.
    TORRENT_WATCHDOG: '0',
    ...options.env,
  });
  const publisher = options.publisher ?? new GrabPublisher();
  const importer = options.importer ?? new RecordingImporter();

  const testing = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(EVENT_PUBLISHER)
    .useValue(publisher)
    .overrideProvider(IMPORT_PORT)
    .useValue(importer);
  if (options.transmission !== undefined) {
    testing.overrideProvider(TRANSMISSION_PORT).useValue(options.transmission);
  }
  if (options.player !== undefined) {
    testing.overrideProvider(PLAYER_PORT).useValue(options.player);
  }
  // Override the release search port to prevent refresh from hitting real indexers.
  // Tests that need real search behavior can pass a custom port; default is empty.
  const searchPort = options.searchPort ?? emptySearchPort;
  testing.overrideProvider(RELEASES_SEARCH_PORT).useValue(searchPort);
  if (options.descriptionFetcher !== undefined) {
    testing.overrideProvider(RELEASE_DESCRIPTION_FETCHER).useValue(options.descriptionFetcher);
  }

  const moduleRef = await testing.compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>(rawBodyOptions);
  app.useGlobalPipes(createValidationPipe());
  await app.init();

  const db = app.get<DatabaseContext>(DATABASE_CONTEXT);
  // Run migrations so tables like queue_swaps exist in the test database.
  await runMigrations(db.knex);

  return {
    app,
    config,
    db,
    publisher,
    importer,
    events: app.get<QueueEventService>(QueueEventService),
    async close(): Promise<void> {
      await app.close();
    },
  };
};

/** Legal one-step chains from a freshly created `queued` row to every state we need to seed. */
const PATH_TO: Readonly<Record<QueueState, readonly QueueState[]>> = {
  queued: [],
  published: ['published'],
  downloading: ['published', 'downloading'],
  importing: ['published', 'downloading', 'importing'],
  imported: ['published', 'downloading', 'importing', 'imported'],
  failed: ['failed'],
  cancelled: ['cancelled'],
};

export interface SeedQueueOptions {
  state?: QueueState;
  /** `null` seeds an item without an infohash (magnet-only grab). */
  infoHash?: string | null;
  lastError?: string | null;
  releaseOverrides?: Partial<NewRelease>;
}

export interface SeededQueueItem {
  series: Series;
  release: Release;
  item: QueueItem;
}

/** Unique AniList ids so one test database can hold several independent series. */
let seriesCounter = 0;

/** One series + release + queue item already sitting in `state` (with its transition history). */
export const seedQueueItem = async (
  db: DatabaseContext,
  options: SeedQueueOptions = {},
): Promise<SeededQueueItem> => {
  seriesCounter += 1;
  const series = await db.series.create({
    anilistId: 101_573 + seriesCounter,
    titleRomaji: `Yagate Kimi ni Naru ${seriesCounter}`,
    format: 'TV',
    rootFolder: `/library/Yagate Kimi ni Naru ${seriesCounter}`,
    episodesTotal: 13,
    monitored: true,
  });

  const [release] = await db.releases.insertMany([
    {
      seriesId: series.id,
      indexer: 'nyaa',
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [ABCD1234].mkv',
      guid: `https://nyaa.si/view/${1_998_395 + seriesCounter}`,
      infoHash: INFO_HASH,
      size: 1_234_567_890,
      seeders: 42,
      category: 'Anime - English-translated',
      parsed: { resolution: '1080p', season: 1, episodes: [1], subs: 'eng' },
      score: 55,
      verdict: 'accepted',
      reasons: ['resolution_1080p'],
      ...options.releaseOverrides,
    },
  ]);
  if (release === undefined) throw new Error('release insert returned no row');

  const infoHash = options.infoHash === undefined ? release.infoHash : options.infoHash;

  let item = await db.queue.create({
    seriesId: series.id,
    releaseId: release.id,
    season: 1,
    episodes: [1],
    magnet: infoHash === null ? null : `magnet:?xt=urn:btih:${infoHash}`,
    torrentUrl: null,
    infoHash,
  });

  for (const next of PATH_TO[options.state ?? 'queued']) {
    const updated = await db.queue.transition(item.id, next, {
      lastError: next === 'failed' ? (options.lastError ?? 'previous_failure') : null,
    });
    if (updated === null) throw new Error(`queue item ${item.id} disappeared while seeding`);
    item = updated;
  }

  return { series, release, item };
};
