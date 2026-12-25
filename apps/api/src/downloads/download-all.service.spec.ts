import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import type { ParsedRelease } from '@ravileal/anideck-indexers';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type {
  EpisodeRepository,
  QueueRepository,
  ReleaseRepository,
  SeriesRepository,
} from '../db/ports.js';
import type { Episode, QueueItem, Series } from '../db/types.js';
import type { DatabaseContext } from '../db/index.js';
import type { AnimeMetadata } from '../metadata/index.js';
import type { GrabService } from '../queue/grab.service.js';
import type { ReleaseDto } from '../releases/releases.dto.js';
import type { ReleasesService } from '../releases/releases.service.js';
import type { AniListPort } from '../series/series.providers.js';
import { SeriesService } from '../series/series.service.js';
import { DownloadAllService } from './download-all.service.js';

/**
 * T9.18 — the bulk download and the automatic download on add.
 *
 * The service is a pure orchestration over the repository ports, so both are exercised with fakes:
 * the exact decision order of `run` (monitored → hasFile → in flight → selection → grab), the
 * single claim of a multi-episode pack (one grab carries every missing episode it covers, in
 * ascending order, and a blocked pack is asked once), and the `void` + `vi.waitFor` contract of
 * `SeriesService.create` (the add answers 201 immediately and the queue fills in the background).
 */

const parsed = (overrides: Partial<ParsedRelease> = {}): ParsedRelease => ({
  resolution: '1080p',
  source: 'WEB',
  codec: 'h264',
  audio: ['jpn'],
  group: 'SubsPlease',
  season: 1,
  episodes: [1],
  isSeasonPack: false,
  isBatch: false,
  version: 1,
  subs: 'ptbr',
  confidence: 0.9,
  ...overrides,
});

const releaseDto = (
  id: number,
  episode: number,
  overrides: Partial<ReleaseDto> = {},
): ReleaseDto => ({
  id,
  seriesId: 7,
  indexer: 'nyaa',
  title: `Yagate Kimi ni Naru - ${String(episode).padStart(2, '0')} [1080p]`,
  guid: `guid-${id}`,
  infoHash: `hash-${id}`,
  size: 1_000_000_000,
  seeders: 10,
  category: '1_2',
  parsed: parsed({ episodes: [episode] }),
  score: 80,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

const packRelease = (
  id: number,
  episodes: number[],
  overrides: Partial<ReleaseDto> = {},
): ReleaseDto =>
  releaseDto(id, episodes[0] ?? 1, {
    title: 'Yagate Kimi ni Naru S01 [BD 1080p]',
    parsed: parsed({ episodes, isSeasonPack: true }),
    ...overrides,
  });

const seriesRow = (overrides: Partial<Series> = {}): Series => ({
  id: 7,
  anilistId: 101_573,
  malId: null,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 4,
  rootFolder: '/library/Yagate Kimi ni Naru',
  monitored: true,
  autoDownload: true,
  coverImage: null,
  bannerImage: null,
  seasonIndex: 1,
  scoreProfile: null,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

const episodeRow = (number: number, overrides: Partial<Episode> = {}): Episode => ({
  id: 100 + number,
  seriesId: 7,
  season: 1,
  number,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  file: null,
  ...overrides,
});

const queueRow = (episodes: number[], overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: `queue-${episodes.join('-')}`,
  seriesId: 7,
  releaseId: 1,
  season: 1,
  episodes,
  magnet: null,
  torrentUrl: null,
  infoHash: null,
  state: 'queued',
  attempts: 0,
  lastError: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

interface FakeOptions {
  series?: Series | null;
  episodes?: Episode[];
  releases?: ReleaseDto[];
  queue?: QueueItem[];
}

const createService = (options: FakeOptions = {}) => {
  const found = options.series === undefined ? seriesRow() : options.series;
  const seriesRepo = {
    findById: vi.fn(async () => found),
  } as unknown as SeriesRepository;
  const episodeRepo = {
    listBySeries: vi.fn(async () => options.episodes ?? []),
  } as unknown as EpisodeRepository;
  const releaseRepo = {
    listBySeries: vi.fn(async () => []),
  } as unknown as ReleaseRepository;
  const queueRows = options.queue ?? [];
  const queueRepo = {
    list: vi.fn(async (filter: { state?: string } = {}) =>
      queueRows.filter((row) => filter.state === undefined || row.state === filter.state),
    ),
  } as unknown as QueueRepository;
  const releases = options.releases ?? [];
  const releaseList = vi.fn(async () => releases);
  const releasesService = { list: releaseList } as unknown as ReleasesService;
  const grabbed: number[] = [];
  const grab = vi.fn(async ({ releaseId }: { releaseId: number }) => {
    grabbed.push(releaseId);
    return { item: {}, created: true };
  });
  const grabs = { grab } as unknown as GrabService;

  const service = new DownloadAllService({
    database: {
      series: seriesRepo,
      episodes: episodeRepo,
      releases: releaseRepo,
      queue: queueRepo,
    } as unknown as DatabaseContext,
    releaseSearch: releasesService,
    grabs,
  });
  return { service, seriesRepo, episodeRepo, releaseRepo, queueRepo, releaseList, grab, grabbed };
};

describe('DownloadAllService.run', () => {
  it('answers 404 before searching when the series does not exist', async () => {
    const fake = createService({ series: null });

    await expect(fake.service.run(7)).rejects.toBeInstanceOf(NotFoundException);
    expect(fake.releaseList).not.toHaveBeenCalled();
    expect(fake.grab).not.toHaveBeenCalled();
  });

  it('refreshes the series once and walks every episode in decision order', async () => {
    const fake = createService({
      episodes: [episodeRow(1, { hasFile: true }), episodeRow(2), episodeRow(3), episodeRow(4)],
      releases: [releaseDto(12, 2), releaseDto(14, 4, { id: 14 })],
      queue: [queueRow([1, 3])],
    });

    fake.grab.mockImplementation(async ({ releaseId }: { releaseId: number }) => {
      fake.grabbed.push(releaseId);
      if (releaseId === 14) throw new ConflictException({ error: 'release_blocked' });
      return { item: {}, created: true } as never;
    });

    const result = await fake.service.run(7);

    expect(fake.releaseList).toHaveBeenCalledTimes(1);
    expect(fake.releaseList).toHaveBeenCalledWith(7, { refresh: true });
    expect(result).toEqual({
      seriesId: 7,
      queued: 1,
      skipped: 2,
      episodes: [2],
      failed: [{ episode: 4, reason: 'release_blocked' }],
    });
    // Episode 1 already had a file and episode 3 was in flight: neither is reported as failed.
    expect(fake.grab.mock.calls.map(([input]) => input)).toEqual([
      { releaseId: 12, season: 1 },
      { releaseId: 14, season: 1 },
    ]);
  });

  it('skips every episode of an unmonitored series without searching for a release', async () => {
    const fake = createService({
      series: seriesRow({ monitored: false, episodesTotal: 2 }),
      episodes: [episodeRow(1), episodeRow(2)],
      releases: [releaseDto(11, 1), releaseDto(12, 2)],
    });

    const result = await fake.service.run(7);

    expect(result).toEqual({ seriesId: 7, queued: 0, skipped: 2, episodes: [], failed: [] });
    expect(fake.grab).not.toHaveBeenCalled();
  });

  it('skips one unmonitored episode of a monitored series (T45)', async () => {
    const fake = createService({
      series: seriesRow({ episodesTotal: 2 }),
      episodes: [episodeRow(1, { monitored: false }), episodeRow(2)],
      releases: [releaseDto(11, 1), releaseDto(12, 2)],
    });

    const result = await fake.service.run(7);

    expect(result).toEqual({
      seriesId: 7,
      queued: 1,
      skipped: 1,
      episodes: [2],
      failed: [],
    });
    expect(fake.grab.mock.calls.map(([input]) => input)).toEqual([{ releaseId: 12, season: 1 }]);
  });

  it('reports no_release for an episode without an approved release', async () => {
    const fake = createService({
      series: seriesRow({ episodesTotal: 2 }),
      episodes: [episodeRow(1), episodeRow(2)],
      releases: [
        releaseDto(11, 1, { verdict: 'unsure' }),
        releaseDto(12, 2, { parsed: parsed({ episodes: [9] }) }),
      ],
    });

    const result = await fake.service.run(7);

    expect(result).toEqual({
      seriesId: 7,
      queued: 0,
      skipped: 0,
      episodes: [],
      failed: [
        { episode: 1, reason: 'no_release' },
        { episode: 2, reason: 'no_release' },
      ],
    });
  });

  it('reports grab_failed for any other throw', async () => {
    const fake = createService({
      series: seriesRow({ episodesTotal: 1 }),
      episodes: [episodeRow(1)],
      releases: [releaseDto(11, 1)],
    });
    fake.grab.mockRejectedValue(new Error('sqlite is locked'));

    const result = await fake.service.run(7);

    expect(result.failed).toEqual([{ episode: 1, reason: 'grab_failed' }]);
    expect(result.queued).toBe(0);
  });

  it('grabs sequentially, in ascending episode order', async () => {
    const fake = createService({
      series: seriesRow({ episodesTotal: 3 }),
      episodes: [episodeRow(1), episodeRow(2), episodeRow(3)],
      releases: [releaseDto(13, 3), releaseDto(11, 1), releaseDto(12, 2)],
    });

    let running = 0;
    let maxRunning = 0;
    fake.grab.mockImplementation(async ({ releaseId }: { releaseId: number }) => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      fake.grabbed.push(releaseId);
      return { item: {}, created: true } as never;
    });

    const result = await fake.service.run(7);

    expect(maxRunning).toBe(1);
    expect(fake.grabbed).toEqual([11, 12, 13]);
    expect(result.episodes).toEqual([1, 2, 3]);
  });

  it('includes synthetic episodes in the list it walks', async () => {
    const fake = createService({
      series: seriesRow({ episodesTotal: 3 }),
      episodes: [],
      releases: [releaseDto(12, 2)],
    });

    const result = await fake.service.run(7);

    expect(result.queued).toBe(1);
    expect(result.episodes).toEqual([2]);
    expect(result.failed).toEqual([
      { episode: 1, reason: 'no_release' },
      { episode: 3, reason: 'no_release' },
    ]);
  });

  it('claims a season pack once and covers every missing episode it carries, in order', async () => {
    const fake = createService({
      series: seriesRow({ episodesTotal: 4 }),
      episodes: [episodeRow(1), episodeRow(2), episodeRow(3), episodeRow(4)],
      releases: [packRelease(90, [1, 2, 3, 4])],
    });

    const result = await fake.service.run(7);

    // One torrent, one claim: the pack is never offered again for episodes 2, 3 and 4.
    expect(fake.grab).toHaveBeenCalledTimes(1);
    expect(fake.grab.mock.calls[0]?.[0]).toEqual({
      releaseId: 90,
      episodes: [1, 2, 3, 4],
      season: 1,
    });
    expect(result).toEqual({
      seriesId: 7,
      queued: 4,
      skipped: 0,
      episodes: [1, 2, 3, 4],
      failed: [],
    });
  });

  it('claims a pack only for the episodes it carries, then resumes with the next release', async () => {
    const fake = createService({
      series: seriesRow({ episodesTotal: 6 }),
      episodes: [1, 2, 3, 4, 5, 6].map((number) => episodeRow(number)),
      releases: [packRelease(90, [1, 2, 3]), releaseDto(15, 5)],
    });

    const result = await fake.service.run(7);

    expect(fake.grab.mock.calls.map(([input]) => input)).toEqual([
      { releaseId: 90, episodes: [1, 2, 3], season: 1 },
      { releaseId: 15, season: 1 },
    ]);
    expect(result).toEqual({
      seriesId: 7,
      queued: 4,
      skipped: 0,
      episodes: [1, 2, 3, 5],
      failed: [
        { episode: 4, reason: 'no_release' },
        { episode: 6, reason: 'no_release' },
      ],
    });
  });

  it('covers the whole season from a pack that names no episode', async () => {
    const fake = createService({
      series: seriesRow({ episodesTotal: 3 }),
      episodes: [episodeRow(1), episodeRow(2), episodeRow(3)],
      releases: [packRelease(91, [])],
    });

    const result = await fake.service.run(7);

    expect(fake.grab).toHaveBeenCalledTimes(1);
    expect(fake.grab.mock.calls[0]?.[0]).toEqual({
      releaseId: 91,
      episodes: [1, 2, 3],
      season: 1,
    });
    expect(result.queued).toBe(3);
    expect(result.episodes).toEqual([1, 2, 3]);
  });

  it('passes series.seasonIndex to both pack and single-episode claims (spec 65)', async () => {
    const fake = createService({
      series: seriesRow({ episodesTotal: 2, seasonIndex: 2 }),
      episodes: [episodeRow(1, { season: 2 }), episodeRow(2, { season: 2 })],
      releases: [packRelease(90, [1]), releaseDto(15, 2)],
    });

    const result = await fake.service.run(7);

    expect(fake.grab.mock.calls.map(([input]) => input)).toEqual([
      { releaseId: 90, episodes: [1], season: 2 },
      { releaseId: 15, season: 2 },
    ]);
    expect(result.queued).toBe(2);
  });

  it('asks a blocked pack once and reports every episode it carries as blocked', async () => {
    const fake = createService({
      series: seriesRow({ episodesTotal: 4 }),
      episodes: [episodeRow(1), episodeRow(2), episodeRow(3), episodeRow(4)],
      releases: [packRelease(92, [1, 2, 3, 4])],
    });
    fake.grab.mockRejectedValue(new ConflictException({ error: 'release_blocked' }));

    const result = await fake.service.run(7);

    expect(fake.grab).toHaveBeenCalledTimes(1);
    expect(result.queued).toBe(0);
    expect(result.failed).toEqual([
      { episode: 1, reason: 'release_blocked' },
      { episode: 2, reason: 'release_blocked' },
      { episode: 3, reason: 'release_blocked' },
      { episode: 4, reason: 'release_blocked' },
    ]);
  });
});

const config = {
  apiPort: 8481,
  apiHost: '127.0.0.1',
  dbPath: ':memory:',
  hubSubscriberSecret: '',
  hubUrl: 'http://127.0.0.1:8495',
  libraryPath: '/library',
  downloadsPath: '/downloads',
  webDist: '/web',
  importMode: 'copy',
  inPlace: true,
  libraryScanOnBoot: true,
  logLevel: 'info',
  torrentWatchdog: true,
  torrentWatchdogMinAgeSeconds: 180,
  torrentWatchdogStrikes: 2,
  torrentWatchdogMaxSwaps: 2,
  torrentWatchdogProbeTimeoutMs: 20_000,
  torrentWatchdogStallSeconds: 60,
  torrentReconcileMinAgeSeconds: 180,
  playerEnabled: false,
  playerUrl: '',
  playerInternalUrl: 'http://player:8080',
  playerToken: '',
  translatorUrl: 'http://translator:8080',
  translationJobToken: '',
  translationLeaseTtlMs: 300_000,
  translationHeartbeatMs: 60_000,
  translationEphemeralName: 'translator',
  version: '0.0.0',
  transmissionUrl: 'http://127.0.0.1:9091/transmission/rpc',
  corsOrigins: [],
  indexers: ['nyaa', 'tokyotosho'],
  outboxRetryBaseMs: 5_000,
  outboxRetryMaxMs: 3_600_000,
  outboxMaxAttempts: 20,
} as const satisfies AppConfig;

const metadata = (anilistId: number): AnimeMetadata => ({
  anilistId,
  malId: null,
  titleRomaji: `Series ${anilistId}`,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 2,
  status: 'FINISHED',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
});

interface CreateFixtureOptions {
  autoDownload?: boolean;
  failRun?: Error;
}

/** SeriesService with every port faked; the DownloadAllService is the fake the spec asks for. */
const createSeriesService = (options: CreateFixtureOptions = {}) => {
  const created = seriesRow({ id: 55, anilistId: 900, episodesTotal: 2 });
  const seriesRepo = {
    findByAnilistId: vi.fn(async () => null),
    create: vi.fn(async (input: { anilistId: number; autoDownload?: boolean }) => ({
      ...created,
      anilistId: input.anilistId,
      autoDownload: input.autoDownload ?? true,
    })),
  } as unknown as SeriesRepository;
  const episodeRepo = {
    createMany: vi.fn(async () => []),
  } as unknown as EpisodeRepository;
  const releaseRepo = {} as ReleaseRepository;
  const queueRepo = {} as QueueRepository;
  const aniList: AniListPort = {
    getById: vi.fn(async (id: number) => metadata(id)),
    search: vi.fn(async () => []),
    season: vi.fn(async () => []),
  };
  const publisher = {
    publish: vi.fn(async () => ({ eventId: 1, status: 202 })),
  };
  const run = options.failRun
    ? vi.fn(async () => {
        throw options.failRun;
      })
    : vi.fn(async () => ({ seriesId: 55, queued: 0, skipped: 0, episodes: [], failed: [] }));
  const downloadAll = { run } as unknown as DownloadAllService;

  const service = new SeriesService({
    seriesRepo,
    episodeRepo,
    releaseRepo,
    queueRepo,
    aniList,
    publisher: publisher as never,
    config,
    downloadAll,
    playerVerdicts: null,
    playerSessions: null,
    transmission: null,
  });

  return { service, seriesRepo, episodeRepo, run, publisher };
};

describe('SeriesService.create — automatic download (T9.18)', () => {
  it('queues the new series in the background and still answers the add immediately', async () => {
    const fake = createSeriesService();

    const created = await fake.service.create({ anilistId: 900 });

    expect(created.id).toBe(55);
    expect(created.autoDownload).toBe(true);
    await vi.waitFor(() => expect(fake.run).toHaveBeenCalledWith(55));
    // The publish happened before the background run was started, never after.
    expect(fake.publisher.publish).toHaveBeenCalledTimes(1);
  });

  it('does not run when the add disables autoDownload', async () => {
    const fake = createSeriesService();

    const created = await fake.service.create({ anilistId: 900, autoDownload: false });

    expect(created.autoDownload).toBe(false);
    expect(fake.seriesRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ autoDownload: false }),
    );
    await Promise.resolve();
    expect(fake.run).not.toHaveBeenCalled();
  });

  it('logs a failed background run and never fails the add', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const fake = createSeriesService({ failRun: new Error('indexers_unavailable') });

    const created = await fake.service.create({ anilistId: 900 });

    expect(created.id).toBe(55);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('55')));
    warn.mockRestore();
  });
});
