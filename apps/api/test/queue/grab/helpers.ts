import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { EVENT_PUBLISHER } from '@ravileal/anideck-event-hub';
import type {
  AppTopic,
  EventPublisherPort,
  PublishOptions,
  PublishResult,
} from '@ravileal/anideck-event-hub';
import { AppModule } from '../../../src/app.module.js';
import { createValidationPipe } from '../../../src/common/validation.js';
import { loadConfig } from '../../../src/config/config.js';
import type { AppConfig } from '../../../src/config/config.js';
import { APP_CONFIG } from '../../../src/config/config.module.js';
import { DATABASE_CONTEXT } from '../../../src/db/nest.providers.js';
import type { DatabaseContext } from '../../../src/db/index.js';
import type { NewRelease, Release, Series } from '../../../src/db/types.js';
import { missingWebDist } from '../../helpers.js';

/**
 * Harness for the grab endpoint specs (task T4.2): the real `AppModule` with a real in-memory
 * SQLite database and a recording publisher. Nothing here opens a socket or contacts the hub.
 */

/** Infohash used by the seeded Nyaa release (lowercase, 40 hex, like the adapters normalise it). */
export const INFO_HASH = '0123456789abcdef0123456789abcdef01234567';

export interface PublishedCall {
  topic: AppTopic;
  payload: Record<string, unknown>;
  options: PublishOptions;
}

/**
 * Publisher stub with per-topic outages. `setDownAll()` reproduces a dead hub (the real
 * `EventPublisher` answers `{eventId: null, status: 0}`); `setThrowing()` covers a strict
 * publisher, which the service must treat exactly the same way.
 */
export class GrabPublisher implements EventPublisherPort {
  readonly calls: PublishedCall[] = [];
  private nextEventId = 100;
  private downAll = false;
  private readonly downTopics = new Set<AppTopic>();
  private readonly throwingTopics = new Set<AppTopic>();

  setDownAll(): this {
    this.downAll = true;
    return this;
  }

  setDown(...topics: AppTopic[]): this {
    for (const topic of topics) this.downTopics.add(topic);
    return this;
  }

  setThrowing(...topics: AppTopic[]): this {
    for (const topic of topics) this.throwingTopics.add(topic);
    return this;
  }

  /** Brings an outage back up (tests that flip a hub down then up in the same app). */
  setUp(): this {
    this.downAll = false;
    this.downTopics.clear();
    this.throwingTopics.clear();
    return this;
  }

  topics(): AppTopic[] {
    return this.calls.map((call) => call.topic);
  }

  async publish<T>(topic: AppTopic, payload: T, options: PublishOptions): Promise<PublishResult> {
    this.calls.push({
      topic,
      payload: payload as Record<string, unknown>,
      options: { ...options },
    });
    if (this.throwingTopics.has(topic)) throw new Error(`hub exploded on ${topic}`);
    if (this.downAll || this.downTopics.has(topic)) return { eventId: null, status: 0 };
    return { eventId: this.nextEventId++, status: 202 };
  }
}

export interface GrabTestApp {
  app: NestExpressApplication;
  config: AppConfig;
  db: DatabaseContext;
  publisher: GrabPublisher;
  close(): Promise<void>;
}

export interface GrabTestOptions {
  publisher?: GrabPublisher;
}

export const createGrabTestApp = async (options: GrabTestOptions = {}): Promise<GrabTestApp> => {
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
  });
  const publisher = options.publisher ?? new GrabPublisher();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(EVENT_PUBLISHER)
    .useValue(publisher)
    .compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  app.useGlobalPipes(createValidationPipe());
  await app.init();

  return {
    app,
    config,
    db: app.get<DatabaseContext>(DATABASE_CONTEXT),
    publisher,
    async close(): Promise<void> {
      await app.close();
    },
  };
};

export interface SeededRelease {
  series: Series;
  release: Release;
}

/** One tracked series plus one accepted Nyaa release, ready to be grabbed. */
export const seedRelease = async (
  db: DatabaseContext,
  overrides: Partial<NewRelease> = {},
): Promise<SeededRelease> => {
  const series = await db.series.create({
    anilistId: 101573,
    titleRomaji: 'Yagate Kimi ni Naru',
    format: 'TV',
    rootFolder: '/library/Yagate Kimi ni Naru',
    episodesTotal: 13,
    monitored: true,
  });

  const inserted = await db.releases.insertMany([
    {
      seriesId: series.id,
      indexer: 'nyaa',
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [ABCD1234].mkv',
      guid: 'https://nyaa.si/view/1998395',
      infoHash: INFO_HASH,
      size: 1_234_567_890,
      seeders: 42,
      category: 'Anime - English-translated',
      parsed: { resolution: '1080p', season: 1, episodes: [1], subs: 'eng' },
      score: 55,
      verdict: 'accepted',
      reasons: ['resolution_1080p'],
      ...overrides,
    },
  ]);

  const [release] = inserted;
  if (release === undefined) throw new Error('release insert returned no row');
  return { series, release };
};
