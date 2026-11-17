import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { PlayerUnknownTorrentError } from '../../src/player/player.port.js';
import type {
  PlayerPort,
  PlayerSubtitleInfo,
  PlayerTorrent,
} from '../../src/player/player.port.js';
import { YAGATE, createSeriesTestApp } from './helpers.js';
import type { SeriesTestApp } from './helpers.js';

/**
 * T37 F5 — `POST /api/v1/series/:id/episodes/:season/:number/watch` through the real `AppModule`.
 *
 * The 202 branch (grab → queue item) is covered by the service spec and by the sandbox curl proof,
 * because making it fire here would mean seeding an indexer feed *and* a scoring verdict that the
 * reprice pass agrees with. What this file pins is the part that must not regress silently: the route
 * is mounted, an episode that already plays answers 200 with the playback and **no new queue item**,
 * and a number the season does not have is a 404.
 */

class FakePlayer implements PlayerPort {
  listCalls = 0;
  /** Library-file probes the api made (T52: a deleted episode is never probed). */
  localProbes = 0;
  /**
   * `ok` = the player can open the ref it is asked about; `refused` = it answers 404, which is a
   * player that cannot serve the file and must never be answered as `enabled:true`.
   */
  localInfoAnswer: 'ok' | 'refused' = 'ok';

  async listTorrents(): Promise<PlayerTorrent[]> {
    this.listCalls += 1;
    return [];
  }

  async addTorrent(): Promise<boolean> {
    return false;
  }

  async subtitleInfo(): Promise<never> {
    throw new PlayerUnknownTorrentError('none');
  }

  async localSubtitleInfo(): Promise<PlayerSubtitleInfo> {
    this.localProbes += 1;
    if (this.localInfoAnswer === 'refused') throw new PlayerUnknownTorrentError('none');
    return { tracks: [], ptbr: false, source: 'none' };
  }

  async enableLiveTranslation(): Promise<null> {
    return null;
  }

  /** T52: the watch route never stops a session; the delete flow does. */
  async stopLibrarySession(): Promise<never> {
    throw new Error('the watch route never stops a session');
  }
}

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (localInfoAnswer: 'ok' | 'refused' = 'ok') => {
  const player = new FakePlayer();
  player.localInfoAnswer = localInfoAnswer;
  const app = await createSeriesTestApp({
    playerEnabled: true,
    playerUrl: 'http://player.test:8498',
    playerToken: 'tok',
    player,
  });
  openApps.push(app);
  return { app, player };
};

const addSeries = async (app: SeriesTestApp): Promise<number> => {
  const created = await request(app.app.getHttpServer())
    .post('/api/v1/series')
    .send({ anilistId: YAGATE.anilistId })
    .expect(201);
  return created.body.id as number;
};

describe('POST /api/v1/series/:id/episodes/:season/:number/watch', () => {
  it('answers 200 with the playback and queues nothing when the episode already plays', async () => {
    const { app } = await boot();
    const seriesId = await addSeries(app);
    const episodes = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    const first = episodes.body[0];

    mkdirSync(join(app.libraryPath, YAGATE.titleRomaji), { recursive: true });
    const file = join(app.libraryPath, YAGATE.titleRomaji, 'EP01.mkv');
    writeFileSync(file, 'x');
    await app.db.episodes.saveFile({ episodeId: first.id, path: file, size: 1 });
    await app.db.episodes.setHasFile(first.id, true);

    const queueBefore = await app.db.queue.count();
    // The add triggers its own background download sweep; what must not happen is a search caused
    // by the watch call itself.
    const searchesBefore = app.releaseSearch.calls.length;

    const response = await request(app.app.getHttpServer())
      .post(`/api/v1/series/${seriesId}/episodes/1/1/watch`)
      .expect(200);

    expect(response.body).toMatchObject({
      // No queue row produced this file: the library file is the whole story.
      queueItemId: null,
      playback: {
        enabled: true,
        mode: 'file',
        hash: null,
        file_index: null,
      },
    });
    expect(response.body.playback.hls_url).toContain('/hls/local/');
    expect(await app.db.queue.count()).toBe(queueBefore);
    // No grab happened, so this request never searched an indexer.
    expect(app.releaseSearch.calls.length).toBe(searchesBefore);
  });

  it('answers 404 for an episode the season does not have', async () => {
    const { app } = await boot();
    const seriesId = await addSeries(app);

    const response = await request(app.app.getHttpServer())
      .post(`/api/v1/series/${seriesId}/episodes/1/999/watch`)
      .expect(404);
    expect(response.body).toMatchObject({ error: 'not_found' });

    // Another season of the franchise is not this tracked item either.
    const otherSeason = await request(app.app.getHttpServer())
      .post(`/api/v1/series/${seriesId}/episodes/2/1/watch`)
      .expect(404);
    expect(otherSeason.body).toMatchObject({ error: 'not_found' });
  });

  it('answers 404 for a series that does not exist', async () => {
    const { app } = await boot();
    await request(app.app.getHttpServer())
      .post('/api/v1/series/424242/episodes/1/1/watch')
      .expect(404);
  });

  /**
   * T52: `enabled:true` is the player's answer about this file, not the URL the config can build.
   * A library file the player refuses is answered `enabled:false` with the reason, so the screen
   * never opens a player over a file the player just said it cannot serve.
   */
  it('refuses to enable a library file the player cannot open (T52)', async () => {
    const { app } = await boot('refused');
    const seriesId = await addSeries(app);
    const episodes = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    const first = episodes.body[0];

    mkdirSync(join(app.libraryPath, YAGATE.titleRomaji), { recursive: true });
    const file = join(app.libraryPath, YAGATE.titleRomaji, 'EP01.mkv');
    writeFileSync(file, 'x');
    await app.db.episodes.saveFile({ episodeId: first.id, path: file, size: 1 });
    await app.db.episodes.setHasFile(first.id, true);

    const response = await request(app.app.getHttpServer())
      .get(`/api/v1/episodes/${first.id}/playback`)
      .expect(200);

    expect(response.body).toMatchObject({ enabled: false, mode: 'file' });
    // The URL is still named (that is how the row knows what it *would* play), but nothing opens it.
    expect(response.body.hls_url).toContain('/hls/local/');
    expect(response.body.reason).toContain('player_refused');
  });
});
