import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import type { AppConfig } from '../config/config.js';
import type {
  EpisodeRepository,
  ReleaseRepository,
  QueueRepository,
  SeriesRepository,
} from '../db/ports.js';
import type { Episode, NewSeries, QueueItem, Series, SeriesUpdate } from '../db/types.js';
import { DownloadAllService } from '../downloads/download-all.service.js';
import type { AnimeMetadata } from '../metadata/index.js';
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
}

const buildService = (
  entry: AnimeMetadata | null,
): { service: SeriesService; series: FakeSeriesRepository; runs: number[] } => {
  const series = new FakeSeriesRepository();
  const runs: number[] = [];
  const service = new SeriesService(
    series,
    { createMany: async () => [], listBySeries: async () => [] } as unknown as EpisodeRepository,
    {} as unknown as ReleaseRepository,
    {} as unknown as QueueRepository,
    new FakeAniList(entry),
    { publish: async () => ({ eventId: 1, status: 202 }) } as unknown as EventPublisherPort,
    { libraryPath: '/library' } as unknown as AppConfig,
    {
      run: async (id: number) => {
        runs.push(id);
        return { queued: 0, skipped: 0, episodes: [], failed: [] };
      },
    } as unknown as DownloadAllService,
  );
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
    const service = new SeriesService(
      {
        findById: async () => row,
        list: async () => [row],
      } as unknown as SeriesRepository,
      { listBySeries: async () => [] } as unknown as EpisodeRepository,
      { listBySeries: async () => [] } as unknown as ReleaseRepository,
      { listBySeriesWithContext: async () => [] } as unknown as QueueRepository,
      new FakeAniList(
        media({
          episodesTotal: null,
          airDates: {
            1: '2020-10-03T12:00:00.000Z',
            2: '2020-10-10T12:00:00.000Z',
            3: '2099-12-05T12:00:00.000Z',
          },
        }),
      ),
      { publish: async () => ({ eventId: 1, status: 202 }) } as unknown as EventPublisherPort,
      { libraryPath: '/library' } as unknown as AppConfig,
      {
        run: async () => ({ queued: 0, skipped: 0, episodes: [], failed: [] }),
      } as unknown as DownloadAllService,
    );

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
    const service = new SeriesService(
      {
        findById: async () => row,
        list: async () => [row],
      } as unknown as SeriesRepository,
      {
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
      { listBySeries: async () => [] } as unknown as ReleaseRepository,
      { listBySeriesWithContext: async () => [] } as unknown as QueueRepository,
      new FakeAniList(
        media({
          status: 'FINISHED',
          episodesTotal: null,
          airDates: { 1: '2020-10-03T12:00:00.000Z', 2: '2020-10-10T12:00:00.000Z' },
        }),
      ),
      { publish: async () => ({ eventId: 1, status: 202 }) } as unknown as EventPublisherPort,
      { libraryPath: '/library' } as unknown as AppConfig,
      {
        run: async () => ({ queued: 0, skipped: 0, episodes: [], failed: [] }),
      } as unknown as DownloadAllService,
    );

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

class FakeEpisodeRepository {
  readonly rows: Episode[];
  readonly monitoredWrites: { id: number; monitored: boolean }[] = [];
  readonly hasFileWrites: { id: number; hasFile: boolean }[] = [];
  readonly deletedFiles: number[] = [];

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

  async deleteFile(id: number): Promise<boolean> {
    this.deletedFiles.push(id);
    const row = this.rows.find((entry) => entry.id === id);
    if (row === undefined) return false;
    row.file = null;
    return true;
  }
}

interface EpisodeHarness {
  service: SeriesService;
  episodes: FakeEpisodeRepository;
  queue: FakeQueueRepository;
  published: { topic: string; payload: unknown; key: string }[];
}

/**
 * The queue half of `deleteEpisodeFile` (T25.1): it must stamp the removed episode on every row that
 * imported it and drop the series' `target_exists` refusals, so the screen neither lies about a
 * complete import nor answers `409 release_blocked` on the re-grab.
 */
class FakeQueueRepository {
  readonly removed: { id: string; episodeNumber: number }[] = [];
  readonly unblocked: { seriesId: number; reason: string }[] = [];

  constructor(private readonly items: QueueItem[] = []) {}

  async listBySeriesWithContext(): Promise<QueueItem[]> {
    return this.items;
  }

  async markEpisodeRemoved(id: string, episodeNumber: number): Promise<QueueItem | null> {
    this.removed.push({ id, episodeNumber });
    return null;
  }

  async unblockSeries(seriesId: number, reason: string): Promise<number> {
    this.unblocked.push({ seriesId, reason });
    return 1;
  }
}

const buildEpisodeHarness = (
  row: Series,
  rows: Episode[],
  libraryPath = '/library',
  queue = new FakeQueueRepository(),
): EpisodeHarness => {
  const episodes = new FakeEpisodeRepository(rows);
  const published: { topic: string; payload: unknown; key: string }[] = [];
  const service = new SeriesService(
    {
      findById: async (id: number) => (id === row.id ? row : null),
      list: async () => [row],
    } as unknown as SeriesRepository,
    episodes as unknown as EpisodeRepository,
    { listBySeries: async () => [] } as unknown as ReleaseRepository,
    queue as unknown as QueueRepository,
    new FakeAniList(media({ episodesTotal: null })),
    {
      publish: async (topic: string, payload: unknown, options: { idempotencyKey: string }) => {
        published.push({ topic, payload, key: options.idempotencyKey });
        return { eventId: published.length, status: 202 };
      },
    } as unknown as EventPublisherPort,
    { libraryPath } as unknown as AppConfig,
    {
      run: async () => ({ queued: 0, skipped: 0, episodes: [], failed: [] }),
    } as unknown as DownloadAllService,
  );
  return { service, episodes, queue, published };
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
      expect(episodes.deletedFiles).toEqual([11]);
      expect(episodes.hasFileWrites).toEqual([{ id: 11, hasFile: false }]);
      expect(episodes.rows[0]).toMatchObject({ hasFile: false, file: null });
      // T25.1: the queue learns the removal and the series' target_exists refusal is dropped.
      expect(queue.removed).toEqual([{ id: 'queue-imported', episodeNumber: 1 }]);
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
          },
        },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('DELETE answers 404 when the episode has no file', async () => {
    const { service, episodes } = buildEpisodeHarness(seriesRow({ id: 1 }), [episode()]);

    expect(await errorBody(service.deleteEpisodeFile(1, 1, 1))).toEqual({ error: 'not_found' });
    expect(episodes.deletedFiles).toHaveLength(0);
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
      expect(episodes.deletedFiles).toHaveLength(0);
      expect(published).toHaveLength(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
