import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { SeriesRepository } from '../db/ports.js';
import type {
  DescriptionTranslation,
  NewSeries,
  Series,
  SeriesFilter,
  SeriesMetadataFacts,
  SeriesUpdate,
} from '../db/types.js';
import { AniListUnavailableError } from '../metadata/index.js';
import type { AnimeMetadata } from '../metadata/index.js';
import { EpisodeListEnricher } from '../progress/episode-list.enricher.js';
import { SeriesController } from './series.controller.js';
import type { SeriesRefreshDto } from './series.refresh.dto.js';
import {
  DEFAULT_REFRESH_LIMIT,
  MAX_REFRESH_LIMIT,
  SeriesRefreshService,
} from './series.refresh.js';
import { SeriesScoringService } from './series.scoring.js';
import { SeriesService } from './series.service.js';
import { ANILIST_CLIENT } from './series.providers.js';
import type { AniListPort } from './series.providers.js';
import type { TranslatorPort } from './series.translation.js';

/**
 * The metadata refresh: one series on demand, and the status-agnostic batch backfill.
 *
 * The fake repository below is not a spy — it re-implements the *semantics* of the two additive
 * writes (`updateBannerImage` never clears with `null`, `updateMetadata` never clears with an empty
 * answer) and of the candidate predicate (`banner_image IS NULL` or empty `genres`, any status), so
 * the assertions here are about the behaviour the SQL repository owns. That is what makes
 * "idempotent" and "additive" testable without a database, and the same rules are pinned against
 * real SQLite in `db/repositories/series.repository.spec.ts`.
 */

const media = (overrides: Partial<AnimeMetadata> = {}): AnimeMetadata => ({
  anilistId: 1000,
  malId: null,
  titleRomaji: 'Refresh Me',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2020,
  episodesTotal: 12,
  status: 'FINISHED',
  coverImage: null,
  bannerImage: null,
  genres: [],
  studios: [],
  averageScore: null,
  description: null,
  airDates: {},
  relations: [],
  ...overrides,
});

const seriesRow = (overrides: Partial<Series> = {}): Series => ({
  id: 1,
  anilistId: 1000,
  malId: null,
  titleRomaji: 'Refresh Me',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2020,
  episodesTotal: 12,
  rootFolder: '/animes/Refresh Me',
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
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  ...overrides,
});

/** A series whose stored appearance is complete, for the negative cases. */
const complete = (overrides: Partial<Series> = {}): Series =>
  seriesRow({
    bannerImage: 'https://img.example/banner.jpg',
    genres: ['Action'],
    studios: ['Studio X'],
    averageScore: 80,
    description: 'Already stored.',
    descriptionPt: 'Já armazenado.',
    descriptionTranslatedAt: '2026-11-15T00:00:00.000Z',
    ...overrides,
  });

/**
 * In-memory `SeriesRepository` with the SQL repository's additive rules.
 *
 * `writes` counts every mutating call, so "a second run writes nothing" is asserted on the port,
 * not inferred from the returned counters.
 */
class FakeSeriesRepository implements SeriesRepository {
  readonly rows: Series[];
  writes: { banner: number; metadata: number; translation: number } = {
    banner: 0,
    metadata: 0,
    translation: 0,
  };
  lastLimit: number | null = null;

  constructor(rows: Series[]) {
    this.rows = rows.map((row) => ({ ...row }));
  }

  /**
   * Reads answer a copy, exactly like `mapSeries` does on a freshly read row. Without the copy the
   * "before" the service holds and the "after" it reads back would be the same object, and the diff
   * that proves the write happened would always be empty.
   */
  private snapshot(row: Series): Series {
    return {
      ...row,
      synonyms: [...row.synonyms],
      genres: [...(row.genres ?? [])],
      studios: [...(row.studios ?? [])],
    };
  }

  private find(predicate: (row: Series) => boolean): Series | null {
    const row = this.rows.find(predicate);
    return row === undefined ? null : this.snapshot(row);
  }

  async list(filter: SeriesFilter = {}): Promise<Series[]> {
    return this.rows
      .filter((row) => filter.monitored === undefined || row.monitored === filter.monitored)
      .map((row) => this.snapshot(row));
  }

  async findById(id: number): Promise<Series | null> {
    return this.find((row) => row.id === id);
  }

  async findByAnilistId(anilistId: number): Promise<Series | null> {
    return this.find((row) => row.anilistId === anilistId);
  }

  async searchTitles(): Promise<Series[]> {
    return [];
  }

  async create(input: NewSeries): Promise<Series> {
    const created = seriesRow({ id: this.rows.length + 1, anilistId: input.anilistId });
    this.rows.push(created);
    return created;
  }

  async update(id: number, patch: SeriesUpdate): Promise<Series | null> {
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined) return null;
    if (patch.titleRomaji !== undefined) row.titleRomaji = patch.titleRomaji;
    return this.snapshot(row);
  }

  async updateAiring(): Promise<Series | null> {
    return null;
  }

  /** Overwrites — but only when AniList actually answered a banner (the service's rule). */
  async updateBannerImage(id: number, bannerImage: string | null): Promise<Series | null> {
    this.writes.banner += 1;
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined) return null;
    row.bannerImage = bannerImage;
    return this.snapshot(row);
  }

  /** Additive, exactly like `KnexSeriesRepository.updateMetadata`. */
  async updateMetadata(id: number, facts: SeriesMetadataFacts): Promise<Series | null> {
    this.writes.metadata += 1;
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined) return null;
    if (facts.genres.length > 0) row.genres = [...facts.genres];
    if (facts.studios.length > 0) row.studios = [...facts.studios];
    if (facts.averageScore !== null) row.averageScore = facts.averageScore;
    if (facts.description !== undefined && facts.description !== null && facts.description !== '') {
      row.description = facts.description;
    }
    return this.snapshot(row);
  }

  /** Non-additive, exactly like `KnexSeriesRepository.updateDescriptionTranslation` (T41). */
  async updateDescriptionTranslation(
    id: number,
    translation: DescriptionTranslation,
  ): Promise<Series | null> {
    this.writes.translation += 1;
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined) return null;
    row.descriptionPt = translation.descriptionPt;
    row.descriptionTranslatedAt = translation.translatedAt;
    return this.snapshot(row);
  }

  /** The real predicate: no banner, no genres, or an untranslated synopsis (T41), any status. */
  async listNeedingMetadata(limit: number): Promise<Series[]> {
    this.lastLimit = limit;
    return this.rows
      .filter(needsMetadata)
      .slice()
      .sort((left, right) => left.id - right.id)
      .slice(0, limit)
      .map((row) => this.snapshot(row));
  }

  async countNeedingMetadata(): Promise<number> {
    return this.rows.filter(needsMetadata).length;
  }

  async delete(): Promise<boolean> {
    return false;
  }

  async count(): Promise<number> {
    return this.rows.length;
  }
}

/** `banner_image IS NULL` or empty genres or an original synopsis with no pt-BR yet (T41). */
const needsMetadata = (row: Series): boolean =>
  row.bannerImage === null ||
  (row.genres ?? []).length === 0 ||
  ((row.description ?? '').trim() !== '' && (row.descriptionPt ?? '') === '');

/** Answers per AniList id; an `Error` answer is thrown, which is how the client reports an outage. */
class FakeAniList implements AniListPort {
  readonly asked: number[] = [];

  constructor(private readonly answers: Map<number, AnimeMetadata | null | Error>) {}

  async getById(id: number): Promise<AnimeMetadata | null> {
    this.asked.push(id);
    const answer = this.answers.get(id);
    if (answer instanceof Error) throw answer;
    return answer ?? null;
  }

  async search(): Promise<AnimeMetadata[]> {
    return [];
  }

  async season(): Promise<AnimeMetadata[]> {
    return [];
  }
}

/** Records every synopsis handed to it; `answer` models a working, refusing or broken translator. */
class FakeTranslator implements TranslatorPort {
  readonly calls: string[] = [];

  constructor(private readonly answer: string | null | Error = 'Sinopse traduzida.') {}

  async translate(text: string): Promise<string | null> {
    this.calls.push(text);
    if (this.answer instanceof Error) throw this.answer;
    return this.answer;
  }
}

const harness = (
  rows: Series[],
  answers: Map<number, AnimeMetadata | null | Error>,
  translator: TranslatorPort | null = null,
): {
  service: SeriesRefreshService;
  repo: FakeSeriesRepository;
  aniList: FakeAniList;
} => {
  const repo = new FakeSeriesRepository(rows);
  const aniList = new FakeAniList(answers);
  return { service: new SeriesRefreshService(repo, aniList, translator), repo, aniList };
};

describe('SeriesRefreshService.refresh — one series, additively', () => {
  it('fills banner, genres, studios, score and synopsis and answers the stored series', async () => {
    const { service, repo } = harness(
      [seriesRow({ id: 2, anilistId: 1000, airingStatus: 'FINISHED' })],
      new Map([
        [
          1000,
          media({
            anilistId: 1000,
            bannerImage: 'https://img.example/banner-2.jpg',
            genres: ['Action', 'Drama'],
            studios: ['LIDENFILMS'],
            averageScore: 77,
            description: 'A synopsis.',
          }),
        ],
      ]),
    );

    const result: SeriesRefreshDto = await service.refresh(2);

    expect(result.changed).toEqual([
      'bannerImage',
      'genres',
      'studios',
      'averageScore',
      'description',
    ]);
    // No translator was injected, so the pt-BR column keeps its `null` and is reported as such.
    expect(result.unchanged).toEqual(['descriptionPt']);
    expect(result.series).toMatchObject({
      id: 2,
      bannerImage: 'https://img.example/banner-2.jpg',
      genres: ['Action', 'Drama'],
      studios: ['LIDENFILMS'],
      averageScore: 77,
      description: 'A synopsis.',
    });
    expect(await repo.findById(2)).toMatchObject({
      bannerImage: 'https://img.example/banner-2.jpg',
      genres: ['Action', 'Drama'],
    });
  });

  it('never erases a stored banner, genres, score or synopsis with an empty AniList answer', async () => {
    const { service, repo } = harness(
      [complete({ id: 3, anilistId: 101573 })],
      new Map([
        [
          101573,
          media({
            anilistId: 101573,
            // AniList lost every appearance field: the row must keep what it already has.
            bannerImage: null,
            genres: [],
            studios: [],
            averageScore: null,
            description: null,
          }),
        ],
      ]),
    );

    const result = await service.refresh(3);

    expect(result.changed).toEqual([]);
    expect(result.unchanged).toEqual([
      'bannerImage',
      'genres',
      'studios',
      'averageScore',
      'description',
      'descriptionPt',
    ]);
    expect(await repo.findById(3)).toMatchObject({
      bannerImage: 'https://img.example/banner.jpg',
      genres: ['Action'],
      studios: ['Studio X'],
      averageScore: 80,
      description: 'Already stored.',
    });
  });

  it('replaces a stored banner when AniList answers a different one', async () => {
    const { service } = harness(
      [complete({ id: 4, anilistId: 249, bannerImage: 'https://img.example/old.jpg' })],
      new Map([
        [
          249,
          media({ anilistId: 249, bannerImage: 'https://img.example/new.jpg', genres: ['Action'] }),
        ],
      ]),
    );

    const result = await service.refresh(4);

    expect(result.changed).toEqual(['bannerImage']);
    expect(result.series.bannerImage).toBe('https://img.example/new.jpg');
  });

  it('answers 404 not_found for an unknown series id, without asking AniList', async () => {
    const { service, aniList } = harness([], new Map());

    await expect(service.refresh(999)).rejects.toMatchObject({
      response: { error: 'not_found' },
      status: 404,
    });
    expect(aniList.asked).toEqual([]);
  });

  it('answers 404 anilist_not_found when AniList no longer carries the entry', async () => {
    const { service } = harness(
      [seriesRow({ id: 5, anilistId: 424242 })],
      new Map([[424242, null]]),
    );

    await expect(service.refresh(5)).rejects.toMatchObject({
      response: { error: 'anilist_not_found' },
      status: 404,
    });
  });

  it('answers 503 anilist_unavailable when the AniList call fails', async () => {
    const { service } = harness(
      [seriesRow({ id: 6, anilistId: 877 })],
      new Map([[877, new AniListUnavailableError('AniList is down')]]),
    );

    await expect(service.refresh(6)).rejects.toMatchObject({
      response: { error: 'anilist_unavailable' },
      status: 503,
    });
  });
});

describe('SeriesRefreshService.backfill — the status-agnostic sweep', () => {
  it('walks series of every airing status, not only RELEASING', async () => {
    const rows = [
      seriesRow({ id: 1, anilistId: 1001, airingStatus: 'FINISHED' }),
      seriesRow({ id: 2, anilistId: 1002, airingStatus: 'RELEASING' }),
      seriesRow({ id: 3, anilistId: 1003, airingStatus: 'NOT_YET_RELEASED' }),
      seriesRow({ id: 4, anilistId: 1004, airingStatus: 'CANCELLED' }),
      seriesRow({ id: 5, anilistId: 1005, airingStatus: null }),
    ];
    const answers = new Map<number, AnimeMetadata>(
      rows.map((row) => [
        row.anilistId,
        media({
          anilistId: row.anilistId,
          bannerImage: 'https://img.example/b.jpg',
          genres: ['Action'],
        }),
      ]),
    );
    const { service, aniList } = harness(rows, answers);

    const result = await service.backfill();

    expect(result.scanned).toBe(5);
    expect(result.updated).toBe(5);
    expect(result.unchanged).toBe(0);
    // The scan this replaces would only have asked about id 2; the backfill asked about all five.
    expect(aniList.asked).toEqual([1001, 1002, 1003, 1004, 1005]);
    expect(result.refreshed.map((entry) => entry.seriesId)).toEqual([1, 2, 3, 4, 5]);
  });

  it('leaves a complete series alone and reports it as remaining: 0', async () => {
    const { service, aniList } = harness(
      [complete({ id: 1, anilistId: 1001 }), complete({ id: 2, anilistId: 1002 })],
      new Map(),
    );

    const result = await service.backfill();

    expect(result.scanned).toBe(0);
    expect(result.remaining).toBe(0);
    expect(aniList.asked).toEqual([]);
  });

  it('defaults to a limit of 10 and passes an explicit limit through', async () => {
    const rows = Array.from({ length: 12 }, (_unused, index) =>
      seriesRow({ id: index + 1, anilistId: 2000 + index }),
    );
    const answers = new Map<number, AnimeMetadata>(
      rows.map((row) => [
        row.anilistId,
        media({
          anilistId: row.anilistId,
          genres: ['Action'],
          bannerImage: 'https://img.example/b.jpg',
        }),
      ]),
    );

    const first = harness(rows, answers);
    const withDefault = await first.service.backfill();
    expect(first.repo.lastLimit).toBe(DEFAULT_REFRESH_LIMIT);
    expect(withDefault.scanned).toBe(10);
    expect(withDefault.remaining).toBe(2);

    const second = harness(rows, answers);
    const withLimit = await second.service.backfill(2);
    expect(second.repo.lastLimit).toBe(2);
    expect(withLimit.scanned).toBe(2);
    expect(withLimit.remaining).toBe(10);
  });

  it('clamps a limit above the batch cap', async () => {
    const { service, repo } = harness([seriesRow({ id: 1, anilistId: 1001 })], new Map());

    await service.backfill(500);

    expect(repo.lastLimit).toBe(MAX_REFRESH_LIMIT);
  });

  it('is idempotent: a second run writes nothing and reports every series as unchanged', async () => {
    const rows = [seriesRow({ id: 1, anilistId: 1001 }), seriesRow({ id: 2, anilistId: 1002 })];
    const answers = new Map<number, AnimeMetadata>([
      [
        1001,
        media({
          anilistId: 1001,
          bannerImage: 'https://img.example/1.jpg',
          genres: ['Action'],
          averageScore: 70,
        }),
      ],
      [
        1002,
        media({
          anilistId: 1002,
          bannerImage: 'https://img.example/2.jpg',
          genres: ['Drama'],
          averageScore: 60,
        }),
      ],
    ]);
    const { service, repo } = harness(rows, answers);

    const first = await service.backfill();
    expect(first.updated).toBe(2);
    const writesAfterFirst = { ...repo.writes };

    const second = await service.backfill();

    expect(second.scanned).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.unchanged).toBe(0);
    expect(second.remaining).toBe(0);
    // Nothing was even asked a second time: the work list is empty once the rows are complete.
    expect(repo.writes).toEqual(writesAfterFirst);

    // A forced pass over an already complete row is one identical UPDATE and no field change: the
    // additivity rule lives in the repository, so the service never pre-judges the payload — the
    // promise here is "the row does not move", not "no UPDATE is issued".
    const third = await service.refresh(1);
    expect(third.changed).toEqual([]);
    expect(repo.writes.banner).toBe(writesAfterFirst.banner);
    expect(repo.writes.metadata).toBe(writesAfterFirst.metadata + 1);
    expect(await repo.findById(1)).toMatchObject({
      bannerImage: 'https://img.example/1.jpg',
      genres: ['Action'],
      averageScore: 70,
    });
  });

  it('reports one unreachable series without aborting the others', async () => {
    const rows = [
      seriesRow({ id: 1, anilistId: 1001 }),
      seriesRow({ id: 2, anilistId: 1002 }),
      seriesRow({ id: 3, anilistId: 1003 }),
    ];
    const answers = new Map<number, AnimeMetadata | null | Error>([
      [1001, new AniListUnavailableError('429 too many requests')],
      [1002, null],
      [
        1003,
        media({ anilistId: 1003, bannerImage: 'https://img.example/3.jpg', genres: ['Action'] }),
      ],
    ]);
    const { service } = harness(rows, answers);

    const result = await service.backfill();

    expect(result.failed).toEqual([
      { seriesId: 1, reason: 'metadata_unavailable' },
      { seriesId: 2, reason: 'metadata_missing' },
    ]);
    expect(result.updated).toBe(1);
    expect(result.refreshed).toEqual([{ seriesId: 3, changed: ['bannerImage', 'genres'] }]);
    expect(result.remaining).toBe(2);
  });
});

describe('SeriesRefreshService — the pt-BR synopsis (T41)', () => {
  it('translates the original and stores the pair, answering descriptionPt', async () => {
    const translator = new FakeTranslator('Sequência de Tokyo Revengers.');
    const { service, repo } = harness(
      [seriesRow({ id: 1, anilistId: 1000 })],
      new Map([
        [
          1000,
          media({
            anilistId: 1000,
            genres: ['Action'],
            description: 'Sequel to Tokyo Revengers.',
          }),
        ],
      ]),
      translator,
    );

    const result = await service.refresh(1);

    expect(translator.calls).toEqual(['Sequel to Tokyo Revengers.']);
    expect(result.series).toMatchObject({
      description: 'Sequel to Tokyo Revengers.',
      descriptionPt: 'Sequência de Tokyo Revengers.',
    });
    expect(result.changed).toContain('descriptionPt');
    expect(await repo.findById(1)).toMatchObject({
      descriptionPt: 'Sequência de Tokyo Revengers.',
    });
  });

  it('does not re-translate an unchanged synopsis that already has its translation', async () => {
    const translator = new FakeTranslator();
    const { service } = harness(
      [complete({ id: 2, anilistId: 1001 })],
      new Map([[1001, media({ anilistId: 1001, description: 'Already stored.' })]]),
      translator,
    );

    const result = await service.refresh(2);

    expect(translator.calls).toEqual([]);
    expect(result.changed).toEqual([]);
    expect(result.series.descriptionPt).toBe('Já armazenado.');
  });

  it('re-translates when the original synopsis changed', async () => {
    const translator = new FakeTranslator('Nova sinopse.');
    const { service } = harness(
      [
        complete({
          id: 3,
          anilistId: 1002,
          description: 'Old synopsis.',
          descriptionPt: 'Sinopse antiga.',
        }),
      ],
      new Map([[1002, media({ anilistId: 1002, description: 'New synopsis.' })]]),
      translator,
    );

    const result = await service.refresh(3);

    expect(translator.calls).toEqual(['New synopsis.']);
    expect(result.series).toMatchObject({
      description: 'New synopsis.',
      descriptionPt: 'Nova sinopse.',
    });
  });

  it('clears a stale translation and keeps the original when the translator fails', async () => {
    const translator = new FakeTranslator(null);
    const { service } = harness(
      [
        complete({
          id: 4,
          anilistId: 1003,
          description: 'Old synopsis.',
          descriptionPt: 'Sinopse antiga.',
        }),
      ],
      new Map([[1003, media({ anilistId: 1003, description: 'New synopsis.' })]]),
      translator,
    );

    const result = await service.refresh(4);

    expect(translator.calls).toEqual(['New synopsis.']);
    expect(result.series).toMatchObject({
      description: 'New synopsis.',
      descriptionPt: null,
    });
  });

  it('never fails the refresh when the translator throws', async () => {
    const translator = new FakeTranslator(new Error('translator down'));
    const { service } = harness(
      [seriesRow({ id: 5, anilistId: 1004 })],
      new Map([[1004, media({ anilistId: 1004, description: 'A synopsis.' })]]),
      translator,
    );

    const result = await service.refresh(5);

    expect(result.series).toMatchObject({ description: 'A synopsis.', descriptionPt: null });
  });

  it('keeps a complete row out of the batch work list once its synopsis is translated', async () => {
    const translator = new FakeTranslator('Sinopse.');
    const { service, repo } = harness(
      [
        seriesRow({
          id: 6,
          anilistId: 1005,
          bannerImage: 'https://img.example/6.jpg',
          genres: ['Action'],
          description: 'Synopsis.',
        }),
      ],
      new Map([[1005, media({ anilistId: 1005, description: 'Synopsis.' })]]),
      translator,
    );

    const first = await service.backfill();
    const second = await service.backfill();

    expect(first.updated).toBe(1);
    expect(second.scanned).toBe(0);
    expect(second.remaining).toBe(0);
    expect(repo.writes.translation).toBe(1);
    expect(translator.calls).toEqual(['Synopsis.']);
  });
});

describe('the refresh routes', () => {
  let app: NestExpressApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  /** Boots only `SeriesController`; the refresh service is the only provider the routes exercise. */
  const boot = async (
    rows: Series[],
    answers: Map<number, AnimeMetadata | null | Error>,
  ): Promise<{ app: NestExpressApplication; repo: FakeSeriesRepository }> => {
    const context = harness(rows, answers);
    const moduleRef = await Test.createTestingModule({
      controllers: [SeriesController],
      providers: [
        SeriesRefreshService,
        { provide: SERIES_REPOSITORY, useValue: context.repo },
        { provide: ANILIST_CLIENT, useValue: context.aniList },
        { provide: SeriesService, useValue: {} },
        { provide: SeriesScoringService, useValue: {} },
        { provide: EpisodeListEnricher, useValue: {} },
      ],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    await app.init();
    return { app, repo: context.repo };
  };

  it('POST /api/v1/series/2/refresh answers 200 with the stored banner', async () => {
    const { app: server } = await boot(
      [seriesRow({ id: 2, anilistId: 178083, airingStatus: 'RELEASING' })],
      new Map([
        [
          178083,
          media({
            anilistId: 178083,
            bannerImage: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/178083.jpg',
            genres: ['Action', 'Drama'],
            studios: ['LIDENFILMS'],
            averageScore: 77,
          }),
        ],
      ]),
    );

    const response = await request(server.getHttpServer())
      .post('/api/v1/series/2/refresh')
      .expect(200);

    expect(response.body.series).toMatchObject({
      id: 2,
      bannerImage: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/178083.jpg',
      genres: ['Action', 'Drama'],
      studios: ['LIDENFILMS'],
      averageScore: 77,
    });
    expect(response.body.changed).toContain('bannerImage');
  });

  it('POST /api/v1/series/999/refresh answers 404 {error:not_found}', async () => {
    const { app: server } = await boot([], new Map());

    const response = await request(server.getHttpServer())
      .post('/api/v1/series/999/refresh')
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });

  it('POST /api/v1/series/1/refresh answers 503 when AniList is down', async () => {
    const { app: server } = await boot(
      [seriesRow({ id: 1, anilistId: 1001 })],
      new Map([[1001, new AniListUnavailableError('down')]]),
    );

    const response = await request(server.getHttpServer())
      .post('/api/v1/series/1/refresh')
      .expect(503);

    expect(response.body).toEqual({ error: 'anilist_unavailable' });
  });

  it('POST /api/v1/series/refresh-metadata?limit=1 answers the run report', async () => {
    const rows = [seriesRow({ id: 1, anilistId: 1001 }), seriesRow({ id: 2, anilistId: 1002 })];
    const { app: server, repo } = await boot(
      rows,
      new Map([
        [
          1001,
          media({ anilistId: 1001, bannerImage: 'https://img.example/1.jpg', genres: ['Action'] }),
        ],
        [
          1002,
          media({ anilistId: 1002, bannerImage: 'https://img.example/2.jpg', genres: ['Drama'] }),
        ],
      ]),
    );

    const response = await request(server.getHttpServer())
      .post('/api/v1/series/refresh-metadata?limit=1')
      .expect(200);

    expect(repo.lastLimit).toBe(1);
    expect(response.body).toMatchObject({ scanned: 1, updated: 1, unchanged: 0, limit: 1 });
    expect(response.body.refreshed).toEqual([{ seriesId: 1, changed: ['bannerImage', 'genres'] }]);
  });

  it('POST /api/v1/series/refresh-metadata rejects a non-numeric limit with a 400', async () => {
    const { app: server } = await boot([], new Map());

    await request(server.getHttpServer())
      .post('/api/v1/series/refresh-metadata?limit=ten')
      .expect(400);
  });
});
