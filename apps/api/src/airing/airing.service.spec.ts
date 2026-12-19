import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DeliveryVerifier } from '@ravileal/anideck-event-hub';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EPISODE_REPOSITORY, SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { EpisodeRepository, SeriesRepository } from '../db/ports.js';
import type { Episode, Series, SeriesMetadataFacts } from '../db/types.js';
import type { AnimeMetadata } from '../metadata/index.js';
import type { AiringState } from '../series/series.airing.js';
import { ANILIST_CLIENT } from '../series/series.providers.js';
import type { AniListPort } from '../series/series.providers.js';
import { AiringController } from './airing.controller.js';
import type { AiringGrabResultDto } from './airing.dto.js';
import { AiringGrabService } from './airing.grab.js';
import { AiringScanService, MAX_SCAN } from './airing.service.js';
import { AiringSubscriber } from './airing.subscriber.js';

/**
 * T10.2 — the sweep that re-asks AniList for every series that can still air an episode.
 *
 * Fake ports, a fixed `now` and no Nest: every rule of the spec is asserted against hand-built rows,
 * so the suite never depends on the machine clock, on AniList or on SQLite. What is pinned here is
 * the cost rule (who is asked at all), the write rule (no write when nothing changed), the per-series
 * failure handling and the `due` report.
 */

const NOW = new Date('2026-10-31T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

const iso = (offsetMs: number): string => new Date(NOW.getTime() + offsetMs).toISOString();

const media = (overrides: Partial<AnimeMetadata> = {}): AnimeMetadata => ({
  anilistId: 1000,
  malId: null,
  titleRomaji: 'Airing Now',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  status: 'RELEASING',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
  ...overrides,
});

const seriesRow = (overrides: Partial<Series> = {}): Series => ({
  id: 1,
  anilistId: 1000,
  malId: null,
  titleRomaji: 'Airing Now',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  rootFolder: '/library/Airing Now',
  monitored: true,
  autoDownload: true,
  coverImage: null,
  bannerImage: null,
  genres: [],
  studios: [],
  averageScore: null,
  description: null,
  seasonIndex: 1,
  scoreProfile: null,
  airingStatus: 'RELEASING',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  ...overrides,
});

const episodeRow = (overrides: Partial<Episode> = {}): Episode => ({
  id: 1,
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

/** Repository double: keeps the rows in memory and records every airing write. */
class FakeSeriesRepository implements SeriesRepository {
  readonly rows: Series[];
  readonly airingWrites: { id: number; airing: AiringState }[] = [];
  /** T37 F5 backfills, in call order. */
  readonly bannerWrites: { id: number; bannerImage: string | null }[] = [];
  /** Genre/studio/score backfills, in call order (additive, so only non-empty values land). */
  readonly metadataWrites: { id: number; facts: SeriesMetadataFacts }[] = [];

  constructor(rows: Series[]) {
    this.rows = rows;
  }

  async list(): Promise<Series[]> {
    return this.rows;
  }

  async findById(id: number): Promise<Series | null> {
    return this.rows.find((row) => row.id === id) ?? null;
  }

  async findByAnilistId(anilistId: number): Promise<Series | null> {
    return this.rows.find((row) => row.anilistId === anilistId) ?? null;
  }

  async searchTitles(): Promise<Series[]> {
    return [];
  }

  async create(): Promise<Series> {
    throw new Error('the scan never creates a series');
  }

  async update(): Promise<Series | null> {
    throw new Error('the scan never patches a series');
  }

  /** Mirrors the SQL repository: overwrites the three columns, `null` when the row is gone. */
  async updateAiring(id: number, airing: AiringState): Promise<Series | null> {
    this.airingWrites.push({ id, airing });
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined) return null;
    row.airingStatus = airing.airingStatus;
    row.nextEpisodeNumber = airing.nextEpisodeNumber;
    row.nextEpisodeAt = airing.nextEpisodeAt;
    return row;
  }

  /** T37 F5: the same scan backfills `banner_image` when AniList answers one. */
  async updateBannerImage(id: number, bannerImage: string | null): Promise<Series | null> {
    this.bannerWrites.push({ id, bannerImage });
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined) return null;
    row.bannerImage = bannerImage;
    return row;
  }

  /** The airing scan never reads the batch work list; empty so the port is satisfied. */
  async listNeedingMetadata(): Promise<Series[]> {
    return [];
  }

  async countNeedingMetadata(): Promise<number> {
    return 0;
  }

  /** The airing scan never translates a synopsis; the port is satisfied with a no-op (T41). */
  async updateDescriptionTranslation(): Promise<Series | null> {
    return null;
  }

  /** The same scan backfills genres/studios/score; mirrors the additive rule of the SQL repository. */
  async updateMetadata(id: number, facts: SeriesMetadataFacts): Promise<Series | null> {
    this.metadataWrites.push({ id, facts });
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined) return null;
    if (facts.genres.length > 0) row.genres = facts.genres;
    if (facts.studios.length > 0) row.studios = facts.studios;
    if (facts.averageScore !== null) row.averageScore = facts.averageScore;
    if (facts.description !== undefined && facts.description !== null) {
      row.description = facts.description;
    }
    return row;
  }

  async delete(): Promise<boolean> {
    throw new Error('the scan never deletes a series');
  }

  async count(): Promise<number> {
    return this.rows.length;
  }
}

/** Repository double: episodes per series, already materialised as the add would leave them. */
class FakeEpisodeRepository implements EpisodeRepository {
  readonly bySeries = new Map<number, Episode[]>();

  async listBySeries(seriesId: number): Promise<Episode[]> {
    return this.bySeries.get(seriesId) ?? [];
  }

  async findById(): Promise<Episode | null> {
    return null;
  }

  async createMany(): Promise<Episode[]> {
    throw new Error('the scan never materialises episodes');
  }

  async setMonitored(): Promise<Episode | null> {
    throw new Error('the scan never touches episode monitoring');
  }

  async setHasFile(): Promise<Episode | null> {
    throw new Error('the scan never touches episode files');
  }

  async setWatched(): Promise<Episode | null> {
    throw new Error('the scan never touches the watched marker');
  }

  async saveFile(): Promise<never> {
    throw new Error('the scan never touches episode files');
  }

  async saveFileIfAbsent(): Promise<never> {
    throw new Error('the scan never touches episode files');
  }

  async findFile(): Promise<null> {
    return null;
  }

  async findFileByPath(): Promise<null> {
    return null;
  }

  async saveFilePlaybackByPath(): Promise<number> {
    throw new Error('the scan never touches episode playback');
  }

  async clearFilePlaybackByPaths(): Promise<number> {
    throw new Error('the scan never touches episode playback');
  }

  /** T52: one transaction — file row, progress row and `has_file=0`; the scan never removes a file. */
  async removeFile(): Promise<boolean> {
    throw new Error('the scan never touches episode files');
  }

  async countBySeries(): Promise<number> {
    return 0;
  }
}

/** AniList double: one answer per anilist id, `null` for unknown and a throw for an outage. */
class FakeAniList implements AniListPort {
  readonly asked: number[] = [];
  private readonly answers: Map<number, AnimeMetadata | null | Error>;

  constructor(answers: Map<number, AnimeMetadata | null | Error> = new Map()) {
    this.answers = answers;
  }

  async getById(id: number): Promise<AnimeMetadata | null> {
    this.asked.push(id);
    const answer = this.answers.get(id);
    if (answer === undefined) throw new Error(`fake AniList has no answer for ${id}`);
    if (answer instanceof Error) throw answer;
    return answer;
  }

  async search(): Promise<AnimeMetadata[]> {
    return [];
  }

  async season(): Promise<AnimeMetadata[]> {
    return [];
  }
}

const EMPTY_AUTO: AiringGrabResultDto = {
  grabbed: [],
  grabFailed: [],
  skippedAuto: { autoDownloadOff: 0, inFlight: 0, retry: 0, capped: 0 },
};

interface Harness {
  service: AiringScanService;
  series: FakeSeriesRepository;
  episodes: FakeEpisodeRepository;
  aniList: FakeAniList;
  autoGrab: ReturnType<typeof vi.fn>;
}

const harness = (
  rows: Series[],
  answers: Map<number, AnimeMetadata | null | Error>,
  episodes: Map<number, Episode[]> = new Map(),
  auto: AiringGrabResultDto = EMPTY_AUTO,
): Harness => {
  const series = new FakeSeriesRepository(rows);
  const episodeRepo = new FakeEpisodeRepository();
  for (const [seriesId, rowsPerSeries] of episodes)
    episodeRepo.bySeries.set(seriesId, rowsPerSeries);
  const aniList = new FakeAniList(answers);
  const autoGrab = vi.fn(async () => auto);
  const grabService = { autoGrab } as unknown as AiringGrabService;

  return {
    service: new AiringScanService(series, episodeRepo, aniList, grabService),
    series,
    episodes: episodeRepo,
    aniList,
    autoGrab,
  };
};

/** One candidate whose AniList answer moves the next episode one ahead of the persisted value. */
const dueAnswer = (anilistId: number, nextEpisode: number): [number, AnimeMetadata] => [
  anilistId,
  media({ anilistId, airDates: { [nextEpisode]: iso(+24 * HOUR) } }),
];

describe('AiringScanService — selection (the cost rule)', () => {
  it('never asks about a finished series nor one with no status at all', async () => {
    const { service, aniList } = harness(
      [
        seriesRow({ id: 1, anilistId: 1001, airingStatus: 'FINISHED', nextEpisodeAt: iso(-HOUR) }),
        seriesRow({ id: 2, anilistId: 1002, airingStatus: null, nextEpisodeAt: null }),
      ],
      new Map(),
    );

    const result = await service.run(NOW);

    expect(result.scanned).toBe(0);
    expect(result.skipped).toBe(2);
    expect(result.due).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(aniList.asked).toEqual([]);
  });

  it('skips a releasing series whose next episode is still ahead', async () => {
    const { service, aniList } = harness(
      [seriesRow({ id: 1, anilistId: 1001, nextEpisodeNumber: 4, nextEpisodeAt: iso(+2 * HOUR) })],
      new Map(),
    );

    const result = await service.run(NOW);

    expect(result.scanned).toBe(0);
    expect(result.skipped).toBe(1);
    expect(aniList.asked).toEqual([]);
  });

  it('asks about a releasing series whose next episode is due and one whose state is unknown', async () => {
    const { service, aniList } = harness(
      [
        seriesRow({ id: 1, anilistId: 1001, nextEpisodeNumber: 4, nextEpisodeAt: iso(-HOUR) }),
        seriesRow({ id: 2, anilistId: 1002, airingStatus: 'RELEASING' }),
      ],
      new Map([
        [1001, media({ anilistId: 1001 })],
        [1002, media({ anilistId: 1002 })],
      ]),
    );

    const result = await service.run(NOW);

    expect(result.scanned).toBe(2);
    expect(result.skipped).toBe(0);
    // Unknown state goes first: `null` sorts before any date, so the series with no state is asked
    // before the one that is already due.
    expect(aniList.asked).toEqual([1002, 1001]);
  });

  it('orders the sweep by next episode with unknown state first, then by id', async () => {
    const { service, aniList } = harness(
      [
        seriesRow({ id: 30, anilistId: 1030, nextEpisodeAt: iso(-HOUR) }),
        seriesRow({ id: 10, anilistId: 1010, nextEpisodeAt: null }),
        seriesRow({ id: 20, anilistId: 1020, nextEpisodeAt: iso(-2 * HOUR) }),
        seriesRow({ id: 40, anilistId: 1040, nextEpisodeAt: iso(-2 * HOUR) }),
      ],
      new Map([
        [1010, media({ anilistId: 1010 })],
        [1020, media({ anilistId: 1020 })],
        [1030, media({ anilistId: 1030 })],
        [1040, media({ anilistId: 1040 })],
      ]),
    );

    await service.run(NOW);

    expect(aniList.asked).toEqual([1010, 1020, 1040, 1030]);
  });

  it('caps the run at MAX_SCAN and counts the rest as skipped', async () => {
    const rows = Array.from({ length: 30 }, (_, index) =>
      seriesRow({ id: index + 1, anilistId: 1000 + index, nextEpisodeAt: iso(-HOUR) }),
    );
    const answers = new Map(
      rows.map((row): [number, AnimeMetadata] => [
        row.anilistId,
        media({ anilistId: row.anilistId }),
      ]),
    );
    const { service, aniList } = harness(rows, answers);

    const result = await service.run(NOW);

    expect(MAX_SCAN).toBe(25);
    expect(result.scanned).toBe(25);
    expect(result.skipped).toBe(5);
    expect(aniList.asked).toHaveLength(25);
    expect(aniList.asked).toEqual(rows.slice(0, 25).map((row) => row.anilistId));
  });
});

describe('AiringScanService — the banner backfill (T37 F5)', () => {
  const BANNER = 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/1001-x.jpg';

  it('fills banner_image when AniList answers a banner the row does not have', async () => {
    const answer = media({ anilistId: 1001, bannerImage: BANNER, airDates: {} });
    const { service, series } = harness(
      [seriesRow({ id: 1, anilistId: 1001, bannerImage: null })],
      new Map([[1001, answer]]),
    );

    // The trio is unchanged, so the only write this run performs is the banner.
    const result = await service.run(NOW);

    expect(result.unchanged).toBe(1);
    expect(series.airingWrites).toEqual([]);
    expect(series.bannerWrites).toEqual([{ id: 1, bannerImage: BANNER }]);
  });

  it('writes nothing when the row already carries the banner, or AniList has none', async () => {
    const withBanner = harness(
      [seriesRow({ id: 1, anilistId: 1001, bannerImage: BANNER })],
      new Map([[1001, media({ anilistId: 1001, bannerImage: BANNER, airDates: {} })]]),
    );
    await withBanner.service.run(NOW);
    expect(withBanner.series.bannerWrites).toEqual([]);

    const withoutBanner = harness(
      [seriesRow({ id: 1, anilistId: 1001, bannerImage: BANNER })],
      new Map([[1001, media({ anilistId: 1001, bannerImage: null, airDates: {} })]]),
    );
    await withoutBanner.service.run(NOW);
    // A `null` answer never clears a stored banner: losing the artwork is not a reason to erase it.
    expect(withoutBanner.series.bannerWrites).toEqual([]);
  });
});

describe('AiringScanService — the refresh', () => {
  it('rewrites the three columns and reports the series as changed', async () => {
    const { service, series } = harness(
      [seriesRow({ id: 1, anilistId: 1001, nextEpisodeNumber: 3, nextEpisodeAt: iso(-HOUR) })],
      new Map([dueAnswer(1001, 4)]),
    );

    const result = await service.run(NOW);

    expect(result.changed).toBe(1);
    expect(result.unchanged).toBe(0);
    expect(series.airingWrites).toEqual([
      {
        id: 1,
        airing: {
          airingStatus: 'RELEASING',
          nextEpisodeNumber: 4,
          nextEpisodeAt: iso(+24 * HOUR),
        },
      },
    ]);
  });

  it('never writes when AniList answers exactly what the columns already say', async () => {
    // A candidate with unknown state whose payload still names no future episode: the derived trio
    // equals the persisted nulls, so the run confirms the state without touching the row.
    const answer = media({ anilistId: 1001, airDates: {} });
    const { service, series } = harness(
      [seriesRow({ id: 1, anilistId: 1001, airingStatus: 'RELEASING' })],
      new Map([[1001, answer]]),
    );

    const result = await service.run(NOW);

    expect(result.scanned).toBe(1);
    expect(result.changed).toBe(0);
    expect(result.unchanged).toBe(1);
    expect(series.airingWrites).toEqual([]);
  });

  it('answers changed: 0 on a second consecutive run over the same AniList payload', async () => {
    const { service, series } = harness(
      [seriesRow({ id: 1, anilistId: 1001, nextEpisodeNumber: 3, nextEpisodeAt: iso(-HOUR) })],
      new Map([dueAnswer(1001, 4)]),
    );

    const first = await service.run(NOW);
    const second = await service.run(NOW);

    expect(first.changed).toBe(1);
    // The first run wrote episode 4 one day ahead, so the second one is not even a candidate: the
    // cost rule, not a rewrite, is what keeps the repeat cheap.
    expect(second.changed).toBe(0);
    expect(second.scanned).toBe(0);
    expect(second.skipped).toBe(1);
    expect(series.airingWrites).toHaveLength(1);
  });

  it('answers changed: 0 on a second run that asks again and gets the same payload', async () => {
    // A series with unknown state stays a candidate after the refresh, so the second run really does
    // ask AniList again, gets the same trio back and must not write: here `unchanged`, not the cost
    // rule, is what keeps the repeat free of a write.
    const { service, series } = harness(
      [seriesRow({ id: 1, anilistId: 1001 })],
      new Map([[1001, media({ anilistId: 1001, airDates: {} })]]),
    );

    const first = await service.run(NOW);
    const second = await service.run(NOW);

    expect(first).toMatchObject({ scanned: 1, changed: 0, unchanged: 1 });
    expect(second).toMatchObject({ scanned: 1, changed: 0, unchanged: 1 });
    expect(series.airingWrites).toEqual([]);
  });

  it('records a missing entry and a failed call as failures without stopping the sweep', async () => {
    const { service, aniList } = harness(
      [
        seriesRow({ id: 1, anilistId: 1001 }),
        seriesRow({ id: 2, anilistId: 1002 }),
        seriesRow({ id: 3, anilistId: 1003 }),
      ],
      new Map<number, AnimeMetadata | null | Error>([
        [1001, null],
        [1002, new Error('AniList answered 502')],
        [1003, media({ anilistId: 1003 })],
      ]),
    );

    const result = await service.run(NOW);

    expect(result.scanned).toBe(3);
    expect(result.failed).toEqual([
      { seriesId: 1, reason: 'metadata_missing' },
      { seriesId: 2, reason: 'metadata_unavailable' },
    ]);
    expect(aniList.asked).toEqual([1001, 1002, 1003]);
    expect(result.changed + result.unchanged).toBe(1);
  });
});

describe('AiringScanService — due', () => {
  it('reports aired episodes without a file and ignores fetched and unaired ones', async () => {
    const episodes = new Map<number, Episode[]>([
      [
        1,
        [
          episodeRow({ id: 11, seriesId: 1, number: 1, airDate: iso(-3 * HOUR), hasFile: true }),
          episodeRow({ id: 12, seriesId: 1, number: 2, airDate: iso(-2 * HOUR), hasFile: false }),
          episodeRow({ id: 13, seriesId: 1, number: 4, airDate: iso(+5 * HOUR), hasFile: false }),
        ],
      ],
    ]);
    const { service } = harness(
      [seriesRow({ id: 1, anilistId: 1001, nextEpisodeNumber: 4, nextEpisodeAt: iso(-HOUR) })],
      new Map([
        [
          1001,
          media({
            anilistId: 1001,
            airDates: { 4: iso(+5 * HOUR), 5: iso(+48 * HOUR) },
          }),
        ],
      ]),
      episodes,
    );

    const result = await service.run(NOW);

    expect(result.due).toEqual([{ seriesId: 1, episode: 2 }]);
  });

  it('reports due episodes of every candidate, ordered by series id then episode number', async () => {
    const episodes = new Map<number, Episode[]>([
      [
        7,
        [
          episodeRow({ id: 21, seriesId: 7, number: 2, airDate: iso(-2 * HOUR) }),
          episodeRow({ id: 20, seriesId: 7, number: 1, airDate: iso(-3 * HOUR) }),
        ],
      ],
      [3, [episodeRow({ id: 22, seriesId: 3, number: 1, airDate: iso(-3 * HOUR) })]],
    ]);
    const { service } = harness(
      [seriesRow({ id: 7, anilistId: 1007 }), seriesRow({ id: 3, anilistId: 1003 })],
      new Map([
        [1003, media({ anilistId: 1003 })],
        [1007, media({ anilistId: 1007 })],
      ]),
      episodes,
    );

    const result = await service.run(NOW);

    expect(result.due).toEqual([
      { seriesId: 3, episode: 1 },
      { seriesId: 7, episode: 1 },
      { seriesId: 7, episode: 2 },
    ]);
  });

  it('skips an episode the user unmonitored even on a monitored series (T45)', async () => {
    const episodes = new Map<number, Episode[]>([
      [
        1,
        [
          episodeRow({
            id: 41,
            seriesId: 1,
            number: 1,
            airDate: iso(-3 * HOUR),
            monitored: false,
          }),
          episodeRow({ id: 42, seriesId: 1, number: 2, airDate: iso(-2 * HOUR) }),
        ],
      ],
    ]);
    const { service } = harness(
      [seriesRow({ id: 1, anilistId: 1001, nextEpisodeNumber: 3, nextEpisodeAt: iso(-HOUR) })],
      new Map([[1001, media({ anilistId: 1001 })]]),
      episodes,
    );

    const result = await service.run(NOW);

    expect(result.due).toEqual([{ seriesId: 1, episode: 2 }]);
  });

  it('answers an empty due list when the candidate is not monitored', async () => {
    const episodes = new Map<number, Episode[]>([
      [1, [episodeRow({ id: 31, seriesId: 1, number: 1, airDate: iso(-3 * HOUR) })]],
    ]);
    const { service } = harness(
      [seriesRow({ id: 1, anilistId: 1001, monitored: false })],
      new Map([[1001, media({ anilistId: 1001 })]]),
      episodes,
    );

    const result = await service.run(NOW);

    expect(result.due).toEqual([]);
  });

  it('owes the aired episodes of a releasing season that materialised no rows', async () => {
    // AniList does not know how many episodes the season has, so the add created no row at all: the
    // derive list is the only place the episode that aired last night can come from.
    const { service } = harness(
      [
        seriesRow({
          id: 1,
          anilistId: 1001,
          episodesTotal: null,
          nextEpisodeNumber: 4,
          nextEpisodeAt: iso(-HOUR),
        }),
      ],
      new Map([
        [
          1001,
          media({
            anilistId: 1001,
            episodesTotal: null,
            airDates: {
              1: iso(-14 * 24 * HOUR),
              2: iso(-7 * 24 * HOUR),
              3: iso(-2 * HOUR),
              4: iso(+5 * 24 * HOUR),
            },
          }),
        ],
      ]),
    );

    const result = await service.run(NOW);

    expect(result.due).toEqual([
      { seriesId: 1, episode: 1 },
      { seriesId: 1, episode: 2 },
      { seriesId: 1, episode: 3 },
    ]);
  });

  it('never invents a due episode for a season with a known count', async () => {
    // The count is authoritative: the rows that exist are the list, and a schedule entry neither
    // adds an episode nor makes an unmaterialised one due.
    const { service } = harness(
      [seriesRow({ id: 1, anilistId: 1001, nextEpisodeNumber: 4, nextEpisodeAt: iso(-HOUR) })],
      new Map([
        [
          1001,
          media({ anilistId: 1001, airDates: { 1: iso(-14 * 24 * HOUR), 4: iso(+5 * 24 * HOUR) } }),
        ],
      ]),
    );

    const result = await service.run(NOW);

    expect(result.due).toEqual([]);
  });
});

describe('AiringScanService — automatic download (T10.5)', () => {
  it('merges the policy report into the answer and hands it the refreshed rows', async () => {
    const auto: AiringGrabResultDto = {
      grabbed: [{ seriesId: 1, episode: 2, releaseId: 9, queueId: 'queue-9' }],
      grabFailed: [{ seriesId: 1, episode: 3, reason: 'no_release' }],
      skippedAuto: { autoDownloadOff: 1, inFlight: 2, retry: 0, capped: 0 },
    };
    const episodes = new Map<number, Episode[]>([
      [1, [episodeRow({ id: 11, seriesId: 1, number: 2, airDate: iso(-3 * HOUR) })]],
    ]);
    const { service, autoGrab } = harness(
      [seriesRow({ id: 1, anilistId: 1001, nextEpisodeNumber: 3, nextEpisodeAt: iso(-HOUR) })],
      new Map([[1001, media({ anilistId: 1001, airDates: {} })]]),
      episodes,
      auto,
    );

    const result = await service.run(NOW);

    expect(autoGrab).toHaveBeenCalledTimes(1);
    expect(autoGrab).toHaveBeenCalledWith({
      refreshed: [
        {
          series: expect.objectContaining({ id: 1 }),
          airing: { airingStatus: 'RELEASING', nextEpisodeNumber: null, nextEpisodeAt: null },
        },
      ],
      due: [{ seriesId: 1, episode: 2 }],
      now: NOW,
    });
    expect(result.grabbed).toEqual(auto.grabbed);
    expect(result.grabFailed).toEqual(auto.grabFailed);
    expect(result.skippedAuto).toEqual(auto.skippedAuto);
    expect(result.due).toEqual([{ seriesId: 1, episode: 2 }]);
  });
});

describe('AiringModule — the routes', () => {
  let app: NestExpressApplication | undefined;

  afterEach(async () => {
    if (app !== undefined) await app.close();
    app = undefined;
  });

  /** Boots only the two controllers and the service, with the fake ports behind their real tokens. */
  const boot = async (
    rows: Series[],
    answers: Map<number, AnimeMetadata | null | Error>,
    episodes: Map<number, Episode[]> = new Map(),
    auto: AiringGrabResultDto | Error = EMPTY_AUTO,
  ): Promise<NestExpressApplication> => {
    const context = harness(rows, answers, episodes, auto instanceof Error ? EMPTY_AUTO : auto);
    if (auto instanceof Error) context.autoGrab.mockRejectedValue(auto);
    const moduleRef = await Test.createTestingModule({
      controllers: [AiringController, AiringSubscriber],
      providers: [
        AiringScanService,
        { provide: SERIES_REPOSITORY, useValue: context.series },
        { provide: EPISODE_REPOSITORY, useValue: context.episodes },
        { provide: ANILIST_CLIENT, useValue: context.aniList },
        { provide: AiringGrabService, useValue: { autoGrab: context.autoGrab } },
        {
          provide: DeliveryVerifier,
          useValue: new DeliveryVerifier({
            hubUrl: 'http://127.0.0.1:8095',
            subscriberSecret: '',
            strict: false,
          }),
        },
      ],
    }).compile();

    const booted = moduleRef.createNestApplication<NestExpressApplication>();
    await booted.init();
    app = booted;
    return booted;
  };

  // Absolute dates on purpose: the route and the subscriber call `run()` with the real clock, so a
  // fixture relative to `NOW` would only be due while the suite happens to run after it.
  const routeRows = (): Series[] => [
    seriesRow({
      id: 1,
      anilistId: 1001,
      nextEpisodeNumber: 3,
      nextEpisodeAt: '2020-01-01T00:00:00.000Z',
    }),
  ];
  const routeAnswers = (): Map<number, AnimeMetadata | null | Error> =>
    new Map([[1001, media({ anilistId: 1001, airDates: { 4: '2099-01-01T00:00:00.000Z' } })]]);
  const dueEpisodes = (): Map<number, Episode[]> =>
    new Map([
      [
        1,
        [
          episodeRow({
            id: 11,
            seriesId: 1,
            number: 3,
            airDate: '2020-01-01T00:00:00.000Z',
            hasFile: false,
          }),
        ],
      ],
    ]);

  it('answers 200 with the nine fields on POST /api/v1/airing/scan', async () => {
    const booted = await boot(routeRows(), routeAnswers(), dueEpisodes());

    const response = await request(booted.getHttpServer()).post('/api/v1/airing/scan').send();

    expect(response.status).toBe(200);
    expect(Object.keys(response.body).sort()).toEqual([
      'changed',
      'due',
      'failed',
      'grabFailed',
      'grabbed',
      'scanned',
      'skipped',
      'skippedAuto',
      'unchanged',
    ]);
    expect(response.body).toMatchObject({
      scanned: 1,
      changed: 1,
      unchanged: 0,
      skipped: 0,
      failed: [],
    });
    expect(response.body.due).toEqual([{ seriesId: 1, episode: 3 }]);
  });

  it('answers 200 with the same summary when the hub delivers airing.scan', async () => {
    const booted = await boot(routeRows(), routeAnswers());

    const response = await request(booted.getHttpServer())
      .post('/api/v1/events/airing.scan')
      .set('X-Event-Hub-Event', '42')
      .send({ reason: 'schedule' });

    // 200 even though this payload has nothing to report: the hub retries any non-2xx forever and
    // the delivery itself worked.
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ scanned: 1, changed: 1, failed: [] });
  });

  it('rejects a delivery with no hub event header', async () => {
    const booted = await boot(routeRows(), routeAnswers());

    const response = await request(booted.getHttpServer())
      .post('/api/v1/events/airing.scan')
      .send({ reason: 'schedule' });

    expect(response.status).toBe(400);
  });

  it('still answers 200 with the refresh report when the download policy throws', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const booted = await boot(
      routeRows(),
      routeAnswers(),
      dueEpisodes(),
      new Error('the policy has a bug'),
    );

    const response = await request(booted.getHttpServer()).post('/api/v1/airing/scan').send();

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      scanned: 1,
      changed: 1,
      due: [{ seriesId: 1, episode: 3 }],
      failed: [],
      grabbed: [],
      grabFailed: [],
      skippedAuto: { autoDownloadOff: 0, inFlight: 0, retry: 0, capped: 0 },
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('automatic download'));
    warn.mockRestore();
  });
});

describe('AiringScanService — the genres/studios/score backfill', () => {
  // `description` rides the same write (the synopsis is part of the appearance block the TV page
  // reads), so the expected facts object carries it too: `null` means "this payload had none".
  const FACTS = {
    genres: ['Drama', 'Romance'],
    studios: ['Troyca'],
    averageScore: 79,
    description: null,
  };

  it('fills genres, studios and average_score from the payload the scan already asked for', async () => {
    const answer = media({ anilistId: 1001, ...FACTS, airDates: {} });
    const { service, series } = harness(
      [seriesRow({ id: 1, anilistId: 1001, genres: [], studios: [], averageScore: null })],
      new Map([[1001, answer]]),
    );

    await service.run(NOW);

    expect(series.metadataWrites).toEqual([{ id: 1, facts: FACTS }]);
    expect(series.rows[0]).toMatchObject(FACTS);
  });

  it('never clears a stored value when AniList answers nothing', async () => {
    const stored = {
      genres: ['Drama'],
      studios: ['Troyca'],
      averageScore: 79,
    };
    const { service, series } = harness(
      [seriesRow({ id: 1, anilistId: 1001, ...stored })],
      // An entry that lost its genres, and one nobody rated: both must leave the columns alone.
      new Map([[1001, media({ anilistId: 1001, genres: [], studios: [], averageScore: null })]]),
    );

    await service.run(NOW);

    expect(series.metadataWrites).toEqual([
      { id: 1, facts: { genres: [], studios: [], averageScore: null, description: null } },
    ]);
    expect(series.rows[0]).toMatchObject(stored);
  });
});
