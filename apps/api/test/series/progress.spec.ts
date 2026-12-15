import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { libraryRef } from '../../src/player/library-file.js';
import { AniListStub, YAGATE, createSeriesTestApp } from './helpers.js';
import type { SeriesTestApp } from './helpers.js';

/**
 * T37 F5 against the real `AppModule`: the migration, the repository, the routes and the derivation,
 * with a real in-memory SQLite and nothing on the network.
 *
 * What this file is for is the part the unit specs cannot see: `episode_progress` exists after the
 * migrations, the `X-Player-Token` gate answers 503/401 before anything else, the 204/200 pair really
 * crosses HTTP, `bannerImage` reaches both series answers, `thumbUrl` names the player, and the data
 * the TV screen needs to open its list on the right episode is on the wire.
 */

const PLAYER_TOKEN = 'player-token-32';
const PLAYER_URL = 'http://player.test:8498';

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (options: Parameters<typeof createSeriesTestApp>[0] = {}) => {
  const app = await createSeriesTestApp({
    playerToken: PLAYER_TOKEN,
    playerUrl: PLAYER_URL,
    ...options,
  });
  openApps.push(app);
  return app;
};

/** Yagate Kimi ni Naru, 13 episodes, added through the route the web uses. */
const addSeries = async (app: SeriesTestApp, anilistId = YAGATE.anilistId): Promise<number> => {
  const response = await request(app.app.getHttpServer())
    .post('/api/v1/series')
    .send({ anilistId })
    .expect(201);
  return response.body.id as number;
};

const report = (
  app: SeriesTestApp,
  episodeId: number,
  body: unknown,
  token: string | null = PLAYER_TOKEN,
) => {
  const call = request(app.app.getHttpServer())
    .post(`/api/v1/episodes/${episodeId}/progress`)
    .send(body);
  return token === null ? call : call.set('X-Player-Token', token);
};

const readProgress = (
  app: SeriesTestApp,
  episodeId: number,
  token: string | null = PLAYER_TOKEN,
) => {
  const call = request(app.app.getHttpServer()).get(`/api/v1/episodes/${episodeId}/progress`);
  return token === null ? call : call.set('X-Player-Token', token);
};

/**
 * S71: a progress report is only stored for an episode that can actually be playing —
 * library file present (or a live download covering it). These suites exercise the
 * store/derivation, so the episodes they report on get a file first.
 */
const giveFile = async (app: SeriesTestApp, episodeId: number, label: string): Promise<void> => {
  mkdirSync(join(app.libraryPath, YAGATE.titleRomaji), { recursive: true });
  const file = join(app.libraryPath, YAGATE.titleRomaji, `EP${label}.mkv`);
  writeFileSync(file, 'x');
  await app.db.episodes.saveFile({
    episodeId,
    path: file,
    sourcePath: `Yagate - ${label}.mkv`,
    size: 1,
  });
  await app.db.episodes.setHasFile(episodeId, true);
};

describe('POST/GET /api/v1/episodes/:id/progress', () => {
  it('answers 503 player_token_unset when this api has no token to compare against', async () => {
    const app = await boot({ playerToken: '' });
    const seriesId = await addSeries(app);
    const episodes = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);

    const response = await report(app, episodes.body[0].id, {
      positionSeconds: 10,
      durationSeconds: 100,
    });
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ error: 'player_token_unset' });

    const read = await readProgress(app, episodes.body[0].id);
    expect(read.status).toBe(503);
  });

  it('answers 401 without the header or with the wrong token', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const episodes = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    const episodeId = episodes.body[0].id as number;

    const missing = await report(
      app,
      episodeId,
      { positionSeconds: 10, durationSeconds: 100 },
      null,
    );
    expect(missing.status).toBe(401);
    expect(missing.body).toMatchObject({ error: 'unauthorized' });

    const wrong = await report(
      app,
      episodeId,
      { positionSeconds: 10, durationSeconds: 100 },
      'nope',
    );
    expect(wrong.status).toBe(401);

    // The GET is gated the same way, and a bad token never reveals whether the episode exists.
    const readWrong = await readProgress(app, 999_999, 'nope');
    expect(readWrong.status).toBe(401);
  });

  it('stores the report (204) and answers it back with the derived watched flag', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const episodes = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    const episodeId = episodes.body[0].id as number;
    await giveFile(app, episodeId, '01');

    // Mid-episode: 9 of 24 minutes played, so plenty remains.
    await report(app, episodeId, { positionSeconds: 540, durationSeconds: 1440 }).expect(204);

    const first = await readProgress(app, episodeId).expect(200);
    expect(first.body).toMatchObject({
      positionSeconds: 540,
      durationSeconds: 1440,
      watched: false,
    });
    expect(first.body.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    // The boundary is inclusive: 85% played leaves exactly 15%, which counts as watched.
    await report(app, episodeId, { positionSeconds: 1224, durationSeconds: 1440 }).expect(204);
    const boundary = await readProgress(app, episodeId).expect(200);
    expect(boundary.body.watched).toBe(true);

    // One second earlier it is not watched any more.
    await report(app, episodeId, { positionSeconds: 1223, durationSeconds: 1440 }).expect(204);
    expect((await readProgress(app, episodeId).expect(200)).body.watched).toBe(false);
  });

  it('answers 400 invalid_body for a body the contract forbids', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const episodes = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    const episodeId = episodes.body[0].id as number;

    for (const body of [
      { positionSeconds: 10, durationSeconds: 0 },
      { positionSeconds: -1, durationSeconds: 100 },
      { positionSeconds: 10 },
      { durationSeconds: 100 },
      { positionSeconds: '10', durationSeconds: 100 },
      {},
      [1, 2],
    ]) {
      const response = await report(app, episodeId, body);
      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ error: 'invalid_body' });
    }
  });

  it('answers 404 for an episode that does not exist, on both routes', async () => {
    const app = await boot();

    expect((await readProgress(app, 999_999).expect(404)).body).toMatchObject({
      error: 'not_found',
    });
    const write = await report(app, 999_999, { positionSeconds: 1, durationSeconds: 2 });
    expect(write.status).toBe(404);
    expect(write.body).toMatchObject({ error: 'not_found' });

    // A malformed id is a 404 too — it names an episode that cannot exist.
    expect((await readProgress(app, 12_345_678_901_234)).status).toBe(404);
  });

  it('answers 404 when the episode exists but was never played', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const episodes = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);

    const response = await readProgress(app, episodes.body[0].id).expect(404);
    expect(response.body).toMatchObject({ error: 'not_found' });
  });
});

describe('GET /api/v1/series/:id/episodes — progress and thumbUrl', () => {
  it('adds the two fields to every episode and keeps everything that was already there', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);

    const response = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);

    expect(response.headers['x-total-count']).toBe('13');
    for (const episode of response.body) {
      expect(episode).toMatchObject({
        progress: null,
        thumbUrl: null,
        status: expect.any(String),
        aired: expect.any(Boolean),
        synthetic: expect.any(Boolean),
        monitored: expect.any(Boolean),
        hasFile: expect.any(Boolean),
      });
    }
  });

  it('carries the progress of the episodes that were played', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const before = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    const firstId = before.body[0].id as number;
    await giveFile(app, firstId, '01');

    await report(app, firstId, { positionSeconds: 1500, durationSeconds: 1440 }).expect(204);

    const after = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    expect(after.body[0].progress).toEqual({
      positionSeconds: 1500,
      durationSeconds: 1440,
      watched: true,
    });
    expect(after.body[1].progress).toBeNull();
    // `GET /series/:id` answers the same list, so the two routes cannot disagree.
    const detail = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}`)
      .expect(200);
    expect(detail.body.episodes[0].progress).toEqual(after.body[0].progress);
  });

  it('names the player thumbnail of an episode already in the library', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const episodes = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    const first = episodes.body[0];

    mkdirSync(join(app.libraryPath, YAGATE.titleRomaji), { recursive: true });
    const file = join(app.libraryPath, YAGATE.titleRomaji, 'EP01.mkv');
    writeFileSync(file, 'x');
    const saved = await app.db.episodes.saveFile({
      episodeId: first.id,
      path: file,
      sourcePath: 'Yagate - 01.mkv',
      size: 1,
    });
    await app.db.episodes.setHasFile(first.id, true);
    // A known duration moves the frame from the 30 s fallback to 10% of the file. The position is
    // above the 10 s floor on purpose: this test is about the thumb, not about a short session.
    await report(app, first.id, { positionSeconds: 11, durationSeconds: 1440 }).expect(204);

    const after = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);

    // Spec 49 D5: the cache-bust is the new episode_files.id.
    expect(after.body[0].thumbUrl).toBe(
      `${PLAYER_URL}/thumb/local/${libraryRef(file)}?token=${PLAYER_TOKEN}&t=144&v=${saved.id}`,
    );
    // The other episodes have nothing playable and say so.
    expect(after.body[1].thumbUrl).toBeNull();
  });
});

describe('bannerImage', () => {
  const banner = 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/101573-x.jpg';

  it('is persisted on add and answered by the detail and the list', async () => {
    const app = await boot({
      anilist: new AniListStub([{ ...YAGATE, bannerImage: banner }]),
    });

    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);
    expect(created.body.bannerImage).toBe(banner);

    const detail = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${created.body.id}`)
      .expect(200);
    expect(detail.body.bannerImage).toBe(banner);

    const list = await request(app.app.getHttpServer()).get('/api/v1/series').expect(200);
    expect(list.body[0].bannerImage).toBe(banner);
  });

  it('answers null when AniList has no banner for the entry', async () => {
    const app = await boot();
    const created = await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: YAGATE.anilistId })
      .expect(201);

    expect(created.body.bannerImage).toBeNull();
    const list = await request(app.app.getHttpServer()).get('/api/v1/series').expect(200);
    expect(list.body[0].bannerImage).toBeNull();
  });
});

/**
 * The three ordering rules of the contract, read **from the api's own payload**:
 *
 * 1. the list opens on the last episode with progress that is not watched;
 * 2. when every episode with progress is watched, it opens on the first unwatched episode after it;
 * 3. with no progress at all, it opens on the first episode.
 *
 * The order and the focus belong to the TV screen (S4); what the api owes it is `progress` and
 * `watched` being right, which is exactly what this helper consumes — so these tests fail if the
 * api stops answering the data the rule needs.
 */
const startEpisode = (
  episodes: { number: number; progress: { watched: boolean } | null }[],
): number | null => {
  const withProgress = episodes.filter((episode) => episode.progress !== null);
  const open = [...withProgress].reverse().find((episode) => episode.progress?.watched === false);
  if (open !== undefined) return open.number;
  if (withProgress.length === 0) return episodes[0]?.number ?? null;
  const last = withProgress[withProgress.length - 1]?.number ?? 0;
  const next = episodes.find(
    (episode) => episode.number > last && episode.progress?.watched !== true,
  );
  return next?.number ?? last;
};

describe('episode list order (the data the TV list opens on)', () => {
  const episodeIds = async (app: SeriesTestApp, seriesId: number): Promise<number[]> => {
    const response = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    return response.body.map((episode: { id: number }) => episode.id);
  };

  it('rule 1: opens on the last episode with progress that is not watched', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const ids = await episodeIds(app, seriesId);

    await giveFile(app, ids[1]!, '02');
    await giveFile(app, ids[2]!, '03');
    await giveFile(app, ids[3]!, '04');
    await report(app, ids[1]!, { positionSeconds: 1440, durationSeconds: 1440 }).expect(204); // watched
    await report(app, ids[2]!, { positionSeconds: 400, durationSeconds: 1440 }).expect(204); // open
    await report(app, ids[3]!, { positionSeconds: 20, durationSeconds: 1440 }).expect(204); // open

    const response = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    expect(startEpisode(response.body)).toBe(4);
  });

  it('rule 2: with everything watched, opens on the first unwatched episode after it', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const ids = await episodeIds(app, seriesId);

    await giveFile(app, ids[0]!, '01');
    await giveFile(app, ids[1]!, '02');
    await giveFile(app, ids[2]!, '03');
    await report(app, ids[0]!, { positionSeconds: 1440, durationSeconds: 1440 }).expect(204);
    await report(app, ids[1]!, { positionSeconds: 1430, durationSeconds: 1440 }).expect(204);
    await report(app, ids[2]!, { positionSeconds: 1440, durationSeconds: 1440 }).expect(204);

    const response = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    expect(startEpisode(response.body)).toBe(4);
  });

  it('rule 3: with no progress at all, opens on the first episode', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);

    const response = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    expect(startEpisode(response.body)).toBe(1);
  });
});

/**
 * Lane `player-progress`: a play-and-leave of a few seconds must not look like an episode
 * "almost watched". The floor lives on the server because the stored row is the single source of
 * the progress bar and of the derived `watched` verdict; the report route keeps answering 204, it
 * just does not record a position the viewer never really reached.
 */
describe('player progress floor (10 s of position)', () => {
  const firstEpisodeId = async (app: SeriesTestApp, seriesId: number): Promise<number> => {
    const response = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    return response.body[0].id as number;
  };

  const episodeRow = async (
    app: SeriesTestApp,
    seriesId: number,
  ): Promise<{ progress: unknown; watched: boolean }> => {
    const response = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    return response.body[0] as { progress: unknown; watched: boolean };
  };

  it('A1: a 5 s session leaves no progress and no watched verdict', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const episodeId = await firstEpisodeId(app, seriesId);

    await report(app, episodeId, { positionSeconds: 5, durationSeconds: 1440 }).expect(204);

    // Nothing was recorded: no row to read, and the list says "not started".
    expect((await readProgress(app, episodeId)).status).toBe(404);
    const row = await episodeRow(app, seriesId);
    expect(row.progress).toBeNull();
    expect(row.watched).toBe(false);
  });

  it('A2: 10 s exactly is still below the floor; 11 s is recorded', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const episodeId = await firstEpisodeId(app, seriesId);
    await giveFile(app, episodeId, '01');

    await report(app, episodeId, { positionSeconds: 10, durationSeconds: 1440 }).expect(204);
    expect((await readProgress(app, episodeId)).status).toBe(404);
    expect((await episodeRow(app, seriesId)).progress).toBeNull();

    await report(app, episodeId, { positionSeconds: 11, durationSeconds: 1440 }).expect(204);
    const stored = await readProgress(app, episodeId).expect(200);
    expect(stored.body).toMatchObject({ positionSeconds: 11, watched: false });
  });

  it('A3: a seek to 600 s counts even though wall-clock play was short', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const episodeId = await firstEpisodeId(app, seriesId);
    await giveFile(app, episodeId, '01');

    await report(app, episodeId, { positionSeconds: 600, durationSeconds: 1440 }).expect(204);

    const stored = await readProgress(app, episodeId).expect(200);
    expect(stored.body).toMatchObject({ positionSeconds: 600, watched: false });
  });

  it('A4: a short session does not zero legitimate earlier progress', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const episodeId = await firstEpisodeId(app, seriesId);
    await giveFile(app, episodeId, '01');

    await report(app, episodeId, { positionSeconds: 500, durationSeconds: 1440 }).expect(204);
    await report(app, episodeId, { positionSeconds: 3, durationSeconds: 1440 }).expect(204);

    const stored = await readProgress(app, episodeId).expect(200);
    expect(stored.body).toMatchObject({ positionSeconds: 500, watched: false });
  });

  it('A4: a short rewatch does not un-watch an episode already watched', async () => {
    const app = await boot();
    const seriesId = await addSeries(app);
    const episodeId = await firstEpisodeId(app, seriesId);
    await giveFile(app, episodeId, '01');

    await report(app, episodeId, { positionSeconds: 1400, durationSeconds: 1440 }).expect(204);
    expect((await readProgress(app, episodeId).expect(200)).body.watched).toBe(true);

    await report(app, episodeId, { positionSeconds: 5, durationSeconds: 1440 }).expect(204);
    const after = await readProgress(app, episodeId).expect(200);
    expect(after.body).toMatchObject({ positionSeconds: 1400, watched: true });
    expect((await episodeRow(app, seriesId)).watched).toBe(true);
  });
});
