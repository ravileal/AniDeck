import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseContext } from '../../src/db/index.js';
import type { QueueState } from '../../src/db/types.js';
import type { PlayerPort, PlayerTorrent } from '../../src/player/player.port.js';
import type { QueueItemDto } from '../../src/queue/dto/queue-item.dto.js';
import type { QueueFilesResultDto } from '../../src/queue/queue.files.dto.js';
import { TransmissionUnavailableError } from '../../src/queue/transmission.client.js';
import type { TorrentFile, TransmissionPort } from '../../src/queue/transmission.port.js';
import type { QueueTestApp } from '../queue/helpers.js';
import { createQueueTestApp, seedQueueItem } from '../queue/helpers.js';
import { INFO_HASH } from '../queue/grab/helpers.js';

/**
 * The six queue action routes nothing exercised over HTTP (T43, T25.1, T9.20).
 *
 * `pause`, `resume`, `refresh`, `DELETE /:id/file` and `GET|POST /:id/files` were covered only by
 * service-level specs with hand-built fakes, or not at all. That is exactly the layer where a route
 * can be mounted on the wrong path, a `@HttpCode` can promise the wrong thing, or a 409 can leak a
 * token the web does not know — none of which a service unit test can see. This spec boots the real
 * `AppModule` (real router, real SQLite, real service graph) and only replaces the two external
 * clients (Transmission and the player) with recording stubs that can be told to fail.
 *
 * The rows are seeded in the four states the actions care about: a download in flight, the same row
 * paused, a `failed` row (the settled row still deletable) and an `imported` row that owns a library
 * file and a payload on disk, so `DELETE /file` is proved by `existsSync` and by the stamped column,
 * never by the status code alone.
 *
 * Error tokens asserted here are the services' own (`queue.lifecycle.ts`, `queue.files.service.ts`),
 * because the web switches on them: `not_pausable`, `not_paused`, `not_terminal`,
 * `hardlinked_import`, `info_hash_missing`, `player_side_download`, `torrent_not_live`,
 * `transmission_unavailable`, `hub_unavailable`.
 */

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** A torrent the stub client holds; deliberately out of index order to prove the route sorts. */
const LIVE_FILES: TorrentFile[] = [
  { index: 2, name: 'ep 03.mkv', size: 300, bytesCompleted: 30, wanted: true },
  { index: 0, name: 'ep 01.mkv', size: 100, bytesCompleted: 100, wanted: false },
  { index: 1, name: 'ep 02.mkv', size: 200, bytesCompleted: 5, wanted: true },
];

/** The torrent client, recording every write and able to answer "unreachable" on any call. */
class StubTransmission implements TransmissionPort {
  files: TorrentFile[] = [...LIVE_FILES];
  unavailable = false;
  readonly stops: string[] = [];
  readonly starts: string[] = [];
  readonly moves: string[] = [];
  readonly removes: { infoHash: string; deleteLocalData: boolean }[] = [];
  selectCalls = 0;
  /** Mirrors the client: `delete-local-data` is what removes the bytes from disk. */
  onRemove: ((infoHash: string, deleteLocalData: boolean) => void) | null = null;

  async listFiles(): Promise<TorrentFile[]> {
    this.refuseWhenDown();
    return [...this.files];
  }

  async stopTorrent(infoHash: string): Promise<void> {
    this.refuseWhenDown();
    this.stops.push(infoHash);
  }

  async startTorrent(infoHash: string): Promise<void> {
    this.refuseWhenDown();
    this.starts.push(infoHash);
  }

  async moveToTop(infoHash: string): Promise<boolean> {
    this.refuseWhenDown();
    this.moves.push(infoHash);
    return true;
  }

  async removeTorrent(infoHash: string, deleteLocalData: boolean): Promise<void> {
    this.refuseWhenDown();
    this.removes.push({ infoHash, deleteLocalData });
    this.onRemove?.(infoHash, deleteLocalData);
  }

  async selectFiles(): Promise<void> {
    this.selectCalls += 1;
  }

  private refuseWhenDown(): void {
    if (this.unavailable) throw new TransmissionUnavailableError('connect ECONNREFUSED 9091');
  }
}

/** The player's own torrent client, which decides whether a pause would be a lie (T43). */
class StubPlayer implements PlayerPort {
  /** Infohashes the player is downloading itself. */
  carries: string[] = [];
  unreachable = false;

  async listTorrents(): Promise<PlayerTorrent[]> {
    if (this.unreachable) throw new Error('connect ECONNREFUSED player:8080');
    return this.carries.map((hash) => ({ hash, name: hash, percentDone: 0.1, files: [] }));
  }

  async addTorrent(): Promise<boolean> {
    return false;
  }

  async subtitleInfo(): Promise<never> {
    throw new Error('the queue routes never probe a torrent');
  }

  async localSubtitleInfo(): Promise<never> {
    throw new Error('the queue routes never probe a library file');
  }

  async enableLiveTranslation(): Promise<null> {
    return null;
  }

  async stopLibrarySession(): Promise<boolean> {
    return true;
  }
}

interface Space {
  root: string;
  library: string;
  downloads: string;
}

interface BootOptions {
  transmission?: StubTransmission;
  player?: StubPlayer | null;
  space?: Space;
  env?: Record<string, string | undefined>;
}

const openApps: QueueTestApp[] = [];
const spaces: Space[] = [];

/** A throwaway library + download dir, so the delete is asserted on real bytes. */
const makeSpace = (): Space => {
  const root = mkdtempSync(join(tmpdir(), 'queue-actions-'));
  const space = { root, library: join(root, 'library'), downloads: join(root, 'downloads') };
  mkdirSync(space.library, { recursive: true });
  mkdirSync(space.downloads, { recursive: true });
  spaces.push(space);
  return space;
};

const boot = async (options: BootOptions = {}) => {
  const space = options.space ?? makeSpace();
  const transmission = options.transmission ?? new StubTransmission();
  const player = options.player === undefined ? new StubPlayer() : options.player;
  const testApp = await createQueueTestApp({
    env: { LIBRARY_PATH: space.library, ...options.env },
    transmission,
    player,
  });
  openApps.push(testApp);
  return { testApp, db: testApp.db, publisher: testApp.publisher, transmission, player, space };
};

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(openApps.splice(0).map((testApp) => testApp.close()));
  for (const space of spaces.splice(0)) rmSync(space.root, { recursive: true, force: true });
});

const server = (testApp: QueueTestApp) => testApp.app.getHttpServer();

/** A row in `state`, with the seeded release's infohash unless `infoHash:null` is asked for. */
const seed = async (
  db: DatabaseContext,
  state: QueueState,
  options: { infoHash?: string | null } = {},
) =>
  seedQueueItem(db, {
    state,
    infoHash: options.infoHash === undefined ? INFO_HASH : options.infoHash,
  });

/** An imported row that owns both a library file and the payload the torrent left behind. */
const seedImported = async (
  testApp: QueueTestApp,
  space: Space,
  options: { infoHash?: string | null } = {},
) => {
  const seeded = await seed(testApp.db, 'imported', options);
  const [episode] = await testApp.db.episodes.createMany(seeded.series.id, [
    { season: 1, number: 1 },
  ]);
  if (episode === undefined) throw new Error('the imported episode was not created');

  const libraryFile = join(
    space.library,
    seeded.series.titleRomaji,
    'Season 01',
    'Yagate Kimi ni Naru - 01 (1080p).mkv',
  );
  mkdirSync(dirname(libraryFile), { recursive: true });
  writeFileSync(libraryFile, 'library copy');
  await testApp.db.episodes.saveFile({
    episodeId: episode.id,
    path: libraryFile,
    size: 12,
    quality: '1080p',
    releaseGroup: 'SubsPlease',
    method: 'copy',
  });

  const payload = join(space.downloads, 'pack', 'Yagate Kimi ni Naru - 01 (1080p).mkv');
  mkdirSync(dirname(payload), { recursive: true });
  writeFileSync(payload, 'payload bytes');

  return { ...seeded, libraryFile, payload };
};

/** The stored row read straight from the repository, so the assertion never trusts the response. */
const stored = async (db: DatabaseContext, id: string) => {
  const item = await db.queue.findById(id);
  if (item === null) throw new Error(`queue item ${id} vanished`);
  return item;
};

describe('GET /api/v1/queue/:id/files', () => {
  it('answers the live file list index ascending, with the wanted flags Transmission reports', async () => {
    const { testApp, db } = await boot();
    const { item } = await seed(db, 'downloading');

    const response = await request(server(testApp))
      .get(`/api/v1/queue/${item.id}/files`)
      .expect(200);

    // The order is the api's, not the client's: the modal numbers its switches by index.
    expect(response.body).toEqual([
      { index: 0, name: 'ep 01.mkv', size: 100, bytesCompleted: 100, wanted: false },
      { index: 1, name: 'ep 02.mkv', size: 200, bytesCompleted: 5, wanted: true },
      { index: 2, name: 'ep 03.mkv', size: 300, bytesCompleted: 30, wanted: true },
    ]);
  });

  it('answers 404 not_found for an unknown queue id', async () => {
    const { testApp } = await boot();

    const response = await request(server(testApp))
      .get('/api/v1/queue/00000000-0000-4000-8000-000000000000/files')
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });

  it('answers 409 info_hash_missing for a row that cannot name a torrent', async () => {
    const { testApp, db } = await boot();
    const { item } = await seed(db, 'downloading', { infoHash: null });

    const response = await request(server(testApp))
      .get(`/api/v1/queue/${item.id}/files`)
      .expect(409);

    expect(response.body).toEqual({ error: 'info_hash_missing' });
  });

  it('answers 409 torrent_not_live when the client does not hold the torrent', async () => {
    const transmission = new StubTransmission();
    transmission.files = [];
    const { testApp, db } = await boot({ transmission });
    const { item } = await seed(db, 'downloading');

    const response = await request(server(testApp))
      .get(`/api/v1/queue/${item.id}/files`)
      .expect(409);

    expect(response.body).toEqual({ error: 'torrent_not_live' });
  });

  it('answers 502 transmission_unavailable when the client cannot answer', async () => {
    const transmission = new StubTransmission();
    transmission.unavailable = true;
    const { testApp, db } = await boot({ transmission });
    const { item } = await seed(db, 'downloading');

    const response = await request(server(testApp))
      .get(`/api/v1/queue/${item.id}/files`)
      .expect(502);

    expect(response.body).toEqual({ error: 'transmission_unavailable' });
  });
});

describe('POST /api/v1/queue/:id/files', () => {
  it('publishes the sorted, de-duplicated selection and answers 202 with it', async () => {
    const { testApp, db, publisher, transmission } = await boot();
    const { item } = await seed(db, 'downloading');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/files`)
      .send({ wanted: [2, 0, 2] })
      .expect(202);
    const body = response.body as QueueFilesResultDto;

    expect(body).toEqual({ downloadId: item.id, files: [0, 2] });
    // The executor owns the RPC write: the request path must never touch the client's selection.
    expect(transmission.selectCalls).toBe(0);

    const published = publisher.calls.filter((call) => call.topic === 'download.files-selected');
    expect(published).toHaveLength(1);
    expect(published[0]?.options).toEqual({ idempotencyKey: `${item.id}:files:0-2` });
    expect(published[0]?.payload).toMatchObject({
      download_id: item.id,
      info_hash: INFO_HASH,
      files: [0, 2],
    });
  });

  it('answers 400 for every malformed selection instead of publishing', async () => {
    const { testApp, db, publisher } = await boot();
    const { item } = await seed(db, 'downloading');

    const bodies: unknown[] = [
      {},
      { wanted: [] },
      { wanted: 0 },
      { wanted: ['0'] },
      { wanted: [1.5] },
      { wanted: [-1] },
      [0],
    ];
    for (const body of bodies) {
      const response = await request(server(testApp))
        .post(`/api/v1/queue/${item.id}/files`)
        .send(body as object)
        .expect(400);
      expect((response.body as { message: string }).message).toBe(
        'wanted must be a non-empty array of file indices',
      );
    }
    expect(publisher.calls).toHaveLength(0);
  });

  it('answers 400 for an index the torrent does not have', async () => {
    const { testApp, db, publisher } = await boot();
    const { item } = await seed(db, 'downloading');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/files`)
      .send({ wanted: [3] })
      .expect(400);

    expect((response.body as { message: string }).message).toBe(
      'wanted must be a non-empty array of file indices',
    );
    expect(publisher.calls).toHaveLength(0);
  });

  it('answers 404 not_found for an unknown queue id', async () => {
    const { testApp } = await boot();

    const response = await request(server(testApp))
      .post('/api/v1/queue/00000000-0000-4000-8000-000000000000/files')
      .send({ wanted: [0] })
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });

  it('answers 409 info_hash_missing for a row that cannot name a torrent', async () => {
    const { testApp, db } = await boot();
    const { item } = await seed(db, 'downloading', { infoHash: null });

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/files`)
      .send({ wanted: [0] })
      .expect(409);

    expect(response.body).toEqual({ error: 'info_hash_missing' });
  });

  it('answers 409 torrent_not_live when the client does not hold the torrent', async () => {
    const transmission = new StubTransmission();
    transmission.files = [];
    const { testApp, db } = await boot({ transmission });
    const { item } = await seed(db, 'downloading');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/files`)
      .send({ wanted: [0] })
      .expect(409);

    expect(response.body).toEqual({ error: 'torrent_not_live' });
  });

  it.each([
    ['a hub that reports no event id', 'down'],
    ['a publisher that throws', 'throwing'],
  ] as const)('answers 502 hub_unavailable for %s', async (_case, failure) => {
    const { testApp, db, publisher } = await boot();
    const { item } = await seed(db, 'downloading');
    if (failure === 'down') publisher.setDown('download.files-selected');
    else publisher.setThrowing('download.files-selected');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/files`)
      .send({ wanted: [0] })
      .expect(502);

    expect(response.body).toEqual({ error: 'hub_unavailable' });
  });
});

describe('POST /api/v1/queue/:id/pause', () => {
  it('stops the torrent, stamps pausedAt and keeps the row in the same state', async () => {
    const { testApp, db, transmission } = await boot();
    const { item } = await seed(db, 'downloading');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/pause`)
      .expect(200);
    const body = response.body as QueueItemDto;

    expect(body).toMatchObject({ id: item.id, state: 'downloading' });
    expect(body.pausedAt).toMatch(ISO_RE);
    expect(transmission.stops).toEqual([INFO_HASH]);
    expect(transmission.starts).toEqual([]);

    const row = await stored(db, item.id);
    expect(row).toMatchObject({ state: 'downloading', pausedAt: body.pausedAt });

    // The screen reads the same marker from the collection route.
    const list = await request(server(testApp)).get('/api/v1/queue').expect(200);
    const [listed] = list.body as QueueItemDto[];
    expect(listed?.pausedAt).toBe(body.pausedAt);
  });

  it('pause then resume returns the row to exactly the state it had', async () => {
    const { testApp, db, transmission } = await boot();
    const { item } = await seed(db, 'downloading');
    const before = await request(server(testApp)).get(`/api/v1/queue/${item.id}`).expect(200);

    const paused = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/pause`)
      .expect(200);
    const resumed = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/resume`)
      .expect(200);
    const pausedBody = paused.body as QueueItemDto;
    const resumedBody = resumed.body as QueueItemDto;

    expect(pausedBody.pausedAt).toMatch(ISO_RE);
    expect(resumedBody).toMatchObject({ id: item.id, state: 'downloading', pausedAt: null });
    expect(transmission.stops).toEqual([INFO_HASH]);
    expect(transmission.starts).toEqual([INFO_HASH]);

    // Pausing is not an edge of the state machine: the timeline is the one that existed before.
    expect(resumedBody.transitions).toHaveLength(
      (before.body as QueueItemDto).transitions?.length ?? 0,
    );
    const row = await stored(db, item.id);
    expect(row).toMatchObject({ state: 'downloading', pausedAt: null });
  });

  it.each(['failed', 'imported', 'cancelled'] as const)(
    'answers 409 not_pausable from the settled %s state',
    async (state) => {
      const { testApp, db, transmission } = await boot();
      const { item } = await seed(db, state);

      const response = await request(server(testApp))
        .post(`/api/v1/queue/${item.id}/pause`)
        .expect(409);

      expect(response.body).toEqual({ error: 'not_pausable' });
      expect(transmission.stops).toEqual([]);
      expect((await stored(db, item.id)).pausedAt).toBeNull();
    },
  );

  it('answers 409 not_pausable on the second pause', async () => {
    const { testApp, db } = await boot();
    const { item } = await seed(db, 'downloading');

    await request(server(testApp)).post(`/api/v1/queue/${item.id}/pause`).expect(200);
    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/pause`)
      .expect(409);

    expect(response.body).toEqual({ error: 'not_pausable' });
  });

  it('answers 409 info_hash_missing for a row that cannot name a torrent', async () => {
    const { testApp, db, transmission } = await boot();
    const { item } = await seed(db, 'downloading', { infoHash: null });

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/pause`)
      .expect(409);

    expect(response.body).toEqual({ error: 'info_hash_missing' });
    expect(transmission.stops).toEqual([]);
  });

  it('answers 409 player_side_download when the player is carrying the torrent', async () => {
    const player = new StubPlayer();
    player.carries = [INFO_HASH];
    const { testApp, db, transmission } = await boot({ player });
    const { item } = await seed(db, 'downloading');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/pause`)
      .expect(409);

    expect(response.body).toEqual({ error: 'player_side_download' });
    // Stopping only the tracker's copy would leave the video running: nothing was stopped.
    expect(transmission.stops).toEqual([]);
    expect((await stored(db, item.id)).pausedAt).toBeNull();
  });

  it('pauses anyway when the player cannot be asked (the queue works without a player)', async () => {
    const player = new StubPlayer();
    player.unreachable = true;
    const { testApp, db, transmission } = await boot({ player });
    const { item } = await seed(db, 'downloading');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/pause`)
      .expect(200);

    expect((response.body as QueueItemDto).pausedAt).toMatch(ISO_RE);
    expect(transmission.stops).toEqual([INFO_HASH]);
  });

  it('pauses without a player on the stack at all', async () => {
    const { testApp, db } = await boot({ player: null });
    const { item } = await seed(db, 'downloading');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/pause`)
      .expect(200);

    expect((response.body as QueueItemDto).pausedAt).toMatch(ISO_RE);
  });

  it('answers 502 transmission_unavailable and leaves the row unpaused', async () => {
    const transmission = new StubTransmission();
    transmission.unavailable = true;
    const { testApp, db } = await boot({ transmission });
    const { item } = await seed(db, 'downloading');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/pause`)
      .expect(502);

    expect(response.body).toEqual({ error: 'transmission_unavailable' });
    // A marker the client never honoured would freeze a download that is still running.
    expect((await stored(db, item.id)).pausedAt).toBeNull();
  });

  it('answers 404 not_found for an unknown queue id', async () => {
    const { testApp } = await boot();

    const response = await request(server(testApp))
      .post('/api/v1/queue/00000000-0000-4000-8000-000000000000/pause')
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });
});

describe('POST /api/v1/queue/:id/resume', () => {
  it('starts the torrent and clears the marker', async () => {
    const { testApp, db, transmission } = await boot();
    const { item } = await seed(db, 'downloading');
    await db.queue.markPaused(item.id, '2026-01-01T00:00:00.000Z');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/resume`)
      .expect(200);
    const body = response.body as QueueItemDto;

    expect(body).toMatchObject({ id: item.id, state: 'downloading', pausedAt: null });
    expect(transmission.starts).toEqual([INFO_HASH]);
    expect(transmission.stops).toEqual([]);
    expect((await stored(db, item.id)).pausedAt).toBeNull();
  });

  it.each(['downloading', 'failed', 'imported'] as const)(
    'answers 409 not_paused for the unpaused %s row',
    async (state) => {
      const { testApp, db, transmission } = await boot();
      const { item } = await seed(db, state);

      const response = await request(server(testApp))
        .post(`/api/v1/queue/${item.id}/resume`)
        .expect(409);

      expect(response.body).toEqual({ error: 'not_paused' });
      expect(transmission.starts).toEqual([]);
    },
  );

  it('answers 409 not_paused for a paused row that is no longer in flight', async () => {
    const { testApp, db, transmission } = await boot();
    const { item } = await seed(db, 'failed');
    await db.queue.markPaused(item.id, '2026-01-01T00:00:00.000Z');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/resume`)
      .expect(409);

    expect(response.body).toEqual({ error: 'not_paused' });
    expect(transmission.starts).toEqual([]);
  });

  it('answers 502 transmission_unavailable and keeps the row paused', async () => {
    const transmission = new StubTransmission();
    transmission.unavailable = true;
    const { testApp, db } = await boot({ transmission });
    const { item } = await seed(db, 'downloading');
    await db.queue.markPaused(item.id, '2026-01-01T00:00:00.000Z');

    const response = await request(server(testApp))
      .post(`/api/v1/queue/${item.id}/resume`)
      .expect(502);

    expect(response.body).toEqual({ error: 'transmission_unavailable' });
    expect((await stored(db, item.id)).pausedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('answers 404 not_found for an unknown queue id', async () => {
    const { testApp } = await boot();

    const response = await request(server(testApp))
      .post('/api/v1/queue/00000000-0000-4000-8000-000000000000/resume')
      .expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });
});

describe('DELETE /api/v1/queue/:id/file', () => {
  const deleteFiles = (testApp: QueueTestApp, id: string) =>
    request(server(testApp)).delete(`/api/v1/queue/${id}/file`);

  it('removes the payload from disk, stamps the row and leaves the library file alone', async () => {
    const { testApp, db, transmission, space } = await boot();
    const { item, libraryFile, payload } = await seedImported(testApp, space);
    transmission.onRemove = (_hash, deleteLocalData) => {
      if (deleteLocalData) rmSync(payload, { force: true });
    };

    const response = await deleteFiles(testApp, item.id).expect(204);
    expect(response.text).toBe('');

    expect(transmission.removes).toEqual([{ infoHash: INFO_HASH, deleteLocalData: true }]);
    // The bytes the torrent wrote are gone; the copy the importer placed is not.
    expect(existsSync(payload)).toBe(false);
    expect(existsSync(libraryFile)).toBe(true);

    const row = await stored(db, item.id);
    expect(row.downloadRemovedAt).toMatch(ISO_RE);

    // The screen's row now renders the stamp, still lists its library file and reports no removed
    // episode: `removedEpisodes` is the library delete's fact, not the payload's.
    const detail = await request(server(testApp)).get(`/api/v1/queue/${item.id}`).expect(200);
    const body = detail.body as QueueItemDto;
    expect(body.downloadRemovedAt).toBe(row.downloadRemovedAt);
    expect(body.removedEpisodes).toEqual([]);
    expect(body.files?.map((file) => file.episode)).toEqual([1]);
  });

  it('answers 204 on a second delete without touching the client again', async () => {
    const { testApp, db, transmission, space } = await boot();
    const { item, payload } = await seedImported(testApp, space);
    transmission.onRemove = (_hash, deleteLocalData) => {
      if (deleteLocalData) rmSync(payload, { force: true });
    };

    await deleteFiles(testApp, item.id).expect(204);
    const first = (await stored(db, item.id)).downloadRemovedAt;
    await deleteFiles(testApp, item.id).expect(204);

    expect(transmission.removes).toHaveLength(1);
    expect((await stored(db, item.id)).downloadRemovedAt).toBe(first);
  });

  it.each(['downloading', 'importing'] as const)(
    'answers 409 not_terminal while the %s row is still in flight',
    async (state) => {
      const { testApp, db, transmission } = await boot();
      const { item } = await seed(db, state);

      const response = await deleteFiles(testApp, item.id).expect(409);

      expect(response.body).toEqual({ error: 'not_terminal' });
      expect(transmission.removes).toEqual([]);
      expect((await stored(db, item.id)).downloadRemovedAt).toBeNull();
    },
  );

  it('answers 409 hardlinked_import under IMPORT_MODE=hardlink', async () => {
    const { testApp, db, transmission, space } = await boot({ env: { IMPORT_MODE: 'hardlink' } });
    const { item, payload } = await seedImported(testApp, space);

    const response = await deleteFiles(testApp, item.id).expect(409);

    // The payload shares the inode with the library: deleting it would delete the episode too.
    expect(response.body).toEqual({ error: 'hardlinked_import' });
    expect(transmission.removes).toEqual([]);
    expect(existsSync(payload)).toBe(true);
    expect((await stored(db, item.id)).downloadRemovedAt).toBeNull();
  });

  it('answers 409 info_hash_missing for a row that cannot name a torrent', async () => {
    const { testApp, db, space } = await boot();
    const { item } = await seedImported(testApp, space, { infoHash: null });

    const response = await deleteFiles(testApp, item.id).expect(409);

    expect(response.body).toEqual({ error: 'info_hash_missing' });
    expect((await stored(db, item.id)).downloadRemovedAt).toBeNull();
  });

  it('answers 502 transmission_unavailable, deleting nothing and stamping nothing', async () => {
    const transmission = new StubTransmission();
    transmission.unavailable = true;
    const { testApp, db, space } = await boot({ transmission });
    const { item, libraryFile, payload } = await seedImported(testApp, space);

    const response = await deleteFiles(testApp, item.id).expect(502);

    expect(response.body).toEqual({ error: 'transmission_unavailable' });
    expect(existsSync(payload)).toBe(true);
    expect(existsSync(libraryFile)).toBe(true);
    expect((await stored(db, item.id)).downloadRemovedAt).toBeNull();
  });

  it('answers 404 not_found for an unknown queue id', async () => {
    const { testApp } = await boot();

    const response = await deleteFiles(testApp, '00000000-0000-4000-8000-000000000000').expect(404);

    expect(response.body).toEqual({ error: 'not_found' });
  });
});

describe('POST /api/v1/queue/refresh', () => {
  const TICK_URL = 'http://127.0.0.1:8095/activities/download-progress-tick/run';

  it('asks the hub to take a sample now and answers 202', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 202 }));
    const { testApp } = await boot();

    const response = await request(server(testApp)).post('/api/v1/queue/refresh').expect(202);

    expect(response.body).toEqual({ requested: true });
    // Boot also talks to the hub (it pauses the watchdog's activity); only the button's own call
    // matters here, and it must be exactly one.
    const ticks = fetchMock.mock.calls.filter((call) => String(call[0]) === TICK_URL);
    expect(ticks).toHaveLength(1);
    expect(ticks[0]?.[1]).toMatchObject({ method: 'POST' });
  });

  it('answers 502 hub_unavailable when the hub refuses', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 503 }));
    const { testApp } = await boot();

    const response = await request(server(testApp)).post('/api/v1/queue/refresh').expect(502);

    expect(response.body).toEqual({ error: 'hub_unavailable' });
  });

  it('answers 502 hub_unavailable when the hub does not answer at all', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    const { testApp } = await boot();

    const response = await request(server(testApp)).post('/api/v1/queue/refresh').expect(502);

    expect(response.body).toEqual({ error: 'hub_unavailable' });
  });
});
