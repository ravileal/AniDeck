import { describe, expect, it } from 'vitest';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import type { AppConfig } from '../config/config.js';
import type {
  EpisodeRepository,
  ReleaseRepository,
  QueueRepository,
  SeriesRepository,
} from '../db/ports.js';
import type { NewSeries, Series, SeriesUpdate } from '../db/types.js';
import { DownloadAllService } from '../downloads/download-all.service.js';
import type { AnimeMetadata } from '../metadata/index.js';
import type { AniListPort } from './series.providers.js';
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
): { service: SeriesService; series: FakeSeriesRepository } => {
  const series = new FakeSeriesRepository();
  const service = new SeriesService(
    series,
    { createMany: async () => [], listBySeries: async () => [] } as unknown as EpisodeRepository,
    {} as unknown as ReleaseRepository,
    {} as unknown as QueueRepository,
    new FakeAniList(entry),
    { publish: async () => ({ eventId: 1, status: 202 }) } as unknown as EventPublisherPort,
    { libraryPath: '/library' } as unknown as AppConfig,
    {
      run: async () => ({ queued: 0, skipped: 0, episodes: [], failed: [] }),
    } as unknown as DownloadAllService,
  );
  return { service, series };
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
      status: 'waiting',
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
