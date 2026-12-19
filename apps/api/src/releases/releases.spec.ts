import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  DEFAULT_SCORE_PROFILE,
  DEFAULT_VALUE_SETS,
  IndexerUnavailableError,
  mergeScoreProfile,
  parseRelease,
  scoreRelease,
  scoreWithContext,
} from '@ravileal/anideck-indexers';
import type { AttributeSet, IndexerId, RawRelease } from '@ravileal/anideck-indexers';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createValidationPipe } from '../common/validation.js';
import {
  DATABASE_CONTEXT,
  EPISODE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
  SETTINGS_REPOSITORY,
} from '../db/nest.providers.js';
import type {
  EpisodeRepository,
  ReleaseRepository,
  SeriesRepository,
  SettingsRepository,
} from '../db/ports.js';
import type { DatabaseContext } from '../db/index.js';
import { SCORING_PROFILE_KEY } from '../db/repositories/settings.repository.js';
import { orderScoreOf } from '../series/series.selection.js';
import type {
  Episode,
  NewRelease,
  ParsedReleaseData,
  Release,
  ReleasePriceUpdate,
  ReleaseVerdict,
  Series,
} from '../db/types.js';
import { ReleasesController } from './releases.controller.js';
import type { CoverageDto, ReleaseDto } from './releases.dto.js';
import { RELEASES_SEARCH_PORT } from './releases.providers.js';
import type {
  ReleaseSearchInput,
  ReleaseSearchOutcome,
  ReleaseSearchPort,
} from './releases.providers.js';
import { ReleaseDescriptionsService } from './release-descriptions.service.js';
import { ReleasesService, scoringProfile, searchAliases } from './releases.service.js';
import { CoverageReader } from './releases.coverage.read.js';
import { ReleaseFeed } from './releases.feed.js';
import { ReleaseProfiles } from './releases.profile.js';
import { ReleaseRefresher } from './releases.refresh.js';
import { ReleaseRepricer } from './releases.reprice.js';
import { buildPreview, rawReleaseFromRow } from '../scoring/scoring.preview.js';
import { buildEpisodeList } from '../series/series.episodes.js';
import { SeriesService } from '../series/series.service.js';

/**
 * `GET /api/v1/series/:id/releases` (task T9.1) against the real controller and service, with the
 * search port and both repository ports replaced by in-memory fakes. The fakes mirror the SQL
 * repository's ordering (accepted → unsure → rejected, score desc, seeders desc, id asc) so the
 * "do not re-sort" contract is asserted, not assumed.
 */

const SERIES_ID = 3;
const FETCHED_AT = '2026-10-30T03:00:00.000Z';

/**
 * Seeders desc with unknown last — the repository's own rule since `seeders` became nullable
 * (T23.1). `null` is "the feed carries no count", so it never pretends to be zero here either.
 */
const bySeedersDesc = (left: number | null, right: number | null): number => {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return right - left;
};

const seriesRow = (overrides: Partial<Series> = {}): Series => ({
  id: SERIES_ID,
  anilistId: 104103,
  malId: null,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  rootFolder: '/library/Yagate Kimi ni Naru',
  monitored: true,
  autoDownload: true,
  coverImage: null,
  seasonIndex: 1,
  scoreProfile: null,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  createdAt: FETCHED_AT,
  ...overrides,
});

const releaseRow = (overrides: Partial<Release> = {}): Release => ({
  id: 1,
  seriesId: SERIES_ID,
  indexer: 'nyaa',
  title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
  guid: 'seed:1',
  infoHash: '9999999999999999999999999999999999999999',
  size: 1_000_000_000,
  seeders: 10,
  category: null,
  parsed: {
    resolution: '1080p',
    source: null,
    codec: null,
    audio: [],
    group: 'SubsPlease',
    season: 1,
    episodes: [1],
    isSeasonPack: false,
    isBatch: false,
    version: 1,
    subs: 'ptbr',
    confidence: 0.9,
  },
  score: 50,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: ['subs:ptbr'],
  publishedAt: null,
  fetchedAt: FETCHED_AT,
  ...overrides,
});

const episodeRow = (overrides: Partial<Episode> = {}): Episode => ({
  id: 100,
  seriesId: SERIES_ID,
  season: 1,
  number: 1,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  file: null,
  ...overrides,
});

const parsedWith = (overrides: Partial<ParsedReleaseData> = {}): ParsedReleaseData =>
  ({
    resolution: '1080p',
    source: null,
    codec: null,
    audio: [],
    group: 'SubsPlease',
    season: 1,
    episodes: [1],
    isSeasonPack: false,
    isBatch: false,
    version: 1,
    subs: 'ptbr',
    confidence: 0.9,
    ...overrides,
  }) as ParsedReleaseData;

interface RawOptions extends Partial<RawRelease> {
  title: string;
}

const rawRelease = (options: RawOptions): RawRelease => ({
  indexer: 'nyaa',
  guid: `guid:${options.title}`,
  link: `https://example.test/${encodeURIComponent(options.title)}`,
  torrentUrl: null,
  infoHash: null,
  size: 1_000_000_000,
  seeders: 10,
  leechers: 0,
  category: null,
  trusted: false,
  publishedAt: null,
  raw: {},
  ...options,
});

class FakeSeriesRepository implements SeriesRepository {
  private readonly rows: Series[];

  constructor(rows: readonly Series[]) {
    this.rows = [...rows];
  }

  async list(): Promise<Series[]> {
    return [...this.rows];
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
    throw new Error('FakeSeriesRepository.create is not used by the releases pipeline');
  }

  async update(): Promise<Series | null> {
    return null;
  }

  async updateAiring(): Promise<Series | null> {
    throw new Error('FakeSeriesRepository.updateAiring is not used by the releases pipeline');
  }

  async updateBannerImage(): Promise<Series | null> {
    throw new Error('FakeSeriesRepository.updateBannerImage is not used by the releases pipeline');
  }

  async updateMetadata(): Promise<Series | null> {
    throw new Error('FakeSeriesRepository.updateMetadata is not used by the releases pipeline');
  }

  async updateDescriptionTranslation(): Promise<Series | null> {
    throw new Error(
      'FakeSeriesRepository.updateDescriptionTranslation is not used by the releases pipeline',
    );
  }

  async listNeedingMetadata(): Promise<Series[]> {
    throw new Error(
      'FakeSeriesRepository.listNeedingMetadata is not used by the releases pipeline',
    );
  }

  async countNeedingMetadata(): Promise<number> {
    throw new Error(
      'FakeSeriesRepository.countNeedingMetadata is not used by the releases pipeline',
    );
  }

  async delete(): Promise<boolean> {
    return false;
  }

  async count(): Promise<number> {
    return this.rows.length;
  }
}

/** Episode rows power only the T9.9 coverage route; the release pipeline never touches them. */
class FakeEpisodeRepository implements EpisodeRepository {
  readonly rows: Episode[];

  constructor(seed: readonly Episode[] = []) {
    this.rows = seed.map((row) => ({ ...row }));
  }

  async listBySeries(
    seriesId: number,
    filter: { season?: number; monitored?: boolean } = {},
  ): Promise<Episode[]> {
    return this.rows
      .filter((row) => row.seriesId === seriesId)
      .filter((row) => filter.season === undefined || row.season === filter.season)
      .filter((row) => filter.monitored === undefined || row.monitored === filter.monitored)
      .sort((left, right) => left.season - right.season || left.number - right.number);
  }

  async findById(id: number): Promise<Episode | null> {
    return this.rows.find((row) => row.id === id) ?? null;
  }

  async createMany(): Promise<Episode[]> {
    return [];
  }

  async setMonitored(): Promise<Episode | null> {
    return null;
  }

  async setHasFile(): Promise<Episode | null> {
    return null;
  }

  async setWatched(): Promise<Episode | null> {
    return null;
  }

  async saveFile(): Promise<never> {
    throw new Error('FakeEpisodeRepository.saveFile is not used by the releases pipeline');
  }

  async saveFileIfAbsent(): Promise<never> {
    throw new Error('FakeEpisodeRepository.saveFileIfAbsent is not used by the releases pipeline');
  }

  async findFile(): Promise<null> {
    return null;
  }

  async findFileByPath(): Promise<null> {
    return null;
  }

  async saveFilePlaybackByPath(): Promise<number> {
    throw new Error(
      'FakeEpisodeRepository.saveFilePlaybackByPath is not used by the releases pipeline',
    );
  }

  async clearFilePlaybackByPaths(): Promise<number> {
    throw new Error(
      'FakeEpisodeRepository.clearFilePlaybackByPaths is not used by the releases pipeline',
    );
  }

  /** T52: the delete route owns it; the releases pipeline never removes a file. */
  async removeFile(): Promise<boolean> {
    return false;
  }

  async countBySeries(seriesId: number): Promise<number> {
    return this.rows.filter((row) => row.seriesId === seriesId).length;
  }
}

const VERDICT_RANK: Record<ReleaseVerdict, number> = {
  accepted: 0,
  unsure: 1,
  rejected: 2,
};

class InMemoryReleaseRepository implements ReleaseRepository {
  readonly rows: Release[] = [];
  private nextId: number;

  constructor(seed: readonly Release[] = []) {
    this.rows.push(...seed.map((row) => ({ ...row })));
    this.nextId = this.rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;
  }

  async insertMany(inputs: NewRelease[]): Promise<Release[]> {
    const created: Release[] = inputs.map((input) => this.toRow(input, this.nextId++));
    this.rows.push(...created);
    return created;
  }

  async upsertMany(inputs: NewRelease[]): Promise<Release[]> {
    const written: Release[] = [];
    for (const input of inputs) {
      const existing = this.rows.find(
        (row) => row.seriesId === input.seriesId && row.guid === input.guid,
      );
      if (existing === undefined) {
        const created = this.toRow(input, this.nextId++);
        this.rows.push(created);
        written.push(created);
        continue;
      }
      Object.assign(existing, this.toRow(input, existing.id));
      written.push(existing);
    }
    return written;
  }

  private toRow(input: NewRelease, id: number): Release {
    return {
      id,
      seriesId: input.seriesId,
      indexer: input.indexer,
      title: input.title,
      guid: input.guid,
      infoHash: input.infoHash ?? null,
      size: input.size,
      // The fake mirrors the repository: verbatim, so an omitted count stays unknown (T23.1).
      seeders: input.seeders ?? null,
      category: input.category ?? null,
      parsed: input.parsed ?? {},
      score: input.score ?? 0,
      verdict: input.verdict ?? 'unsure',
      rejectedReason: input.rejectedReason ?? null,
      reasons: input.reasons ?? [],
      publishedAt: input.publishedAt ?? null,
      fetchedAt: input.fetchedAt ?? FETCHED_AT,
    };
  }

  async listBySeries(seriesId: number): Promise<Release[]> {
    return this.rows
      .filter((row) => row.seriesId === seriesId)
      .sort((left, right) => {
        const byVerdict = VERDICT_RANK[left.verdict] - VERDICT_RANK[right.verdict];
        if (byVerdict !== 0) return byVerdict;
        if (left.score !== right.score) return right.score - left.score;
        if (left.seeders !== right.seeders) return bySeedersDesc(left.seeders, right.seeders);
        return left.id - right.id;
      });
  }

  async findById(id: number): Promise<Release | null> {
    return this.rows.find((row) => row.id === id) ?? null;
  }

  async updatePrice(updates: readonly ReleasePriceUpdate[]): Promise<number> {
    let written = 0;
    for (const update of updates) {
      const row = this.rows.find((candidate) => candidate.id === update.id);
      if (row === undefined) continue;
      row.parsed = update.parsed;
      row.score = update.score;
      row.verdict = update.verdict;
      row.rejectedReason = update.rejectedReason;
      row.reasons = [...update.reasons];
      written += 1;
    }
    return written;
  }

  async deleteExpired(): Promise<number> {
    return 0;
  }

  async deleteBySeries(): Promise<number> {
    return 0;
  }

  async count(): Promise<number> {
    return this.rows.length;
  }
}

type AdapterAnswer = readonly RawRelease[] | Error;

/** The settings row the pipeline reads; `put` lets one test change the global profile mid-flight. */
class FakeSettingsRepository implements SettingsRepository {
  private readonly values = new Map<string, string>();

  constructor(initial: Readonly<Record<string, string>> = {}) {
    for (const [key, value] of Object.entries(initial)) this.values.set(key, value);
  }

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async put(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }
}

class FakeSearchPort implements ReleaseSearchPort {
  readonly calls: ReleaseSearchInput[] = [];
  private readonly answers: Record<string, AdapterAnswer>;

  constructor(answers: Readonly<Record<string, AdapterAnswer>> = {}) {
    this.answers = { ...answers };
  }

  /** Replaces one indexer's answer so a test can simulate the feed changing between refreshes. */
  set(indexer: IndexerId, answer: AdapterAnswer): void {
    this.answers[indexer] = answer;
  }

  async search(input: ReleaseSearchInput): Promise<ReleaseSearchOutcome[]> {
    this.calls.push(input);
    return Object.entries(this.answers).map(([id, answer]) => {
      const indexer = id as IndexerId;
      return answer instanceof Error
        ? { indexer, releases: [], error: answer }
        : { indexer, releases: [...answer], error: null };
    });
  }
}

interface Harness {
  app: NestExpressApplication;
  search: FakeSearchPort;
  releases: InMemoryReleaseRepository;
  settings: FakeSettingsRepository;
  descriptions: FakeDescriptionsService;
}

interface BootOptions {
  series?: readonly Series[];
  search?: Readonly<Record<string, AdapterAnswer>>;
  releases?: readonly Release[];
  episodes?: readonly Episode[];
  global?: ReturnType<typeof mergeScoreProfile>;
  /** URL → page the fake reader answers with (T14.1/T18.2); an absent URL is a failed read. */
  pages?: Readonly<Record<string, string | FakePage>>;
}

/** A page's text plus the file list Nyaa shows (T18.2); the plain-string form has no files. */
interface FakePage {
  readonly text?: string;
  readonly files?: readonly string[];
}

/**
 * The enrichment service, with the network replaced by a URL → page table. It records the URLs it
 * was asked for, which is how the specs prove that only the undecided releases cost a request.
 *
 * `asked` keeps meaning "network reads": the reprice pass asks cache-only (`maxFetches: 0`), so
 * those calls are recorded in `cachedAsked` instead (T18.6). Both answer from the same table, as a
 * warm `release_descriptions` row would.
 */
class FakeDescriptionsService {
  readonly asked: string[] = [];
  readonly cachedAsked: string[] = [];
  /** Every call with its `maxFetches`, so a spec can assert the pricing walk is cache-only. */
  readonly calls: { url: string; maxFetches: number | undefined }[] = [];

  constructor(private readonly pages: Readonly<Record<string, string | FakePage>> = {}) {}

  async describe(
    candidates: readonly { url: string; indexer: string }[],
    options?: { maxFetches?: number },
  ) {
    const asked = options?.maxFetches === 0 ? this.cachedAsked : this.asked;
    const descriptions = new Map<string, { url: string; text: string; files: string[] }>();
    for (const candidate of candidates) {
      asked.push(candidate.url);
      this.calls.push({ url: candidate.url, maxFetches: options?.maxFetches });
      const fixture = this.pages[candidate.url];
      if (fixture === undefined) continue;
      const page =
        typeof fixture === 'string'
          ? { text: fixture, files: [] }
          : { text: fixture.text ?? '', files: [...(fixture.files ?? [])] };
      descriptions.set(candidate.url, { url: candidate.url, ...page });
    }
    return {
      descriptions,
      stats: {
        fetched: descriptions.size,
        cached: 0,
        failed: candidates.length - descriptions.size,
        skipped: 0,
        elapsedMs: 0,
      },
    };
  }
}

const openApps: NestExpressApplication[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (options: BootOptions = {}): Promise<Harness> => {
  const search = new FakeSearchPort(options.search ?? {});
  const releases = new InMemoryReleaseRepository(options.releases ?? []);
  const series = new FakeSeriesRepository(options.series ?? [seriesRow()]);
  const episodes = new FakeEpisodeRepository(options.episodes ?? []);
  const settings = new FakeSettingsRepository(
    options.global === undefined ? {} : { [SCORING_PROFILE_KEY]: JSON.stringify(options.global) },
  );
  const database = {
    readStoredScoreProfile: async (id: number) => (await series.findById(id))?.scoreProfile ?? null,
  } as unknown as DatabaseContext;
  const descriptions = new FakeDescriptionsService(options.pages);

  const moduleRef = await Test.createTestingModule({
    controllers: [ReleasesController],
    providers: [
      ReleasesService,
      // The modules the service delegates to (T19.1/T20.1 splits): they resolve from the fakes
      // registered below, so the spec still wires one token per collaborator.
      ReleaseProfiles,
      ReleaseRefresher,
      ReleaseRepricer,
      ReleaseFeed,
      CoverageReader,
      { provide: RELEASES_SEARCH_PORT, useValue: search },
      { provide: SERIES_REPOSITORY, useValue: series },
      { provide: RELEASE_REPOSITORY, useValue: releases },
      { provide: EPISODE_REPOSITORY, useValue: episodes },
      { provide: SETTINGS_REPOSITORY, useValue: settings },
      { provide: DATABASE_CONTEXT, useValue: database },
      { provide: ReleaseDescriptionsService, useValue: descriptions },
    ],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  app.useGlobalPipes(createValidationPipe());
  await app.init();
  openApps.push(app);

  return { app, search, releases, settings, descriptions };
};

const getReleases = (app: NestExpressApplication, query = '', seriesId: number = SERIES_ID) =>
  request(app.getHttpServer()).get(`/api/v1/series/${seriesId}/releases${query}`);

const getCoverage = (app: NestExpressApplication, query = '', seriesId: number = SERIES_ID) =>
  request(app.getHttpServer()).get(`/api/v1/series/${seriesId}/releases/coverage${query}`);

describe('GET /api/v1/series/:id/releases — search → parse → score → persist', () => {
  it('dedupes two indexers by infohash and ranks the PT-BR row first by score', async () => {
    const accepted = rawRelease({
      indexer: 'nyaa',
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [PT-BR]',
      guid: 'nyaa:1',
      infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      seeders: 42,
      category: 'Anime - Non-English-translated',
    });
    const unsure = rawRelease({
      indexer: 'tokyotosho',
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][English Sub]',
      guid: 'tokyotosho:1',
      infoHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      seeders: 7,
    });
    const duplicate = rawRelease({
      indexer: 'tokyotosho',
      title: '[Other] Yagate Kimi ni Naru - 01 [PT-BR]',
      guid: 'tokyotosho:2',
      infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      seeders: 99,
    });

    const { app, search, releases } = await boot({
      search: { nyaa: [accepted], tokyotosho: [unsure, duplicate] },
    });

    const response = await getReleases(app, '?season=1&episode=1').expect(200);
    const body = response.body as ReleaseDto[];

    expect(releases.rows).toHaveLength(2);
    expect(response.headers['x-total-count']).toBe('2');
    expect(body.map((release) => release.title)).toEqual([accepted.title, unsure.title]);
    // T13.2: the English row is accepted too, and only loses the ordering on score.
    expect(body.map((release) => release.verdict)).toEqual(['accepted', 'accepted']);
    expect(body[0]?.score).toBeGreaterThan(body[1]?.score ?? 0);
    expect(body[1]?.reasons).toContain('no_ptbr_signal');
    expect(body[0]).toMatchObject({
      seriesId: SERIES_ID,
      indexer: 'nyaa',
      infoHash: accepted.infoHash,
      seeders: 42,
      fetchedAt: FETCHED_AT,
    });
    expect(body[0]?.parsed).toMatchObject({ subs: 'ptbr', episodes: [1], resolution: '1080p' });
    expect(Array.isArray(body[0]?.reasons)).toBe(true);
    expect(search.calls).toEqual([
      { aliases: ['Yagate Kimi ni Naru'], categories: ['1_3', '1_2'], season: 1, episode: 1 },
    ]);
  });

  it('keeps an unnumbered season pack and a batch that names episode 1, drops S01E05 (T18.6)', async () => {
    const seasonPack = rawRelease({
      title: 'Yagate Kimi ni Naru S01 Complete [1080p]',
      guid: 'nyaa:pack',
      infoHash: 'cccccccccccccccccccccccccccccccccccccccc',
    });
    const batch = rawRelease({
      title: 'Yagate Kimi ni Naru Batch 01-13 [1080p]',
      guid: 'nyaa:batch',
      infoHash: 'dddddddddddddddddddddddddddddddddddddddd',
    });
    const otherEpisode = rawRelease({
      title: 'Yagate Kimi ni Naru S01E05 [1080p]',
      guid: 'nyaa:e05',
      infoHash: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
    });

    const { app, releases } = await boot({
      search: { nyaa: [seasonPack, batch, otherEpisode] },
    });

    const response = await getReleases(app, '?episode=1').expect(200);
    const body = response.body as ReleaseDto[];

    expect(releases.rows).toHaveLength(2);
    expect(releases.rows.map((release) => release.title)).not.toContain(otherEpisode.title);
    // T9.6: the batch names episode 1 (+8) and no longer pays a pack penalty (T16.0), so the batch
    // wins on the match alone; the unnumbered season pack carries no episode reason at all.
    expect(body.map((release) => release.title)).toEqual([batch.title, seasonPack.title]);
    expect(releases.rows.some((release) => release.reasons.includes('episode:match'))).toBe(true);
    expect(releases.rows.every((release) => !release.reasons.includes('episode:pack'))).toBe(true);
    expect(response.headers['x-total-count']).toBe('2');
  });

  it('does not store a title_mismatch release — the title gate is identity, not preference (T19.1)', async () => {
    const unrelated = rawRelease({
      title: '[Group] Kimi no Na wa - 01',
      guid: 'nyaa:unrelated',
      infoHash: 'ffffffffffffffffffffffffffffffffffffffff',
    });
    const named = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      guid: 'nyaa:named',
      infoHash: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      seeders: 12,
    });

    const { app, releases, search } = await boot({ search: { nyaa: [unrelated, named] } });

    const response = await getReleases(app, '?episode=1').expect(200);
    const body = response.body as ReleaseDto[];

    // One feed, two rows: only the row that names the series reaches the repository.
    expect(search.calls).toHaveLength(1);
    expect(releases.rows.map((release) => release.title)).toEqual([named.title]);
    expect(body.map((release) => release.title)).toEqual([named.title]);
    expect(body[0]).toMatchObject({ verdict: 'accepted', rejectedReason: null });
    expect(response.headers['x-total-count']).toBe('1');
  });

  it('keeps preferPtbr as a score signal: an English release is accepted with no_ptbr_signal', async () => {
    const english = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][English Sub]',
      guid: 'nyaa:eng',
      infoHash: '1111111111111111111111111111111111111111',
      seeders: 30,
    });

    const { app } = await boot({ search: { nyaa: [english] } });

    const response = await getReleases(app, '?episode=1').expect(200);
    const body = response.body as ReleaseDto[];

    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({ verdict: 'accepted', rejectedReason: null });
    expect(body[0]?.reasons).toContain('subs:eng');
    expect(body[0]?.reasons).toContain('no_ptbr_signal');
    expect(body[0]?.parsed).toMatchObject({ subs: 'eng' });
  });
});

describe('GET /api/v1/series/:id/releases — idempotent refresh (T9.7)', () => {
  it('persists and returns the feed publishedAt the indexer parsed (T9.17)', async () => {
    const item = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      guid: 'nyaa:dated',
      infoHash: '7777777777777777777777777777777777777777',
      publishedAt: new Date('2025-07-26T20:18:52.000Z'),
    });
    const { app, releases } = await boot({ search: { nyaa: [item] } });

    const response = await getReleases(app, '?season=1&episode=1').expect(200);
    const body = response.body as ReleaseDto[];

    expect(body[0]?.publishedAt).toBe('2025-07-26T20:18:52.000Z');
    expect(releases.rows[0]?.publishedAt).toBe('2025-07-26T20:18:52.000Z');
  });

  it('leaves one row per feed item across two refreshes and persists the second score', async () => {
    const item = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      guid: 'nyaa:stable',
      infoHash: '4444444444444444444444444444444444444444',
      seeders: 10,
    });
    const { app, search, releases } = await boot({ search: { nyaa: [item] } });

    const first = await getReleases(app, '?season=1&episode=1').expect(200);
    const firstBody = first.body as ReleaseDto[];

    expect(firstBody).toHaveLength(1);
    expect(releases.rows).toHaveLength(1);

    // The same feed item comes back with more seeders; only the mutable fields may change.
    search.set('nyaa', [{ ...item, seeders: 99 }]);

    const second = await getReleases(app, '?season=1&episode=1').expect(200);
    const secondBody = second.body as ReleaseDto[];

    expect(releases.rows).toHaveLength(1);
    expect(secondBody).toHaveLength(firstBody.length);
    expect(secondBody[0]?.id).toBe(firstBody[0]?.id);
    expect(releases.rows[0]?.seeders).toBe(99);
    expect(secondBody[0]?.seeders).toBe(99);
    expect(secondBody[0]?.score).toBe(releases.rows[0]?.score);
    expect(secondBody[0]?.score ?? 0).toBeGreaterThan(firstBody[0]?.score ?? 0);
    expect(second.headers['x-total-count']).toBe('1');
  });

  it('keeps two rows for two different guids on consecutive refreshes', async () => {
    const first = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      guid: 'nyaa:one',
      infoHash: '5555555555555555555555555555555555555555',
    });
    const second = rawRelease({
      title: '[Other] Yagate Kimi ni Naru - 01 [720p][PT-BR]',
      guid: 'nyaa:two',
      infoHash: '6666666666666666666666666666666666666666',
    });
    const { app, releases } = await boot({ search: { nyaa: [first, second] } });

    await getReleases(app, '?episode=1').expect(200);
    await getReleases(app, '?episode=1').expect(200);

    expect(releases.rows).toHaveLength(2);
    expect(releases.rows.map((row) => row.guid).sort()).toEqual(['nyaa:one', 'nyaa:two']);
  });
});

describe('GET /api/v1/series/:id/releases — the seal is persisted (T18.4)', () => {
  it('writes `trusted` into the stored `parsed` JSON the preview reads back', async () => {
    const trusted = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      guid: 'nyaa:trusted',
      infoHash: '9999999999999999999999999999999999999999',
      trusted: true,
    });
    const plain = rawRelease({
      title: '[Other] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      guid: 'nyaa:plain',
      infoHash: '8888888888888888888888888888888888888888',
      trusted: false,
    });
    const { app, releases } = await boot({ search: { nyaa: [trusted, plain] } });

    await getReleases(app, '?season=1&episode=1').expect(200);

    const stored = releases.rows.find((row) => row.guid === 'nyaa:trusted');
    const untouched = releases.rows.find((row) => row.guid === 'nyaa:plain');
    expect(stored?.parsed).toMatchObject({ trusted: true });
    expect(stored?.reasons).toContain('trusted');
    expect(untouched?.parsed).toMatchObject({ trusted: false });
    expect(untouched?.reasons).not.toContain('trusted');
  });
});

describe('GET /api/v1/series/:id/releases — episode context (T9.6)', () => {
  const aliasProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
    aliases: ['Yagate Kimi ni Naru'],
  });

  it('passes the requested season/episode to the scorer', () => {
    const title = '[Group] Yagate Kimi ni Naru S01E05 [1080p][PT-BR]';
    const scored = scoreWithContext(parseRelease(title), rawRelease({ title }), aliasProfile, {
      season: 1,
      episode: 1,
    });

    expect(scored.verdict).toBe('rejected');
    expect(scored.rejectedReason).toBe('episode_mismatch');
  });

  it('rewards the exact episode through the refresh pipeline', async () => {
    const exact = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru S01E01 [1080p][PT-BR]',
      guid: 'nyaa:s01e01',
      infoHash: '3333333333333333333333333333333333333333',
      seeders: 20,
    });

    const { app, releases } = await boot({ search: { nyaa: [exact] } });

    const response = await getReleases(app, '?season=1&episode=1').expect(200);
    const body = response.body as ReleaseDto[];

    expect(releases.rows).toHaveLength(1);
    expect(releases.rows[0]?.reasons).toContain('episode:match');
    expect(releases.rows[0]?.reasons).toContain('season:match');
    expect(body[0]?.reasons).toContain('episode:match');
  });
});

describe('GET /api/v1/series/:id/releases — season identity (T9.15)', () => {
  const aliasProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
    aliases: ['Yagate Kimi ni Naru'],
  });

  it('searches with the series season when the query omits it, and honours an explicit one', async () => {
    const { app, search } = await boot({
      series: [seriesRow({ seasonIndex: 2 })],
      search: { nyaa: [] },
    });

    await getReleases(app, '?episode=1').expect(200);
    await getReleases(app, '?season=1&episode=1').expect(200);

    expect(search.calls).toEqual([
      { aliases: ['Yagate Kimi ni Naru'], categories: ['1_3', '1_2'], season: 2, episode: 1 },
      { aliases: ['Yagate Kimi ni Naru'], categories: ['1_3', '1_2'], season: 1, episode: 1 },
    ]);
  });

  it('rejects a release of another season instead of only deducting points', async () => {
    const foreign = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru S02E01 [1080p][PT-BR]',
      guid: 'nyaa:s02e01',
      infoHash: '8888888888888888888888888888888888888888',
      seeders: 15,
    });
    const native = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru S01E01 [1080p][PT-BR]',
      guid: 'nyaa:s01e01',
      infoHash: '9999999999999999999999999999999999999998',
      seeders: 15,
    });

    const { app, releases } = await boot({ search: { nyaa: [foreign, native] } });

    await getReleases(app, '?episode=1').expect(200);

    const rejected = releases.rows.find((row) => row.guid === 'nyaa:s02e01');
    expect(rejected).toMatchObject({ verdict: 'rejected', rejectedReason: 'season_mismatch' });
    expect(rejected?.reasons).toContain('season_mismatch');
    expect(releases.rows.find((row) => row.guid === 'nyaa:s01e01')?.verdict).not.toBe('rejected');
  });

  it('leaves a release with no season (a movie or a batch) untouched by the rule', () => {
    const title = '[Group] Yagate Kimi ni Naru Movie [1080p][PT-BR]';
    const scored = scoreWithContext(parseRelease(title), rawRelease({ title }), aliasProfile, {
      season: 3,
      episode: 1,
    });

    expect(scored.rejectedReason).not.toBe('season_mismatch');
  });
});

describe('GET /api/v1/series/:id/releases — season continuity (T18.3)', () => {
  it('stores the absolute run for 28 and evaluates the restarted pack only for an episode it names (T18.6)', async () => {
    const continuation = rawRelease({
      title: '[Reza] Inuyasha S2 (028-054) [1080p][PT-BR]',
      guid: 'nyaa:inuyasha-s2-028',
      infoHash: '2222222222222222222222222222222222222222',
      seeders: 10,
    });
    const restarted = rawRelease({
      title: '[Reza] Inuyasha S2 (01-27) [1080p][PT-BR]',
      guid: 'nyaa:inuyasha-s2-001',
      infoHash: '3333333333333333333333333333333333333333',
      seeders: 10,
    });

    const { app, releases } = await boot({
      series: [seriesRow({ titleRomaji: 'Inuyasha', seasonIndex: 1, episodesTotal: 167 })],
      search: { nyaa: [continuation, restarted] },
    });

    await getReleases(app, '?episode=28').expect(200);

    // The uploader numbered across the seasons it split: episodes 28–54 of the same 167-episode
    // entry continue the tracked season even though the title says S2.
    const rescued = releases.rows.find((row) => row.guid === 'nyaa:inuyasha-s2-028');
    expect(rescued).toMatchObject({ verdict: 'accepted', rejectedReason: null });
    expect(rescued?.reasons).toContain('season:absolute');
    expect(rescued?.reasons).not.toContain('season_mismatch');

    // T18.6: the restarted pack names 1–27, so it is not a candidate, not stored and not listed for
    // episode 28 (the old pool kept every pack). It is evaluated for an episode it does name, and
    // there the season gate still speaks: numbering restarted at 1 is a different season. The
    // assertion moved from "kept for 28 but rejected" to "not in 28's pool at all", which is the
    // rule this task unifies.
    expect(releases.rows.map((row) => row.guid)).not.toContain('nyaa:inuyasha-s2-001');

    await getReleases(app, '?episode=1').expect(200);

    const gated = releases.rows.find((row) => row.guid === 'nyaa:inuyasha-s2-001');
    expect(gated).toMatchObject({ verdict: 'rejected', rejectedReason: 'season_mismatch' });
    expect(gated?.reasons).toContain('season_mismatch');
    expect(gated?.reasons).not.toContain('season:absolute');
  });
});

describe('GET /api/v1/series/:id/releases — stored scoring profile (T9.11)', () => {
  it('scores the refresh with the stored weights plus the derived title aliases', async () => {
    const stored = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      weights: { subsEng: 5, res1080p: 40 },
    });
    const english = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][Eng Sub]',
      guid: 'nyaa:stored-profile',
      infoHash: '7777777777777777777777777777777777777777',
      seeders: 30,
    });

    const { app, releases } = await boot({
      series: [seriesRow({ scoreProfile: stored })],
      search: { nyaa: [english] },
    });

    await getReleases(app, '?episode=1').expect(200);

    const expected = scoreRelease(
      parseRelease(english.title),
      english,
      scoringProfile({ scoreProfile: stored }, ['Yagate Kimi ni Naru']),
      { episode: 1 },
    );
    expect(releases.rows).toHaveLength(1);
    expect(releases.rows[0]).toMatchObject({
      verdict: expected.verdict,
      score: expected.score,
      reasons: expected.reasons,
    });
    expect(releases.rows[0]?.score).toBe(expected.score);
  });

  it('reads the page of the rows the walk reaches and persists what it said (T14.1/T17.2)', async () => {
    // One criterion that needs the release page: the level-2 pass of the two-level rules.
    const subsDesc: AttributeSet = {
      id: 'subsDesc',
      label: 'Legendas (descrição)',
      keyPrefix: 'subsdesc',
      source: 'description',
      values: [
        { id: 'ptbr', label: 'PT-BR', patterns: [], tokens: ['ptbr'], weight: 12 },
        { id: 'raw', label: 'Raw', patterns: [], tokens: ['raw'], weight: -100 },
        { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
      ],
    };
    const stored = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      values: { sets: [...DEFAULT_VALUE_SETS.sets, subsDesc] },
    });
    const undecidedUrl = 'https://nyaa.si/view/8101';
    const decidedUrl = 'https://nyaa.si/view/8102';
    const undecided = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][H.264]',
      guid: undecidedUrl,
      infoHash: '8888888888888888888888888888888888888888',
      seeders: 30,
    });
    const decided = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      guid: decidedUrl,
      infoHash: '9999999999999999999999999999999999999999',
      seeders: 30,
    });

    const { app, releases, descriptions } = await boot({
      series: [seriesRow({ scoreProfile: stored })],
      search: { nyaa: [undecided, decided] },
      pages: { [undecidedUrl]: 'Legendas: PT-BR, Softsub' },
    });

    await getReleases(app, '?episode=1').expect(200);

    // The walk reads the leader first — its title says PT-BR, but a description criterion can still
    // price it — then the row that could overtake it. Nothing here is a "undecided titles only"
    // filter any more: the criterion, not the subtitle class, decides which pages are worth reading.
    expect(descriptions.asked).toEqual([decidedUrl, undecidedUrl]);

    const described = releases.rows.find((row) => row.guid === undecidedUrl)!;
    expect(described.reasons).toContain('subsDesc:ptbr');
    expect((described.parsed as { described?: boolean }).described).toBe(true);

    const untouched = releases.rows.find((row) => row.guid === decidedUrl)!;
    expect(untouched.reasons.some((reason) => reason.startsWith('subsDesc:'))).toBe(false);
  });

  it('builds the pre-T9.11 aliases-only profile when nothing is stored', () => {
    const profile = scoringProfile({ scoreProfile: null }, [
      'Yagate Kimi ni Naru',
      'Bloom Into You',
    ]);

    expect(profile).toEqual(
      mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
        aliases: ['Yagate Kimi ni Naru', 'Bloom Into You'],
      }),
    );
  });

  it('de-duplicates stored aliases against the derived ones', () => {
    const stored = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      aliases: ['Yagate Kimi ni Naru', 'Custom Alias'],
    });
    const profile = scoringProfile({ scoreProfile: stored }, ['Yagate Kimi ni Naru']);

    expect(profile.aliases).toEqual(['Yagate Kimi ni Naru', 'Custom Alias']);
  });
});

describe('searchAliases — romaji, english, native, synonyms, capped (T35.1)', () => {
  it('passes the native title between the english title and the synonyms', () => {
    expect(
      searchAliases(
        seriesRow({
          titleRomaji: 'Shingeki no Kyojin',
          titleEnglish: 'Attack on Titan',
          titleNative: '進撃の巨人',
          synonyms: ['Shingeki no Kyojin', 'Attack on Titan', 'SnK'],
        }),
      ),
    ).toEqual(['Shingeki no Kyojin', 'Attack on Titan', '進撃の巨人', 'SnK']);
  });

  it('caps the search list at four aliases', () => {
    const aliases = searchAliases(
      seriesRow({
        titleRomaji: 'Shingeki no Kyojin',
        titleEnglish: 'Attack on Titan',
        titleNative: '進撃の巨人',
        synonyms: ['SnK', 'AoT'],
      }),
    );

    expect(aliases).toHaveLength(4);
    expect(aliases).toEqual(['Shingeki no Kyojin', 'Attack on Titan', '進撃の巨人', 'SnK']);
  });

  it('adds nothing when the native title equals the romaji title', () => {
    expect(
      searchAliases(
        seriesRow({ titleRomaji: 'NANA', titleEnglish: null, titleNative: 'NANA', synonyms: [] }),
      ),
    ).toEqual(['NANA']);
  });
});

describe('GET /api/v1/series/:id/releases — indexer outages', () => {
  it('returns the surviving indexer rows when one adapter fails', async () => {
    const surviving = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      guid: 'nyaa:survivor',
      infoHash: '2222222222222222222222222222222222222222',
      seeders: 12,
    });
    const outage = new IndexerUnavailableError('tokyotosho timed out', {
      indexer: 'tokyotosho',
      retryable: true,
    });

    const { app, releases } = await boot({
      search: { nyaa: [surviving], tokyotosho: outage },
    });

    const response = await getReleases(app, '?episode=1').expect(200);
    const body = response.body as ReleaseDto[];

    expect(body.map((release) => release.title)).toEqual([surviving.title]);
    expect(releases.rows).toHaveLength(1);
    expect(response.headers['x-total-count']).toBe('1');
  });

  it('answers 502 indexers_unavailable when every adapter failed', async () => {
    const { app, releases } = await boot({
      search: {
        nyaa: new IndexerUnavailableError('nyaa down', { indexer: 'nyaa' }),
        tokyotosho: new IndexerUnavailableError('tokyotosho down', { indexer: 'tokyotosho' }),
      },
    });

    const response = await getReleases(app, '?episode=1').expect(502);

    expect(response.body).toEqual({
      error: 'indexers_unavailable',
      indexers: ['nyaa', 'tokyotosho'],
    });
    expect(releases.rows).toHaveLength(0);
  });
});

describe('GET /api/v1/series/:id/releases — database-only reads and errors', () => {
  it('answers refresh=false from the repository without calling the search port', async () => {
    const seeded = releaseRow();
    const { app, search } = await boot({
      releases: [seeded],
      search: { nyaa: [] },
    });

    const response = await getReleases(app, '?episode=1&refresh=false').expect(200);
    const body = response.body as ReleaseDto[];

    expect(search.calls).toHaveLength(0);
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({ id: seeded.id, fetchedAt: FETCHED_AT, verdict: 'accepted' });
    expect(response.headers['x-total-count']).toBe('1');

    // The read-side episode filter runs even though the row was persisted for episode 1.
    const otherEpisode = await getReleases(app, '?episode=2&refresh=false').expect(200);
    expect(otherEpisode.body).toEqual([]);
    expect(otherEpisode.headers['x-total-count']).toBe('0');
    expect(search.calls).toHaveLength(0);
  });

  it('answers 404 not_found for an unknown series', async () => {
    const { app, search } = await boot({ series: [] });

    const response = await getReleases(app).expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
    expect(search.calls).toHaveLength(0);
  });

  it('rejects season=0, episode=0 and refresh=maybe with 400 before searching', async () => {
    const { app, search } = await boot();

    await getReleases(app, '?season=0').expect(400);
    await getReleases(app, '?episode=0').expect(400);
    await getReleases(app, '?season=abc').expect(400);
    const response = await getReleases(app, '?refresh=maybe').expect(400);

    expect(response.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
    expect(search.calls).toHaveLength(0);
  });
});

describe('GET /api/v1/series/:id/releases/coverage — database-only summary (T9.9)', () => {
  const seasonEpisodes = [
    episodeRow({ number: 1, hasFile: true }),
    episodeRow({ id: 101, number: 2 }),
    episodeRow({ id: 102, number: 3 }),
  ];
  const EP1 = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';
  const CAMRIP = '[Group] Yagate Kimi ni Naru - 01 [1080p][CAMRip]';
  const PACK = 'Yagate.Kimi.ni.Naru.S01.1080p.BluRay.x265-GRP';
  const MOVIE = 'Yagate Kimi ni Naru Movie [1080p][PT-BR]';
  const SEASON_TWO = '[SubsPlease] Yagate Kimi ni Naru 2nd Season - 01 [1080p][PT-BR]';

  /**
   * The tuple the running rule produces for a stored row on a coverage read (T18.7): coverage prices
   * the stored rows with the series profile and the series-level context, so the expected numbers
   * below are the scorer's, never the archived row's.
   */
  const liveTuple = (row: Release) => {
    const profile = scoringProfile({ scoreProfile: null }, searchAliases(seriesRow()));
    return scoreWithContext(
      parseRelease(row.title, profile.values, row.category),
      rawReleaseFromRow(row),
      profile,
      { season: seriesRow().seasonIndex },
    );
  };

  it('answers the season payload and never calls the search port', async () => {
    const releases = [
      releaseRow({ id: 1, guid: 'accepted:1', title: EP1, score: 68 }),
      releaseRow({
        id: 3,
        guid: 'rejected:1',
        title: CAMRIP,
        score: 20,
        verdict: 'rejected',
        rejectedReason: 'rejected_term:camrip',
      }),
      releaseRow({ id: 4, guid: 'pack:1', title: PACK, score: 90 }),
      releaseRow({ id: 5, guid: 'movie', title: MOVIE, score: 70 }),
      releaseRow({ id: 6, guid: 'season:2', title: SEASON_TWO, score: 99 }),
    ];
    const { app, search } = await boot({
      // T9.10: coverage describes the complete list, and an AniList count would legitimately
      // extend season 1 beyond these three rows — this fixture is about attribution, so it uses a
      // series whose episode count is unknown (rows only).
      series: [seriesRow({ episodesTotal: null })],
      episodes: seasonEpisodes,
      releases,
    });

    const response = await getCoverage(app, '?season=1').expect(200);
    const body = response.body as CoverageDto;

    // Both episode-1 rows answer with the live tuple: the PT-BR row accepted, the camrip rejected
    // but still counted, so `bestScore` is the higher of the two live scores.
    const bestScore = Math.max(liveTuple(releases[0]!).score, liveTuple(releases[1]!).score);
    expect(body).toEqual({
      seriesId: SERIES_ID,
      season: 1,
      episodes: [
        { episode: 1, releaseCount: 2, acceptedCount: 1, bestScore, hasFile: true },
        { episode: 2, releaseCount: 0, acceptedCount: 0, bestScore: null, hasFile: false },
        { episode: 3, releaseCount: 0, acceptedCount: 0, bestScore: null, hasFile: false },
      ],
      packs: 1,
      unnumbered: 1,
    });
    expect(search.calls).toHaveLength(0);
  });

  it('defaults to the series season when season is absent (T9.15)', async () => {
    const releases = [
      releaseRow({ id: 1, title: EP1, score: 40 }),
      releaseRow({ id: 2, guid: 'pack', title: PACK }),
      releaseRow({ id: 3, guid: 'movie', title: MOVIE }),
    ];
    const { app, search } = await boot({
      // T9.10: no AniList count, so the list is exactly the rows the fixture seeds.
      series: [seriesRow({ episodesTotal: null })],
      episodes: [episodeRow({ season: 2, number: 1 }), episodeRow({ season: 1, number: 1 })],
      releases,
    });

    const response = await getCoverage(app).expect(200);
    const body = response.body as CoverageDto;

    expect(body.season).toBe(1);
    expect(body.packs).toBe(1);
    expect(body.unnumbered).toBe(1);
    expect(body.episodes).toEqual([
      {
        episode: 1,
        releaseCount: 1,
        acceptedCount: 1,
        bestScore: liveTuple(releases[0]!).score,
        hasFile: false,
      },
    ]);
    expect(search.calls).toHaveLength(0);
  });

  it('never reports episodes of another season for an explicit foreign season (T9.15)', async () => {
    const { app } = await boot({
      series: [seriesRow({ episodesTotal: null })],
      episodes: [episodeRow({ season: 2, number: 1 }), episodeRow({ season: 1, number: 1 })],
      releases: [releaseRow({ parsed: parsedWith({ episodes: [1], season: 2 }) })],
    });

    const response = await getCoverage(app, '?season=2').expect(200);
    const body = response.body as CoverageDto;

    expect(body.season).toBe(2);
    expect(body.episodes).toEqual([]);
  });

  it('rejects season=0, season=abc and season=-1 with 400 without searching', async () => {
    const { app, search } = await boot({ episodes: seasonEpisodes });

    await getCoverage(app, '?season=0').expect(400);
    await getCoverage(app, '?season=abc').expect(400);
    await getCoverage(app, '?season=-1').expect(400);

    expect(search.calls).toHaveLength(0);
  });

  it('answers 404 not_found for an unknown series', async () => {
    const { app, search } = await boot({ series: [], episodes: seasonEpisodes });

    const response = await getCoverage(app, '?season=1').expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
    expect(search.calls).toHaveLength(0);
  });
});

describe('GET /api/v1/series/:id/releases — effective profile (T11.2)', () => {
  const aliases = ['Yagate Kimi ni Naru'];

  it('scores with the global profile and a later global change reaches the stored rows', async () => {
    const item = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][Eng Sub]',
      guid: 'nyaa:global-weight',
      seeders: 30,
    });
    const { app, releases, settings } = await boot({ search: { nyaa: [item] } });

    await getReleases(app, '?episode=1').expect(200);
    const before = releases.rows[0]?.score ?? 0;

    const global = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { weights: { subsEng: 40 } });
    await settings.put(SCORING_PROFILE_KEY, JSON.stringify(global));

    await getReleases(app, '?episode=1').expect(200);
    const after = releases.rows[0]?.score ?? 0;
    const expected = scoreRelease(
      parseRelease(item.title),
      item,
      scoringProfile({ scoreProfile: null }, aliases, global),
      { episode: 1 },
    );

    expect(after).not.toBe(before);
    expect(after).toBe(expected.score);
    expect(releases.rows).toHaveLength(1);
  });

  it('passes the profile categories to the search port', async () => {
    const global = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { categories: ['1_2'] });
    const { app, search } = await boot({ global, search: { nyaa: [] } });

    await getReleases(app, '?episode=1').expect(200);

    expect(search.calls).toHaveLength(1);
    expect(search.calls[0]?.categories).toEqual(['1_2']);
  });

  it('lets a series override win over the global profile', async () => {
    const global = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { weights: { subsEng: -50 } });
    const override = { weights: { subsEng: 40 } } as unknown as NonNullable<Series['scoreProfile']>;
    const item = rawRelease({
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][Eng Sub]',
      guid: 'nyaa:series-override',
      seeders: 30,
    });

    const { app, releases } = await boot({
      series: [seriesRow({ scoreProfile: override })],
      global,
      search: { nyaa: [item] },
    });

    await getReleases(app, '?episode=1').expect(200);

    const storedProfile = scoringProfile({ scoreProfile: override }, aliases, global);
    expect(storedProfile.weights.subsEng).toBe(40);
    const expected = scoreRelease(parseRelease(item.title), item, storedProfile, { episode: 1 });
    const globalOnly = scoreRelease(
      parseRelease(item.title),
      item,
      scoringProfile({ scoreProfile: null }, aliases, global),
      { episode: 1 },
    );

    expect(releases.rows[0]?.score).toBe(expected.score);
    expect(expected.score).not.toBe(globalOnly.score);
  });
});

/**
 * T14.3: the scoring previews read stored rows, so a series whose queue was never filled answers
 * `ensureStored` — one search through the exact pipeline `?refresh=true` runs, then the preview's
 * read sees what it wrote. The guards are the test's subject: rows mean no call, a burst shares one
 * call, an empty feed is not re-queried per keystroke and an indexer outage is never a `502`.
 */
describe('ReleasesService.ensureStored — fill an empty series once (T14.3)', () => {
  const searched = rawRelease({
    title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
    guid: 'nyaa:ensure-1',
    seeders: 20,
    category: 'Anime - Non-English-translated',
  });

  it('searches the indexers once and persists the rows when the series has none', async () => {
    const { app, search, releases } = await boot({ search: { nyaa: [searched] } });

    const asked = await app.get(ReleasesService).ensureStored(SERIES_ID, { season: 1 });

    expect(asked).toBe(true);
    expect(search.calls).toHaveLength(1);
    // The season travels, the episode does not: the rows are stored for the whole season.
    expect(search.calls[0]).toMatchObject({ season: 1 });
    expect(search.calls[0]).not.toHaveProperty('episode');
    expect(releases.rows.map((row) => row.guid)).toEqual(['nyaa:ensure-1']);
  });

  it('never calls the search port when the series already has a stored row', async () => {
    const { app, search } = await boot({
      releases: [releaseRow()],
      search: { nyaa: [searched] },
    });

    const asked = await app.get(ReleasesService).ensureStored(SERIES_ID, { season: 1 });

    expect(asked).toBe(false);
    expect(search.calls).toHaveLength(0);
  });

  it('shares one call between concurrent previews', async () => {
    const { app, search } = await boot({ search: { nyaa: [searched] } });
    const service = app.get(ReleasesService);

    const answers = await Promise.all([
      service.ensureStored(SERIES_ID, { season: 1 }),
      service.ensureStored(SERIES_ID, { season: 1 }),
      service.ensureStored(SERIES_ID, { season: 1 }),
    ]);

    expect(answers).toEqual([true, true, true]);
    expect(search.calls).toHaveLength(1);
  });

  it('stays quiet for the cool-down after an empty feed', async () => {
    const { app, search } = await boot({ search: { nyaa: [] } });
    const service = app.get(ReleasesService);

    const first = await service.ensureStored(SERIES_ID, { season: 1 });
    const second = await service.ensureStored(SERIES_ID, { season: 1 });

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(search.calls).toHaveLength(1);
  });

  it('answers false instead of 502 when every indexer is down', async () => {
    const { app, search, releases } = await boot({
      search: {
        nyaa: new IndexerUnavailableError('nyaa down', { indexer: 'nyaa' }),
        tokyotosho: new IndexerUnavailableError('tokyotosho down', { indexer: 'tokyotosho' }),
      },
    });

    const asked = await app.get(ReleasesService).ensureStored(SERIES_ID, { season: 1 });

    expect(asked).toBe(false);
    expect(search.calls).toHaveLength(1);
    expect(releases.rows).toHaveLength(0);
  });

  it('answers 404 for an unknown series without searching', async () => {
    const { app, search } = await boot({ series: [] });

    await expect(app.get(ReleasesService).ensureStored(SERIES_ID)).rejects.toMatchObject({
      status: 404,
    });
    expect(search.calls).toHaveLength(0);
  });
});

/**
 * T17.2, requirement 4: one walk, two paths. The refresh persists the post-walk numbers and the
 * preview re-derives them from the stored rows and the same pages — if the two disagree for a stored
 * row, the preview is not a mirror of the download and the task is not done.
 */
describe('GET /api/v1/series/:id/releases — the refresh and the preview walk together (T17.2)', () => {
  const MULTI = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][Multi-Sub]';
  // A second `multi` row, seeded less: the score leads the ranking (T34.1), so the only row that can
  // overtake a halved multi is a lower-scoring one the ceiling still lets through. A `PT-BR` title
  // would already be the leader and its page could add nothing, so the walk would never buy one.
  const SECOND = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][Multi-Sub]';
  const MULTI_URL = 'https://nyaa.si/view/7001';
  const SECOND_URL = 'https://nyaa.si/view/7002';
  const NO_PTBR = 'Subtitles: French, Spanish';

  const rowsOf = () => [
    rawRelease({ title: MULTI, guid: MULTI_URL, seeders: 10, infoHash: '1'.repeat(40) }),
    // Seeded, because a zero-seeder row is no longer served at all (T23.1): the subject here is the
    // page's halving, not a dead torrent.
    rawRelease({ title: SECOND, guid: SECOND_URL, seeders: 1, infoHash: '2'.repeat(40) }),
  ];

  it('persists the halved multi row and the preview answers the same number and order', async () => {
    const { app, releases, descriptions } = await boot({
      search: { nyaa: rowsOf() },
      pages: { [MULTI_URL]: NO_PTBR },
    });

    await getReleases(app, '?episode=1').expect(200);

    // The walk read the leader (multi, 65) and bought nothing else: its page showed no PT-BR, its
    // price halved to 52, and the second multi row (57, one seeder) now out-scores it with its
    // title-only parse. Both rows are seeded: a 0-seeder row is never served at all (T23.1).
    // The walk read the leader's page, then bought the row that overtook it — whose page this
    // fixture does not serve, which is no evidence and leaves the title's own price.
    expect(descriptions.asked).toEqual([MULTI_URL, SECOND_URL]);
    const stored = releases.rows;
    const multiRow = stored.find((row) => row.guid === MULTI_URL)!;
    const secondRow = stored.find((row) => row.guid === SECOND_URL)!;
    expect(multiRow.score).toBe(52);
    expect(multiRow.reasons).toContain('page_no_ptbr:multi_half');
    expect(secondRow.score).toBe(57);
    expect(multiRow.score).toBeLessThan(secondRow.score);

    // The same stored rows + the same readable page through the preview give the same order and
    // numbers. The order is the health-adjusted one (PA-E1): the halved multi row keeps 10 seeders
    // against the second row's 1, so within the 32-point bonus it still leads the ordering even
    // though its stored score (52) is below the second row's (57) — the scores above do not move.
    const profile = scoringProfile({ scoreProfile: null }, searchAliases(seriesRow()));
    const pages = new Map([[MULTI_URL, { url: MULTI_URL, text: NO_PTBR, files: [] }]]);
    const preview = buildPreview(stored, profile, { season: 1, episode: 1 }, pages);
    const top = [...stored]
      .filter((row) => row.verdict === 'accepted')
      .sort(
        (left, right) =>
          orderScoreOf(right) - orderScoreOf(left) || bySeedersDesc(left.seeders, right.seeders),
      )[0]!;

    expect(preview.rows[0]?.id).toBe(top.id);
    expect(preview.rows[0]?.score).toBe(top.score);
    expect(preview.rows.slice(0, 2).map((row) => row.id)).toEqual([multiRow.id, secondRow.id]);
  });
});

/**
 * T18.2: the refresh reads the file list of an unnumbered pack so the stored row states the
 * episodes it covers. Coverage is not a price — the score, verdict and reasons must be the ones the
 * title earned, with or without the page.
 */
describe('GET /api/v1/series/:id/releases — pack coverage from the file list (T18.2)', () => {
  const PACK_URL = 'https://nyaa.si/view/8201';
  const PACK_TITLE = 'Yagate.Kimi.ni.Naru.S01.1080p.BluRay.x265-GRP';
  const PACK_FILES = [
    '[GRP] Yagate Kimi ni Naru - 01.mkv',
    '[GRP] Yagate Kimi ni Naru - 02.mkv',
    '[GRP] Yagate Kimi ni Naru - 03.mkv',
  ];

  const pack = () =>
    rawRelease({
      title: PACK_TITLE,
      guid: PACK_URL,
      seeders: 20,
      infoHash: '1'.repeat(40),
    });

  const stored = async (
    pages: Readonly<Record<string, string | FakePage>> = {},
  ): Promise<{ row: Release; asked: string[] }> => {
    const harness = await boot({ search: { nyaa: [pack()] }, pages });
    await getReleases(harness.app, '?season=1&episode=1').expect(200);
    const row = harness.releases.rows.find((candidate) => candidate.guid === PACK_URL);
    expect(row).toBeDefined();
    return { row: row!, asked: harness.descriptions.asked };
  };

  it('stores the episodes a successful read names and keeps score, verdict and reasons', async () => {
    const measured = await stored({ [PACK_URL]: { text: '', files: PACK_FILES } });
    const control = await stored();

    expect(measured.asked).toContain(PACK_URL);
    expect((measured.row.parsed as { episodes?: number[] }).episodes).toEqual([1, 2, 3]);
    expect(measured.row.score).toBe(control.row.score);
    expect(measured.row.verdict).toBe(control.row.verdict);
    expect(measured.row.reasons).toEqual(control.row.reasons);
  });

  it('leaves the row with an empty list and the same score when the read fails', async () => {
    const failed = await stored({});
    const control = await stored();

    expect(failed.asked).toContain(PACK_URL);
    expect((failed.row.parsed as { episodes?: number[] }).episodes).toEqual([]);
    expect(failed.row.score).toBe(control.row.score);
    expect(failed.row.verdict).toBe(control.row.verdict);
    expect(failed.row.reasons).toEqual(control.row.reasons);
  });
});

/**
 * T19.1: the title gate on read. Rows archived before the scorer gate existed keep the verdict they
 * earned, so the list re-applies the identity rule (`namesSeries`): what names another show is not
 * served, what names this one is. T18.6 adds the second half: the rows that are served are repriced
 * to the running tuple, so the assertions below compare against the live scorer, not the stored
 * generation.
 */
describe('GET /api/v1/series/:id/releases — the title gate on read (T19.1)', () => {
  const LEGIT = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';
  /** The shape the live database holds: `accepted`, high score, another show's title. */
  const STALE = '[HiroSubs] A Hundred Scenes of AWAJIMA S01E07 [1080p]';

  /**
   * The tuple the running rule produces for a stored row, computed with the real scorer and the
   * same profile/context the service reprices with (T18.6). Comparing against this keeps the T19.1
   * subject — the title gate — while acknowledging that the score/reasons are no longer the
   * archived generation's.
   */
  const liveTuple = (row: Release) => {
    const profile = scoringProfile({ scoreProfile: null }, searchAliases(seriesRow()));
    return scoreWithContext(
      parseRelease(row.title, profile.values, row.category),
      rawReleaseFromRow(row),
      profile,
      { season: seriesRow().seasonIndex },
    );
  };

  it('hides a stale accepted row and serves the rest with the running tuple (T19.1/T18.6)', async () => {
    const stale = releaseRow({
      id: 21,
      title: STALE,
      guid: 'seed:stale',
      infoHash: 'a'.repeat(40),
      score: 57,
      verdict: 'accepted',
      reasons: ['subs:ptbr', 'title_match:Sword Art Online'],
      parsed: parsedWith({ episodes: [1] }),
    });
    const legit = releaseRow({ id: 22, title: LEGIT, guid: 'seed:legit', score: 40 });
    const camrip = releaseRow({
      id: 23,
      title: '[Group] Yagate Kimi ni Naru - 01 [1080p][CAMRip]',
      guid: 'seed:camrip',
      score: 55,
      verdict: 'rejected',
      rejectedReason: 'rejected_term:camrip',
      reasons: ['rejected_term:camrip', 'subs:eng'],
    });
    const englishOnly = releaseRow({
      id: 24,
      title: '[Group] Yagate Kimi ni Naru - 01 [1080p][English Sub]',
      guid: 'seed:eng',
      score: 33,
      verdict: 'rejected',
      rejectedReason: 'missing_required:subs',
      reasons: ['missing_required:subs', 'subs:eng'],
    });
    const otherSeason = releaseRow({
      id: 25,
      title: '[Group] Yagate Kimi ni Naru 2nd Season - 01 [1080p]',
      guid: 'seed:s2',
      score: 12,
      verdict: 'rejected',
      rejectedReason: 'season_mismatch',
      reasons: ['season_mismatch', 'season_mismatch'],
    });

    const { app, releases } = await boot({
      releases: [stale, legit, camrip, englishOnly, otherSeason],
    });

    const response = await getReleases(app, '?refresh=false').expect(200);
    const body = response.body as ReleaseDto[];

    // Stored five, served four: only the row whose title names another show is withheld.
    expect(releases.rows).toHaveLength(5);
    expect(await releases.findById(stale.id)).not.toBeNull();
    expect(body.map((release) => release.id)).not.toContain(stale.id);
    expect(response.headers['x-total-count']).toBe('4');

    // A row that names this series is served with the live tuple: a preference rejection is still a
    // decision (camrip, another season), and T13.2's English acceptance is the running answer even
    // though the archived row was stored as `missing_required:subs`.
    const byId = new Map(body.map((release) => [release.id, release]));
    const legitLive = liveTuple(legit);
    expect(byId.get(legit.id)).toMatchObject({
      verdict: legitLive.verdict,
      score: legitLive.score,
    });
    expect(byId.get(legit.id)?.reasons).toEqual(legitLive.reasons);

    const camripLive = liveTuple(camrip);
    expect(camripLive).toMatchObject({
      verdict: 'rejected',
      rejectedReason: 'rejected_term:camrip',
    });
    expect(byId.get(camrip.id)).toMatchObject({
      verdict: 'rejected',
      rejectedReason: 'rejected_term:camrip',
      score: camripLive.score,
    });
    expect(byId.get(camrip.id)?.reasons).toEqual(camripLive.reasons);

    const englishLive = liveTuple(englishOnly);
    expect(englishLive).toMatchObject({ verdict: 'accepted', rejectedReason: null });
    expect(byId.get(englishOnly.id)).toMatchObject({
      verdict: 'accepted',
      rejectedReason: null,
      score: englishLive.score,
    });

    const seasonLive = liveTuple(otherSeason);
    expect(seasonLive).toMatchObject({ verdict: 'rejected', rejectedReason: 'season_mismatch' });
    expect(byId.get(otherSeason.id)).toMatchObject({
      verdict: 'rejected',
      rejectedReason: 'season_mismatch',
      score: seasonLive.score,
    });
  });

  it('gates the episode filter too and never writes while serving', async () => {
    const stale = releaseRow({
      id: 31,
      title: STALE,
      guid: 'seed:stale-ep',
      score: 57,
      verdict: 'accepted',
      parsed: parsedWith({ episodes: [1] }),
    });
    const legit = releaseRow({ id: 32, title: LEGIT, guid: 'seed:legit-ep', score: 40 });

    const { app, releases } = await boot({ releases: [stale, legit] });
    const before = await releases.count();

    const filtered = await getReleases(app, '?episode=1&refresh=false').expect(200);
    expect((filtered.body as ReleaseDto[]).map((release) => release.id)).toEqual([legit.id]);
    await getReleases(app, '?refresh=false').expect(200);
    await getCoverage(app, '?season=1').expect(200);

    // The read path is a filter, never a sweep (A6): the stale row is still there, just not served.
    expect(await releases.count()).toBe(before);
    expect(releases.rows).toHaveLength(2);
  });

  it('agrees with coverage: a stale row attributes no episode and no pack count', async () => {
    const stale = releaseRow({
      id: 41,
      title: STALE,
      guid: 'seed:stale-cov',
      score: 57,
      verdict: 'accepted',
      parsed: parsedWith({ episodes: [7] }),
    });
    const legit = releaseRow({ id: 42, title: LEGIT, guid: 'seed:legit-cov', score: 40 });

    const { app } = await boot({
      releases: [stale, legit],
      episodes: [episodeRow({ id: 101, number: 1 }), episodeRow({ id: 107, number: 7 })],
    });

    const response = await getCoverage(app, '?season=1').expect(200);
    const coverage = response.body as CoverageDto;
    const episodeOne = coverage.episodes.find((episode) => episode.episode === 1);
    const episodeSeven = coverage.episodes.find((episode) => episode.episode === 7);

    expect(episodeOne).toMatchObject({
      releaseCount: 1,
      acceptedCount: 1,
      bestScore: liveTuple(legit).score,
    });
    // Episode 7 exists only through the stale row: it is reported, with no release behind it.
    expect(episodeSeven).toMatchObject({ releaseCount: 0, acceptedCount: 0, bestScore: null });
    expect(coverage.packs).toBe(0);
    expect(coverage.unnumbered).toBe(0);
  });
});

/**
 * T18.6: the read path is where a stored row catches up with the running rule, and the pool is the
 * one the preview walks. `refresh=false` must repair a stale tuple without a search-port call, and a
 * batch whose title names only episode 300 must not be stored, listed or described for episode 1.
 */
describe('GET /api/v1/series/:id/releases — stored prices and one pool (T18.6)', () => {
  const EP1 = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';
  const BATCH = '[SubsPlease] Yagate Kimi ni Naru S02 Batch 300-312 [1080p][PT-BR]';
  const BATCH_URL = 'https://nyaa.si/view/9301';

  it('reprices a stale stored row on refresh=false and makes no search-port call', async () => {
    // The tuple an older generation wrote: nothing the running rule produces for this title.
    const stale = releaseRow({
      id: 51,
      title: EP1,
      guid: 'seed:stale-price',
      score: 99,
      verdict: 'unsure',
      rejectedReason: null,
      reasons: [],
    });
    const { app, search, releases } = await boot({ releases: [stale] });

    const response = await getReleases(app, '?episode=1&refresh=false').expect(200);
    const body = response.body as ReleaseDto[];
    const stored = releases.rows.find((row) => row.id === stale.id);

    expect(search.calls).toHaveLength(0);
    expect(body).toHaveLength(1);
    expect(body[0]?.score).not.toBe(99);
    expect(body[0]).toMatchObject({ verdict: 'accepted', rejectedReason: null });
    expect(body[0]?.reasons).toContain('subs:ptbr');

    // The repository row was rewritten, not just the response: the next read is already live.
    expect(stored).toMatchObject({
      score: body[0]?.score,
      verdict: 'accepted',
      rejectedReason: null,
    });
    expect(stored?.reasons).toEqual(body[0]?.reasons);
    expect(stored?.fetchedAt).toBe(FETCHED_AT);
  });

  it('stores, lists and describes a batch only for the episodes it names (T18.6)', async () => {
    const feed = [
      rawRelease({
        title: EP1,
        guid: 'nyaa:ep1',
        infoHash: '1'.repeat(40),
        seeders: 10,
      }),
      rawRelease({
        title: BATCH,
        guid: BATCH_URL,
        infoHash: '2'.repeat(40),
        seeders: 20,
      }),
    ];
    const { app, releases } = await boot({ search: { nyaa: feed } });

    const episodeOne = await getReleases(app, '?episode=1&refresh=true').expect(200);
    expect((episodeOne.body as ReleaseDto[]).map((release) => release.title)).not.toContain(BATCH);
    expect(releases.rows.map((row) => row.title)).not.toContain(BATCH);

    // The batch names 300-312, so it is a candidate for 300 and on a series-level read.
    const episode300 = await getReleases(app, '?episode=300&refresh=true').expect(200);
    expect((episode300.body as ReleaseDto[]).map((release) => release.title)).toContain(BATCH);
    expect(releases.rows.map((row) => row.title)).toContain(BATCH);

    const seriesLevel = await getReleases(app, '?refresh=false').expect(200);
    expect((seriesLevel.body as ReleaseDto[]).map((release) => release.title)).toContain(BATCH);
  });

  it('never reads the batch page the episode-1 walk must not consider (T18.6)', async () => {
    // No `S02` in this title on purpose: without it the season gate does not reject the row, so the
    // only thing that can keep it out of the episode-1 walk is the pool predicate itself.
    const NEUTRAL_BATCH = '[SubsPlease] Yagate Kimi ni Naru Batch 300-312 [1080p][x265][Multi-Sub]';
    const feed = [
      rawRelease({ title: EP1, guid: 'nyaa:ep1', infoHash: '3'.repeat(40), seeders: 10 }),
      rawRelease({ title: NEUTRAL_BATCH, guid: BATCH_URL, infoHash: '4'.repeat(40), seeders: 200 }),
    ];
    const { app, descriptions } = await boot({
      search: { nyaa: feed },
      pages: { [BATCH_URL]: 'Subtitles: PT-BR' },
    });

    await getReleases(app, '?episode=1&refresh=true').expect(200);

    expect(descriptions.asked).not.toContain(BATCH_URL);
  });
});

/**
 * T18.7: coverage is a price read too. The stored row keeps the tuple of the rule generation that
 * wrote it, so `GET /releases/coverage` must run the running rule before it counts — otherwise a
 * profile edit answers the old generation until somebody opens the releases tab. The episode list
 * is the opposite case: it reads only `parsed`, so it must stay untouched (no `ReleasesService` in
 * `SeriesService`) and this block pins both halves.
 */
describe('GET /api/v1/series/:id/releases/coverage — the running rule (T18.7)', () => {
  const EP1 = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';
  const MULTI = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][Multi-Sub]';
  const MULTI_URL = 'https://nyaa.si/view/7001';
  const CAMRIP_URL = 'https://nyaa.si/view/7002';
  const CAMRIP = '[Group] Yagate Kimi ni Naru - 01 [1080p][CAMRip]';

  /** The profile the service builds: the stored global over the defaults, plus the series aliases. */
  const effectiveProfile = (global: ReturnType<typeof mergeScoreProfile>) =>
    scoringProfile({ scoreProfile: null }, searchAliases(seriesRow()), global);

  /** What the running rule answers for one stored row on a series-level coverage read. */
  const liveTuple = (row: Release, profile: ReturnType<typeof mergeScoreProfile>) =>
    scoreWithContext(
      parseRelease(row.title, profile.values, row.category),
      rawReleaseFromRow(row),
      profile,
      { season: seriesRow().seasonIndex },
    );

  it('a verdict-level profile change reaches coverage with no refresh read in between', async () => {
    // The tuple the previous generation wrote: this title was accepted and worth 50, and no feed
    // read has run since the rule change below.
    const stale = releaseRow({
      id: 61,
      title: EP1,
      guid: 'seed:live-cov',
      score: 50,
      verdict: 'accepted',
      rejectedReason: null,
      reasons: ['subs:ptbr'],
      parsed: parsedWith({ episodes: [1] }),
    });
    const global = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      rejected: [...DEFAULT_SCORE_PROFILE.rejected, '1080p'],
    });
    const profile = effectiveProfile(global);
    const live = liveTuple(stale, profile);
    expect(live).toMatchObject({ verdict: 'rejected', rejectedReason: 'rejected_term:1080p' });

    const { app, releases } = await boot({
      series: [seriesRow({ episodesTotal: null })],
      episodes: [episodeRow({ number: 1 })],
      releases: [stale],
      global,
    });

    const response = await getCoverage(app, '?season=1').expect(200);
    const coverage = response.body as CoverageDto;

    // The live rule's answer, not the stored rows': the stored row still says accepted/50 because
    // coverage is read-only, and the count it feeds is a rejection.
    expect(coverage.episodes[0]).toMatchObject({
      episode: 1,
      releaseCount: 1,
      acceptedCount: 0,
      bestScore: live.score,
    });
    expect(coverage.episodes[0]?.bestScore).not.toBe(50);
    expect(releases.rows[0]).toMatchObject({ score: 50, verdict: 'accepted' });
  });

  it('prices without writing and asks the page cache only', async () => {
    const multi = releaseRow({
      id: 71,
      title: MULTI,
      guid: MULTI_URL,
      score: 10,
      verdict: 'unsure',
      rejectedReason: null,
      reasons: [],
      parsed: parsedWith({ episodes: [1], subs: 'multi' }),
    });
    const camrip = releaseRow({
      id: 72,
      title: CAMRIP,
      guid: CAMRIP_URL,
      score: 60,
      verdict: 'rejected',
      rejectedReason: 'rejected_term:camrip',
      reasons: ['rejected_term:camrip'],
      parsed: parsedWith({ episodes: [1] }),
    });
    const { app, releases, descriptions } = await boot({
      series: [seriesRow({ episodesTotal: null })],
      episodes: [episodeRow({ number: 1 })],
      releases: [multi, camrip],
      pages: { [MULTI_URL]: 'Subtitles: PT-BR', [CAMRIP_URL]: 'Subtitles: PT-BR' },
    });
    const write = vi.spyOn(releases, 'updatePrice');

    const response = await getCoverage(app, '?season=1').expect(200);
    const coverage = response.body as CoverageDto;

    // Read-only endpoint: the stored rows keep the old tuple, the response carries the live one.
    expect(write).not.toHaveBeenCalled();
    expect(releases.rows.find((row) => row.id === multi.id)).toMatchObject({
      score: 10,
      verdict: 'unsure',
    });
    expect(coverage.episodes[0]?.acceptedCount).toBe(1);

    // The walk is cache-only on every call, and it never spends a read on a gate-rejected row.
    expect(descriptions.calls.length).toBeGreaterThan(0);
    for (const call of descriptions.calls) expect(call.maxFetches).toBe(0);
    expect(descriptions.asked).toEqual([]);
    expect(descriptions.cachedAsked).toContain(MULTI_URL);
    expect(descriptions.cachedAsked).not.toContain(CAMRIP_URL);
  });

  it('leaves the episode list derivation on `parsed` and out of ReleasesService', async () => {
    // `GET /series/:id` builds its list from the same stored rows, but it reads only their `parsed`.
    // A stale tuple therefore cannot move an episode, whatever coverage prices.
    const stale = releaseRow({
      id: 81,
      title: EP1,
      guid: 'seed:detail',
      score: 999,
      verdict: 'rejected',
      rejectedReason: 'stale_generation',
      reasons: ['stale:reason'],
      parsed: parsedWith({ episodes: [1], season: 1 }),
    });
    const live = {
      ...stale,
      score: 57,
      verdict: 'accepted' as const,
      rejectedReason: null,
      reasons: ['subs:ptbr'],
    };
    const context = { seriesId: SERIES_ID, monitored: true, season: 1 };

    const fromStale = buildEpisodeList([], [stale], 3, context);
    const fromLive = buildEpisodeList([], [live], 3, context);

    expect(fromStale.map((episode) => episode.number)).toEqual([1, 2, 3]);
    expect(fromLive.map((episode) => episode.number)).toEqual(
      fromStale.map((episode) => episode.number),
    );

    // The over-fix would be injecting ReleasesService into SeriesService: the detail route would
    // then price and write on every screen load. The list must stay off that dependency.
    const dependencies = (Reflect.getMetadata('design:paramtypes', SeriesService) ??
      []) as unknown[];
    expect(dependencies).not.toContain(ReleasesService);
  });
});
