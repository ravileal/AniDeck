import 'reflect-metadata';
import {
  DEFAULT_SCORE_PROFILE,
  DESCRIPTION_PARSER_VERSION,
  parseRelease,
  scoreRelease,
  scoreWithContext,
} from '@ravileal/anime-tracker-indexers';
import type { RawRelease } from '@ravileal/anime-tracker-indexers';
import type { AttributeSet } from '@ravileal/anime-tracker-indexers';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { SCORING_PROFILE_KEY } from '../db/repositories/settings.repository.js';
import { scoringProfile, searchAliases } from '../releases/releases.service.js';
import type { ScoringDto, ScoringPreviewDto } from '../series/series.scoring.dto.js';
import { selectBestReleaseForEpisode } from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';
import { createSeriesTestApp, AniListStub, YAGATE } from '../../test/series/helpers.js';
import type { SeriesTestApp, SeriesTestOptions } from '../../test/series/helpers.js';

/**
 * T11.2 global profile routes against the real `AppModule` and in-memory SQLite: the defaults are
 * reported as such, a PATCH stores the one row, an invalid body writes nothing, DELETE restores the
 * defaults and a stored row that no longer validates reads as defaults instead of crashing.
 */

/**
 * The profile the feed scores this fixture's series with: the defaults plus the title aliases
 * derived from the AniList entry. The previews start from the same base, so a seeded row's stored
 * score has to be computed with it — otherwise the alias `title_match` points look like a rule
 * change the candidate did not make.
 */
const YAGATE_FEED_PROFILE = scoringProfile(
  { scoreProfile: null },
  searchAliases({
    titleRomaji: YAGATE.titleRomaji,
    titleEnglish: YAGATE.titleEnglish,
    synonyms: YAGATE.synonyms,
  }),
  DEFAULT_SCORE_PROFILE,
);

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (options: SeriesTestOptions = {}): Promise<SeriesTestApp> => {
  const app = await createSeriesTestApp(options);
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

/** A criterion the api has never hardcoded: two values, both patterned (so no fallback). */
const AUDIO_SET: AttributeSet = {
  id: 'audio',
  label: 'Áudio',
  values: [
    { id: 'jpn', label: 'Japonês', patterns: ['/\\bjpn\\b/i'], weight: 6 },
    { id: 'eng', label: 'Inglês', patterns: ['/\\beng(?:lish)?\\s*audio\\b/i'], weight: 4 },
  ],
};

const DEFAULT_SET_IDS = ['subs', 'resolution', 'codec', 'source'];

/** The weight map as a plain record: a runtime criterion's key is not in the finite union. */
const weightsOf = (dto: ScoringDto): Record<string, number> =>
  dto.profile.weights as unknown as Record<string, number>;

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
    const score = scoreRelease(parsed, raw, YAGATE_FEED_PROFILE).score;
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

    const baseline = (await previewScoring(app, { seriesId }).expect(200))
      .body as ScoringPreviewDto;

    const response = await previewScoring(app, {
      seriesId,
      profile: { weights: { res1080p: 60 } },
    }).expect(200);
    const dto = response.body as ScoringPreviewDto;

    expect(dto.releaseCount).toBe(1);
    expect(dto.approvedCount).toBe(1);
    expect(dto.episode).toBe(1);
    // One score per row: the candidate's, with the episode in context. `res1080p` 60 is +50 over
    // the shipped 10, and the row carries one number instead of a before/after pair.
    expect(dto.rows[0]).toMatchObject({
      id: seeded.id,
      url: `guid:[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]`,
      isPack: false,
      file: null,
    });
    expect(dto.rows[0]?.score).toBe((baseline.rows[0]?.score ?? 0) + 50);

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

/** T12.2: the api answers whatever criteria the profile carries, not a four-name map. */
describe('T12.2 one group per set (global route)', () => {
  const withAudio = (): AttributeSet[] => [...DEFAULT_SCORE_PROFILE.values.sets, AUDIO_SET];

  it('answers a fifth group named Áudio with both values at count 0', async () => {
    const app = await boot();

    await patchScoring(app, { values: { sets: withAudio() } }).expect(200);
    const dto = (await getScoring(app).expect(200)).body as ScoringDto;

    expect(dto.profile.values.sets.map((set) => set.id)).toEqual([...DEFAULT_SET_IDS, 'audio']);
    expect(dto.attributes.map((group) => group.key)).toEqual([
      ...DEFAULT_SET_IDS,
      'audio',
      'seeders',
      'trusted',
      'category',
      'size',
      'group',
    ]);

    const audio = dto.attributes.find((group) => group.key === 'audio');
    expect(audio).toMatchObject({ key: 'audio', label: 'Áudio' });
    expect(audio?.values).toEqual([
      { value: 'jpn', label: 'Japonês', count: 0, weight: 6, key: 'audioJpn' },
      { value: 'eng', label: 'Inglês', count: 0, weight: 4, key: 'audioEng' },
    ]);
  });

  it('stores only the set the body names and keeps the other weights intact', async () => {
    const app = await boot();

    const patched = await patchScoring(app, { values: { sets: [AUDIO_SET] } }).expect(200);
    const dto = patched.body as ScoringDto;

    // The patch names one criterion: the stored row carries that set, not a frozen four-set default.
    const raw = await app.db.settings.get(SCORING_PROFILE_KEY);
    const stored = JSON.parse(raw ?? '{}') as { values?: { sets?: AttributeSet[] } };
    expect(stored.values?.sets?.map((set) => set.id)).toEqual(['audio']);

    expect(dto.stored).toBe(true);
    expect(dto.source).toBe('global');
    expect(weightsOf(dto)['audioJpn']).toBe(6);
    expect(weightsOf(dto)['audioEng']).toBe(4);
    expect(weightsOf(dto)['trusted']).toBe(DEFAULT_SCORE_PROFILE.weights.trusted);
    expect(weightsOf(dto)['seeders50']).toBe(DEFAULT_SCORE_PROFILE.weights.seeders50);

    const audio = dto.attributes.find((group) => group.key === 'audio');
    expect(audio).toMatchObject({ key: 'audio', label: 'Áudio' });
    expect(audio?.values.map((value) => value.key)).toEqual(['audioJpn', 'audioEng']);
  });

  it('drops the weight keys of a set the profile no longer carries', async () => {
    const app = await boot();
    await patchScoring(app, { values: { sets: withAudio() } }).expect(200);
    expect(weightsOf((await getScoring(app).expect(200)).body as ScoringDto)['audioJpn']).toBe(6);

    await patchScoring(app, {
      values: { sets: [...DEFAULT_SCORE_PROFILE.values.sets] },
    }).expect(200);

    const dto = (await getScoring(app).expect(200)).body as ScoringDto;
    expect(dto.profile.values.sets.map((set) => set.id)).toEqual(DEFAULT_SET_IDS);
    expect(weightsOf(dto)['audioJpn']).toBeUndefined();
    expect(dto.attributes.map((group) => group.key)).toEqual([
      ...DEFAULT_SET_IDS,
      'seeders',
      'trusted',
      'category',
      'size',
      'group',
    ]);
  });

  it('keeps the legacy four-key body: four groups and the weights of today', async () => {
    const app = await boot();

    const patched = await patchScoring(app, {
      values: {
        subtitles: DEFAULT_SCORE_PROFILE.values.subtitles,
        resolutions: DEFAULT_SCORE_PROFILE.values.resolutions,
        codecs: DEFAULT_SCORE_PROFILE.values.codecs,
        sources: DEFAULT_SCORE_PROFILE.values.sources,
      },
    }).expect(200);
    const dto = patched.body as ScoringDto;

    expect(dto.profile.values.sets.map((set) => set.id)).toEqual(DEFAULT_SET_IDS);
    expect(dto.profile.weights).toEqual(DEFAULT_SCORE_PROFILE.weights);
    expect(dto.attributes.slice(0, 4).map((group) => [group.key, group.label])).toEqual([
      ['subs', 'Legendas'],
      ['resolution', 'Resolução'],
      ['codec', 'Codec'],
      ['source', 'Fonte'],
    ]);
  });

  it('answers 400 listing every problem of a bad set and stores nothing', async () => {
    const app = await boot();

    const invalid = await patchScoring(app, {
      values: {
        sets: [
          {
            id: 'audio',
            label: 'Áudio',
            values: [
              { id: 'jpn', label: 'Japonês', patterns: ['/\\bjpn\\b/i'], weight: 6 },
              { id: 'eng', label: 'Inglês', patterns: [], weight: 4 },
              { id: 'jpn', label: 'Duplicado', patterns: ['/\\bjpn\\b/i'], weight: 2 },
            ],
          },
        ],
      },
    }).expect(400);

    const body = invalid.body as { error: string; errors: string[] };
    expect(body.error).toBe('invalid_profile');
    expect(new Set(body.errors)).toEqual(
      new Set(['values:sets:audio:fallback_must_be_last', 'values:sets:audio:duplicate_value:jpn']),
    );

    const dto = (await getScoring(app).expect(200)).body as ScoringDto;
    expect(dto.stored).toBe(false);
    expect(dto.profile.values.sets.map((set) => set.id)).toEqual(DEFAULT_SET_IDS);
  });
});

describe('T12.2 preview with a runtime criterion (global route)', () => {
  it('scores the JPN title with the audio set and names the reason', async () => {
    const app = await boot();
    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);
    const seriesId = created.body.id as number;

    const title = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][JPN]';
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
    const score = scoreRelease(parsed, raw, YAGATE_FEED_PROFILE).score;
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
        reasons: ['subs:unknown'],
        fetchedAt: '2026-10-31T03:00:00.000Z',
      },
    ]);
    if (row === undefined) throw new Error('seed release was not persisted');

    const baseline = (await previewScoring(app, { seriesId }).expect(200))
      .body as ScoringPreviewDto;

    const response = await previewScoring(app, {
      seriesId,
      profile: { values: { sets: [...DEFAULT_SCORE_PROFILE.values.sets, AUDIO_SET] } },
    }).expect(200);
    const dto = response.body as ScoringPreviewDto;

    expect(dto.rows[0]?.id).toBe(row.id);
    // The audio set is worth 6 for a JPN title, over the same row without the criterion.
    expect(dto.rows[0]?.score).toBe((baseline.rows[0]?.score ?? 0) + 6);
    expect(dto.rows[0]?.reasons).toContain('audio:jpn');
  });
});

describe('T14.1 preview with a description criterion', () => {
  it('reads the page of the undecided row, scores the criterion and reports the cost', async () => {
    const pageUrl = 'https://nyaa.si/view/4242';
    const app = await boot({ descriptions: { [pageUrl]: 'Legendas: PT-BR\nSoftsub' } });
    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);
    const seriesId = created.body.id as number;

    // The title says nothing about subtitles, so this row is exactly what level 2 exists for.
    const title = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][H.264]';
    const parsed = parseRelease(title);
    const raw: RawRelease = {
      indexer: 'nyaa',
      title,
      guid: pageUrl,
      link: `https://nyaa.si/download/4242.torrent`,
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
    // The preview scores with the season/episode in context, so the fixture's baseline does too.
    const score = scoreWithContext(parsed, raw, YAGATE_FEED_PROFILE, {
      season: 1,
      episode: 1,
    }).score;
    const [row] = await app.db.releases.upsertMany([
      {
        seriesId,
        indexer: 'nyaa',
        title,
        guid: pageUrl,
        infoHash: null,
        size: raw.size,
        seeders: 10,
        category: null,
        parsed: parsed as unknown as Record<string, unknown>,
        score,
        verdict: 'unsure',
        rejectedReason: null,
        reasons: ['subs:unknown'],
        fetchedAt: '2026-10-31T03:00:00.000Z',
      },
    ]);
    if (row === undefined) throw new Error('seed release was not persisted');

    const subsDesc: AttributeSet = {
      id: 'subsDesc',
      label: 'Legendas (descrição)',
      keyPrefix: 'subsdesc',
      source: 'description',
      values: [
        { id: 'ptbr', label: 'PT-BR', patterns: [], tokens: ['ptbr'], weight: 12 },
        { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
      ],
    };

    const response = await previewScoring(app, {
      seriesId,
      profile: { values: { sets: [...DEFAULT_SCORE_PROFILE.values.sets, subsDesc] } },
    }).expect(200);
    const dto = response.body as ScoringPreviewDto;

    expect(dto.descriptionFetches).toBe(1);
    expect(dto.descriptionFailures).toBe(0);
    expect(dto.describedRows).toBe(1);
    expect(dto.rows[0]?.reasons).toContain('subsDesc:ptbr');
    // The page is what makes the row PT-BR twice over (T17.2, requirement 2): the criterion the user
    // wrote is worth 12, and the class the title left on `unknown` is settled by the page at the full
    // ptbr weight (30) instead of paying 0 for "the title says nothing".
    expect(dto.rows[0]?.score).toBe(score + 12 + 30);
  });

  it('reads the page for a description criterion the subtitle class cannot ask for (T17.2)', async () => {
    // The user's paid-for rule: a `hardsub` criterion must buy the page even when the title already
    // says PT-BR, so the subtitle class has nothing to gain and `needsDescription` is false. On the
    // pre-T17.2 code this preview reads nothing and the criterion stays null; the rule scores 0.
    const pageUrl = 'https://nyaa.si/view/5150';
    const app = await boot({ descriptions: { [pageUrl]: 'Hardsub, legendas embutidas no vídeo' } });
    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);
    const seriesId = created.body.id as number;

    const title = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';
    const [row] = await app.db.releases.upsertMany([
      {
        seriesId,
        indexer: 'nyaa',
        title,
        guid: pageUrl,
        infoHash: null,
        size: 1_000_000_000,
        seeders: 10,
        category: null,
        parsed: parseRelease(title) as unknown as Record<string, unknown>,
        score: 0,
        verdict: 'accepted',
        rejectedReason: null,
        reasons: [],
        fetchedAt: '2026-10-31T03:00:00.000Z',
      },
    ]);
    if (row === undefined) throw new Error('seed release was not persisted');

    const baseline = (await previewScoring(app, { seriesId }).expect(200))
      .body as ScoringPreviewDto;
    expect(baseline.rows[0]?.reasons).not.toContain('hardsub:hard');

    const hardsub: AttributeSet = {
      id: 'hardsub',
      label: 'Hardsub',
      keyPrefix: 'hardsub',
      source: 'description',
      values: [
        { id: 'hard', label: 'Embutida', patterns: [], tokens: ['hardsub'], weight: 9 },
        { id: 'none', label: 'Sem sinal', patterns: [], weight: 0 },
      ],
    };

    const dto = (
      await previewScoring(app, {
        seriesId,
        profile: { values: { sets: [...DEFAULT_SCORE_PROFILE.values.sets, hardsub] } },
      }).expect(200)
    ).body as ScoringPreviewDto;

    expect(dto.descriptionFetches).toBe(1);
    expect(dto.rows[0]?.reasons).toContain('hardsub:hard');
    expect(dto.rows[0]?.score).toBe((baseline.rows[0]?.score ?? 0) + 9);
  });
});

describe('T15.2 the preview is the download decision', () => {
  /** One stored release, with the score the default profile gives its title. */
  const seedEpisode = async (
    app: SeriesTestApp,
    seriesId: number,
    title: string,
    guid: string,
  ): Promise<number> => {
    const parsed = parseRelease(title);
    const raw: RawRelease = {
      indexer: 'nyaa',
      title,
      guid,
      link: `https://nyaa.si/download/${encodeURIComponent(guid)}.torrent`,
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
    const score = scoreRelease(parsed, raw, YAGATE_FEED_PROFILE).score;
    const [row] = await app.db.releases.upsertMany([
      {
        seriesId,
        indexer: 'nyaa',
        title,
        guid,
        infoHash: null,
        size: raw.size,
        seeders: raw.seeders ?? 0,
        category: null,
        parsed: parsed as unknown as Record<string, unknown>,
        score,
        verdict: 'accepted',
        rejectedReason: null,
        reasons: [],
        fetchedAt: '2026-10-31T03:00:00.000Z',
      },
    ]);
    if (row === undefined) throw new Error('seed release was not persisted');
    return row.id;
  };

  const createSeries = async (
    app: SeriesTestApp,
    anilistId = YAGATE.anilistId,
  ): Promise<number> => {
    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId })
      .expect(201);
    return created.body.id as number;
  };

  /** The fixture's series is a 13-episode TV entry whose episode rows start without files. */
  const seedThree = async (
    app: SeriesTestApp,
  ): Promise<{ seriesId: number; ep1: number; ep2: number; pack: number }> => {
    const seriesId = await createSeries(app);
    const ep1 = await seedEpisode(
      app,
      seriesId,
      '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      'https://nyaa.si/view/1',
    );
    const ep2 = await seedEpisode(
      app,
      seriesId,
      '[SubsPlease] Yagate Kimi ni Naru - 02 [1080p][PT-BR]',
      'https://nyaa.si/view/2',
    );
    const pack = await seedEpisode(
      app,
      seriesId,
      '[Erai-raws] Yagate Kimi ni Naru (01-13) [1080p][PT-BR]',
      'https://nyaa.si/view/3',
    );
    return { seriesId, ep1, ep2, pack };
  };

  /** The rows the grab reads, straight from the table: id, verdict, score, seeders and the parse. */
  const storedApproved = async (
    app: SeriesTestApp,
    seriesId: number,
  ): Promise<SelectableRelease[]> => {
    const rows = await app.db.releases.listBySeries(seriesId);
    return rows
      .filter((row) => row.verdict === 'accepted')
      .map((row) => ({
        id: row.id,
        verdict: row.verdict,
        score: row.score,
        seeders: row.seeders,
        fetchedAt: row.fetchedAt,
        parsed: row.parsed,
      }));
  };

  it('opens on the release the automatic download would grab for the next episode without a file', async () => {
    const app = await boot();
    const { seriesId, ep1, pack } = await seedThree(app);

    const dto = (await previewScoring(app, { seriesId }).expect(200)).body as ScoringPreviewDto;

    expect(dto.episode).toBe(1);
    // One pool, one comparator (T16.0): the episode release and the 01-13 pack carry the same
    // PT-BR price, so the tiebreak (seeders, then the newest row) decides and the pack — stored
    // last — leads. The table is the grab's own order either way.
    expect(dto.rows[0]).toMatchObject({ id: pack, isPack: true, score: expect.any(Number) });
    expect(dto.rows.map((row) => row.id)).toEqual([pack, ep1]);
    expect(dto.approvedCount).toBe(2);
    expect(dto.releaseCount).toBe(3);
  });

  it('measures the requested episode, and lets the pack cover an episode nothing names', async () => {
    const app = await boot();
    const { seriesId, ep2, pack } = await seedThree(app);

    const requested = (await previewScoring(app, { seriesId, episode: 2 }).expect(200))
      .body as ScoringPreviewDto;
    expect(requested.episode).toBe(2);
    // Same tie as above, with episode 2's own row in the pack's place: the pack is a candidate for
    // every episode it names, and nothing demotes it (T16.0).
    expect(requested.rows.map((row) => row.id)).toEqual([pack, ep2]);

    const packed = (await previewScoring(app, { seriesId, episode: 3 }).expect(200))
      .body as ScoringPreviewDto;
    expect(packed.episode).toBe(3);
    expect(packed.rows[0]).toMatchObject({ id: pack, isPack: true, file: null });
  });

  it('answers an empty table when no approved release covers the episode', async () => {
    const app = await boot();
    const { seriesId } = await seedThree(app);

    // Episode 20 is outside the 13-episode season, so not even the 01-13 pack covers it.
    const dto = (await previewScoring(app, { seriesId, episode: 20 }).expect(200))
      .body as ScoringPreviewDto;

    expect(dto.episode).toBe(20);
    expect(dto.rows).toEqual([]);
    expect(dto.approvedCount).toBe(0);
  });

  it('lets the candidate rules change which release wins', async () => {
    const app = await boot();
    const { seriesId, pack } = await seedThree(app);

    // The rejected term kills the SubsPlease episode release, leaving the pack as the only match.
    const dto = (
      await previewScoring(app, { seriesId, profile: { rejected: ['SubsPlease'] } }).expect(200)
    ).body as ScoringPreviewDto;

    expect(dto.episode).toBe(1);
    expect(dto.rows[0]).toMatchObject({ id: pack, isPack: true });
  });

  it('agrees with the grab: row one is selectBestReleaseForEpisode over the approved rows', async () => {
    const app = await boot();
    const { seriesId } = await seedThree(app);

    const dto = (await previewScoring(app, { seriesId }).expect(200)).body as ScoringPreviewDto;
    const best = selectBestReleaseForEpisode(await storedApproved(app, seriesId), 1);

    expect(best).not.toBeNull();
    expect(dto.rows[0]?.id).toBe(best?.id);
  });

  it('names the file a pack would fetch for the episode, from the cached page', async () => {
    const app = await boot();
    const { seriesId, pack } = await seedThree(app);
    const pageUrl = 'https://nyaa.si/view/3';
    const files = [
      '[Erai-raws] Yagate Kimi ni Naru - 01 [1080p][Multiple Subtitle].mkv',
      '[Erai-raws] Yagate Kimi ni Naru - 03 [1080p][Multiple Subtitle].mkv',
    ];
    await app.db.descriptions.put({
      url: pageUrl,
      indexer: 'nyaa',
      text: '',
      files,
      parserVersion: DESCRIPTION_PARSER_VERSION,
    });

    const dto = (await previewScoring(app, { seriesId, episode: 3 }).expect(200))
      .body as ScoringPreviewDto;

    expect(dto.rows[0]).toMatchObject({ id: pack, isPack: true, file: files[1], url: pageUrl });
    // The page was already cached: the pack costs a lookup, not a request.
    expect(dto.descriptionCacheHits).toBe(1);
    expect(dto.descriptionFetches).toBe(0);
  });

  it('answers 400 invalid_episode for a malformed episode', async () => {
    const app = await boot();
    const { seriesId } = await seedThree(app);

    const zero = await previewScoring(app, { seriesId, episode: 0 }).expect(400);
    expect(zero.body).toEqual({ error: 'invalid_episode' });

    const fractional = await previewScoring(app, { seriesId, episode: 1.5 }).expect(400);
    expect(fractional.body).toEqual({ error: 'invalid_episode' });
  });

  it('answers episode null for a film, which is grabbed as one release', async () => {
    const movie = { ...YAGATE, anilistId: 990_002, format: 'MOVIE', episodesTotal: 1 };
    const app = await boot({ anilist: new AniListStub([movie]) });
    const seriesId = await createSeries(app, movie.anilistId);
    const only = await seedEpisode(
      app,
      seriesId,
      '[SubsPlease] Yagate Kimi ni Naru the Movie [1080p][PT-BR]',
      'https://nyaa.si/view/9',
    );

    const dto = (await previewScoring(app, { seriesId }).expect(200)).body as ScoringPreviewDto;

    expect(dto.episode).toBeNull();
    expect(dto.releaseCount).toBe(1);
    expect(dto.rows[0]).toMatchObject({ id: only, isPack: false, file: null });
  });
});

/**
 * T14.3: the global preview previews one series, and a series whose queue was never filled has no
 * row to re-score. One search — the same pipeline `?refresh=true` runs, with the series' season as
 * context — and the answer is about a feed somebody read instead of about an empty table.
 */
describe('T14.3 a preview fills an empty series first (global route)', () => {
  const TITLE = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';
  const feedRow = (): RawRelease => ({
    indexer: 'nyaa',
    title: TITLE,
    guid: 'https://nyaa.si/view/1',
    link: 'https://nyaa.si/view/1',
    torrentUrl: null,
    infoHash: null,
    size: 1_000_000_000,
    seeders: 30,
    leechers: 0,
    category: 'Anime - Non-English-translated',
    trusted: false,
    publishedAt: null,
    raw: {},
  });

  const createSeries = async (app: SeriesTestApp): Promise<number> => {
    // `autoDownload: false` keeps the add-time bulk download out of the search-call count.
    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId, autoDownload: false })
      .expect(201);
    return created.body.id as number;
  };

  it('searches the indexers and answers with the rows they returned', async () => {
    const app = await boot();
    app.releaseSearch.releases = [feedRow()];
    const seriesId = await createSeries(app);

    const dto = (await previewScoring(app, { seriesId }).expect(200)).body as ScoringPreviewDto;

    expect(app.releaseSearch.calls).toHaveLength(1);
    expect(app.releaseSearch.calls[0]).toMatchObject({ season: 1 });
    expect(dto.releaseCount).toBe(1);
    expect(dto.episode).toBe(1);
    expect(dto.rows).toHaveLength(1);
    expect(dto.rows[0]).toMatchObject({ title: TITLE, url: 'https://nyaa.si/view/1' });
  });

  it('never searches when the series already has a stored row', async () => {
    const app = await boot();
    const seriesId = await createSeries(app);
    await app.db.releases.upsertMany([
      {
        seriesId,
        indexer: 'nyaa',
        title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
        guid: 'https://nyaa.si/view/2',
        infoHash: null,
        size: 1_000_000_000,
        seeders: 10,
        category: null,
        parsed: parseRelease(TITLE) as unknown as Record<string, unknown>,
        score: 50,
        verdict: 'accepted',
        rejectedReason: null,
        reasons: ['subs:ptbr'],
        fetchedAt: '2026-10-31T03:00:00.000Z',
      },
    ]);

    const dto = (await previewScoring(app, { seriesId }).expect(200)).body as ScoringPreviewDto;

    expect(app.releaseSearch.calls).toHaveLength(0);
    expect(dto.releaseCount).toBe(1);
  });
});

/**
 * T19.1: a preview never shows what the list hides. The stale row is stored `accepted` with a
 * foreign title — the shape the database holds after a gate was added to a running system — and the
 * preview must neither count it nor rank it, while the freshest of the two is still measured.
 */
describe('T19.1 the preview refuses a gate-failing stored row', () => {
  it('counts and ranks only the rows whose title names the series, and writes nothing', async () => {
    const app = await boot();
    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);
    const seriesId = created.body.id as number;

    const legitTitle = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';
    const staleTitle = '[HiroSubs] A Hundred Scenes of AWAJIMA S01E07 [1080p]';
    const legitParsed = parseRelease(legitTitle);
    const staleParsed = parseRelease(staleTitle);

    await app.db.releases.upsertMany([
      {
        seriesId,
        indexer: 'nyaa',
        title: legitTitle,
        guid: 'guid:legit',
        infoHash: null,
        size: 1_000_000_000,
        seeders: 10,
        category: null,
        parsed: legitParsed as unknown as Record<string, unknown>,
        score: 40,
        verdict: 'accepted',
        rejectedReason: null,
        reasons: ['subs:ptbr'],
        fetchedAt: '2026-10-31T03:00:00.000Z',
      },
      {
        seriesId,
        indexer: 'nyaa',
        title: staleTitle,
        guid: 'guid:stale',
        infoHash: null,
        size: 1_000_000_000,
        seeders: 50,
        category: null,
        parsed: staleParsed as unknown as Record<string, unknown>,
        // The verdict it earned before the gate existed, and the score that used to win the table.
        score: 99,
        verdict: 'accepted',
        rejectedReason: null,
        reasons: ['subs:ptbr', 'title_match:Sword Art Online'],
        fetchedAt: '2026-10-31T03:00:00.000Z',
      },
    ]);

    const dto = (await previewScoring(app, { seriesId }).expect(200)).body as ScoringPreviewDto;

    expect(dto.releaseCount).toBe(1);
    expect(dto.approvedCount).toBe(1);
    expect(dto.rows.map((row) => row.title)).toEqual([legitTitle]);
    // Two rows stored, one served: the read path filters, it never deletes.
    expect(await app.db.releases.count()).toBe(2);
  });
});
