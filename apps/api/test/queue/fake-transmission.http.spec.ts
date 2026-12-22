import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config/config.js';
import {
  TransmissionClient,
  TransmissionProtocolError,
  TransmissionUnavailableError,
} from '../../src/queue/transmission.client.js';
import type { TorrentFile } from '../../src/queue/transmission.port.js';
import type { FakeStateSnapshot, FakeTransmissionServer } from './fake-transmission.js';
import { startFakeTransmissionServer } from './fake-transmission.js';
import { createQueueTestApp, seedQueueItem } from './helpers.js';
import type { QueueTestApp } from './helpers.js';

/**
 * Task 5 of the fake Transmission plan: drive the real `TransmissionClient` and the real
 * `GET/POST /api/v1/queue/:id/files` routes over TCP against the CLI fake server. No
 * `TransmissionPort` stub is involved here: every assertion reads the adapter's decoded answer or
 * the fake's `/__control/state` snapshot.
 */

const openApps: QueueTestApp[] = [];
const openServers: FakeTransmissionServer[] = [];

const seededInfoHash = (seed: string): string => createHash('sha1').update(seed).digest('hex');

const magnetFor = (hash: string): string => `magnet:?xt=urn:btih:${hash}`;

const startFake = async (
  scenario: Parameters<typeof startFakeTransmissionServer>[0]['scenario'],
): Promise<FakeTransmissionServer> => {
  const server = await startFakeTransmissionServer({ scenario });
  openServers.push(server);
  return server;
};

const boot = async (options: Parameters<typeof createQueueTestApp>[0] = {}) => {
  const app = await createQueueTestApp(options);
  openApps.push(app);
  return app;
};

const transmissionClient = (server: FakeTransmissionServer): TransmissionClient =>
  new TransmissionClient(loadConfig({ TRANSMISSION_URL: server.url }));

const torrentByHash = (state: FakeStateSnapshot, hash: string) => {
  const torrent = state.torrents.find((item) => item.infoHash === hash);
  if (torrent === undefined) throw new Error(`torrent ${hash} not found in fake state`);
  return torrent;
};

const neighborView = (state: FakeStateSnapshot, hash: string) => {
  const torrent = torrentByHash(state, hash);
  return {
    id: torrent.id,
    name: torrent.name,
    infoHash: torrent.infoHash,
    status: torrent.status,
    labels: torrent.labels,
    downloadDir: torrent.downloadDir,
    files: torrent.files,
    fileStats: torrent.fileStats,
    percentDone: torrent.percentDone,
    leftUntilDone: torrent.leftUntilDone,
  };
};

beforeEach(() => {
  vi.stubEnv('TRANSMISSION_USER', '');
  vi.stubEnv('TRANSMISSION_PASS', '');
});

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(openServers.splice(0).map((server) => server.stop()));
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('TransmissionClient over real fake RPC', () => {
  it('lists season-pack-12 files in order and reads wanted from fileStats', async () => {
    const fake = await startFake('season-pack-12');
    const state = await fake.client.state();
    const hash = state.torrents[0]?.infoHash ?? '';
    expect(hash).toMatch(/^[0-9a-f]{40}$/);
    const client = transmissionClient(fake);

    const initial = await client.listFiles(hash);
    const expected: TorrentFile[] = [
      ...Array.from({ length: 12 }, (_, index) => ({
        index,
        name: `Show/Show - S01E${String(index + 1).padStart(2, '0')}.mkv`,
        size: 350_000_000 + index + 1,
        bytesCompleted: 0,
        wanted: true,
      })),
      { index: 12, name: 'Show/Show.nfo', size: 2048, bytesCompleted: 0, wanted: true },
      { index: 13, name: 'Show/Season 01.nfo', size: 1024, bytesCompleted: 0, wanted: true },
    ];
    expect(initial).toEqual(expected);

    await client.selectFiles(hash, [0, 2]);

    const afterSelection = await client.listFiles(hash);
    expect(afterSelection.filter((file) => file.wanted).map((file) => file.index)).toEqual([0, 2]);
    expect(afterSelection.filter((file) => !file.wanted)).toHaveLength(12);

    const stateAfter = await fake.client.state();
    expect(torrentByHash(stateAfter, hash).fileStats.map((stat) => stat.wanted)).toEqual([
      true,
      false,
      true,
      ...Array.from({ length: 11 }, () => false),
    ]);
    const setCall = stateAfter.calls.find((call) => call.method === 'torrent-set');
    expect(setCall?.arguments).toMatchObject({
      ids: [hash],
      'files-wanted': [0, 2],
      'files-unwanted': Array.from({ length: 14 }, (_, index) => index).filter(
        (index) => index !== 0 && index !== 2,
      ),
    });
  });

  it('returns [] while metadata-delayed hides files and reveals them on the fourth read', async () => {
    const fake = await startFake('metadata-delayed');
    const hash = seededInfoHash('metadata-delayed');
    const client = transmissionClient(fake);

    const beforeAdd = await fake.client.state();
    expect(beforeAdd.torrents).toEqual([]);

    const added = await fake.client.rpc('torrent-add', { filename: magnetFor(hash) });
    expect(added.result).toBe('success');
    const afterAdd = await fake.client.state();
    expect(afterAdd.torrents).toHaveLength(1);
    expect(torrentByHash(afterAdd, hash).files).toEqual([]);
    expect(torrentByHash(afterAdd, hash).metadataPercentComplete).toBe(0);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await expect(client.listFiles(hash)).resolves.toEqual([]);
      const during = await fake.client.state();
      expect(torrentByHash(during, hash).files).toEqual([]);
      expect(torrentByHash(during, hash).fileStats).toEqual([]);
      expect(torrentByHash(during, hash).metadataPercentComplete).toBe(0);
    }

    const revealed = await client.listFiles(hash);
    expect(revealed).toEqual([
      {
        index: 0,
        name: 'Delayed Show - S01E01.mkv',
        size: 350_000_000,
        bytesCompleted: 0,
        wanted: true,
      },
    ]);
    const after = await fake.client.state();
    expect(torrentByHash(after, hash).files).toHaveLength(1);
    expect(torrentByHash(after, hash).metadataPercentComplete).toBe(1);
  });

  it('removes only the requested torrent and records deleteLocalData true and false', async () => {
    const hashA = seededInfoHash('remove-a');
    const hashB = seededInfoHash('remove-b');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hashA,
          name: 'Remove A',
          files: [{ name: 'Remove A - S01E01.mkv', length: 1000 }],
        },
        {
          infoHash: hashB,
          name: 'Remove B',
          files: [{ name: 'Remove B - S01E01.mkv', length: 2000 }],
        },
      ],
    });
    const client = transmissionClient(fake);

    await client.removeTorrent(hashA, true);
    const between = await fake.client.state();
    expect(between.torrents.map((torrent) => torrent.infoHash)).toEqual([hashB]);
    expect(between.removed).toEqual([{ infoHash: hashA, deleteLocalData: true }]);
    expect(
      between.calls
        .filter((call) => call.method === 'torrent-remove')
        .map((call) => call.arguments),
    ).toEqual([{ ids: [hashA], 'delete-local-data': true }]);

    await client.removeTorrent(hashB, false);
    const after = await fake.client.state();
    expect(after.torrents).toEqual([]);
    expect(after.removed).toEqual([
      { infoHash: hashA, deleteLocalData: true },
      { infoHash: hashB, deleteLocalData: false },
    ]);
    expect(
      after.calls.filter((call) => call.method === 'torrent-remove').map((call) => call.arguments),
    ).toEqual([
      { ids: [hashA], 'delete-local-data': true },
      { ids: [hashB], 'delete-local-data': false },
    ]);
  });

  it('treats a missing torrent as empty files and a no-op remove without touching the present one', async () => {
    const presentHash = seededInfoHash('present');
    const missingHash = seededInfoHash('missing');
    const fake = await startFake({
      torrents: [
        {
          infoHash: presentHash,
          name: 'Present Show',
          files: [
            {
              name: 'Present Show - S01E01.mkv',
              length: 1234,
              bytesCompleted: 123,
            },
          ],
        },
      ],
    });
    const client = transmissionClient(fake);
    const before = await fake.client.state();

    await expect(client.listFiles(missingHash)).resolves.toEqual([]);
    await expect(client.removeTorrent(missingHash, true)).resolves.toBeUndefined();

    const after = await fake.client.state();
    expect(after.torrents).toEqual(before.torrents);
    expect(after.removed).toEqual([]);
    expect(after.calls.map((call) => call.method)).toEqual(['torrent-get', 'torrent-get']);
    expect(after.calls.some((call) => call.method === 'torrent-remove')).toBe(false);
    expect(
      after.calls.every(
        (call) => Array.isArray(call.arguments.ids) && call.arguments.ids[0] === missingHash,
      ),
    ).toBe(true);
  });

  it('maps HTTP 500, result-error, invalid JSON and disconnect to contract errors, then recovers', async () => {
    const hash = seededInfoHash('rpc-faults');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hash,
          name: 'Fault Show',
          files: [{ name: 'Fault Show - S01E01.mkv', length: 1000 }],
        },
      ],
      faults: [
        { kind: 'http-500', method: 'torrent-get', onCall: 1 },
        { kind: 'result-error', method: 'torrent-get', onCall: 2, result: 'boom-fault' },
        { kind: 'invalid-json', method: 'torrent-get', onCall: 3 },
        { kind: 'disconnect', method: 'torrent-get', onCall: 4 },
      ],
    });
    const client = transmissionClient(fake);
    const errors: unknown[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      errors.push(await client.listFiles(hash).catch((thrown: unknown) => thrown));
    }

    expect(errors.every((error) => error instanceof TransmissionUnavailableError)).toBe(true);
    expect(errors.some((error) => error instanceof TransmissionProtocolError)).toBe(false);
    expect(String(errors[0])).toContain('HTTP 500');
    expect(String(errors[1])).toContain('result=boom-fault');
    expect(String(errors[2])).toContain('non-JSON body');
    expect(String(errors[3])).toContain('unreachable');

    await expect(client.listFiles(hash)).resolves.toEqual([
      {
        index: 0,
        name: 'Fault Show - S01E01.mkv',
        size: 1000,
        bytesCompleted: 0,
        wanted: true,
      },
    ]);
  });

  it('maps a timed-out RPC to TransmissionUnavailableError and recovers on the next call', async () => {
    const hash = seededInfoHash('rpc-timeout');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hash,
          name: 'Slow Show',
          files: [{ name: 'Slow Show - S01E01.mkv', length: 1000 }],
        },
      ],
      faults: [{ kind: 'delay', method: 'torrent-get', onCall: 1, delayMs: 300 }],
    });
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((milliseconds: number) => realTimeout(Math.min(milliseconds, 80)));
    const client = transmissionClient(fake);

    const error = await client.listFiles(hash).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(TransmissionUnavailableError);
    expect(error).not.toBeInstanceOf(TransmissionProtocolError);
    expect(String(error)).toMatch(/unreachable|aborted|timeout/i);

    timeoutSpy.mockRestore();
    await expect(client.listFiles(hash)).resolves.toEqual([
      {
        index: 0,
        name: 'Slow Show - S01E01.mkv',
        size: 1000,
        bytesCompleted: 0,
        wanted: true,
      },
    ]);
  });

  it('absorbs Basic auth and session rotation, and fails with wrong credentials', async () => {
    const fake = await startFake('auth-and-session-rotation');
    const initial = await fake.client.state();
    const hash = initial.torrents[0]?.infoHash ?? '';
    expect(hash).toMatch(/^[0-9a-f]{40}$/);

    vi.stubEnv('TRANSMISSION_USER', 'anideck');
    vi.stubEnv('TRANSMISSION_PASS', 'wrong-password');
    const wrongError = await transmissionClient(fake)
      .listFiles(hash)
      .catch((thrown: unknown) => thrown);
    expect(wrongError).toBeInstanceOf(TransmissionUnavailableError);
    expect(String(wrongError)).toContain('HTTP 401');
    const afterWrong = await fake.client.state();
    expect(afterWrong.calls).toEqual([]);
    expect(afterWrong.torrents).toHaveLength(1);

    vi.stubEnv('TRANSMISSION_PASS', 'fake-transmission-password');
    const before = await fake.client.state();
    expect(before.sessionId).toBe('fake-session-1');
    const client = transmissionClient(fake);
    for (let call = 0; call < 3; call += 1) {
      await expect(client.listFiles(hash)).resolves.toEqual([
        {
          index: 0,
          name: 'Auth Show - S01E01.mkv',
          size: 350_000_000,
          bytesCompleted: 0,
          wanted: true,
        },
      ]);
    }
    const after = await fake.client.state();
    expect(after.sessionId).toBe('fake-session-2');
    expect(after.sessionId).not.toBe(before.sessionId);
    expect(after.calls.map((call) => call.method)).toEqual([
      'torrent-get',
      'torrent-get',
      'torrent-get',
    ]);
    expect(after.calls.map((call) => call.outcome)).toEqual(['success', 'success', 'success']);
  });
});

describe('API HTTP integration with fake Transmission', () => {
  it('serves GET /api/v1/queue/:id/files from the real fake file list and fileStats', async () => {
    const fake = await startFake('season-pack-12');
    const fakeState = await fake.client.state();
    const hash = fakeState.torrents[0]?.infoHash ?? '';
    const app = await boot({ env: { TRANSMISSION_URL: fake.url } });
    const { item } = await seedQueueItem(app.db, {
      state: 'published',
      infoHash: hash,
      releaseOverrides: { infoHash: hash },
    });
    const url = `/api/v1/queue/${item.id}/files`;

    const response = await request(app.app.getHttpServer()).get(url).expect(200);
    const body = response.body as TorrentFile[];
    expect(body).toHaveLength(14);
    expect(body.map((file) => file.index)).toEqual(Array.from({ length: 14 }, (_, index) => index));
    expect(body[0]).toEqual({
      index: 0,
      name: 'Show/Show - S01E01.mkv',
      size: 350_000_001,
      bytesCompleted: 0,
      wanted: true,
    });
    expect(body[11]).toEqual({
      index: 11,
      name: 'Show/Show - S01E12.mkv',
      size: 350_000_012,
      bytesCompleted: 0,
      wanted: true,
    });
    expect(body[12]).toEqual({
      index: 12,
      name: 'Show/Show.nfo',
      size: 2048,
      bytesCompleted: 0,
      wanted: true,
    });
    expect(body[13]).toEqual({
      index: 13,
      name: 'Show/Season 01.nfo',
      size: 1024,
      bytesCompleted: 0,
      wanted: true,
    });

    const allIndices = Array.from({ length: 14 }, (_, index) => index);
    await fake.client.rpc('torrent-set', {
      ids: [hash],
      'files-wanted': [4],
      'files-unwanted': allIndices.filter((index) => index !== 4),
    });
    const second = await request(app.app.getHttpServer()).get(url).expect(200);
    const selected = second.body as TorrentFile[];
    expect(selected.filter((file) => file.wanted).map((file) => file.index)).toEqual([4]);
    expect(selected.filter((file) => !file.wanted)).toHaveLength(13);
    expect(selected[4]?.wanted).toBe(true);
    expect(selected[4]?.name).toBe('Show/Show - S01E05.mkv');

    const after = await fake.client.state();
    const gets = after.calls.filter((call) => call.method === 'torrent-get');
    expect(gets).toHaveLength(2);
    expect(
      gets.every(
        (call) =>
          JSON.stringify(call.arguments) ===
          JSON.stringify({
            ids: [hash],
            fields: ['id', 'name', 'files', 'fileStats'],
          }),
      ),
    ).toBe(true);
  });

  it('answers 409 torrent_not_live for delayed metadata and 200 after it is revealed', async () => {
    const fake = await startFake('metadata-delayed');
    const hash = seededInfoHash('metadata-delayed');
    const added = await fake.client.rpc('torrent-add', { filename: magnetFor(hash) });
    expect(added.result).toBe('success');
    const app = await boot({ env: { TRANSMISSION_URL: fake.url } });
    const { item } = await seedQueueItem(app.db, {
      state: 'published',
      infoHash: hash,
      releaseOverrides: { infoHash: hash },
    });
    const url = `/api/v1/queue/${item.id}/files`;

    const before = await fake.client.state();
    expect(before.torrents).toHaveLength(1);
    expect(torrentByHash(before, hash).files).toEqual([]);
    expect(torrentByHash(before, hash).metadataPercentComplete).toBe(0);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const response = await request(app.app.getHttpServer()).get(url).expect(409);
      expect(response.body).toEqual({ error: 'torrent_not_live' });
      const during = await fake.client.state();
      expect(torrentByHash(during, hash).files).toEqual([]);
      expect(torrentByHash(during, hash).metadataPercentComplete).toBe(0);
    }
    expect(app.publisher.calls).toEqual([]);

    const response = await request(app.app.getHttpServer()).get(url).expect(200);
    expect(response.body).toEqual([
      {
        index: 0,
        name: 'Delayed Show - S01E01.mkv',
        size: 350_000_000,
        bytesCompleted: 0,
        wanted: true,
      },
    ]);
    const after = await fake.client.state();
    expect(torrentByHash(after, hash).files).toHaveLength(1);
    expect(torrentByHash(after, hash).metadataPercentComplete).toBe(1);
  });

  it('keeps answering 409 torrent_not_live for metadata-timeout and never invents files', async () => {
    const fake = await startFake('metadata-timeout');
    const hash = seededInfoHash('metadata-timeout');
    const added = await fake.client.rpc('torrent-add', { filename: magnetFor(hash) });
    expect(added.result).toBe('success');
    const app = await boot({ env: { TRANSMISSION_URL: fake.url } });
    const { item } = await seedQueueItem(app.db, {
      state: 'published',
      infoHash: hash,
      releaseOverrides: { infoHash: hash },
    });
    const url = `/api/v1/queue/${item.id}/files`;

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const response = await request(app.app.getHttpServer()).get(url).expect(409);
      expect(response.body).toEqual({ error: 'torrent_not_live' });
      const during = await fake.client.state();
      expect(torrentByHash(during, hash).files).toEqual([]);
      expect(torrentByHash(during, hash).metadataPercentComplete).toBe(0);
    }
    expect(app.publisher.calls).toEqual([]);
  });

  it('publishes POST /files selections, rejects out-of-range indices and leaves the neighbor untouched', async () => {
    const fake = await startFake('two-series-isolation');
    const initial = await fake.client.state();
    const target = initial.torrents.find((torrent) => torrent.downloadDir === '/downloads/alpha');
    const neighbor = initial.torrents.find((torrent) => torrent.downloadDir === '/downloads/beta');
    expect(target).toBeDefined();
    expect(neighbor).toBeDefined();
    const hashA = target?.infoHash ?? '';
    const hashB = neighbor?.infoHash ?? '';
    expect(hashA).not.toBe(hashB);
    const app = await boot({ env: { TRANSMISSION_URL: fake.url } });
    const { item } = await seedQueueItem(app.db, {
      state: 'published',
      infoHash: hashA,
      releaseOverrides: { infoHash: hashA },
    });
    const url = `/api/v1/queue/${item.id}/files`;
    const before = await fake.client.state();
    const neighborBefore = neighborView(before, hashB);

    const response = await request(app.app.getHttpServer())
      .post(url)
      .send({ wanted: [1, 0, 1] })
      .expect(202);
    expect(response.body).toEqual({ downloadId: item.id, files: [0, 1] });
    expect(app.publisher.calls).toHaveLength(1);
    expect(app.publisher.calls[0]).toEqual({
      topic: 'download.files-selected',
      payload: {
        download_id: item.id,
        info_hash: hashA,
        files: [0, 1],
      },
      options: { idempotencyKey: `${item.id}:files:0-1` },
    });

    const afterValid = await fake.client.state();
    expect(afterValid.torrents).toEqual(before.torrents);
    expect(neighborView(afterValid, hashB)).toEqual(neighborBefore);
    expect(afterValid.calls.slice(before.calls.length).map((call) => call.method)).toEqual([
      'torrent-get',
    ]);

    const invalid = await request(app.app.getHttpServer())
      .post(url)
      .send({ wanted: [2] })
      .expect(400);
    expect(invalid.body).toMatchObject({
      message: 'wanted must be a non-empty array of file indices',
    });
    expect(app.publisher.calls).toHaveLength(1);

    const afterInvalid = await fake.client.state();
    expect(afterInvalid.torrents).toEqual(before.torrents);
    expect(neighborView(afterInvalid, hashB)).toEqual(neighborBefore);
    expect(afterInvalid.calls.slice(afterValid.calls.length).map((call) => call.method)).toEqual([
      'torrent-get',
    ]);
    expect(afterInvalid.calls.some((call) => call.method === 'torrent-set')).toBe(false);
    expect(afterInvalid.removed).toEqual([]);
  });

  it('keeps the neighbor torrent identical while operating on one hash through TransmissionClient', async () => {
    const fake = await startFake('two-series-isolation');
    const client = transmissionClient(fake);
    const initial = await fake.client.state();
    const target = initial.torrents.find((torrent) => torrent.downloadDir === '/downloads/alpha');
    const neighbor = initial.torrents.find((torrent) => torrent.downloadDir === '/downloads/beta');
    expect(target).toBeDefined();
    expect(neighbor).toBeDefined();
    const hashA = target?.infoHash ?? '';
    const hashB = neighbor?.infoHash ?? '';
    const neighborBefore = neighborView(initial, hashB);

    await expect(client.listFiles(hashA)).resolves.toHaveLength(2);
    expect(neighborView(await fake.client.state(), hashB)).toEqual(neighborBefore);

    await client.selectFiles(hashA, [0]);
    const afterSelect = await fake.client.state();
    expect(neighborView(afterSelect, hashB)).toEqual(neighborBefore);
    expect(torrentByHash(afterSelect, hashA).fileStats.map((stat) => stat.wanted)).toEqual([
      true,
      false,
    ]);

    await client.stopTorrent(hashA);
    const afterStop = await fake.client.state();
    expect(torrentByHash(afterStop, hashA).status).toBe(0);
    expect(neighborView(afterStop, hashB)).toEqual(neighborBefore);

    await expect(client.moveToTop(hashA)).resolves.toBe(true);
    expect(neighborView(await fake.client.state(), hashB)).toEqual(neighborBefore);

    await client.removeTorrent(hashA, true);
    const final = await fake.client.state();
    expect(final.torrents.map((torrent) => torrent.infoHash)).toEqual([hashB]);
    expect(neighborView(final, hashB)).toEqual(neighborBefore);
    expect(final.removed).toEqual([{ infoHash: hashA, deleteLocalData: true }]);
    expect(final.calls.filter((call) => call.method === 'torrent-set')).toHaveLength(1);
    expect(final.calls.filter((call) => call.method === 'torrent-remove')).toHaveLength(1);
    expect(final.calls.every((call) => !JSON.stringify(call.arguments).includes(hashB))).toBe(true);
  });

  it('answers 502 transmission_unavailable on an RPC failure and recovers on the next read', async () => {
    const hash = seededInfoHash('api-rpc-fault');
    const fake = await startFake({
      torrents: [
        {
          infoHash: hash,
          name: 'Fault Show',
          files: [{ name: 'Fault Show - S01E01.mkv', length: 1000 }],
        },
      ],
      faults: [{ kind: 'result-error', method: 'torrent-get', onCall: 1, result: 'boom-api' }],
    });
    const app = await boot({ env: { TRANSMISSION_URL: fake.url } });
    const { item } = await seedQueueItem(app.db, {
      state: 'published',
      infoHash: hash,
      releaseOverrides: { infoHash: hash },
    });
    const url = `/api/v1/queue/${item.id}/files`;

    const first = await request(app.app.getHttpServer()).get(url).expect(502);
    expect(first.body).toEqual({ error: 'transmission_unavailable' });
    const second = await request(app.app.getHttpServer()).get(url).expect(200);
    expect(second.body).toEqual([
      {
        index: 0,
        name: 'Fault Show - S01E01.mkv',
        size: 1000,
        bytesCompleted: 0,
        wanted: true,
      },
    ]);
    expect(app.publisher.calls).toEqual([]);
  });
});
