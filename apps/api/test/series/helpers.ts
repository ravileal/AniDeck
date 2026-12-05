import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type { IndexerId, RawRelease } from '@ravileal/anime-tracker-indexers';
import type {
  AppTopic,
  EventPublisherPort,
  PublishOptions,
  PublishResult,
} from '@ravileal/anime-tracker-event-hub';
import { AppModule } from '../../src/app.module.js';
import { createValidationPipe } from '../../src/common/validation.js';
import { loadConfig } from '../../src/config/config.js';
import type { AppConfig } from '../../src/config/config.js';
import { APP_CONFIG } from '../../src/config/config.module.js';
import { DATABASE_CONTEXT } from '../../src/db/nest.providers.js';
import type { DatabaseContext } from '../../src/db/index.js';
import { parseMediaResponse, parseSearchResponse } from '../../src/metadata/index.js';
import type { AnimeMetadata } from '../../src/metadata/index.js';
import { RELEASE_DESCRIPTION_FETCHER } from '../../src/releases/release-descriptions.service.js';
import { PLAYER_PORT } from '../../src/player/player.port.js';
import type { PlayerPort } from '../../src/player/player.port.js';
import { RELEASES_SEARCH_PORT } from '../../src/releases/releases.providers.js';
import type {
  ReleaseSearchInput,
  ReleaseSearchOutcome,
  ReleaseSearchPort,
} from '../../src/releases/releases.providers.js';
import { ANILIST_CLIENT } from '../../src/series/series.providers.js';
import type { AniListPort } from '../../src/series/series.providers.js';
import { TRANSMISSION_PORT } from '../../src/queue/transmission.port.js';
import type { TransmissionPort } from '../../src/queue/transmission.port.js';
import { fixtureJson } from '../metadata/helpers.js';
import { missingWebDist } from '../helpers.js';

/**
 * Harness for the tracking endpoint specs (task T2.2): the real `AppModule` with a real in-memory
 * SQLite database, the T2.1 recorded fixtures behind a stubbed AniList client and a recording
 * publisher. Nothing here opens a socket or touches AniList.
 */

/** Yagate Kimi ni Naru, from the recorded by-id capture (`media-101573.json`). */
export const YAGATE: AnimeMetadata = requireMedia('media-101573.json');

/** The same entry plus a derived `relations` block (`media-relations.json`, task T9.3). */
export const YAGATE_RELATIONS: AnimeMetadata = requireMedia('media-relations.json');

/** Synthetic all-nulls capture (`media-missing-fields.json`, id 990001). */
export const MISSING_FIELDS: AnimeMetadata = requireMedia('media-missing-fields.json');

/** Real id that AniList does not know; `getById` answers `null`. */
export const UNKNOWN_ANILIST_ID = 999_999_999;

const SEARCH_RESULTS: AnimeMetadata[] = parseSearchResponse(
  fixtureJson('search-yagate-kimi-ni-naru.json'),
);

function requireMedia(file: string): AnimeMetadata {
  const media = parseMediaResponse(fixtureJson(file));
  if (media === null) throw new Error(`fixture ${file} must contain a media node`);
  return media;
}

export class AniListStub implements AniListPort {
  readonly byIdCalls: number[] = [];
  readonly searchCalls: { query: string; limit: number }[] = [];
  /** Ids whose `getById` throws, simulating an AniList outage after the initial add. */
  readonly failingIds = new Set<number>();
  private readonly media = new Map<number, AnimeMetadata>();

  constructor(entries: AnimeMetadata[] = [YAGATE, MISSING_FIELDS]) {
    for (const entry of entries) this.media.set(entry.anilistId, entry);
  }

  async getById(id: number): Promise<AnimeMetadata | null> {
    this.byIdCalls.push(id);
    if (this.failingIds.has(id)) throw new Error(`AniList unavailable for ${id}`);
    return this.media.get(id) ?? null;
  }

  async search(query: string, limit = 10): Promise<AnimeMetadata[]> {
    this.searchCalls.push({ query, limit });
    return query.trim() === '' ? [] : SEARCH_RESULTS;
  }

  async season(): Promise<AnimeMetadata[]> {
    return [];
  }
}

export interface PublishedEvent {
  topic: AppTopic;
  payload: unknown;
  options: PublishOptions;
}

/**
 * T96: the download client behind `TRANSMISSION_PORT`, recorded instead of called.
 *
 * The real adapter talks HTTP to `config.transmissionUrl`, which in a spec would mean a request to
 * whatever listens on 9091 of the machine running the tests — a production Transmission on a dev
 * box. `failures` makes `removeTorrent` throw for the hashes named, so the "client said no" branch
 * is covered without a socket.
 */
export class TransmissionStub implements TransmissionPort {
  readonly removed: { infoHash: string; deleteLocalData: boolean }[] = [];
  /** Hashes whose `removeTorrent` throws (the failure the delete must report, never 500). */
  readonly failures = new Set<string>();

  async listFiles(): Promise<never[]> {
    return [];
  }

  /** The delete path never lists the client; the port requires the method (T-orphan). */
  async listTorrentHashes(): Promise<string[]> {
    return [];
  }

  async selectFiles(): Promise<void> {
    return;
  }

  async removeTorrent(infoHash: string, deleteLocalData: boolean): Promise<void> {
    this.removed.push({ infoHash, deleteLocalData });
    if (this.failures.has(infoHash)) throw new Error(`client refused ${infoHash}`);
  }

  async stopTorrent(): Promise<void> {
    return;
  }

  async startTorrent(): Promise<void> {
    return;
  }

  /** `queue-move-top` (T-jumpq): the stub records that the client was asked to move the torrent. */
  readonly movedToTop: string[] = [];

  async moveToTop(infoHash: string): Promise<boolean> {
    this.movedToTop.push(infoHash);
    return true;
  }
}

export class RecordingPublisher implements EventPublisherPort {
  readonly events: PublishedEvent[] = [];

  constructor(private readonly failure: Error | null = null) {}

  async publish<T>(topic: AppTopic, payload: T, options: PublishOptions): Promise<PublishResult> {
    this.events.push({ topic, payload, options });
    if (this.failure !== null) throw this.failure;
    return { eventId: this.events.length, status: 202 };
  }

  topics(): AppTopic[] {
    return this.events.map((event) => event.topic);
  }
}

/**
 * Release search behind `ReleaseSearchPort` for the specs (T14.3): records every call and answers
 * the feed the test seeded, so a preview that searches an empty series never reaches the network.
 */
export class ReleaseSearchStub implements ReleaseSearchPort {
  readonly calls: ReleaseSearchInput[] = [];
  releases: RawRelease[] = [];

  async search(input: ReleaseSearchInput): Promise<ReleaseSearchOutcome[]> {
    this.calls.push(input);
    return [{ indexer: 'nyaa' as IndexerId, releases: [...this.releases], error: null }];
  }
}

export interface SeriesTestApp {
  app: NestExpressApplication;
  config: AppConfig;
  db: DatabaseContext;
  anilist: AniListStub;
  publisher: RecordingPublisher;
  releaseSearch: ReleaseSearchStub;
  transmission: TransmissionStub;
  libraryPath: string;
  downloadsPath: string;
  close(): Promise<void>;
}

export interface SeriesTestOptions {
  anilist?: AniListStub;
  publisher?: RecordingPublisher;
  libraryPath?: string;
  /**
   * T96: the download tree the delete unlinks torrent payloads from. Absent means a fresh temp
   * directory owned by the harness and removed on `close()`.
   */
  downloadsPath?: string;
  /**
   * The release search behind `ReleaseSearchPort` (T14.3). Absent means a stub that answers the
   * empty feed it was given, so no spec ever reaches an indexer.
   */
  releaseSearch?: ReleaseSearchStub;
  /**
   * URL → page text for the release-page reader (T14.1). Absent means *any* page read is a test
   * error, so a stray fetch fails loudly instead of reaching the network.
   */
  descriptions?: Readonly<Record<string, string>>;
  /**
   * T37 F5: the player token the progress routes require, and the public player origin the
   * playback/thumbnail URLs are built from. Both empty by default, which is a stack with no player.
   */
  playerToken?: string;
  playerUrl?: string;
  /** `PLAYER_ENABLED=1`. Absent keeps the playback routes answering 503, as the sandbox does not. */
  playerEnabled?: boolean;
  /** Replacement for `PLAYER_PORT`; absent means the real HTTP client (never used by these specs). */
  player?: PlayerPort;
}

export const createSeriesTestApp = async (
  options: SeriesTestOptions = {},
): Promise<SeriesTestApp> => {
  const libraryPath = options.libraryPath ?? mkdtempSync(join(tmpdir(), 'anime-tracker-series-'));
  const ownsLibrary = options.libraryPath === undefined;
  const downloadsPath =
    options.downloadsPath ?? mkdtempSync(join(tmpdir(), 'anime-tracker-downloads-'));
  const ownsDownloads = options.downloadsPath === undefined;
  const dbPath = ':memory:';
  // The T1.1 database factory reads DB_PATH itself; keep it in sync with the overridden config.
  process.env.DB_PATH = dbPath;

  const config = loadConfig({
    DB_PATH: dbPath,
    LIBRARY_PATH: libraryPath,
    DOWNLOADS_PATH: downloadsPath,
    WEB_DIST: missingWebDist(),
    HUB_URL: 'http://127.0.0.1:8095',
    // The watchdog interval is harmless but pointless in a test app: keep it off.
    TORRENT_WATCHDOG: '0',
    // No disk walk at boot: the spec decides when the scan runs, and a boot scan would race any
    // spec that writes its library fixture after `createSeriesTestApp()` returned.
    LIBRARY_SCAN_ON_BOOT: '0',
    PLAYER_ENABLED: options.playerEnabled === true ? '1' : '0',
    PLAYER_URL: options.playerUrl ?? '',
    PLAYER_TOKEN: options.playerToken ?? '',
  });

  const anilist = options.anilist ?? new AniListStub();
  const publisher = options.publisher ?? new RecordingPublisher();
  const releaseSearch = options.releaseSearch ?? new ReleaseSearchStub();
  const transmission = new TransmissionStub();
  const pages = options.descriptions ?? {};
  const reader = async (url: string) => {
    const text = pages[url];
    if (text === undefined) throw new Error(`test tried to read ${url}`);
    return { url, text, files: [] };
  };

  const builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(ANILIST_CLIENT)
    .useValue(anilist)
    .overrideProvider(EVENT_PUBLISHER)
    .useValue(publisher)
    .overrideProvider(RELEASE_DESCRIPTION_FETCHER)
    .useValue(reader)
    .overrideProvider(RELEASES_SEARCH_PORT)
    .useValue(releaseSearch)
    // T96: the delete asks the client to drop the torrent it just orphaned. Never the real HTTP
    // adapter — a unit run must not reach (or depend on) an actual Transmission.
    .overrideProvider(TRANSMISSION_PORT)
    .useValue(transmission);
  if (options.player !== undefined) {
    builder.overrideProvider(PLAYER_PORT).useValue(options.player);
  }
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  app.useGlobalPipes(createValidationPipe());
  await app.init();

  return {
    app,
    config,
    db: app.get<DatabaseContext>(DATABASE_CONTEXT),
    anilist,
    publisher,
    releaseSearch,
    transmission,
    libraryPath,
    downloadsPath,
    async close(): Promise<void> {
      await app.close();
      if (ownsLibrary) rmSync(libraryPath, { recursive: true, force: true });
      if (ownsDownloads) rmSync(downloadsPath, { recursive: true, force: true });
    },
  };
};
