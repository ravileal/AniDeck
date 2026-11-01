import 'reflect-metadata';
import {
  DEFAULT_SCORE_PROFILE,
  parseRelease,
  scoreRelease,
} from '@ravileal/anime-tracker-indexers';
import type { RawRelease } from '@ravileal/anime-tracker-indexers';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { SCORING_PROFILE_KEY } from '../db/repositories/settings.repository.js';
import type { ScoringDto, ScoringPreviewDto } from '../series/series.scoring.dto.js';
import { createSeriesTestApp, YAGATE } from '../../test/series/helpers.js';
import type { SeriesTestApp } from '../../test/series/helpers.js';

/**
 * T11.2 global profile routes against the real `AppModule` and in-memory SQLite: the defaults are
 * reported as such, a PATCH stores the one row, an invalid body writes nothing, DELETE restores the
 * defaults and a stored row that no longer validates reads as defaults instead of crashing.
 */

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (): Promise<SeriesTestApp> => {
  const app = await createSeriesTestApp();
  openApps.push(app);
  return app;
};

const getScoring = (app: SeriesTestApp) => request(app.app.getHttpServer()).get('/api/v1/scoring');

const patchScoring = (app: SeriesTestApp, body: unknown) =>
  request(app.app.getHttpServer())
    .patch('/api/v1/scoring')
    .send(body as object);

const deleteScoring = (app: SeriesTestApp) =>
  request(app.app.getHttpServer()).delete('/api/v1/scoring');

const previewScoring = (app: SeriesTestApp, body: unknown) =>
  request(app.app.getHttpServer())
    .post('/api/v1/scoring/preview')
    .send(body as object);

describe('GET /api/v1/scoring', () => {
  it('answers the app defaults with source defaults and zero counts', async () => {
    const app = await boot();

    const response = await getScoring(app).expect(200);
    const dto = response.body as ScoringDto;

    expect(dto.seriesId).toBeNull();
    expect(dto.source).toBe('defaults');
    expect(dto.stored).toBe(false);
    expect(dto.releaseCount).toBe(0);
    expect(dto.profile).toEqual(DEFAULT_SCORE_PROFILE);
    expect(dto.profile.values.subtitles.map((rule) => rule.id)).toEqual([
      'ptbr',
      'multi',
      'raw',
      'eng',
      'unknown',
    ]);
    expect(dto.attributes.map((group) => group.key)).toEqual([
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
    expect(
      dto.attributes.flatMap((group) => group.values).every((value) => value.count === 0),
    ).toBe(true);
    expect(dto.attributes.find((group) => group.key === 'subs')?.values[0]).toMatchObject({
      value: 'ptbr',
      key: 'subsPtbr',
      weight: 30,
    });
  });
});

describe('PATCH /api/v1/scoring', () => {
  it('stores the profile and the next GET answers stored: true from the global layer', async () => {
    const app = await boot();

    const patched = await patchScoring(app, { weights: { subsEng: 25 } }).expect(200);
    const patchedDto = patched.body as ScoringDto;
    expect(patchedDto.seriesId).toBeNull();
    expect(patchedDto.source).toBe('global');
    expect(patchedDto.stored).toBe(true);
    expect(patchedDto.profile.weights.subsEng).toBe(25);
    expect(patchedDto.profile.weights.subsPtbr).toBe(30);

    const read = await getScoring(app).expect(200);
    const dto = read.body as ScoringDto;
    expect(dto.stored).toBe(true);
    expect(dto.source).toBe('global');
    expect(dto.profile.weights.subsEng).toBe(25);
  });

  it('answers 400 invalid_profile with every error and writes nothing', async () => {
    const app = await boot();

    const invalid = await patchScoring(app, {
      weights: { subsEng: 1.5, nope: 1 },
      preferPtbr: 'yes',
    }).expect(400);

    expect(invalid.body).toMatchObject({
      error: 'invalid_profile',
      errors: [
        'preferPtbr:expected_boolean',
        'weights:subsEng:expected_integer',
        'weights:unknown_key:nope',
      ],
    });

    const dto = (await getScoring(app).expect(200)).body as ScoringDto;
    expect(dto.stored).toBe(false);
    expect(dto.profile.weights).toEqual(DEFAULT_SCORE_PROFILE.weights);
  });
});

describe('DELETE /api/v1/scoring', () => {
  it('answers 204 and restores the defaults', async () => {
    const app = await boot();
    await patchScoring(app, { weights: { subsEng: 25 } }).expect(200);

    await deleteScoring(app).expect(204);

    const dto = (await getScoring(app).expect(200)).body as ScoringDto;
    expect(dto.stored).toBe(false);
    expect(dto.source).toBe('defaults');
    expect(dto.profile.weights.subsEng).toBe(DEFAULT_SCORE_PROFILE.weights.subsEng);

    // Idempotent: deleting a row that is already gone is still a 204.
    await deleteScoring(app).expect(204);
  });
});

describe('a stored global profile that no longer validates', () => {
  it('reads as the defaults instead of crashing', async () => {
    const app = await boot();

    await app.db.settings.put(SCORING_PROFILE_KEY, '{not json');
    const invalidJson = (await getScoring(app).expect(200)).body as ScoringDto;
    expect(invalidJson.source).toBe('defaults');
    expect(invalidJson.profile.weights).toEqual(DEFAULT_SCORE_PROFILE.weights);

    await app.db.settings.put(
      SCORING_PROFILE_KEY,
      JSON.stringify({ weights: { subsEng: 'nope' } }),
    );
    const invalidShape = (await getScoring(app).expect(200)).body as ScoringDto;
    expect(invalidShape.source).toBe('defaults');
    expect(invalidShape.profile.weights).toEqual(DEFAULT_SCORE_PROFILE.weights);
  });
});

describe('POST /api/v1/scoring/preview', () => {
  const seedRelease = async (
    app: SeriesTestApp,
    seriesId: number,
  ): Promise<{ id: number; score: number }> => {
    const title = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';
    const parsed = parseRelease(title);
    const raw: RawRelease = {
      indexer: 'nyaa',
      title,
      guid: `guid:${title}`,
      link: `https://example.test/${encodeURIComponent(title)}`,
      torrentUrl: null,
      infoHash: null,
      size: 1_000_000_000,
      seeders: 10,
      leechers: 0,
      category: null,
      trusted: false,
      publishedAt: null,
      raw: {},
    };
    // The stored row carries the real default score, so the candidate's delta is measurable.
    const score = scoreRelease(parsed, raw, DEFAULT_SCORE_PROFILE).score;
    const [row] = await app.db.releases.upsertMany([
      {
        seriesId,
        indexer: 'nyaa',
        title,
        guid: raw.guid,
        infoHash: null,
        size: raw.size,
        seeders: raw.seeders ?? 0,
        category: null,
        parsed: parsed as unknown as Record<string, unknown>,
        score,
        verdict: 'accepted',
        rejectedReason: null,
        reasons: ['subs:ptbr'],
        fetchedAt: '2026-10-31T03:00:00.000Z',
      },
    ]);
    if (row === undefined) throw new Error('seed release was not persisted');
    return { id: row.id, score: row.score };
  };

  it('re-scores the series stored releases with the candidate and persists nothing', async () => {
    const app = await boot();
    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);
    const seriesId = created.body.id as number;
    const seeded = await seedRelease(app, seriesId);

    const response = await previewScoring(app, {
      seriesId,
      profile: { weights: { res1080p: 60 } },
    }).expect(200);
    const dto = response.body as ScoringPreviewDto;

    expect(dto.releaseCount).toBe(1);
    expect(dto.changedScore).toBe(1);
    expect(dto.rows[0]).toMatchObject({ id: seeded.id, oldScore: seeded.score });
    expect(dto.rows[0]?.newScore).toBe(seeded.score + 50);

    const stored = await app.db.releases.findById(seeded.id);
    expect(stored?.score).toBe(seeded.score);
    const global = (await getScoring(app).expect(200)).body as ScoringDto;
    expect(global.stored).toBe(false);
  });

  it('answers 404 for an unknown series and 400 without a seriesId', async () => {
    const app = await boot();

    const missing = await previewScoring(app, { seriesId: 999 }).expect(404);
    expect(missing.body).toEqual({ error: 'not_found' });

    const invalid = await previewScoring(app, { profile: { weights: { subsEng: 20 } } }).expect(
      400,
    );
    expect(invalid.body).toEqual({ error: 'invalid_series_id' });
  });
});
