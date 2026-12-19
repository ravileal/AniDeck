import { statSync, writeFileSync } from 'node:fs';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { AppConfig } from '../config/config.js';
import { loadConfig } from '../config/config.js';
import type { DatabaseContext } from '../db/index.js';
import type {
  EpisodeRepository,
  ReleaseRepository,
  QueueRepository,
  SeriesRepository,
} from '../db/ports.js';
import type {
  Episode,
  NewQueueItem,
  NewSeries,
  QueueItem,
  QueueItemWithContext,
  QueueState,
  Release,
  Series,
  SeriesUpdate,
} from '../db/types.js';
import { DownloadAllService } from '../downloads/download-all.service.js';
import { GrabService } from '../queue/grab.service.js';
import { OutboxService } from '../queue/outbox.service.js';
import { createMemoryOutboxRepository, fixedOutboxClock } from '../../test/queue/outbox-memory.js';
import type { TorrentWatchdogClock } from '../queue/torrent-watchdog.clock.js';
import type { AnimeMetadata } from '../metadata/index.js';
import type {
  PlayerFileVerdict,
  PlayerFileVerdictPort,
  PlayerSessionPort,
  PlayerSessionRelease,
} from '../player/player.port.js';
import type { AniListPort } from './series.providers.js';
import { CreateSeriesDto } from './series.dto.js';
import { SeriesService } from './series.service.js';

/**
 * T10.1 — the create path persists the derived airing state.
 *
 * The add already holds the AniList payload (`media`), so the airing columns cost no extra call:
 * this spec pins that `deriveAiring` result reaching `seriesRepo.create` and the 201 body, and that
 * an unchanged payload shape keeps answering `null` instead of inventing a date.
 */

const NOW_EPISODES_TOTAL = 12;

const media = (overrides: Partial<AnimeMetadata> = {}): AnimeMetadata => ({
  anilistId: 4242,
  malId: 99,
  titleRomaji: 'Airing Now',
  titleEnglish: 'Airing Now',
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: NOW_EPISODES_TOTAL,
  status: 'RELEASING',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
  ...overrides,
});

/** Records the `create` input and answers the row the repository would have persisted. */
class FakeSeriesRepository implements SeriesRepository {
  readonly created: NewSeries[] = [];

  async list(): Promise<Series[]> {
    return [];
  }

  async findById(): Promise<Series | null> {
    return null;
  }

  async findByAnilistId(): Promise<Series | null> {
    return null;
  }

  async searchTitles(): Promise<Series[]> {
    return [];
  }

  async create(input: NewSeries): Promise<Series> {
    this.created.push(input);
    return {
      id: 1,
      anilistId: input.anilistId,
      malId: input.malId ?? null,
      titleRomaji: input.titleRomaji,
      titleEnglish: input.titleEnglish ?? null,
      titleNative: input.titleNative ?? null,
      synonyms: input.synonyms ?? [],
      format: input.format,
      year: input.year ?? null,
      episodesTotal: input.episodesTotal ?? null,
      rootFolder: input.rootFolder,
      monitored: input.monitored ?? true,
      autoDownload: input.autoDownload ?? true,
      coverImage: input.coverImage ?? null,
      seasonIndex: input.seasonIndex ?? 1,
      scoreProfile: null,
      airingStatus: input.airingStatus ?? null,
      nextEpisodeNumber: input.nextEpisodeNumber ?? null,
      nextEpisodeAt: input.nextEpisodeAt ?? null,
      createdAt: '2026-10-31T12:00:00.000Z',
    };
  }

  async update(_id: number, _patch: SeriesUpdate): Promise<Series | null> {
    return null;
  }

  async updateAiring(): Promise<Series | null> {
    return null;
  }

  async updateBannerImage(): Promise<Series | null> {
    return null;
  }

  async updateMetadata(): Promise<Series | null> {
    return null;
  }

  async updateDescriptionTranslation(): Promise<Series | null> {
    return null;
  }

  async listNeedingMetadata(): Promise<Series[]> {
    return [];
  }

  async countNeedingMetadata(): Promise<number> {
    return 0;
  }

  async delete(): Promise<boolean> {
    return false;
  }

  async count(): Promise<number> {
    return 0;
  }
}

class FakeAniList implements AniListPort {
  constructor(private readonly entry: AnimeMetadata | null) {}

  async getById(): Promise<AnimeMetadata | null> {
    return this.entry;
  }

  async search(): Promise<AnimeMetadata[]> {
    return [];
  }

  async season(): Promise<AnimeMetadata[]> {
    return [];
  }
}

const buildService = (
  entry: AnimeMetadata | null,
): { service: SeriesService; series: FakeSeriesRepository; runs: number[] } => {
  const series = new FakeSeriesRepository();
  const runs: number[] = [];
  const service = new SeriesService({
    seriesRepo: series,
    episodeRepo: {
      createMany: async () => [],
      listBySeries: async () => [],
    } as unknown as EpisodeRepository,
    releaseRepo: {} as unknown as ReleaseRepository,
    queueRepo: {} as unknown as QueueRepository,
    aniList: new FakeAniList(entry),
    publisher: {
      publish: async () => ({ eventId: 1, status: 202 }),
    } as unknown as EventPublisherPort,
    config: { libraryPath: '/library', downloadsPath: '/downloads' } as unknown as AppConfig,
    downloadAll: {
      run: async (id: number) => {
        runs.push(id);
        return { queued: 0, skipped: 0, episodes: [], failed: [] };
      },
    } as unknown as DownloadAllService,
    playerVerdicts: null,
    playerSessions: null,
    transmission: null,
  });
  return { service, series, runs };
};

describe('SeriesService.create — airing state (T10.1)', () => {
  it('persists the derived next episode and answers it in the DTO', async () => {
    const { service, series } = buildService(
      media({
        // Extreme dates on purpose: the add derives from the real clock, so "past"/"future" must
        // hold whatever day the suite runs on.
        airDates: {
          1: '2020-10-03T12:00:00.000Z',
          3: '2099-12-05T12:00:00.000Z',
          2: '2020-10-24T12:00:00.000Z',
        },
      }),
    );

    const dto = await service.create({ anilistId: 4242, autoDownload: false });

    expect(series.created).toHaveLength(1);
    const persisted = series.created[0];
    // Episodes 1 and 2 are past, 3 is the only future one.
    expect(persisted).toMatchObject({
      airingStatus: 'RELEASING',
      nextEpisodeNumber: 3,
      nextEpisodeAt: '2099-12-05T12:00:00.000Z',
    });
    expect(dto).toMatchObject({
      airingStatus: 'RELEASING',
      nextEpisodeNumber: 3,
      nextEpisodeAt: '2099-12-05T12:00:00.000Z',
    });
  });

  it('persists nulls for a finished series with no future episode', async () => {
    const { service, series } = buildService(
      media({ status: 'FINISHED', airDates: { 1: '2018-10-05T15:30:00.000Z' } }),
    );

    const dto = await service.create({ anilistId: 4242, autoDownload: false });

    expect(series.created[0]).toMatchObject({
      airingStatus: 'FINISHED',
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
    expect(dto).toMatchObject({
      airingStatus: 'FINISHED',
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
  });

  it('persists the premiere of an announced series and answers it in the DTO', async () => {
    // The same shape the announced derivation reads: AniList dates episode 1 while the status is
    // still NOT_YET_RELEASED, so the add stores a real premiere instant instead of a null pair.
    const { service, series } = buildService(
      media({ status: 'NOT_YET_RELEASED', airDates: { 1: '2099-01-09T15:00:00.000Z' } }),
    );

    const dto = await service.create({ anilistId: 4242, autoDownload: false });

    expect(series.created[0]).toMatchObject({
      airingStatus: 'NOT_YET_RELEASED',
      nextEpisodeNumber: 1,
      nextEpisodeAt: '2099-01-09T15:00:00.000Z',
    });
    expect(dto).toMatchObject({
      airingStatus: 'NOT_YET_RELEASED',
      nextEpisodeNumber: 1,
      nextEpisodeAt: '2099-01-09T15:00:00.000Z',
    });
  });

  it('persists nulls for an announced series AniList has not dated yet', async () => {
    const { service, series } = buildService(media({ status: 'NOT_YET_RELEASED', airDates: {} }));

    const dto = await service.create({ anilistId: 4242, autoDownload: false });

    expect(series.created[0]).toMatchObject({
      airingStatus: 'NOT_YET_RELEASED',
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
    expect(dto).toMatchObject({ airingStatus: 'NOT_YET_RELEASED', nextEpisodeAt: null });
  });
});

describe('SeriesService.create — the add mode (T20.2)', () => {
  it("mode 'all' monitors, enables autoDownload and sweeps the backlog", async () => {
    const { service, series, runs } = buildService(media());

    const dto = await service.create({ anilistId: 4242, mode: 'all' });

    expect(series.created[0]).toMatchObject({ monitored: true, autoDownload: true });
    expect(dto).toMatchObject({ monitored: true, autoDownload: true });
    expect(runs).toEqual([1]);
  });

  it("mode 'future' monitors and enables autoDownload without sweeping the backlog", async () => {
    const { service, series, runs } = buildService(media());

    const dto = await service.create({ anilistId: 4242, mode: 'future' });

    expect(series.created[0]).toMatchObject({ monitored: true, autoDownload: true });
    expect(dto).toMatchObject({ monitored: true, autoDownload: true });
    expect(runs).toEqual([]);
  });

  it("mode 'none' leaves the row unmonitored and never sweeps, even with autoDownload: true", async () => {
    const { service, series, runs } = buildService(media());

    const dto = await service.create({ anilistId: 4242, mode: 'none', autoDownload: true });

    expect(series.created[0]).toMatchObject({ monitored: false, autoDownload: false });
    expect(dto).toMatchObject({ monitored: false, autoDownload: false });
    expect(runs).toEqual([]);
  });

  it('keeps monitored and autoDownload as sent when no mode is present', async () => {
    const { service, series, runs } = buildService(media());

    const dto = await service.create({
      anilistId: 4242,
      monitored: false,
      autoDownload: false,
    });

    expect(series.created[0]).toMatchObject({ monitored: false, autoDownload: false });
    expect(dto).toMatchObject({ monitored: false, autoDownload: false });
    expect(runs).toEqual([]);
  });

  it('keeps the autoDownload sweep when no mode is present and autoDownload is on', async () => {
    const { service, runs } = buildService(media());

    await service.create({ anilistId: 4242, autoDownload: true });

    expect(runs).toEqual([1]);
  });

  it('rejects an unknown mode in the DTO instead of falling back', async () => {
    const errors = await validate(
      plainToInstance(CreateSeriesDto, { anilistId: 4242, mode: 'later' }),
    );
    expect(errors.map((error) => error.property)).toContain('mode');

    const valid = await validate(
      plainToInstance(CreateSeriesDto, { anilistId: 4242, mode: 'future' }),
    );
    expect(valid).toEqual([]);
  });
});

const seriesRow = (overrides: Partial<Series> = {}): Series => ({
  id: 1,
  anilistId: 4242,
  malId: 99,
  titleRomaji: 'Airing Now',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: null,
  rootFolder: '/library/Airing Now',
  monitored: true,
  autoDownload: false,
  coverImage: null,
  bannerImage: null,
  seasonIndex: 1,
  scoreProfile: null,
  airingStatus: 'RELEASING',
  nextEpisodeNumber: 3,
  nextEpisodeAt: '2099-12-05T12:00:00.000Z',
  createdAt: '2026-10-31T12:00:00.000Z',
  ...overrides,
});

describe('SeriesService.get — the detail list reaches the airing schedule (T9.10)', () => {
  it('lists the next episodes of a releasing series whose count AniList does not know', async () => {
    const row = seriesRow();
    const service = new SeriesService({
      seriesRepo: {
        findById: async () => row,
        list: async () => [row],
      } as unknown as SeriesRepository,
      episodeRepo: { listBySeries: async () => [] } as unknown as EpisodeRepository,
      releaseRepo: { listBySeries: async () => [] } as unknown as ReleaseRepository,
      queueRepo: { listBySeriesWithContext: async () => [] } as unknown as QueueRepository,
      aniList: new FakeAniList(
        media({
          episodesTotal: null,
          airDates: {
            1: '2020-10-03T12:00:00.000Z',
            2: '2020-10-10T12:00:00.000Z',
            3: '2099-12-05T12:00:00.000Z',
          },
        }),
      ),
      publisher: {
        publish: async () => ({ eventId: 1, status: 202 }),
      } as unknown as EventPublisherPort,
      config: { libraryPath: '/library', downloadsPath: '/downloads' } as unknown as AppConfig,
      downloadAll: {
        run: async () => ({ queued: 0, skipped: 0, episodes: [], failed: [] }),
      } as unknown as DownloadAllService,
      playerVerdicts: null,
      playerSessions: null,
      transmission: null,
    });

    const dto = await service.get(1);

    expect(dto.episodes.map((episode) => episode.number)).toEqual([1, 2, 3]);
    expect(dto.episodes.at(-1)).toMatchObject({
      number: 3,
      airDate: '2099-12-05T12:00:00.000Z',
      status: 'upcoming',
      synthetic: true,
    });
  });

  it('stops at the last known episode when the series already finished', async () => {
    const row = seriesRow({
      airingStatus: 'FINISHED',
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
    const service = new SeriesService({
      seriesRepo: {
        findById: async () => row,
        list: async () => [row],
      } as unknown as SeriesRepository,
      episodeRepo: {
        listBySeries: async () => [
          {
            id: 11,
            seriesId: 1,
            season: 1,
            number: 1,
            title: null,
            airDate: null,
            monitored: true,
            hasFile: false,
            file: null,
          },
        ],
      } as unknown as EpisodeRepository,
      releaseRepo: { listBySeries: async () => [] } as unknown as ReleaseRepository,
      queueRepo: { listBySeriesWithContext: async () => [] } as unknown as QueueRepository,
      aniList: new FakeAniList(
        media({
          status: 'FINISHED',
          episodesTotal: null,
          airDates: { 1: '2020-10-03T12:00:00.000Z', 2: '2020-10-10T12:00:00.000Z' },
        }),
      ),
      publisher: {
        publish: async () => ({ eventId: 1, status: 202 }),
      } as unknown as EventPublisherPort,
      config: { libraryPath: '/library', downloadsPath: '/downloads' } as unknown as AppConfig,
      downloadAll: {
        run: async () => ({ queued: 0, skipped: 0, episodes: [], failed: [] }),
      } as unknown as DownloadAllService,
      playerVerdicts: null,
      playerSessions: null,
      transmission: null,
    });

    const dto = await service.get(1);

    expect(dto.episodes.map((episode) => episode.number)).toEqual([1]);
  });
});

/**
 * T20.1 — the two episode write routes.
 *
 * The episode list a screen sees is the contract, so the tests drive the service through
 * `completeEpisodeList`: the PATCH answers the re-read row, a synthetic row refuses to be written,
 * and the file DELETE touches disk, the episode row and the hub in that order.
 */

const episode = (overrides: Partial<Episode> = {}): Episode => ({
  id: 11,
  seriesId: 1,
  season: 1,
  number: 1,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  file: null,
  ...overrides,
});

/** One queue row joined with the release context `listBySeriesWithContext` returns. */
const queueItem = (overrides: Partial<QueueItemWithContext> = {}): QueueItemWithContext => ({
  id: 'queue-1',
  seriesId: 1,
  releaseId: 1,
  season: 1,
  episodes: [1],
  magnet: null,
  torrentUrl: null,
  infoHash: null,
  state: 'imported',
  attempts: 0,
  lastError: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:10:00.000Z',
  seriesTitle: 'Airing Now',
  release: {
    id: 1,
    seriesId: 1,
    indexer: 'nyaa',
    title: 'release',
    guid: 'guid:1',
    infoHash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
    size: 1_000_000_000,
    seeders: 5,
    category: null,
    parsed: {} as Release['parsed'],
    score: 50,
    verdict: 'accepted',
    rejectedReason: null,
    reasons: [],
    publishedAt: null,
    fetchedAt: '2026-10-30T03:00:00.000Z',
  },
  ...overrides,
});

class FakeEpisodeRepository {
  readonly rows: Episode[];
  readonly monitoredWrites: { id: number; monitored: boolean }[] = [];
  readonly hasFileWrites: { id: number; hasFile: boolean }[] = [];
  readonly watchedWrites: { id: number; watched: boolean }[] = [];
  /** T47/T52: the transactional delete — file row, progress row and `has_file` in one call. */
  readonly removedFiles: number[] = [];

  constructor(rows: Episode[]) {
    this.rows = rows.map((row) => ({ ...row }));
  }

  async listBySeries(): Promise<Episode[]> {
    return this.rows;
  }

  async setMonitored(id: number, monitored: boolean): Promise<Episode | null> {
    this.monitoredWrites.push({ id, monitored });
    const row = this.rows.find((entry) => entry.id === id);
    if (row === undefined) return null;
    row.monitored = monitored;
    return row;
  }

  async setHasFile(id: number, hasFile: boolean): Promise<Episode | null> {
    this.hasFileWrites.push({ id, hasFile });
    const row = this.rows.find((entry) => entry.id === id);
    if (row === undefined) return null;
    row.hasFile = hasFile;
    return row;
  }

  async setWatched(id: number, watched: boolean): Promise<Episode | null> {
    this.watchedWrites.push({ id, watched });
    const row = this.rows.find((entry) => entry.id === id);
    if (row === undefined) return null;
    row.watched = watched;
    return row;
  }

  /**
   * T64: a write that "succeeded" and left the row intact — the half-done delete the api must never
   * answer as a success.
   */
  leaveFileAfterRemove = false;

  /**
   * S8.3: a concurrent writer that puts the bytes back between the unlink and the final check.
   * The disk is the observable the delete must re-read; this hook is how the test makes the
   * "204 with a file still on disk" state reachable instead of merely imagined.
   */
  onRemoveFile: (() => void) | null = null;

  /** One transaction in production; the double records it as one call and applies both writes. */
  async removeFile(id: number): Promise<boolean> {
    this.removedFiles.push(id);
    const row = this.rows.find((entry) => entry.id === id);
    if (row === undefined) return false;
    this.onRemoveFile?.();
    if (this.leaveFileAfterRemove) return true;
    row.file = null;
    row.hasFile = false;
    return true;
  }
}

interface EpisodeHarness {
  service: SeriesService;
  episodes: FakeEpisodeRepository;
  queue: FakeQueueRepository;
  published: { topic: string; payload: unknown; key: string }[];
  /** T52: the player-session port the delete calls; absent means a stub that records and confirms. */
  sessions: FakePlayerSessions;
}

/**
 * The queue half of `deleteEpisodeFile` (T25.1): it must stamp the removed episode on every row that
 * imported it and drop the series' `target_exists` refusals, so the screen neither lies about a
 * complete import nor answers `409 release_blocked` on the re-grab.
 */
class FakeQueueRepository {
  readonly deleted: string[] = [];
  readonly trimmed: { id: string; episodes: number[] }[] = [];
  readonly downloadRemoved: string[] = [];
  readonly transitions: { id: string; to: string }[] = [];
  readonly unblocked: { seriesId: number; reason: string }[] = [];
  readonly unblockedHashes: string[][] = [];
  /** S8.3: the real blocklist state, mutated by `unblockSeries` and read back by the grab. */
  blocked: { seriesId: number; infoHash: string; reason: string }[] = [];
  /** S8.3: an injected failure of the required unblock — never a logged-and-swallowed error. */
  unblockFails: Error | null = null;

  constructor(private items: QueueItem[] = []) {}

  async listBySeriesWithContext(): Promise<QueueItemWithContext[]> {
    return this.items as unknown as QueueItemWithContext[];
  }

  async deleteById(id: string): Promise<boolean> {
    this.deleted.push(id);
    this.items = this.items.filter((item) => item.id !== id);
    return true;
  }

  async setEpisodes(id: string, episodes: number[]): Promise<QueueItem | null> {
    this.trimmed.push({ id, episodes });
    return null;
  }

  async clearEpisodeRemoved(): Promise<number> {
    return 0;
  }

  async markDownloadRemoved(id: string): Promise<QueueItem | null> {
    this.downloadRemoved.push(id);
    return this.items.find((item) => item.id === id) ?? null;
  }

  async transition(id: string, to: string): Promise<QueueItem | null> {
    this.transitions.push({ id, to });
    const item = this.items.find((entry) => entry.id === id);
    if (item === undefined) return null;
    item.state = to as QueueItem['state'];
    return item;
  }

  async transitionFrom(
    id: string,
    expected: string,
    to: string,
    options: { lastError?: string | null } = {},
  ): Promise<QueueItem | null> {
    const item = this.items.find((entry) => entry.id === id);
    if (item === undefined || item.state !== expected) return null;
    if (options.lastError !== undefined) item.lastError = options.lastError;
    return this.transition(id, to);
  }

  async unblockInfoHashes(infoHashes: readonly string[]): Promise<number> {
    this.unblockedHashes.push([...infoHashes]);
    return 0;
  }

  async markEpisodeRemoved(_id: string, _episodeNumber: number): Promise<QueueItem | null> {
    return null;
  }

  async unblockSeries(seriesId: number, reason: string): Promise<number> {
    this.unblocked.push({ seriesId, reason });
    if (this.unblockFails !== null) throw this.unblockFails;
    const before = this.blocked.length;
    // Mutate in place: the grab fake reads this same array, so the 409 disappearance is observed
    // through the shared blocklist rather than through a re-pointed fake.
    const kept = this.blocked.filter((row) => row.seriesId !== seriesId || row.reason !== reason);
    this.blocked.splice(0, this.blocked.length, ...kept);
    return before - this.blocked.length;
  }
}

/**
 * T52: the player-session port the delete calls. The real implementation lives in `PlayerService`
 * (proven by `player.service.spec.ts`); here the double only records the paths the series layer
 * hands it and the answer it would get from a player.
 */
class FakePlayerSessions implements PlayerSessionPort {
  readonly released: (string | null | undefined)[][] = [];
  /** Spec 49: torrent-index purges the delete asked for, in call order. */
  readonly purged: [string, number][] = [];
  /** `true` = the player confirmed; `false` = it could not be told (the delete still succeeds). */
  complete = true;
  /** Simulates a port that throws, which the delete must swallow. */
  failWith: Error | null = null;

  async releaseSessions(
    paths: readonly (string | null | undefined)[],
  ): Promise<PlayerSessionRelease> {
    this.released.push([...paths]);
    if (this.failWith !== null) throw this.failWith;
    return {
      stopped: this.complete ? 1 : 0,
      pending: this.complete ? 0 : 1,
      incomplete: !this.complete,
    };
  }

  async purgeTorrentIndex(infoHash: string, index: number): Promise<boolean> {
    this.purged.push([infoHash, index]);
    if (this.failWith !== null) throw this.failWith;
    return this.complete;
  }

  async retryPendingSessions(): Promise<number> {
    return 0;
  }
}

const buildEpisodeHarness = (
  row: Series,
  rows: Episode[],
  libraryPath = '/library',
  // T25.1 hands the recording fake; T25.2 hands the download rows it wants the torrent resolved from.
  queue: FakeQueueRepository | QueueItemWithContext[] = new FakeQueueRepository(),
  publisher?: EventPublisherPort,
  // T47: the player verdict store the delete clears and the episode list reads.
  verdicts?: PlayerFileVerdictPort,
  // T52: the player-side delete (session + cached HLS of the removed file).
  sessions?: PlayerSessionPort,
): EpisodeHarness => {
  const episodes = new FakeEpisodeRepository(rows);
  const queueRepo = Array.isArray(queue) ? new FakeQueueRepository(queue) : queue;
  const sessionPort = sessions instanceof FakePlayerSessions ? sessions : new FakePlayerSessions();
  const published: { topic: string; payload: unknown; key: string }[] = [];
  const service = new SeriesService({
    seriesRepo: {
      findById: async (id: number) => (id === row.id ? row : null),
      list: async () => [row],
      delete: async () => true,
    } as unknown as SeriesRepository,
    episodeRepo: episodes as unknown as EpisodeRepository,
    releaseRepo: { listBySeries: async () => [] } as unknown as ReleaseRepository,
    queueRepo: queueRepo as unknown as QueueRepository,
    aniList: new FakeAniList(media({ episodesTotal: null })),
    publisher:
      publisher ??
      ({
        publish: async (topic: string, payload: unknown, options: { idempotencyKey: string }) => {
          published.push({ topic, payload, key: options.idempotencyKey });
          return { eventId: published.length, status: 202 };
        },
      } as unknown as EventPublisherPort),
    // Spec 58 / M-4: the ready fixture is advertised only with playback configured.
    config: {
      libraryPath,
      downloadsPath: '/downloads',
      playerEnabled: true,
      playerUrl: 'https://player.example',
    } as unknown as AppConfig,
    downloadAll: {
      run: async () => ({ queued: 0, skipped: 0, episodes: [], failed: [] }),
    } as unknown as DownloadAllService,
    playerVerdicts: verdicts ?? null,
    playerSessions: sessionPort,
    transmission: null,
  });
  return { service, episodes, queue: queueRepo, published, sessions: sessionPort };
};

/**
 * S8.3: the real `GrabService` reading the very blocklist array the delete fake unblocks. One array,
 * two consumers — a `409 release_blocked: target_exists` can only stop appearing when the DELETE
 * actually removed the row, and the same `POST /queue` call is the observable on both sides.
 */
const targetExistsGrab = (
  blocked: { seriesId: number; infoHash: string; reason: string }[],
  release: Release,
  published: { topic: string; payload: unknown; key: string }[],
): { grab: GrabService; created: NewQueueItem[] } => {
  const created: NewQueueItem[] = [];
  const items = new Map<string, QueueItem>();
  let next = 0;
  const makeItem = (input: NewQueueItem): QueueItem => {
    const item = {
      id: input.id ?? `grab-${(next += 1)}`,
      seriesId: input.seriesId,
      releaseId: input.releaseId ?? null,
      season: input.season ?? 1,
      episodes: [...(input.episodes ?? [])],
      magnet: input.magnet ?? null,
      torrentUrl: input.torrentUrl ?? null,
      infoHash: input.infoHash ?? null,
      state: 'queued',
      attempts: 0,
      lastError: null,
      queuePriority: 0,
      jumpedAt: null,
      createdAt: '2026-10-30T03:00:00.000Z',
      updatedAt: '2026-10-30T03:00:00.000Z',
    } as QueueItem;
    items.set(item.id, item);
    return item;
  };
  const database = {
    knex: () => ({
      where: (_column: string, value: string) => ({
        first: async () => blocked.find((row) => row.infoHash === value),
      }),
    }),
    releases: { findById: async () => release },
    series: { findById: async () => seriesRow({ id: release.seriesId }) },
    queue: {
      findActiveByRelease: async () => null,
      findActiveByEpisode: async () => null,
      findById: async (id: string): Promise<QueueItem | null> => items.get(id) ?? null,
      create: async (input: NewQueueItem) => {
        created.push(input);
        return makeItem(input);
      },
      transition: async (
        id: string,
        to: string,
        options: { lastError?: string | null } = {},
      ): Promise<QueueItem | null> => {
        const item = items.get(id);
        if (item === undefined) return null;
        const updated = {
          ...item,
          state: to,
          lastError: options.lastError === undefined ? item.lastError : options.lastError,
        } as QueueItem;
        items.set(id, updated);
        return updated;
      },
      transitionFrom: async (
        id: string,
        expected: string,
        to: string,
        options: { lastError?: string | null } = {},
      ): Promise<QueueItem | null> => {
        const item = items.get(id);
        if (item === undefined || item.state !== expected) return null;
        const updated = {
          ...item,
          state: to,
          lastError: options.lastError === undefined ? item.lastError : options.lastError,
        } as QueueItem;
        items.set(id, updated);
        return updated;
      },
      listTransitions: async () => [],
      list: async (filter?: { state?: QueueState }) =>
        [...items.values()].filter(
          (row) => filter?.state === undefined || row.state === filter.state,
        ),
    },
  } as unknown as DatabaseContext;
  const publisher = {
    publish: async (topic: string, payload: unknown, options: { idempotencyKey: string }) => {
      published.push({ topic, payload, key: options.idempotencyKey });
      return { eventId: published.length, status: 202 };
    },
  } as unknown as EventPublisherPort;
  const clock = { wake: async () => undefined } as unknown as TorrentWatchdogClock;
  const config = loadConfig({ LIBRARY_PATH: '/library', ANIME_INPLACE: '0' });
  const queueRepo = (database as unknown as { queue: QueueRepository }).queue;
  return {
    grab: new GrabService({
      database,
      publisher,
      clock,
      config,
      outbox: new OutboxService({
        outbox: createMemoryOutboxRepository(queueRepo),
        queue: queueRepo,
        publisher,
        config,
        clock: fixedOutboxClock(),
      }),
    }),
    created,
  };
};

/** Nest's error body, whatever exception type carried it. */
const errorBody = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse;
    return typeof response === 'function' ? response.call(error) : undefined;
  }
};

const fileExists = async (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * T47: the verdict store the delete clears and the episode list reads. The real implementation lives
 * in `PlayerService` (and is proven by `player.service.spec.ts`); here the double only records what
 * the series layer asks of it.
 */
class FakePlayerVerdicts implements PlayerFileVerdictPort {
  readonly forgotten: string[][] = [];
  readonly verified: string[] = [];

  constructor(private readonly verdicts: Map<string, PlayerFileVerdict> = new Map()) {}

  async verifyLibraryFile(path: string): Promise<PlayerFileVerdict | null> {
    this.verified.push(path);
    return this.verdicts.get(path) ?? { ok: true, reason: null };
  }

  verdictFor(path: string): PlayerFileVerdict | null {
    return this.verdicts.get(path) ?? null;
  }

  async forgetFiles(paths: readonly (string | null | undefined)[]): Promise<void> {
    const named = paths.filter((path): path is string => typeof path === 'string');
    this.forgotten.push(named);
    for (const path of named) this.verdicts.delete(path);
  }
}

describe('SeriesService — the episode row actions (T20.1)', () => {
  it('reads the row status against the clock it passes to the builder', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-04T12:00:00.000Z'));
      const row = seriesRow({ id: 1, episodesTotal: null });
      const { service } = buildEpisodeHarness(row, [
        episode({ airDate: '2026-11-07T15:30:00.000Z' }),
      ]);

      const dto = await service.get(1);

      expect(dto.episodes[0]).toMatchObject({ number: 1, status: 'upcoming' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('PATCH writes monitored and answers the re-read row', async () => {
    const row = seriesRow({ id: 1 });
    const { service, episodes } = buildEpisodeHarness(row, [episode({ monitored: true })]);

    const updated = await service.updateEpisodeMonitored(1, 1, 1, false);

    expect(episodes.monitoredWrites).toEqual([{ id: 11, monitored: false }]);
    expect(updated).toMatchObject({ id: 11, number: 1, monitored: false, status: 'untracked' });

    const back = await service.updateEpisodeMonitored(1, 1, 1, true);
    expect(episodes.monitoredWrites).toEqual([
      { id: 11, monitored: false },
      { id: 11, monitored: true },
    ]);
    expect(back).toMatchObject({ monitored: true, status: 'ready' });
  });

  it('PATCH writes watched and answers the re-read row, with no file involved (T45)', async () => {
    const row = seriesRow({ id: 1 });
    const { service, episodes } = buildEpisodeHarness(row, [
      episode({ monitored: true, hasFile: false, watched: false }),
    ]);

    const marked = await service.updateEpisode(1, 1, 1, { watched: true });

    expect(episodes.watchedWrites).toEqual([{ id: 11, watched: true }]);
    expect(marked).toMatchObject({ id: 11, number: 1, watched: true, hasFile: false });

    const unmarked = await service.updateEpisode(1, 1, 1, { watched: false });

    expect(episodes.watchedWrites).toEqual([
      { id: 11, watched: true },
      { id: 11, watched: false },
    ]);
    expect(unmarked).toMatchObject({ watched: false });
  });

  it('PATCH validates the watched flag like the monitor flag', async () => {
    const { service } = buildEpisodeHarness(seriesRow({ id: 1 }), [episode()]);

    expect(await errorBody(service.updateEpisode(1, 1, 1, { watched: 'true' }))).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: 'watched must be a boolean',
    });
    expect(await errorBody(service.updateEpisode(1, 1, 1, {}))).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: 'monitored or watched must be a boolean',
    });
  });

  it('PATCH answers 400 when the body is not a boolean', async () => {
    const { service } = buildEpisodeHarness(seriesRow({ id: 1 }), [episode()]);

    expect(await errorBody(service.updateEpisodeMonitored(1, 1, 1, 'false'))).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: 'monitored must be a boolean',
    });
  });

  it('PATCH answers 409 synthetic for a row the api never persisted', async () => {
    const { service, episodes } = buildEpisodeHarness(seriesRow({ id: 1, episodesTotal: 1 }), []);

    expect(await errorBody(service.updateEpisodeMonitored(1, 1, 1, false))).toEqual({
      error: 'synthetic',
    });
    expect(episodes.monitoredWrites).toHaveLength(0);
  });

  it('PATCH answers 404 for an episode the season does not list', async () => {
    const { service } = buildEpisodeHarness(seriesRow({ id: 1 }), [episode()]);

    expect(await errorBody(service.updateEpisodeMonitored(1, 1, 9, false))).toEqual({
      error: 'not_found',
    });
  });

  it('DELETE unlinks inside the library, clears has_file and publishes file.removed', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-episode-'));
    const path = join(directory, 'E01.mkv');
    await writeFile(path, 'video');
    try {
      const row = seriesRow({ id: 1 });
      // Only the row that actually imported this episode is stamped; a row of another season is not.
      const queue = new FakeQueueRepository([
        { id: 'queue-imported', seriesId: 1, season: 1, episodes: [1], state: 'imported' },
        { id: 'queue-other-season', seriesId: 1, season: 2, episodes: [1], state: 'imported' },
      ] as QueueItem[]);
      const { service, episodes, published } = buildEpisodeHarness(
        row,
        [
          episode({
            hasFile: true,
            file: {
              id: 9,
              episodeId: 11,
              path,
              size: 5,
              quality: '1080p',
              releaseGroup: 'SubsPlease',
              importedAt: '2026-10-30T03:10:00.000Z',
            },
          }),
        ],
        directory,
        queue,
      );

      await service.deleteEpisodeFile(1, 1, 1);

      expect(await fileExists(path)).toBe(false);
      // T47/T52: the file row, the progress row and `has_file` are written together, in one call.
      expect(episodes.removedFiles).toEqual([11]);
      expect(episodes.hasFileWrites).toHaveLength(0);
      expect(episodes.rows[0]).toMatchObject({ hasFile: false, file: null });
      // Lane api-episode-lifecycle: the settled row that imported the file leaves with it, and the
      // series' target_exists refusal is dropped. The other season's row is untouched.
      expect(queue.deleted).toEqual(['queue-imported']);
      expect(queue.unblocked).toEqual([{ seriesId: 1, reason: 'target_exists' }]);
      expect(published).toEqual([
        {
          topic: 'file.removed',
          key: 'file:9:removed',
          payload: {
            event: 'EpisodeFileDelete',
            title: row.titleRomaji,
            series_id: 1,
            season: 1,
            episodes: [1],
            path,
            info_hash: null,
            // T25.2: the payload also names the queue row that produced the file.
            download_id: 'queue-imported',
            // T25.3: the row names no other episode, so nothing is left to keep alive.
            torrent_path: null,
            torrent_action: 'remove',
            torrent_delete_data: false,
          },
        },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  /**
   * T52: the player kept its own copy of the deleted file (session + cached HLS), which is why
   * "play" still started it. The delete flow now stops that copy, and a player that cannot be told
   * never fails the delete the user already made — the stop stays pending instead.
   */
  it('stops the player session of the deleted file and survives a player that refuses (T52)', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-episode-'));
    const path = join(directory, 'E01.mkv');
    await writeFile(path, 'video');
    try {
      const sessions = new FakePlayerSessions();
      const { service } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({
            hasFile: true,
            file: {
              id: 9,
              episodeId: 11,
              path,
              sourcePath: '[SubsPlease] Show - 01.mkv',
              size: 5,
              quality: '1080p',
              releaseGroup: 'SubsPlease',
              importedAt: '2026-10-30T03:10:00.000Z',
            },
          }),
        ],
        directory,
        undefined,
        undefined,
        undefined,
        sessions,
      );

      await service.deleteEpisodeFile(1, 1, 1);

      // Both the recorded path and the torrent's own name are offered: one of them is the ref the
      // player keyed its session by.
      expect(sessions.released).toEqual([[path, '[SubsPlease] Show - 01.mkv']]);

      // A player that cannot be told is not a failed delete: the file and the rows are already gone.
      sessions.complete = false;
      sessions.failWith = new Error('player down');
      const path2 = join(directory, 'E01-copy.mkv');
      const second = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({
            id: 12,
            hasFile: true,
            file: {
              id: 10,
              episodeId: 12,
              path: path2,
              sourcePath: null,
              method: 'copy',
              size: 5,
              quality: null,
              releaseGroup: null,
              importedAt: '2026-10-30T03:10:00.000Z',
            },
          }),
        ],
        directory,
        undefined,
        undefined,
        undefined,
        sessions,
      );
      await writeFile(path2, 'video');

      await expect(second.service.deleteEpisodeFile(1, 1, 1)).resolves.toBeUndefined();
      expect(await fileExists(path2)).toBe(false);
      expect(second.episodes.removedFiles).toEqual([12]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('DELETE publishes the lower-case hash of the download that produced the file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-episode-'));
    const path = join(directory, 'E01.mkv');
    await writeFile(path, 'video');
    try {
      const download = queueItem({ state: 'imported' });
      const { service, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({
            hasFile: true,
            file: {
              id: 9,
              episodeId: 11,
              path,
              size: 5,
              quality: '1080p',
              releaseGroup: 'SubsPlease',
              importedAt: '2026-10-30T03:10:00.000Z',
            },
          }),
        ],
        directory,
        [
          {
            ...download,
            release: {
              ...(download.release as Release),
              infoHash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
            },
          },
        ],
      );

      await service.deleteEpisodeFile(1, 1, 1);

      expect(published[0]?.payload).toMatchObject({
        info_hash: 'abcdef0123456789abcdef0123456789abcdef01',
        download_id: 'queue-1',
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('DELETE publishes info_hash null and torrent_action remove when no download covers it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-episode-'));
    const path = join(directory, 'E01.mkv');
    await writeFile(path, 'video');
    try {
      const { service, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({
            hasFile: true,
            file: {
              id: 9,
              episodeId: 11,
              path,
              size: 5,
              quality: null,
              releaseGroup: null,
              importedAt: '2026-10-30T03:10:00.000Z',
            },
          }),
        ],
        directory,
        [queueItem({ episodes: [2] })],
      );

      await service.deleteEpisodeFile(1, 1, 1);

      expect(published[0]?.payload).toMatchObject({
        info_hash: null,
        // No covering row: there is no torrent to keep and no roster to count siblings from.
        torrent_path: null,
        torrent_action: 'remove',
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  /**
   * T64 — the golden rule of the episode controls, enforced on the server: a `DELETE` that answers ok
   * means the episode really has no file.
   *
   * The client asks "is it over?" after every removal (file, progress, player) and only takes the card
   * out on a yes. The reverse has to hold too: if the write left the row with a file, the route must
   * not answer `204` — a success the screen would act on and the api would then contradict.
   */
  it('answers 500 file_not_removed when the write left the episode with its file (T64)', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-episode-'));
    const path = join(directory, 'E01.mkv');
    await writeFile(path, 'video');
    try {
      const { service, episodes, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({
            hasFile: true,
            file: {
              id: 9,
              episodeId: 11,
              path,
              size: 5,
              quality: '1080p',
              releaseGroup: 'SubsPlease',
              importedAt: '2026-10-30T03:10:00.000Z',
            },
          }),
        ],
        directory,
      );
      episodes.leaveFileAfterRemove = true;

      expect(await errorBody(service.deleteEpisodeFile(1, 1, 1))).toEqual({
        error: 'file_not_removed',
      });
      // Nothing is published: the executor must not drop a torrent for a removal that did not happen.
      expect(published).toHaveLength(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('DELETE answers 404 when the episode has no file', async () => {
    const { service, episodes } = buildEpisodeHarness(seriesRow({ id: 1 }), [episode()]);

    expect(await errorBody(service.deleteEpisodeFile(1, 1, 1))).toEqual({ error: 'not_found' });
    expect(episodes.removedFiles).toHaveLength(0);
  });

  it('DELETE answers 409 outside_library and leaves the file alone', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-episode-'));
    const path = join(directory, 'E01.mkv');
    await writeFile(path, 'video');
    try {
      const { service, episodes, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({
            hasFile: true,
            file: {
              id: 9,
              episodeId: 11,
              path,
              size: 5,
              quality: null,
              releaseGroup: null,
              importedAt: '2026-10-30T03:10:00.000Z',
            },
          }),
        ],
        join(directory, 'library'),
      );

      expect(await errorBody(service.deleteEpisodeFile(1, 1, 1))).toEqual({
        error: 'outside_library',
      });
      expect(await fileExists(path)).toBe(true);
      expect(episodes.removedFiles).toHaveLength(0);
      expect(published).toHaveLength(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

/**
 * S8.3 — a `target_exists` refusal is a state of the system, not a log line. A delete that cannot
 * clear it must not answer 204, and a delete that answers 204 must have proved the file is gone on
 * disk as well as in the row. The three observables are measured before, during and after.
 */
describe('SeriesService — target_exists must not survive a delete (S8.3)', () => {
  const HASH = 'abcdef0123456789abcdef0123456789abcdef01';
  const blockedRow = { seriesId: 1, infoHash: HASH, reason: 'target_exists' };
  const fileRow = (path: string) => ({
    id: 9,
    episodeId: 11,
    path,
    sourcePath: null,
    size: 5,
    quality: '1080p',
    releaseGroup: 'SubsPlease',
    importedAt: '2026-10-30T03:10:00.000Z',
  });
  const withFile = (path: string): Episode[] => [episode({ hasFile: true, file: fileRow(path) })];

  /** The same refusal from the same grab, before or after the delete — one observable, two states. */
  const blocked409 = async (grab: GrabService, created: NewQueueItem[]): Promise<void> => {
    expect(await errorBody(grab.grab({ releaseId: 1 }))).toEqual({
      error: 'release_blocked',
      message: 'release_blocked: target_exists',
    });
    expect(created).toEqual([]);
  };

  /** The queue rows that a rejected unblock must never have deleted or trimmed. */
  const expectRowsIntact = async (queue: FakeQueueRepository, ids: readonly string[]) => {
    expect((await queue.listBySeriesWithContext()).map((item) => item.id)).toEqual([...ids]);
    expect(queue.deleted).toEqual([]);
    expect(queue.trimmed).toEqual([]);
  };

  /** No 204 may be backed by a dirty blocklist, a trimmed row, a file or a published removal. */
  const expectUntouched = async (
    episodes: FakeEpisodeRepository,
    published: unknown[],
    path: string,
    queue: FakeQueueRepository,
    ids: readonly string[],
  ): Promise<void> => {
    expect(queue.unblocked).toEqual([{ seriesId: 1, reason: 'target_exists' }]);
    expect(queue.blocked).toEqual([blockedRow]);
    expect(queue.unblockedHashes).toHaveLength(1);
    await expectRowsIntact(queue, ids);
    expect(episodes.removedFiles).toEqual([]);
    expect(episodes.rows[0]).toMatchObject({ hasFile: true });
    expect(await fileExists(path)).toBe(true);
    expect(published).toEqual([]);
  };

  const expectEnoentSuccess = async (path: string, directory: string): Promise<void> => {
    const gone = buildEpisodeHarness(seriesRow({ id: 1 }), withFile(path), directory);
    expect(await fileExists(path)).toBe(false);
    await expect(gone.service.deleteEpisodeFile(1, 1, 1)).resolves.toBeUndefined();
    expect(await fileExists(path)).toBe(false);
    expect(gone.episodes.rows[0]).toMatchObject({ hasFile: false, file: null });
    expect(gone.queue.unblocked).toEqual([{ seriesId: 1, reason: 'target_exists' }]);
  };

  const blockedGrab = (path: string, directory: string) => {
    const queue = new FakeQueueRepository();
    queue.blocked = [{ ...blockedRow }];
    const published: { topic: string; payload: unknown; key: string }[] = [];
    const { service } = buildEpisodeHarness(seriesRow({ id: 1 }), withFile(path), directory, queue);
    const release = {
      ...(queueItem().release as Release),
      id: 1,
      seriesId: 1,
      infoHash: HASH,
      parsed: { season: 1, episodes: [1] } as Release['parsed'],
    };
    const { grab, created } = targetExistsGrab(queue.blocked, release, published);
    return { service, queue, grab, created };
  };

  it('propagates a failed target_exists unblock and writes nothing — no false 204', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-target-exists-'));
    const path = join(directory, 'E01.mkv');
    await writeFile(path, 'video');
    try {
      const queue = new FakeQueueRepository([
        queueItem({ id: 'queue-single', episodes: [1], state: 'imported' }),
        queueItem({ id: 'queue-pack', episodes: [1, 2], state: 'imported' }),
      ]);
      queue.blocked = [{ ...blockedRow }];
      queue.unblockFails = new Error('blocklist write failed');
      const { service, episodes, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        withFile(path),
        directory,
        queue,
      );

      // ANTES: the refusal, both queue rows and the episode's file are all still visible.
      expect(queue.blocked).toHaveLength(1);
      expect(await fileExists(path)).toBe(true);
      expect(episodes.rows[0]).toMatchObject({ hasFile: true });
      await expectRowsIntact(queue, ['queue-single', 'queue-pack']);

      await expect(service.deleteEpisodeFile(1, 1, 1)).rejects.toThrow('blocklist write failed');

      // DEPOIS: the required unblock failed before any row was settled, so the blocklist keeps
      // its refusal, both rows are intact, the file stays and no event claims a removal.
      await expectUntouched(episodes, published, path, queue, ['queue-single', 'queue-pack']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('counts ENOENT as success but refuses a delete whose file is still on disk', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-target-exists-'));
    const missing = join(directory, 'gone.mkv');
    const restored = join(directory, 'restored.mkv');
    await writeFile(restored, 'video');
    const restoredDuringDelete: boolean[] = [];
    try {
      // ANTES/DEPOIS — ENOENT: the file is already gone, and the delete still clears both writes.
      await expectEnoentSuccess(missing, directory);

      // DURANTE: a concurrent writer puts the bytes back after the unlink. The row says no file,
      // but the disk still has one — the state a 204 must never describe.
      const present = buildEpisodeHarness(seriesRow({ id: 1 }), withFile(restored), directory);
      present.episodes.onRemoveFile = () => {
        restoredDuringDelete.push(true);
        writeFileSync(restored, 'video');
      };
      expect(await fileExists(restored)).toBe(true);
      expect(await errorBody(present.service.deleteEpisodeFile(1, 1, 1))).toEqual({
        error: 'file_not_removed',
      });
      expect(restoredDuringDelete).toEqual([true]);
      expect(await fileExists(restored)).toBe(true);
      expect(present.published).toEqual([]);
      expect(present.queue.unblocked).toEqual([{ seriesId: 1, reason: 'target_exists' }]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps the same 409 while a failed unblock left the refusal row in place', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-target-exists-'));
    const path = join(directory, 'E01.mkv');
    await writeFile(path, 'video');
    try {
      const { service, queue, grab, created } = blockedGrab(path, directory);
      // ANTES: the honest 409, with no queue row written behind it.
      await blocked409(grab, created);
      // DURANTE: a delete whose unblock fails cannot pretend the refusal went away.
      queue.unblockFails = new Error('blocklist write failed');
      await expect(service.deleteEpisodeFile(1, 1, 1)).rejects.toThrow('blocklist write failed');
      expect(queue.blocked).toEqual([blockedRow]);
      await blocked409(grab, created);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('enqueues the same release after a successful DELETE cleared the refusal', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-target-exists-'));
    const path = join(directory, 'E01.mkv');
    await writeFile(path, 'video');
    try {
      const { service, queue, grab, created } = blockedGrab(path, directory);
      await blocked409(grab, created);
      // DEPOIS: the same DELETE now clears the row; the same grab enqueues with no stale error.
      await expect(service.deleteEpisodeFile(1, 1, 1)).resolves.toBeUndefined();
      expect(queue.blocked).toEqual([]);
      const outcome = await grab.grab({ releaseId: 1 });
      expect(outcome.created).toBe(true);
      expect(outcome.item.lastError).toBeNull();
      expect(created).toHaveLength(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('SeriesService — deleting a series removes its torrents (T25.2)', () => {
  const episodeFile = (id: number, episodeId: number, path: string) => ({
    id,
    episodeId,
    path,
    size: 5,
    quality: '1080p',
    releaseGroup: 'SubsPlease',
    importedAt: '2026-10-30T03:10:00.000Z',
  });

  it('publishes one file.removed per file with its own torrent, then series.removed', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-series-'));
    const first = join(directory, 'E01.mkv');
    const second = join(directory, 'E02.mkv');
    await writeFile(first, 'one');
    await writeFile(second, 'two');
    try {
      const { service, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({ id: 11, number: 1, hasFile: true, file: episodeFile(9, 11, first) }),
          episode({ id: 12, number: 2, hasFile: true, file: episodeFile(10, 12, second) }),
        ],
        directory,
        [
          // The release row keeps the upper-case hash the indexer sent; the event normalises it.
          queueItem({
            id: 'queue-1',
            episodes: [1],
            infoHash: null,
            release: {
              ...(queueItem().release as Release),
              infoHash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
            },
          }),
          // A queue row whose release FK was nulled still knows its own hash.
          queueItem({
            id: 'queue-2',
            episodes: [2],
            infoHash: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
            release: null,
          }),
        ],
      );

      await service.remove(1, true);

      expect(published.map((entry) => entry.topic)).toEqual([
        'file.removed',
        'file.removed',
        'series.removed',
      ]);
      expect(published[0]).toEqual({
        topic: 'file.removed',
        payload: {
          event: 'EpisodeFileDelete',
          title: 'Airing Now',
          series_id: 1,
          season: 1,
          episodes: [1],
          path: first,
          info_hash: 'abcdef0123456789abcdef0123456789abcdef01',
          download_id: 'queue-1',
          // Sole file of its torrent: the client may drop it.
          torrent_path: null,
          torrent_action: 'remove',
          torrent_delete_data: true,
        },
        key: 'file:9:removed',
      });
      expect(published[1]?.payload).toMatchObject({
        episodes: [2],
        path: second,
        info_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        download_id: 'queue-2',
        torrent_path: null,
        torrent_action: 'remove',
        torrent_delete_data: true,
      });
      expect(published[2]?.payload).toMatchObject({ event: 'SeriesDelete', deleted_files: true });
      expect(await fileExists(first)).toBe(false);
      expect(await fileExists(second)).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('publishes no file.removed without deleteFiles, and keeps every file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-series-'));
    const first = join(directory, 'E01.mkv');
    await writeFile(first, 'one');
    try {
      const { service, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [episode({ id: 11, hasFile: true, file: episodeFile(9, 11, first) })],
        directory,
        [queueItem({ episodes: [1] })],
      );

      const result = await service.remove(1, false);

      expect(result).toMatchObject({ deletedFiles: 0, deletedPayloads: 0 });
      expect(published.map((entry) => entry.topic)).toEqual(['series.removed']);
      expect(await fileExists(first)).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps the delete when the hub refuses every publish', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-series-'));
    const first = join(directory, 'E01.mkv');
    await writeFile(first, 'one');
    try {
      const { service } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [episode({ id: 11, hasFile: true, file: episodeFile(9, 11, first) })],
        directory,
        [queueItem({ episodes: [1] })],
        {
          publish: async () => {
            throw new Error('hub is down');
          },
        } as unknown as EventPublisherPort,
      );

      await expect(service.remove(1, true)).resolves.toMatchObject({ deletedFiles: 1 });
      expect(await fileExists(first)).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

/**
 * T25.3 — a season pack backs several episodes at once, so the delete of one file must not take the
 * torrent down. The event's `torrent_action` is the whole contract with the executor: `keep` drops
 * the file's selection only, `remove` may drop the torrent. The verdict is read from the episodes
 * the producing queue row names, re-read after the writes, never from "the season has another
 * episode with a file".
 */
describe('SeriesService — pack-aware torrent removal (T25.3)', () => {
  const episodeFile = (
    id: number,
    episodeId: number,
    path: string,
    sourcePath: string | null = null,
  ) => ({
    id,
    episodeId,
    path,
    sourcePath,
    size: 5,
    quality: '1080p',
    releaseGroup: 'SubsPlease',
    importedAt: '2026-10-30T03:10:00.000Z',
  });

  it('carries the torrent name of the file, which is the only key the executor can unselect', async () => {
    // The importer renames the file into the library (`E02.mkv` here), so the basename the client
    // knows is only available through the source path recorded on the file row (T25.3).
    const directory = await mkdtemp(join(tmpdir(), 'anime-pack-'));
    const second = join(directory, 'E02.mkv');
    await writeFile(second, 'two');
    try {
      const { service, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({
            id: 11,
            number: 1,
            hasFile: true,
            file: episodeFile(9, 11, join(directory, 'E01.mkv')),
          }),
          episode({
            id: 12,
            number: 2,
            hasFile: true,
            file: episodeFile(10, 12, second, 'Pack/[Subs] Show - S01E02 (1080p).mkv'),
          }),
        ],
        directory,
        [queueItem({ episodes: [1, 2] })],
      );

      await service.deleteEpisodeFile(1, 1, 2);

      expect(published[0]?.payload).toMatchObject({
        torrent_path: 'Pack/[Subs] Show - S01E02 (1080p).mkv',
        torrent_action: 'keep',
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps the torrent when a sibling of the same pack still has a file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-pack-'));
    const first = join(directory, 'E01.mkv');
    const second = join(directory, 'E02.mkv');
    await writeFile(first, 'one');
    await writeFile(second, 'two');
    try {
      const { service, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({ id: 11, number: 1, hasFile: true, file: episodeFile(9, 11, first) }),
          episode({ id: 12, number: 2, hasFile: true, file: episodeFile(10, 12, second) }),
        ],
        directory,
        [queueItem({ episodes: [1, 2] })],
      );

      await service.deleteEpisodeFile(1, 1, 2);

      expect(published).toHaveLength(1);
      expect(published[0]?.payload).toMatchObject({
        episodes: [2],
        info_hash: 'abcdef0123456789abcdef0123456789abcdef01',
        // Episode 1 of the same torrent is still in the library: drop the file, keep the pack.
        torrent_action: 'keep',
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('trims the deleted episode from a live row the keep verdict preserves (S71)', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-pack-live-'));
    const first = join(directory, 'E01.mkv');
    const second = join(directory, 'E02.mkv');
    await writeFile(first, 'one');
    await writeFile(second, 'two');
    try {
      const { service, published, queue } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({ id: 11, number: 1, hasFile: true, file: episodeFile(9, 11, first) }),
          episode({ id: 12, number: 2, hasFile: true, file: episodeFile(10, 12, second) }),
        ],
        directory,
        [queueItem({ episodes: [1, 2], state: 'downloading' })],
      );

      await service.deleteEpisodeFile(1, 1, 2);

      expect(published[0]?.payload).toMatchObject({ torrent_action: 'keep' });
      // The live row stays downloading the pack, but the deleted number leaves its roster:
      // a later grab/cancel reselect must never re-want the deleted file through this row.
      expect(queue.trimmed).toEqual([{ id: 'queue-1', episodes: [1] }]);
      expect(queue.transitions).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('trims the deleted episode from a live row it keeps alive for its active sibling (spec 50)', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-pack-retire-'));
    const second = join(directory, 'E02.mkv');
    await writeFile(second, 'two');
    try {
      const { service, published, queue } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({ id: 11, number: 1, hasFile: false, file: null }),
          episode({ id: 12, number: 2, hasFile: true, file: episodeFile(10, 12, second) }),
        ],
        directory,
        [queueItem({ episodes: [1, 2], state: 'downloading' })],
      );

      await service.deleteEpisodeFile(1, 1, 2);

      // Spec 50: the live row still names episode 1, so the torrent stays — the delete only
      // trims episode 2 from its roster. Nothing is retired and no download is stamped removed.
      expect(published[0]?.payload).toMatchObject({
        torrent_action: 'keep',
        torrent_delete_data: false,
      });
      expect(queue.trimmed).toEqual([{ id: 'queue-1', episodes: [1] }]);
      expect(queue.downloadRemoved).toEqual([]);
      expect(queue.transitions).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('removes the torrent when the deleted file was the last of the pack', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-pack-'));
    const first = join(directory, 'E01.mkv');
    const second = join(directory, 'E02.mkv');
    await writeFile(first, 'one');
    await writeFile(second, 'two');
    try {
      const { service, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          // Episode 1 lost its file earlier; only the one being deleted is left in the pack.
          episode({ id: 11, number: 1, hasFile: false, file: null }),
          episode({ id: 12, number: 2, hasFile: true, file: episodeFile(10, 12, second) }),
        ],
        directory,
        [queueItem({ episodes: [1, 2] })],
      );

      await service.deleteEpisodeFile(1, 1, 2);

      expect(published[0]?.payload).toMatchObject({ torrent_action: 'remove' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('does not let an episode of another torrent keep the pack alive', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-pack-'));
    const first = join(directory, 'E01.mkv');
    const second = join(directory, 'E02.mkv');
    await writeFile(first, 'one');
    await writeFile(second, 'two');
    try {
      const { service, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          // A separate single-episode grab, still on disk, but not part of the pack.
          episode({ id: 11, number: 1, hasFile: true, file: episodeFile(9, 11, first) }),
          episode({ id: 12, number: 2, hasFile: false, file: null }),
          episode({ id: 13, number: 3, hasFile: true, file: episodeFile(11, 13, second) }),
        ],
        directory,
        [
          queueItem({ id: 'queue-pack', episodes: [2, 3] }),
          // A genuinely separate torrent: its own hash, so episode 1's file is not pack data.
          queueItem({
            id: 'queue-single',
            episodes: [1],
            infoHash: '2222222222222222222222222222222222222222',
            release: null,
          }),
        ],
      );

      await service.deleteEpisodeFile(1, 1, 3);

      expect(published[0]?.payload).toMatchObject({
        download_id: 'queue-pack',
        torrent_path: null,
        torrent_action: 'remove',
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('publishes one keep then one remove when two files share a torrent', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-series-'));
    const first = join(directory, 'E01.mkv');
    const second = join(directory, 'E02.mkv');
    await writeFile(first, 'one');
    await writeFile(second, 'two');
    try {
      const { service, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [
          episode({ id: 11, number: 1, hasFile: true, file: episodeFile(9, 11, first) }),
          episode({ id: 12, number: 2, hasFile: true, file: episodeFile(10, 12, second) }),
        ],
        directory,
        [queueItem({ episodes: [1, 2] })],
      );

      await service.remove(1, true);

      const removed = published.filter((entry) => entry.topic === 'file.removed');
      expect(removed.map((entry) => entry.payload)).toMatchObject([
        { episodes: [1], torrent_action: 'keep', torrent_delete_data: false },
        { episodes: [2], torrent_action: 'remove', torrent_delete_data: true },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

/**
 * T26.1 — `EpisodeDTO.aired`, the fact that was missing from the row.
 *
 * `EpisodeStatus` already splits `ready` from `upcoming`, but that answer mixes files, downloads and
 * the monitor flag: the screen cannot ask it "has this episode aired?". The field is `isAired` with
 * the series' stored airing state, computed by the list builder — the date wins when there is one,
 * and an episode with no date falls back to the announced next episode.
 */
describe('SeriesService.get — aired on the episode rows (T26.1)', () => {
  it('answers aired from the date, and from the next-episode anchor when there is no date', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-04T12:00:00.000Z'));
      const row = seriesRow({
        id: 1,
        episodesTotal: 3,
        airingStatus: 'RELEASING',
        nextEpisodeNumber: 3,
      });
      const { service } = buildEpisodeHarness(row, [
        episode({ id: 11, number: 1, airDate: '2020-10-03T12:00:00.000Z' }),
        episode({ id: 12, number: 2, airDate: null }),
        episode({ id: 13, number: 3, airDate: '2099-12-05T12:00:00.000Z' }),
      ]);

      const dto = await service.get(1);

      expect(dto.episodes.map((entry) => [entry.number, entry.aired])).toEqual([
        // Its own air date is in the past.
        [1, true],
        // No date of its own, but it sits before the announced next episode.
        [2, true],
        // Its date is still in the future.
        [3, false],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers true on a finished series even with no date and no next episode', async () => {
    const row = seriesRow({
      id: 1,
      episodesTotal: 1,
      airingStatus: 'FINISHED',
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
    const { service } = buildEpisodeHarness(row, [episode({ id: 11, number: 1, airDate: null })]);

    const dto = await service.get(1);

    // A closed series has no future episode: AniList dates the premiere and leaves the rest of the
    // schedule empty, and those rows still aired (T27).
    expect(dto.episodes[0]).toMatchObject({ number: 1, aired: true });
  });

  it('answers false for an unknown status with no date and no next episode', async () => {
    const row = seriesRow({
      id: 1,
      episodesTotal: 1,
      airingStatus: null,
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
    const { service } = buildEpisodeHarness(row, [episode({ id: 11, number: 1, airDate: null })]);

    const dto = await service.get(1);

    // An unknown date is not a claim that the episode aired, and an unknown status is not "closed".
    expect(dto.episodes[0]).toMatchObject({ number: 1, aired: false });
  });
});

/**
 * T47 — the delete path and the file × player verdict.
 *
 * Two guarantees: the episode list carries the last player verdict of every file (so a file the
 * player could not open is a preparation failure, not "Baixado"), and the delete drops the verdict
 * and the cached probe of the paths it removed, so nothing about a deleted file survives it.
 */
describe('SeriesService — the derived player state of an episode (T47)', () => {
  const libraryFile = (path: string) => ({
    id: 9,
    episodeId: 11,
    path,
    sourcePath: `/downloads/anime/E01.mkv`,
    size: 5,
    quality: '1080p',
    releaseGroup: 'SubsPlease',
    importedAt: '2026-10-30T03:10:00.000Z',
  });

  it('answers falha de preparo for a file whose persisted verdict the player failed', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-episode-'));
    const path = join(directory, 'E01.mkv');
    writeFileSync(path, 'video');
    const stats = statSync(path);
    try {
      const { service } = buildEpisodeHarness(
        seriesRow({ id: 1, episodesTotal: 1 }),
        [
          episode({
            hasFile: true,
            file: {
              ...libraryFile(path),
              size: stats.size,
              playback: {
                state: 'player_unavailable',
                reason: 'player_unreachable',
                path,
                size: stats.size,
                mtimeMs: stats.mtimeMs,
              },
            },
          }),
        ],
        directory,
      );

      const dto = await service.get(1);

      expect(dto.episodes[0]).toMatchObject({
        number: 1,
        hasFile: true,
        status: 'failed',
        playback: { state: 'player_unavailable', reason: 'player_unreachable' },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('answers pronto when the player verified the file, and no_file without one', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-episode-'));
    const path = join(directory, 'E01.mkv');
    writeFileSync(path, 'video');
    const stats = statSync(path);
    try {
      const { service } = buildEpisodeHarness(
        seriesRow({ id: 1, episodesTotal: 2 }),
        [
          episode({
            id: 11,
            number: 1,
            hasFile: true,
            file: {
              ...libraryFile(path),
              size: stats.size,
              playback: {
                state: 'ready',
                reason: null,
                path,
                size: stats.size,
                mtimeMs: stats.mtimeMs,
              },
            },
          }),
          episode({ id: 12, number: 2 }),
        ],
        directory,
      );

      const dto = await service.get(1);

      expect(dto.episodes[0]).toMatchObject({
        status: 'imported',
        playback: { state: 'ready', reason: null },
      });
      expect(dto.episodes[1]).toMatchObject({
        hasFile: false,
        playback: { state: 'no_file', reason: null },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('forgets the verdict and the probe of both paths the delete removed', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-episode-'));
    const path = join(directory, 'E01.mkv');
    await writeFile(path, 'video');
    try {
      const verdicts = new FakePlayerVerdicts(
        new Map([[path, { ok: false, reason: 'player_refused' }]]),
      );
      const { service } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [episode({ hasFile: true, file: libraryFile(path) })],
        directory,
        new FakeQueueRepository(),
        undefined,
        verdicts,
      );

      await service.deleteEpisodeFile(1, 1, 1);

      expect(verdicts.forgotten).toEqual([[path, '/downloads/anime/E01.mkv']]);
      expect(verdicts.verdictFor(path)).toBeNull();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('counts an already missing file as removed (ENOENT) and still clears both writes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'anime-episode-'));
    const path = join(directory, 'gone.mkv');
    try {
      const { service, episodes, published } = buildEpisodeHarness(
        seriesRow({ id: 1 }),
        [episode({ hasFile: true, file: libraryFile(path) })],
        directory,
      );

      await service.deleteEpisodeFile(1, 1, 1);

      expect(episodes.removedFiles).toEqual([11]);
      expect(episodes.rows[0]).toMatchObject({ hasFile: false, file: null });
      expect(published[0]?.payload).toMatchObject({ path, torrent_action: 'remove' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
