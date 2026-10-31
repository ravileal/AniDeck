import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { SeriesTestApp } from './helpers.js';
import {
  AniListStub,
  MISSING_FIELDS,
  UNKNOWN_ANILIST_ID,
  YAGATE,
  createSeriesTestApp,
} from './helpers.js';

/**
 * Add / list / detail / patch / episodes against the real AppModule and a real in-memory SQLite
 * database. AniList answers come from the T2.1 fixtures, the hub publisher is a recorder.
 */

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (options: Parameters<typeof createSeriesTestApp>[0] = {}) => {
  const app = await createSeriesTestApp(options);
  openApps.push(app);
  return app;
};

describe('POST /api/v1/series', () => {
  it('creates the series and 13 episodes, then publishes media.added', async () => {
    const { app, libraryPath, publisher } = await boot();

    const response = await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);

    expect(response.body).toMatchObject({
      id: 1,
      anilistId: 101573,
      malId: 37786,
      titleRomaji: 'Yagate Kimi ni Naru',
      titleEnglish: 'Bloom Into You',
      titleNative: 'やがて君になる',
      synonyms: ['YagaKimi'],
      format: 'TV',
      year: 2018,
      episodesTotal: 13,
      season: 1,
      rootFolder: join(libraryPath, 'Yagate Kimi ni Naru'),
      monitored: true,
      coverImage:
        'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/nx101573-Gql3Q3UX1jcu.jpg',
    });
    expect(response.body.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    expect(publisher.events).toEqual([
      {
        topic: 'media.added',
        payload: {
          event: 'SeriesAdd',
          title: 'Yagate Kimi ni Naru',
          series_id: 1,
          anilist_id: 101573,
          path: join(libraryPath, 'Yagate Kimi ni Naru'),
        },
        options: { idempotencyKey: 'series:1:added' },
      },
    ]);

    const episodes = await request(app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);

    expect(episodes.body).toHaveLength(13);
    expect(episodes.body.map((episode: { number: number }) => episode.number)).toEqual(
      Array.from({ length: 13 }, (_unused, index) => index + 1),
    );
    expect(episodes.body[0]).toMatchObject({
      seriesId: 1,
      season: 1,
      number: 1,
      title: null,
      airDate: '2018-10-05T15:30:00.000Z',
      monitored: true,
      hasFile: false,
      file: null,
    });
  });

  it('uses the explicit rootFolder and the requested monitor flag', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId, monitored: false, rootFolder: '/library/custom' })
      .expect(201);

    expect(response.body).toMatchObject({ rootFolder: '/library/custom', monitored: false });

    const episodes = await request(app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);
    expect(episodes.body).toHaveLength(13);
    for (const episode of episodes.body as { monitored: boolean }[]) {
      expect(episode.monitored).toBe(false);
    }
  });

  it('keeps nulls and uses a placeholder format for a sparse AniList entry', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: MISSING_FIELDS.anilistId })
      .expect(201);

    expect(response.body).toMatchObject({
      anilistId: 990001,
      titleRomaji: 'Fixture With Missing Fields',
      titleEnglish: null,
      titleNative: null,
      synonyms: [],
      format: 'UNKNOWN',
      year: null,
      episodesTotal: null,
      malId: null,
      coverImage: null,
    });

    // No announced episode count: no episode rows are invented.
    const episodes = await request(app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);
    expect(episodes.body).toEqual([]);
  });

  it('answers 404 anilist_not_found and persists nothing', async () => {
    const { app, publisher } = await boot();

    const response = await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: UNKNOWN_ANILIST_ID })
      .expect(404);

    expect(response.body).toEqual({ error: 'anilist_not_found' });
    expect(publisher.events).toEqual([]);
    expect((await request(app.getHttpServer()).get('/api/v1/series')).body).toEqual([]);
  });

  it('answers 409 already_tracked without duplicating episodes or calling AniList again', async () => {
    const anilist = new AniListStub();
    const { app, publisher } = await boot({ anilist });

    await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);

    const duplicate = await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(409);

    expect(duplicate.body).toEqual({ error: 'already_tracked' });
    // The add needs the media node twice (fields + season chain); the duplicate calls nothing.
    expect(anilist.byIdCalls).toEqual([YAGATE.anilistId, YAGATE.anilistId]);
    expect(publisher.topics()).toEqual(['media.added']);

    const episodes = await request(app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);
    expect(episodes.body).toHaveLength(13);
  });
});

describe('GET /api/v1/series', () => {
  it('lists series and filters by monitored with X-Total-Count', async () => {
    const { app } = await boot();

    await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: MISSING_FIELDS.anilistId, monitored: false })
      .expect(201);

    const all = await request(app.getHttpServer()).get('/api/v1/series').expect(200);
    expect(all.headers['x-total-count']).toBe('2');
    expect(all.body.map((series: { anilistId: number }) => series.anilistId)).toEqual([
      101573, 990001,
    ]);

    const monitored = await request(app.getHttpServer())
      .get('/api/v1/series?monitored=true')
      .expect(200);
    expect(monitored.headers['x-total-count']).toBe('1');
    expect(monitored.body[0]).toMatchObject({ anilistId: 101573, monitored: true });

    const unmonitored = await request(app.getHttpServer())
      .get('/api/v1/series?monitored=false')
      .expect(200);
    expect(unmonitored.headers['x-total-count']).toBe('1');
    expect(unmonitored.body[0]).toMatchObject({ anilistId: 990001, monitored: false });
  });

  it('returns 400 for a malformed monitored filter', async () => {
    const { app } = await boot();
    await request(app.getHttpServer()).get('/api/v1/series?monitored=yes').expect(400);
  });
});

describe('GET /api/v1/series/:id', () => {
  it('returns the SeriesDTO plus episodes', async () => {
    const { app } = await boot();

    await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);

    const response = await request(app.getHttpServer()).get('/api/v1/series/1').expect(200);

    expect(response.body).toMatchObject({ id: 1, titleRomaji: 'Yagate Kimi ni Naru', season: 1 });
    expect(response.body.episodes).toHaveLength(13);
    expect(response.body.episodes[12]).toMatchObject({ seriesId: 1, season: 1, number: 13 });
  });

  it('answers 404 not_found for an unknown id', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer()).get('/api/v1/series/424242').expect(404);
    expect(response.body).toEqual({ error: 'not_found' });
  });
});

describe('PATCH /api/v1/series/:id', () => {
  it('updates monitored and titleRomaji', async () => {
    const { app } = await boot();

    await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);

    const monitored = await request(app.getHttpServer())
      .patch('/api/v1/series/1')
      .send({ monitored: false })
      .expect(200);
    expect(monitored.body).toMatchObject({
      id: 1,
      monitored: false,
      titleRomaji: 'Yagate Kimi ni Naru',
    });

    const renamed = await request(app.getHttpServer())
      .patch('/api/v1/series/1')
      .send({ titleRomaji: '  Bloom Into You  ', monitored: true })
      .expect(200);
    expect(renamed.body).toMatchObject({ monitored: true, titleRomaji: 'Bloom Into You' });
  });

  it('answers 404 for an unknown id', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer())
      .patch('/api/v1/series/999')
      .send({ monitored: false })
      .expect(404);
    expect(response.body).toEqual({ error: 'not_found' });
  });
});

describe('GET /api/v1/series/:id/episodes', () => {
  it('filters by season and answers 404 for an unknown series', async () => {
    const { app } = await boot();

    await request(app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);

    const seasonOne = await request(app.getHttpServer())
      .get('/api/v1/series/1/episodes?season=1')
      .expect(200);
    expect(seasonOne.headers['x-total-count']).toBe('13');
    expect(seasonOne.body).toHaveLength(13);

    const seasonTwo = await request(app.getHttpServer())
      .get('/api/v1/series/1/episodes?season=2')
      .expect(200);
    expect(seasonTwo.headers['x-total-count']).toBe('0');
    expect(seasonTwo.body).toEqual([]);

    await request(app.getHttpServer()).get('/api/v1/series/1/episodes?season=abc').expect(400);

    const unknown = await request(app.getHttpServer())
      .get('/api/v1/series/999/episodes')
      .expect(404);
    expect(unknown.body).toEqual({ error: 'not_found' });
  });
});
