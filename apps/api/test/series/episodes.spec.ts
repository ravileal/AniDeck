import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParsedReleaseData } from '../../src/db/types.js';
import type { ReleaseSearchPort } from '../../src/releases/releases.providers.js';
import { RELEASES_SEARCH_PORT } from '../../src/releases/releases.providers.js';
import type { SeriesTestApp } from './helpers.js';
import { MISSING_FIELDS, YAGATE, createSeriesTestApp } from './helpers.js';

/**
 * T9.10 route acceptance: `GET /api/v1/series/:id`, `…/episodes` and `…/releases/coverage` all read
 * the same complete episode list, so an episode that exists only through its releases shows up in
 * both the detail screen and the coverage column — and coverage still never searches.
 *
 * The builder's own rules are unit-tested in `src/series/series.episodes.spec.ts`; here the real
 * `AppModule`, in-memory SQLite and the T2.1 AniList fixtures are used.
 */

const FETCHED_AT = '2026-10-30T03:00:00.000Z';

const parsedShape = (overrides: Partial<ParsedReleaseData> = {}): ParsedReleaseData =>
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

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  vi.restoreAllMocks();
});

/** Boots the app and tracks the two fixture series: 1 = Yagate (13 episodes), 2 = no episode count. */
const boot = async (): Promise<SeriesTestApp> => {
  const app = await createSeriesTestApp();
  openApps.push(app);

  await request(app.app.getHttpServer())
    .post('/api/v1/series')
    .send({ anilistId: YAGATE.anilistId })
    .expect(201);
  await request(app.app.getHttpServer())
    .post('/api/v1/series')
    .send({ anilistId: MISSING_FIELDS.anilistId })
    .expect(201);

  return app;
};

const seedRelease = async (
  app: SeriesTestApp,
  seriesId: number,
  episodes: number[],
  season: number | null = 1,
): Promise<void> => {
  await app.db.releases.upsertMany([
    {
      seriesId,
      indexer: 'nyaa',
      title: `[SubsPlease] release - ${episodes.join(',')} [1080p][PT-BR]`,
      guid: `seed:${seriesId}:${season ?? 'none'}:${episodes.join('-')}`,
      size: 1_000_000_000,
      seeders: 10,
      parsed: parsedShape({ season, episodes }),
      score: 68,
      verdict: 'accepted',
      fetchedAt: FETCHED_AT,
    },
  ]);
};

describe('GET /api/v1/series/:id and /:id/episodes — one complete list (T9.10)', () => {
  it('lists 13 real rows for the 13-episode series and agrees with the episodes route', async () => {
    const app = await boot();

    const detail = await request(app.app.getHttpServer()).get('/api/v1/series/1').expect(200);
    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);

    expect(detail.body.episodes).toHaveLength(13);
    expect(episodes.body).toHaveLength(13);
    expect(episodes.body).toEqual(detail.body.episodes);
    expect(
      (episodes.body as { synthetic: boolean }[]).every((episode) => episode.synthetic === false),
    ).toBe(true);
    expect(episodes.body[0]).toMatchObject({ seriesId: 1, season: 1, number: 1, hasFile: false });
    expect(episodes.body[0].id).toEqual(expect.any(Number));
  });

  it('answers [] for a series whose AniList entry has no episode count', async () => {
    const app = await boot();

    const detail = await request(app.app.getHttpServer()).get('/api/v1/series/2').expect(200);
    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/2/episodes')
      .expect(200);

    expect(detail.body.episodes).toEqual([]);
    expect(episodes.body).toEqual([]);
    expect(episodes.headers['x-total-count']).toBe('0');
  });

  it('adds a synthetic row for a release that names an episode with no persisted row', async () => {
    const app = await boot();
    await seedRelease(app, 2, [1]);

    const detail = await request(app.app.getHttpServer()).get('/api/v1/series/2').expect(200);
    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/2/episodes?season=1')
      .expect(200);

    const expected = [
      {
        id: null,
        seriesId: 2,
        season: 1,
        number: 1,
        title: null,
        airDate: null,
        monitored: true,
        hasFile: false,
        file: null,
        synthetic: true,
      },
    ];
    expect(detail.body.episodes).toEqual(expected);
    expect(episodes.body).toEqual(expected);
    expect(episodes.headers['x-total-count']).toBe('1');
  });

  it('extends the 13-episode series to E14 when a release names it', async () => {
    const app = await boot();
    await seedRelease(app, 1, [14]);

    const detail = await request(app.app.getHttpServer()).get('/api/v1/series/1').expect(200);
    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);

    expect(detail.body.episodes).toHaveLength(14);
    expect(episodes.body).toHaveLength(14);
    expect(episodes.body[13]).toEqual({
      id: null,
      seriesId: 1,
      season: 1,
      number: 14,
      title: null,
      airDate: null,
      monitored: true,
      hasFile: false,
      file: null,
      synthetic: true,
    });
  });

  it('keeps the 404 for an unknown series on both routes', async () => {
    const app = await boot();

    const detail = await request(app.app.getHttpServer()).get('/api/v1/series/424242').expect(404);
    const episodes = await request(app.app.getHttpServer())
      .get('/api/v1/series/424242/episodes')
      .expect(404);

    expect(detail.body).toEqual({ error: 'not_found' });
    expect(episodes.body).toEqual({ error: 'not_found' });
  });
});

describe('GET /api/v1/series/:id/releases/coverage — same complete list (T9.10)', () => {
  it('reports a synthetic episode with its releaseCount and never searches', async () => {
    const app = await boot();
    await seedRelease(app, 2, [1]);

    const search = app.app.get<ReleaseSearchPort>(RELEASES_SEARCH_PORT);
    const searchSpy = vi.spyOn(search, 'search');

    const response = await request(app.app.getHttpServer())
      .get('/api/v1/series/2/releases/coverage?season=1')
      .expect(200);

    expect(response.body).toEqual({
      seriesId: 2,
      season: 1,
      episodes: [{ episode: 1, releaseCount: 1, acceptedCount: 1, bestScore: 68, hasFile: false }],
      packs: 0,
      unnumbered: 0,
    });
    expect(searchSpy).not.toHaveBeenCalled();
  });

  it('reports E14 as a synthetic row with coverage for the 13-episode series', async () => {
    const app = await boot();
    await seedRelease(app, 1, [14]);

    const response = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/releases/coverage?season=1')
      .expect(200);

    expect(response.body.episodes).toHaveLength(14);
    expect(response.body.episodes[13]).toEqual({
      episode: 14,
      releaseCount: 1,
      acceptedCount: 1,
      bestScore: 68,
      hasFile: false,
    });
    expect(response.body.episodes[0]).toMatchObject({ episode: 1, releaseCount: 0 });
  });

  it('keeps the 404 for an unknown series', async () => {
    const app = await boot();

    const response = await request(app.app.getHttpServer())
      .get('/api/v1/series/424242/releases/coverage?season=1')
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });
});
