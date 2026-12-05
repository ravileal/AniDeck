import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { AnimeMetadata } from '../../src/metadata/index.js';
import type { SeriesTestApp } from '../series/helpers.js';
import { AniListStub, createSeriesTestApp } from '../series/helpers.js';

/**
 * Lane api-episode-lifecycle — the TV's monitoring route on an episode that has not aired yet.
 *
 * The TV paints "add/remove monitoring" for a future episode and sends
 * `PATCH /api/v1/series/:id/episodes/:season/:number {monitored: boolean}`. This contract spec pins
 * that route on a `RELEASING` show: the future row exists, the flag flips, the answer is the
 * re-read row, the second identical PATCH is a no-op, and the boundaries (non-boolean, unknown
 * number) keep their 400/404.
 */

/** A releasing show whose last episode airs in 2099, so number 12 is genuinely future. */
const FUTURE: AnimeMetadata = {
  anilistId: 900_001,
  malId: null,
  titleRomaji: 'Future Cour',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  status: 'RELEASING',
  coverImage: null,
  bannerImage: null,
  airDates: { 12: '2099-01-01T12:00:00.000Z' },
  relations: [],
};

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (): Promise<SeriesTestApp> => {
  const app = await createSeriesTestApp({ anilist: new AniListStub([FUTURE]) });
  openApps.push(app);
  await request(app.app.getHttpServer())
    .post('/api/v1/series')
    .send({ anilistId: FUTURE.anilistId })
    .expect(201);
  return app;
};

interface EpisodeBody {
  id: number;
  number: number;
  monitored: boolean;
  status: string;
  synthetic: boolean;
}

describe('PATCH /api/v1/series/:id/episodes/:season/:number — future episode (A4)', () => {
  it('accepts monitored for an unaired episode and is idempotent', async () => {
    const app = await boot();
    const list = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);
    const future = (list.body as EpisodeBody[]).find((row) => row.number === 12);
    expect(future).toMatchObject({
      number: 12,
      monitored: true,
      status: 'upcoming',
      synthetic: false,
    });
    const episodeId = future?.id;

    const off = await request(app.app.getHttpServer())
      .patch('/api/v1/series/1/episodes/1/12')
      .send({ monitored: false })
      .expect(200);
    expect(off.body).toMatchObject({
      id: episodeId,
      number: 12,
      monitored: false,
      status: 'untracked',
      synthetic: false,
    });

    // Second identical call is a no-op: same row, same body, nothing duplicated.
    const again = await request(app.app.getHttpServer())
      .patch('/api/v1/series/1/episodes/1/12')
      .send({ monitored: false })
      .expect(200);
    expect(again.body).toEqual(off.body);

    const reread = await request(app.app.getHttpServer())
      .get('/api/v1/series/1/episodes')
      .expect(200);
    const rereadFuture = (reread.body as EpisodeBody[]).filter((row) => row.number === 12);
    expect(rereadFuture).toHaveLength(1);
    expect(rereadFuture[0]).toMatchObject({ id: episodeId, monitored: false });

    const on = await request(app.app.getHttpServer())
      .patch('/api/v1/series/1/episodes/1/12')
      .send({ monitored: true })
      .expect(200);
    expect(on.body).toMatchObject({ id: episodeId, monitored: true, status: 'upcoming' });
  });

  it('keeps the boundaries: non-boolean 400, unknown number 404', async () => {
    const app = await boot();

    const invalid = await request(app.app.getHttpServer())
      .patch('/api/v1/series/1/episodes/1/12')
      .send({ monitored: 'yes' })
      .expect(400);
    expect(invalid.body.message).toBe('monitored must be a boolean');

    await request(app.app.getHttpServer())
      .patch('/api/v1/series/1/episodes/1/13')
      .send({ monitored: false })
      .expect(404);
  });
});
