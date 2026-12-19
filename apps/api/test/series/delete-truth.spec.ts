import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { PlayerUnknownTorrentError, PlayerUnreachableError } from '../../src/player/player.port.js';
import type { PlayerPort, PlayerTorrent } from '../../src/player/player.port.js';
import type { SeriesTestApp } from './helpers.js';
import { YAGATE, createSeriesTestApp } from './helpers.js';

/**
 * T52 — "excluir apaga de verdade".
 *
 * The measured complaint, in the user's own words: after deleting an episode the watched-time
 * marker was still there and pressing play still started the file — so nothing had been deleted.
 * Two facts were false in the code: `removeFile` left the `episode_progress` row behind (the old
 * `deleteFile` dropped it, and that method had become dead code), and no path told the player to
 * drop the copy it kept of the same file.
 *
 * These specs drive the real `AppModule` against a real SQLite database and a **real file on
 * disk** under the temp library, with the player stubbed at `PLAYER_PORT`: the delete is proved by
 * `existsSync`, by the rows in the database and by the answer of `GET …/playback` — never by the
 * route's own status code alone.
 */

/** A player that answers the library probe and records the session stops it is asked for. */
class StubPlayer implements PlayerPort {
  readonly stopped: string[] = [];
  /** Library-file probes the api made; a deleted episode must never reach one (T52). */
  probes = 0;
  /** `true` = the player answers 2xx to the DELETE; `false` = it did not, and never throws. */
  stopAnswer = true;
  /** What `GET /api/local/subtitle-info` answers; `{tracks:[],ptbr:false}` is a healthy player. */
  localInfoAnswer: 'ok' | 'refused' | 'unreachable' = 'ok';

  async listTorrents(): Promise<PlayerTorrent[]> {
    return [];
  }

  async addTorrent(): Promise<boolean> {
    return false;
  }

  async subtitleInfo(): Promise<never> {
    throw new Error('the delete flow never probes a torrent');
  }

  async localSubtitleInfo(): Promise<{ tracks: []; ptbr: false; source: 'none' }> {
    this.probes += 1;
    if (this.localInfoAnswer === 'refused') throw new PlayerUnknownTorrentError('ref');
    if (this.localInfoAnswer === 'unreachable')
      throw new PlayerUnreachableError('connect ECONNREFUSED');
    return { tracks: [], ptbr: false, source: 'none' };
  }

  async enableLiveTranslation(): Promise<null> {
    return null;
  }

  async stopLibrarySession(ref: string): Promise<boolean> {
    this.stopped.push(ref);
    return this.stopAnswer;
  }
}

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (): Promise<{ app: SeriesTestApp; player: StubPlayer }> => {
  const player = new StubPlayer();
  const app = await createSeriesTestApp({
    playerEnabled: true,
    playerUrl: 'http://player.test:8498',
    playerToken: 'tok',
    player,
  });
  openApps.push(app);
  return { app, player };
};

/** Adds the series and writes a real file for episode 1, exactly as the importer would. */
const seedEpisodeWithFile = async (
  app: SeriesTestApp,
): Promise<{ seriesId: number; episodeId: number; path: string }> => {
  const created = await request(app.app.getHttpServer())
    .post('/api/v1/series')
    .send({ anilistId: YAGATE.anilistId })
    .expect(201);
  const seriesId = created.body.id as number;

  const episodes = request(app.app.getHttpServer());
  const list = await episodes.get(`/api/v1/series/${seriesId}/episodes`).expect(200);
  const first = list.body[0];

  const directory = join(app.libraryPath, YAGATE.titleRomaji);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'S01E01.mkv');
  writeFileSync(path, 'video');

  const metadata = statSync(path);
  await app.db.episodes.saveFile({
    episodeId: first.id,
    path,
    sourcePath: path,
    size: metadata.size,
    playback: {
      state: 'ready',
      reason: null,
      path,
      size: metadata.size,
      mtimeMs: metadata.mtimeMs,
    },
  });
  await app.db.episodes.setHasFile(first.id, true);
  return { seriesId, episodeId: first.id as number, path };
};

/** The watched-time marker the player writes while a file plays. */
const seedProgress = async (app: SeriesTestApp, episodeId: number): Promise<void> => {
  await app.db.progress.upsert({
    episodeId,
    positionSeconds: 600,
    durationSeconds: 1_440,
  });
};

/** The queue row that imported episode 1, so the episode has a download behind its file. */
const seedImportedRow = async (app: SeriesTestApp, seriesId: number): Promise<string> => {
  let item = await app.db.queue.create({ seriesId, season: 1, episodes: [1] });
  for (const next of ['published', 'downloading', 'importing', 'imported'] as const) {
    const updated = await app.db.queue.transition(item.id, next, {});
    if (updated !== null) item = updated;
  }
  return item.id;
};

describe('DELETE /api/v1/series/:id/episodes/:season/:number/file (T52)', () => {
  it('unlinks the file and drops the progress row, has_file and the watched marker', async () => {
    const { app, player } = await boot();
    const { seriesId, episodeId, path } = await seedEpisodeWithFile(app);
    const queueItemId = await seedImportedRow(app, seriesId);
    await seedProgress(app, episodeId);

    // Before: the row is `imported`, carries a timing and answers the watched verdict.
    const before = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    expect(before.body[0]).toMatchObject({
      hasFile: true,
      watched: false,
      status: 'imported',
      progress: { positionSeconds: 600, durationSeconds: 1_440, watched: false },
    });

    await request(app.app.getHttpServer())
      .delete(`/api/v1/series/${seriesId}/episodes/1/1/file`)
      .expect(204);

    // The bytes are gone from disk — the complaint's first half.
    expect(existsSync(path)).toBe(false);
    // The player's own copy was stopped in the same flow — the complaint's second half.
    expect(player.stopped.map((ref) => Buffer.from(ref, 'base64url').toString('utf8'))).toContain(
      path,
    );
    // And so is every row that described them.
    expect(await app.db.episodes.findFile(episodeId)).toBeNull();
    expect((await app.db.episodes.findById(episodeId))?.hasFile).toBe(false);
    expect(await app.db.progress.find(episodeId)).toBeNull();

    // The row the screen reloads is the original one: play icon, no timing, no ✓.
    const after = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    expect(after.body[0]).toMatchObject({
      hasFile: false,
      watched: false,
      progress: null,
      file: null,
      playback: { state: 'no_file', reason: null },
    });

    // "Press play and it starts" was the complaint: the playback now refuses the episode even
    // though the player still carries the copy. With the settled queue row purged (lane
    // api-episode-lifecycle) there is no producing row left, so the refusal is `no_download` —
    // a file-less episode the tracker knows nothing more about — and it never asks the player.
    const playback = await request(app.app.getHttpServer())
      .get(`/api/v1/episodes/${episodeId}/playback`)
      .expect(200);
    expect(playback.body).toMatchObject({
      enabled: false,
      mode: 'none',
      hls_url: null,
      reason: 'no_download',
    });
    expect(player.probes).toBe(0);

    // The queue row that imported the file is settled history of a file that no longer exists:
    // the episode-delete contract (lane api-episode-lifecycle) removes it instead of stamping
    // `removedEpisodes` on a row that would otherwise keep stale download data.
    expect(await app.db.queue.findById(queueItemId)).toBeNull();
  });

  it('starts a re-import from zero instead of inheriting the deleted timing', async () => {
    const { app } = await boot();
    const { seriesId, episodeId, path } = await seedEpisodeWithFile(app);
    await seedProgress(app, episodeId);

    await request(app.app.getHttpServer())
      .delete(`/api/v1/series/${seriesId}/episodes/1/1/file`)
      .expect(204);

    // A new download of the same episode lands on the same path.
    writeFileSync(path, 'video');
    await app.db.episodes.saveFile({ episodeId, path, sourcePath: path, size: 5 });
    await app.db.episodes.setHasFile(episodeId, true);

    expect(await app.db.progress.find(episodeId)).toBeNull();
    const list = await request(app.app.getHttpServer())
      .get(`/api/v1/series/${seriesId}/episodes`)
      .expect(200);
    expect(list.body[0]).toMatchObject({ hasFile: true, progress: null, watched: false });
  });
});
