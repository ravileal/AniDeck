import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AniListStub, MISSING_FIELDS, YAGATE, createSeriesTestApp } from './helpers.js';
import type { SeriesTestApp } from './helpers.js';

/**
 * The "Plex-like" info block against the real `AppModule`: migration, repository, mapper and the two
 * series routes, over a real in-memory SQLite and nothing on the network.
 *
 * What is asserted is the wire, not the SQL: `POST /series`, `GET /series` and `GET /series/:id` all
 * answer `genres`, `studios` and `averageScore`, and an entry AniList does not rate answers `null`
 * for the score while still answering an empty array instead of a missing field. The refusals matter
 * as much as the values — a `null` here would make the TV screen paint its own fallback, and `null`
 * for an array is exactly the shape the front end refuses to guess at.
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

/** The AniList answer a real entry carries, minus the fields this file does not care about. */
const APPEARANCE = {
  genres: ['Drama', 'Romance', 'Slice of Life'],
  studios: ['Troyca', 'Studio Khara'],
  averageScore: 79,
};

describe('series appearance — genres, studios and averageScore over HTTP', () => {
  it('persists all three on add and answers them from the list and the detail', async () => {
    const app = await boot({ anilist: new AniListStub([{ ...YAGATE, ...APPEARANCE }]) });

    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);
    expect(created.body).toMatchObject(APPEARANCE);

    const detail = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${created.body.id}`)
      .expect(200);
    expect(detail.body).toMatchObject(APPEARANCE);

    const list = await request(app.app.getHttpServer()).get('/api/v1/series').expect(200);
    expect(list.body[0]).toMatchObject(APPEARANCE);
  });

  it('answers empty arrays and a null score for an entry AniList does not rate', async () => {
    const app = await boot({
      anilist: new AniListStub([
        { ...YAGATE, genres: [], studios: [], averageScore: null },
        MISSING_FIELDS,
      ]),
    });

    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);

    expect(created.body.genres).toEqual([]);
    expect(created.body.studios).toEqual([]);
    // Unknown, never zero: the badge is not painted at all.
    expect(created.body.averageScore).toBeNull();

    const detail = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${created.body.id}`)
      .expect(200);
    expect(detail.body.genres).toEqual([]);
    expect(detail.body.averageScore).toBeNull();
  });

  it('keeps the fields on the series list even when the row predates the columns', async () => {
    // A row inserted straight into the table, the way a series added before the migration looks.
    const app = await boot();
    await app.db.knex.table('series').insert({
      anilist_id: 900_001,
      title_romaji: 'Old Row',
      format: 'TV',
      root_folder: '/library/Old Row',
      created_at: '2026-11-01T00:00:00.000Z',
    });

    const list = await request(app.app.getHttpServer()).get('/api/v1/series').expect(200);
    expect(list.body[0]).toMatchObject({ genres: [], studios: [], averageScore: null });
  });
});
