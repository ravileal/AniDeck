import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import {
  DEFAULT_SCORE_PROFILE,
  mergeScoreProfile,
  parseRelease,
  scoreRelease,
} from '@ravileal/anime-tracker-indexers';
import type { IndexerId, RawRelease } from '@ravileal/anime-tracker-indexers';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { createValidationPipe } from '../common/validation.js';
import { loadConfig } from '../config/config.js';
import { APP_CONFIG } from '../config/config.module.js';
import { DATABASE_CONTEXT } from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import type { Release } from '../db/types.js';
import { RELEASES_SEARCH_PORT } from '../releases/releases.providers.js';
import type {
  ReleaseSearchInput,
  ReleaseSearchOutcome,
  ReleaseSearchPort,
} from '../releases/releases.providers.js';
import { ANILIST_CLIENT } from './series.providers.js';
import type { ScoringDto, ScoringPreviewDto } from './series.scoring.dto.js';
import { AniListStub, RecordingPublisher, YAGATE } from '../../test/series/helpers.js';
import { missingWebDist } from '../../test/helpers.js';

/**
 * T9.11 route acceptance against the real `AppModule` and in-memory SQLite: the rules payload
 * counts the stored releases, PATCH persists (or clears) the profile, a weight edit reaches the
 * scorer through `GET /releases`, and the preview persists nothing.
 */

const FETCHED_AT = '2026-10-30T03:00:00.000Z';
const SERIES_ID = 1;

/** Returns exactly the feed the test seeds, so a refresh always upserts the same rows. */
class FakeSearchPort implements ReleaseSearchPort {
  readonly calls: ReleaseSearchInput[] = [];
  releases: RawRelease[] = [];

  async search(input: ReleaseSearchInput): Promise<ReleaseSearchOutcome[]> {
    this.calls.push(input);
    return [{ indexer: 'nyaa' as IndexerId, releases: [...this.releases], error: null }];
  }
}

interface Harness {
  app: NestExpressApplication;
  db: DatabaseContext;
  search: FakeSearchPort;
  close(): Promise<void>;
}

const openApps: Harness[] = [];
let libraryPath = '';

const boot = async (): Promise<Harness> => {
  libraryPath = mkdtempSync(join(tmpdir(), 'anime-tracker-scoring-'));
  const dbPath = ':memory:';
  process.env.DB_PATH = dbPath;
  const config = loadConfig({
    DB_PATH: dbPath,
    LIBRARY_PATH: libraryPath,
    WEB_DIST: missingWebDist(),
    HUB_URL: 'http://127.0.0.1:8095',
  });
  const search = new FakeSearchPort();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(ANILIST_CLIENT)
    .useValue(new AniListStub())
    .overrideProvider(EVENT_PUBLISHER)
    .useValue(new RecordingPublisher())
    .overrideProvider(RELEASES_SEARCH_PORT)
    .useValue(search)
    .compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  app.useGlobalPipes(createValidationPipe());
  await app.init();

  await request(app.getHttpServer())
    .post('/api/v1/series')
    .send({ anilistId: YAGATE.anilistId })
    .expect(201);

  const harness: Harness = {
    app,
    db: app.get<DatabaseContext>(DATABASE_CONTEXT),
    search,
    async close(): Promise<void> {
      await app.close();
    },
  };
  openApps.push(harness);
  return harness;
};

beforeEach(() => {
  libraryPath = '';
});

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  if (libraryPath !== '') rmSync(libraryPath, { recursive: true, force: true });
});

interface SeedOptions {
  title: string;
  size?: number;
  seeders?: number;
  category?: string | null;
}

const asRaw = (options: SeedOptions): RawRelease => ({
  indexer: 'nyaa',
  title: options.title,
  guid: `guid:${options.title}`,
  link: `https://example.test/${encodeURIComponent(options.title)}`,
  torrentUrl: null,
  infoHash: null,
  size: options.size ?? 1_000_000_000,
  seeders: options.seeders ?? 10,
  leechers: 0,
  category: options.category ?? null,
  trusted: false,
  publishedAt: null,
  raw: {},
});

const FALLBACK_ALIASES = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
  aliases: ['Yagate Kimi ni Naru'],
});

const seedRelease = async (harness: Harness, options: SeedOptions): Promise<Release> => {
  const raw = asRaw(options);
  const parsed = parseRelease(raw.title);
  // The production refresh scores with the derived title aliases and the requested context; mirror
  // that baseline so a weight-only PATCH changes exactly that weight's contribution.
  const scored = scoreRelease(parsed, raw, FALLBACK_ALIASES, { season: 1, episode: 1 });
  const [row] = await harness.db.releases.upsertMany([
    {
      seriesId: SERIES_ID,
      indexer: raw.indexer,
      title: raw.title,
      guid: raw.guid,
      infoHash: raw.infoHash,
      size: raw.size,
      seeders: raw.seeders ?? 0,
      category: raw.category,
      parsed: parsed as unknown as Record<string, unknown>,
      score: scored.score,
      verdict: scored.verdict,
      rejectedReason: scored.rejectedReason,
      reasons: scored.reasons,
      fetchedAt: FETCHED_AT,
    },
  ]);
  if (row === undefined) throw new Error('seed release was not persisted');
  return row;
};

const getScoring = (harness: Harness) =>
  request(harness.app.getHttpServer()).get(`/api/v1/series/${SERIES_ID}/scoring`);

const patchScoring = (harness: Harness, body: unknown) =>
  request(harness.app.getHttpServer())
    .patch(`/api/v1/series/${SERIES_ID}/scoring`)
    .send(body as object);

const previewScoring = (harness: Harness, body: unknown, query = '') =>
  request(harness.app.getHttpServer())
    .post(`/api/v1/series/${SERIES_ID}/scoring/preview${query}`)
    .send(body as object);

const group = (dto: ScoringDto, key: string) => dto.attributes.find((entry) => entry.key === key);

const countOf = (dto: ScoringDto, key: string, value: string): number =>
  group(dto, key)?.values.find((entry) => entry.value === value)?.count ?? -1;

const seedThree = async (harness: Harness): Promise<void> => {
  await seedRelease(harness, {
    title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][WEB-DL][x264][PT-BR]',
    size: 1_500_000_000,
    seeders: 60,
    category: 'Anime - Non-English-translated',
  });
  await seedRelease(harness, {
    title: '[Other] Yagate Kimi ni Naru - 02 [720p][TV][x265][Eng Sub]',
    seeders: 5,
    category: 'Anime - English-translated',
  });
  await seedRelease(harness, {
    title: '[Group] Yagate Kimi ni Naru - 03 [1080p][Eng Sub]',
    seeders: 0,
  });
};

describe('GET /api/v1/series/:id/scoring', () => {
  it('answers the effective profile and one counted group per attribute', async () => {
    const harness = await boot();
    await seedThree(harness);

    const response = await getScoring(harness).expect(200);
    const dto = response.body as ScoringDto;

    expect(dto.seriesId).toBe(SERIES_ID);
    expect(dto.stored).toBe(false);
    expect(dto.releaseCount).toBe(3);
    expect(dto.profile.weights).toEqual(DEFAULT_SCORE_PROFILE.weights);
    expect(dto.defaults.weights).toEqual(DEFAULT_SCORE_PROFILE.weights);
    expect(dto.attributes.map((entry) => entry.key)).toEqual([
      'subs',
      'resolution',
      'codec',
      'source',
      'seeders',
      'trusted',
      'category',
      'size',
      'group',
    ]);

    expect(countOf(dto, 'subs', 'ptbr')).toBe(1);
    expect(countOf(dto, 'subs', 'eng')).toBe(2);
    expect(countOf(dto, 'subs', 'multi')).toBe(0);
    expect(countOf(dto, 'resolution', '1080p')).toBe(2);
    expect(countOf(dto, 'resolution', '720p')).toBe(1);
    expect(countOf(dto, 'resolution', '2160p')).toBe(0);
    expect(countOf(dto, 'codec', 'h264')).toBe(1);
    expect(countOf(dto, 'codec', 'h265')).toBe(1);
    expect(countOf(dto, 'source', 'WEB')).toBe(1);
    expect(countOf(dto, 'source', 'TV')).toBe(1);
    expect(countOf(dto, 'seeders', '50')).toBe(1);
    expect(countOf(dto, 'seeders', '10')).toBe(0);
    expect(countOf(dto, 'seeders', '1')).toBe(1);
    expect(countOf(dto, 'seeders', '0')).toBe(1);
    expect(countOf(dto, 'trusted', 'false')).toBe(3);
    expect(countOf(dto, 'category', 'non_english')).toBe(1);
    expect(countOf(dto, 'category', 'english')).toBe(1);
    expect(countOf(dto, 'category', 'none')).toBe(1);
    expect(countOf(dto, 'group', 'SubsPlease')).toBe(1);

    expect(group(dto, 'subs')?.values.find((entry) => entry.value === 'ptbr')?.weight).toBe(30);
    expect(group(dto, 'resolution')?.values.find((entry) => entry.value === '1080p')?.weight).toBe(
      10,
    );
    expect(group(dto, 'seeders')?.values.find((entry) => entry.value === '0')?.weight).toBe(0);
  });

  it('answers 404 for an unknown series', async () => {
    const harness = await boot();
    const response = await request(harness.app.getHttpServer())
      .get('/api/v1/series/999/scoring')
      .expect(404);
    expect(response.body).toEqual({ error: 'not_found' });
  });
});

describe('PATCH /api/v1/series/:id/scoring', () => {
  it('persists a partial weights patch and reports stored: true on the next GET', async () => {
    const harness = await boot();
    await seedThree(harness);

    const patched = await patchScoring(harness, { weights: { subsEng: 5 } }).expect(200);
    const patchedDto = patched.body as ScoringDto;
    expect(patchedDto.stored).toBe(true);
    expect(patchedDto.profile.weights.subsEng).toBe(5);
    expect(patchedDto.profile.weights.subsPtbr).toBe(30);

    const read = await getScoring(harness).expect(200);
    const dto = read.body as ScoringDto;
    expect(dto.stored).toBe(true);
    expect(dto.profile.weights.subsEng).toBe(5);
  });

  it('answers 400 with every error and stores nothing', async () => {
    const harness = await boot();
    await seedThree(harness);
    await patchScoring(harness, {
      weights: { subsEng: 5 },
      preferredGroups: ['SubsPlease'],
    }).expect(200);

    const invalid = await patchScoring(harness, {
      weights: { subsEng: 1.5, nope: 1 },
      preferPtbr: 'yes',
    }).expect(400);

    expect(invalid.body).toMatchObject({
      error: 'invalid_score_profile',
      errors: [
        'preferPtbr:expected_boolean',
        'weights:subsEng:expected_integer',
        'weights:unknown_key:nope',
      ],
    });

    const dto = (await getScoring(harness).expect(200)).body as ScoringDto;
    expect(dto.stored).toBe(true);
    expect(dto.profile.weights.subsEng).toBe(5);
    expect(dto.profile.preferredGroups).toEqual(['SubsPlease']);
  });

  it('stores NULL when the body deep-equals the defaults (Restaurar padrão)', async () => {
    const harness = await boot();
    await patchScoring(harness, { weights: { subsEng: 5 } }).expect(200);

    const reset = await patchScoring(harness, DEFAULT_SCORE_PROFILE).expect(200);
    const dto = reset.body as ScoringDto;
    expect(dto.stored).toBe(false);
    expect(dto.profile.weights).toEqual(DEFAULT_SCORE_PROFILE.weights);
    expect((await getScoring(harness).expect(200)).body).toMatchObject({ stored: false });
  });

  it('changes GET /releases scores for the same stored rows', async () => {
    const harness = await boot();
    const seeded = await seedRelease(harness, {
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][Eng Sub]',
      seeders: 20,
    });
    harness.search.releases = [
      asRaw({
        title: seeded.title,
        seeders: 20,
      }),
    ];

    await patchScoring(harness, { weights: { subsEng: 30 } }).expect(200);

    const response = await request(harness.app.getHttpServer())
      .get(`/api/v1/series/${SERIES_ID}/releases?season=1&episode=1`)
      .expect(200);
    const body = response.body as { id: number; score: number }[];

    expect(body).toHaveLength(1);
    expect(body[0]?.id).toBe(seeded.id);
    expect(body[0]?.score).toBe(seeded.score + 40);
  });
});

describe('POST /api/v1/series/:id/scoring/preview', () => {
  it('re-scores with the candidate, persists nothing and reports the counters', async () => {
    const harness = await boot();
    const first = await seedRelease(harness, {
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][Eng Sub]',
      seeders: 20,
    });
    const second = await seedRelease(harness, {
      title: '[Other] Yagate Kimi ni Naru - 01 [720p][Eng Sub]',
      seeders: 5,
    });

    const response = await previewScoring(
      harness,
      { preferPtbr: false, weights: { subsEng: 30 } },
      '?season=1&episode=1',
    ).expect(200);
    const dto = response.body as ScoringPreviewDto;

    expect(dto.releaseCount).toBe(2);
    expect(dto.changedScore).toBe(2);
    expect(dto.changedVerdict).toBe(2);
    expect(dto.rows).toHaveLength(2);
    expect(dto.rows.map((row) => row.id).sort()).toEqual([first.id, second.id].sort());
    expect(dto.rows[0]?.newScore).toBeGreaterThanOrEqual(dto.rows[1]?.newScore ?? 0);
    expect(dto.rows.every((row) => row.oldScore !== row.newScore)).toBe(true);

    // Nothing persisted: rows keep their old score/verdict and the stored profile is unchanged.
    const storedFirst = await harness.db.releases.findById(first.id);
    const storedSecond = await harness.db.releases.findById(second.id);
    expect(storedFirst?.score).toBe(first.score);
    expect(storedSecond?.score).toBe(second.score);
    const scoring = (await getScoring(harness).expect(200)).body as ScoringDto;
    expect(scoring.stored).toBe(false);
    expect(scoring.profile.weights.subsEng).toBe(-10);
  });

  it('rejects an invalid candidate with 400 and changes nothing', async () => {
    const harness = await boot();
    await seedRelease(harness, {
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][Eng Sub]',
    });

    const response = await previewScoring(harness, { weights: { subsEng: 101 } }).expect(400);
    expect(response.body).toMatchObject({
      error: 'invalid_score_profile',
      errors: ['weights:subsEng:out_of_range'],
    });
  });
});

/** Guard: the route must keep using the stored profile, not a global default. */
describe('scoring profile merge', () => {
  it('keeps a partial patch over the stored profile', () => {
    const stored = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      preferredGroups: ['SubsPlease'],
      weights: { subsEng: 5 },
    });
    expect(stored.preferredGroups).toEqual(['SubsPlease']);
    expect(stored.weights.subsEng).toBe(5);
    expect(stored.weights.subsPtbr).toBe(30);
  });
});

const patchGlobal = (harness: Harness, body: unknown) =>
  request(harness.app.getHttpServer())
    .patch('/api/v1/scoring')
    .send(body as object);

const deleteSeriesScoring = (harness: Harness) =>
  request(harness.app.getHttpServer()).delete(`/api/v1/series/${SERIES_ID}/scoring`);

const deleteGlobal = (harness: Harness) =>
  request(harness.app.getHttpServer()).delete('/api/v1/scoring');

/** The column exactly as persisted: inheritance lives or dies by these keys. */
const storedPatch = async (harness: Harness): Promise<unknown> => {
  const row = await harness.db
    .knex('series')
    .where('id', SERIES_ID)
    .first<{ score_profile: string | null }>('score_profile');
  return row?.score_profile == null ? null : JSON.parse(row.score_profile);
};

describe('T11.2 inheritance: series patch → global → defaults', () => {
  it('PATCH stores only the patch, so unnamed keys keep the global values', async () => {
    const harness = await boot();
    await patchGlobal(harness, {
      weights: { subsEng: 25 },
      preferredGroups: ['Global Group'],
    }).expect(200);

    const patched = await patchScoring(harness, { weights: { subsPtbr: 60 } }).expect(200);
    const dto = patched.body as ScoringDto;

    expect(dto.source).toBe('series');
    expect(dto.stored).toBe(true);
    expect(dto.profile.weights.subsPtbr).toBe(60);
    expect(dto.profile.weights.subsEng).toBe(25);
    expect(dto.profile.preferredGroups).toEqual(['Global Group']);
    expect(await storedPatch(harness)).toEqual({ weights: { subsPtbr: 60 } });

    const read = (await getScoring(harness).expect(200)).body as ScoringDto;
    expect(read.source).toBe('series');
    expect(read.profile.weights.subsEng).toBe(25);
  });

  it('DELETE clears the column and the series follows the global profile again', async () => {
    const harness = await boot();
    await patchGlobal(harness, { weights: { subsEng: 25 } }).expect(200);
    await patchScoring(harness, { weights: { subsPtbr: 60 } }).expect(200);

    await deleteSeriesScoring(harness).expect(204);

    expect(await storedPatch(harness)).toBeNull();
    const dto = (await getScoring(harness).expect(200)).body as ScoringDto;
    expect(dto.stored).toBe(false);
    expect(dto.source).toBe('global');
    expect(dto.profile.weights.subsPtbr).toBe(DEFAULT_SCORE_PROFILE.weights.subsPtbr);
    expect(dto.profile.weights.subsEng).toBe(25);
  });

  it('reports source defaults, global and series as the layers change', async () => {
    const harness = await boot();

    expect(((await getScoring(harness).expect(200)).body as ScoringDto).source).toBe('defaults');

    await patchGlobal(harness, { weights: { subsEng: 25 } }).expect(200);
    expect(((await getScoring(harness).expect(200)).body as ScoringDto).source).toBe('global');

    await patchScoring(harness, { weights: { subsPtbr: 60 } }).expect(200);
    expect(((await getScoring(harness).expect(200)).body as ScoringDto).source).toBe('series');

    await deleteGlobal(harness).expect(204);
    expect(((await getScoring(harness).expect(200)).body as ScoringDto).source).toBe('series');

    await deleteSeriesScoring(harness).expect(204);
    expect(((await getScoring(harness).expect(200)).body as ScoringDto).source).toBe('defaults');
  });

  it('reports a stored profile equal to the global as source global', async () => {
    const harness = await boot();
    const global = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { weights: { subsEng: 25 } });
    await harness.db.settings.put('scoring.profile', JSON.stringify(global));
    // A row written before T11.2 is a complete profile: it overrides everything, even when equal.
    await harness.db
      .knex('series')
      .where('id', SERIES_ID)
      .update({ score_profile: JSON.stringify(global) });

    const dto = (await getScoring(harness).expect(200)).body as ScoringDto;
    expect(dto.stored).toBe(true);
    expect(dto.source).toBe('global');
    expect(dto.profile.weights.subsEng).toBe(25);
  });

  it('answers 404 when deleting the override of an unknown series', async () => {
    const harness = await boot();
    const response = await request(harness.app.getHttpServer())
      .delete('/api/v1/series/999/scoring')
      .expect(404);
    expect(response.body).toEqual({ error: 'not_found' });
  });
});

describe('T11.2 preview re-parses with the candidate values', () => {
  it('reflects a changed value weight', async () => {
    const harness = await boot();
    const seeded = await seedRelease(harness, {
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      seeders: 10,
    });

    const baseline = (await previewScoring(harness, {}).expect(200)).body as ScoringPreviewDto;
    expect(baseline.rows[0]?.id).toBe(seeded.id);

    const changed = (await previewScoring(harness, { weights: { res1080p: 60 } }).expect(200))
      .body as ScoringPreviewDto;

    expect(changed.changedScore).toBe(1);
    expect(changed.rows[0]?.newScore).toBe((baseline.rows[0]?.newScore ?? 0) + 50);
    expect(changed.rows[0]?.reasons).toContain('resolution:1080p');
  });

  it('reflects a changed value pattern: a custom 1440p rule is parsed and scored', async () => {
    const harness = await boot();
    const seeded = await seedRelease(harness, {
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1440p][PT-BR]',
      seeders: 10,
    });
    // The stored row predates the rule: the default parser sees no resolution at all.
    expect((seeded.parsed as { resolution: unknown }).resolution).toBeNull();

    const baseline = (await previewScoring(harness, {}).expect(200)).body as ScoringPreviewDto;
    expect(baseline.rows[0]?.reasons).not.toContain('resolution:1440p');

    const changed = (
      await previewScoring(harness, {
        values: {
          resolutions: [{ id: '1440p', label: '1440p', patterns: ['/\\b1440p\\b/i'], weight: 40 }],
        },
      }).expect(200)
    ).body as ScoringPreviewDto;

    expect(changed.changedScore).toBe(1);
    const row = changed.rows[0];
    expect(row?.id).toBe(seeded.id);
    expect(row?.reasons).toContain('resolution:1440p');
    expect(row?.newScore).toBe((baseline.rows[0]?.newScore ?? 0) + 40);

    // Nothing was persisted: the stored parse still has no resolution and the column is untouched.
    const stored = await harness.db.releases.findById(seeded.id);
    expect((stored?.parsed as { resolution: unknown }).resolution).toBeNull();
    expect(await storedPatch(harness)).toBeNull();
  });
});
