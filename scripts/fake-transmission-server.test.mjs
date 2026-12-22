import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  FakeTransmissionClient,
  startFakeTransmission,
} from '../tests/fake-transmission/client.mjs';
import {
  PRESETS,
  buildPreset,
  makeFile,
  makeTorrent,
  normaliseScenario,
  seededInfoHash,
} from '../tests/fake-transmission/scenario.mjs';
import { createFakeTransmission } from '../tests/fake-transmission/server.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_CLI = path.join(SCRIPT_DIR, '..', 'tests', 'fake-transmission', 'server.mjs');
const FIXTURE = path.join(
  SCRIPT_DIR,
  '..',
  'apps',
  'api',
  'test',
  'fixtures',
  'transmission',
  'torrent-get.json',
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (check, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(20);
  }
  throw new Error('timed out waiting for condition');
};

const waitForExit = (child, timeoutMs = 5000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('timed out waiting for child exit')),
      timeoutMs,
    );
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });

const basicAuth = (auth) =>
  `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`;

test('handshake 409, auth 401 and session rotation', async (t) => {
  const server = await createFakeTransmission({ scenario: 'single-episode' });
  t.after(() => server.close());
  const hash = PRESETS['single-episode'].torrents[0].infoHash;
  const body = { method: 'torrent-get', arguments: { ids: [hash], fields: ['id'] } };

  const first = await server.rpcRaw(body);
  assert.equal(first.status, 409);
  const sessionId = first.headers['x-transmission-session-id'];
  assert.ok(sessionId && sessionId.length > 0);

  const wrong = await server.rpcRaw(body, { 'x-transmission-session-id': 'wrong-session' });
  assert.equal(wrong.status, 409);

  const accepted = await server.rpcRaw(body, { 'x-transmission-session-id': sessionId });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.json.result, 'success');
  assert.equal(accepted.json.arguments.torrents.length, 1);

  const authServer = await createFakeTransmission({ scenario: 'auth-and-session-rotation' });
  t.after(() => authServer.close());
  const authScenario = PRESETS['auth-and-session-rotation'];
  const authHeader = basicAuth(authScenario.auth);
  const rpcBody = { method: 'session-get', arguments: {} };

  const noAuth = await authServer.rpcRaw(rpcBody);
  assert.equal(noAuth.status, 401);
  assert.match(noAuth.headers['www-authenticate'] ?? '', /Basic/i);

  const badAuth = await authServer.rpcRaw(rpcBody, {
    authorization: basicAuth({ username: 'x', password: 'y' }),
  });
  assert.equal(badAuth.status, 401);

  const handshake = await authServer.rpcRaw(rpcBody, { authorization: authHeader });
  assert.equal(handshake.status, 409);
  const sid1 = handshake.headers['x-transmission-session-id'];

  const call1 = await authServer.rpcRaw(rpcBody, {
    authorization: authHeader,
    'x-transmission-session-id': sid1,
  });
  assert.equal(call1.status, 200);
  assert.equal(call1.json.result, 'success');

  const call2 = await authServer.rpcRaw(rpcBody, {
    authorization: authHeader,
    'x-transmission-session-id': sid1,
  });
  assert.equal(call2.status, 200);
  assert.equal(call2.json.result, 'success');

  const rotated = await authServer.rpcRaw(rpcBody, {
    authorization: authHeader,
    'x-transmission-session-id': sid1,
  });
  assert.equal(rotated.status, 409);
  const sid2 = rotated.headers['x-transmission-session-id'];
  assert.notEqual(sid2, sid1);

  const retried = await authServer.rpcRaw(rpcBody, {
    authorization: authHeader,
    'x-transmission-session-id': sid2,
  });
  assert.equal(retried.status, 200);
  assert.equal(retried.json.result, 'success');
});

test('torrent-get projects fields, rejects bad fields and keeps files parallel', async (t) => {
  const server = await createFakeTransmission({ scenario: 'single-episode' });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);
  const hash = PRESETS['single-episode'].torrents[0].infoHash;

  const requested = ['id', 'name', 'hashString', 'files', 'fileStats'];
  const answer = await client.rpc('torrent-get', { ids: [hash], fields: requested });
  assert.equal(answer.result, 'success');
  assert.equal(answer.arguments.torrents.length, 1);
  const torrent = answer.arguments.torrents[0];
  assert.deepEqual(Object.keys(torrent).sort(), [...requested].sort());
  assert.equal(typeof torrent.id, 'number');
  assert.equal(torrent.hashString, hash);
  assert.equal(typeof torrent.name, 'string');
  assert.equal(torrent.files.length, torrent.fileStats.length);
  for (const [index, file] of torrent.files.entries()) {
    assert.equal(typeof file.name, 'string');
    assert.equal(typeof file.length, 'number');
    assert.equal(typeof file.bytesCompleted, 'number');
    assert.equal(typeof torrent.fileStats[index].wanted, 'boolean');
    assert.equal(typeof torrent.fileStats[index].priority, 'number');
    assert.equal(typeof torrent.fileStats[index].bytesCompleted, 'number');
  }

  const unknownField = await client.rpc('torrent-get', {
    ids: [hash],
    fields: ['id', 'nonsense_field'],
  });
  assert.deepEqual(Object.keys(unknownField.arguments.torrents[0]), ['id']);

  const badFields = await client.rpc('torrent-get', { ids: [hash], fields: 'id' });
  assert.equal(badFields.result, 'no fields specified');
  assert.deepEqual(badFields.arguments, {});

  const missing = await client.rpc('torrent-get', {
    ids: ['0'.repeat(40)],
    fields: ['id'],
  });
  assert.equal(missing.result, 'success');
  assert.deepEqual(missing.arguments.torrents, []);

  const pack = await createFakeTransmission({ scenario: 'season-pack-12' });
  t.after(() => pack.close());
  const packClient = new FakeTransmissionClient(pack.url);
  const packAnswer = await packClient.rpc('torrent-get', {
    fields: ['files', 'fileStats'],
  });
  const packTorrent = packAnswer.arguments.torrents[0];
  assert.ok(packTorrent.files.length >= 12);
  assert.equal(packTorrent.files.length, packTorrent.fileStats.length);
});

test('torrent-add creates paused torrent, rejects duplicates and add-error', async (t) => {
  const scenario = normaliseScenario({
    torrents: [],
    addTemplate: {
      name: 'Added Show',
      files: [makeFile('Added Show - S01E01.mkv', { length: 1000 })],
      status: 4,
    },
  });
  const server = await createFakeTransmission({ scenario });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);
  const hash = seededInfoHash('added-magnet');
  const magnet = `magnet:?xt=urn:btih:${hash}`;

  const added = await client.rpc('torrent-add', {
    filename: magnet,
    paused: true,
    'download-dir': '/downloads/custom',
    labels: ['anime-test'],
  });
  assert.equal(added.result, 'success');
  assert.equal(added.arguments['torrent-added'].hashString, hash);
  assert.equal(added.arguments['torrent-duplicate'], undefined);
  assert.equal(typeof added.arguments['torrent-added'].id, 'number');

  const fetched = await client.rpc('torrent-get', {
    ids: [hash],
    fields: ['status', 'downloadDir', 'labels', 'files', 'name'],
  });
  const torrent = fetched.arguments.torrents[0];
  assert.equal(torrent.status, 0);
  assert.equal(torrent.downloadDir, '/downloads/custom');
  assert.deepEqual(torrent.labels, ['anime-test']);
  assert.equal(torrent.files[0].name, 'Added Show - S01E01.mkv');
  assert.equal((await client.state()).torrents.length, 1);

  const duplicate = await client.rpc('torrent-add', { filename: magnet, paused: false });
  assert.equal(duplicate.result, 'success');
  assert.equal(duplicate.arguments['torrent-added'], undefined);
  assert.equal(duplicate.arguments['torrent-duplicate'].hashString, hash);
  const afterDuplicate = await client.state();
  assert.equal(afterDuplicate.torrents.length, 1);
  assert.equal(afterDuplicate.torrents[0].status, 0);

  const errorServer = await createFakeTransmission({ scenario: 'add-error' });
  t.after(() => errorServer.close());
  const errorClient = new FakeTransmissionClient(errorServer.url);
  const errorHash = PRESETS['add-error'].torrents[0].infoHash;
  const failed = await errorClient.rpc('torrent-add', {
    filename: `magnet:?xt=urn:btih:${errorHash}`,
  });
  assert.equal(failed.result, 'invalid or corrupt torrent file');
  assert.equal((await errorClient.state()).torrents.length, 0);

  const duplicateServer = await createFakeTransmission({ scenario: 'add-duplicate' });
  t.after(() => duplicateServer.close());
  const duplicateClient = new FakeTransmissionClient(duplicateServer.url);
  const duplicateHash = PRESETS['add-duplicate'].torrents[0].infoHash;
  const forcedDuplicate = await duplicateClient.rpc('torrent-add', {
    filename: `magnet:?xt=urn:btih:${duplicateHash}`,
  });
  assert.equal(forcedDuplicate.result, 'success');
  assert.ok(forcedDuplicate.arguments['torrent-duplicate']);
  assert.equal((await duplicateClient.state()).torrents.length, 1);
});

test('torrent-set, start/stop, queue moves and selective remove', async (t) => {
  const scenario = normaliseScenario({
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('op-a'),
        name: 'Ops A',
        files: [
          makeFile('Ops A - S01E01.mkv', { length: 1000 }),
          makeFile('Ops A - S01E02.mkv', { length: 2000 }),
        ],
        status: 4,
        labels: ['before'],
      }),
      makeTorrent({
        infoHash: seededInfoHash('op-b'),
        name: 'Ops B',
        files: [makeFile('Ops B - S01E01.mkv', { length: 3000 })],
        status: 4,
      }),
    ],
  });
  const server = await createFakeTransmission({ scenario });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);
  const hashA = seededInfoHash('op-a');
  const hashB = seededInfoHash('op-b');

  const setAnswer = await client.rpc('torrent-set', {
    ids: [hashA],
    'files-wanted': [0],
    'files-unwanted': [1],
    'priority-high': [0],
    'priority-low': [1],
    labels: ['label-a'],
    queuePosition: 1,
  });
  assert.equal(setAnswer.result, 'success');
  const fetched = await client.rpc('torrent-get', {
    ids: [hashA],
    fields: ['files', 'fileStats', 'wanted', 'priorities', 'labels', 'queuePosition'],
  });
  const torrentA = fetched.arguments.torrents[0];
  assert.equal(torrentA.fileStats[0].wanted, true);
  assert.equal(torrentA.fileStats[0].priority, 1);
  assert.equal(torrentA.fileStats[1].wanted, false);
  assert.equal(torrentA.fileStats[1].priority, -1);
  assert.deepEqual(torrentA.wanted, [1, 0]);
  assert.deepEqual(torrentA.priorities, [1, -1]);
  assert.deepEqual(torrentA.labels, ['label-a']);
  assert.equal(torrentA.queuePosition, 1);
  const ordered = await client.state();
  assert.deepEqual(
    ordered.torrents.map((torrent) => torrent.infoHash),
    [hashB, hashA],
  );

  const beforeInvalid = await client.state();
  const invalid = await client.rpc('torrent-set', { ids: [hashA], 'files-wanted': [99] });
  assert.notEqual(invalid.result, 'success');
  const afterInvalid = await client.state();
  assert.deepEqual(afterInvalid.torrents, beforeInvalid.torrents);

  await client.rpc('torrent-stop', { ids: [hashA] });
  let statusAnswer = await client.rpc('torrent-get', { ids: [hashA], fields: ['status'] });
  assert.equal(statusAnswer.arguments.torrents[0].status, 0);
  await client.rpc('torrent-start', { ids: [hashA] });
  statusAnswer = await client.rpc('torrent-get', { ids: [hashA], fields: ['status'] });
  assert.equal(statusAnswer.arguments.torrents[0].status, 4);

  await client.rpc('queue-move-top', { ids: [hashA] });
  let positions = await client.rpc('torrent-get', {
    fields: ['hashString', 'queuePosition'],
  });
  assert.deepEqual(
    positions.arguments.torrents.map((torrent) => [torrent.hashString, torrent.queuePosition]),
    [
      [hashA, 0],
      [hashB, 1],
    ],
  );
  await client.rpc('queue-move-bottom', { ids: [hashA] });
  positions = await client.rpc('torrent-get', { fields: ['hashString', 'queuePosition'] });
  assert.deepEqual(
    positions.arguments.torrents.map((torrent) => [torrent.hashString, torrent.queuePosition]),
    [
      [hashB, 0],
      [hashA, 1],
    ],
  );

  const neighborBefore = (await client.state()).torrents.find(
    (torrent) => torrent.infoHash === hashB,
  );
  const removed = await client.rpc('torrent-remove', {
    ids: [hashA],
    'delete-local-data': true,
  });
  assert.equal(removed.result, 'success');
  const afterRemove = await client.state();
  assert.equal(afterRemove.torrents.length, 1);
  assert.equal(afterRemove.torrents[0].infoHash, hashB);
  assert.equal(afterRemove.torrents[0].name, neighborBefore.name);
  assert.equal(afterRemove.torrents[0].status, neighborBefore.status);
  assert.deepEqual(afterRemove.torrents[0].files, neighborBefore.files);
  assert.deepEqual(afterRemove.removed, [{ infoHash: hashA, deleteLocalData: true }]);
});

test('control state records calls in order and reset restores the initial scenario', async (t) => {
  const server = await createFakeTransmission({ scenario: 'single-episode' });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);
  const hash = PRESETS['single-episode'].torrents[0].infoHash;

  await client.rpc('torrent-get', { ids: [hash], fields: ['id'] });
  await client.rpc('session-get', {});
  const state = await client.state();
  assert.equal(state.clockMs, 0);
  assert.equal(typeof state.sessionId, 'string');
  assert.deepEqual(state.removed, []);
  assert.equal(state.torrents.length, 1);
  assert.deepEqual(
    state.calls.map((call) => ({ seq: call.seq, method: call.method, outcome: call.outcome })),
    [
      { seq: 1, method: 'torrent-get', outcome: 'success' },
      { seq: 2, method: 'session-get', outcome: 'success' },
    ],
  );
  assert.deepEqual(state.calls[0].arguments, { ids: [hash], fields: ['id'] });

  const polled = await (await fetch(`${server.url}/__control/state`)).json();
  assert.equal(polled.calls.length, 2);

  await client.rpc('torrent-remove', { ids: [hash], 'delete-local-data': false });
  const reset = await client.reset();
  assert.equal(reset.clockMs, 0);
  assert.deepEqual(reset.calls, []);
  assert.deepEqual(reset.removed, []);
  assert.equal(reset.torrents.length, 1);
  assert.equal(reset.torrents[0].infoHash, hash);
  assert.equal(reset.torrents[0].status, 4);
});

test('CLI prints READY, writes the port file, serves RPC and closes on SIGTERM', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fake-transmission-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const portFile = path.join(dir, 'port.json');
  const child = spawn(
    process.execPath,
    [SERVER_CLI, '--scenario', 'single-episode', '--port', '0', '--port-file', portFile, '--quiet'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });

  const info = await waitFor(async () => {
    try {
      const raw = await readFile(portFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed.port > 0 && stdout.includes('READY')) return parsed;
    } catch {
      return null;
    }
    return null;
  });
  assert.match(info.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(info.port > 0);
  assert.ok(stdout.includes(`READY ${info.url}`), `stdout=${stdout} stderr=${stderr}`);

  const hash = PRESETS['single-episode'].torrents[0].infoHash;
  const body = { method: 'torrent-get', arguments: { ids: [hash], fields: ['id'] } };
  const first = await fetch(`${info.url}/transmission/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(first.status, 409);
  const sessionId = first.headers.get('x-transmission-session-id');
  const second = await fetch(`${info.url}/transmission/rpc`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-transmission-session-id': sessionId,
    },
    body: JSON.stringify(body),
  });
  assert.equal(second.status, 200);
  const answer = await second.json();
  assert.equal(answer.result, 'success');

  const exited = waitForExit(child);
  child.kill('SIGTERM');
  const exit = await exited;
  assert.equal(exit.code, 0);
  await assert.rejects(fetch(`${info.url}/__control/state`, { signal: AbortSignal.timeout(500) }));
});

test('response shape matches the recorded transmission fixture types', async (t) => {
  const server = await createFakeTransmission({ scenario: 'single-episode' });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);
  const fixture = JSON.parse(await readFile(FIXTURE, 'utf8'));
  const recorded = fixture.arguments.torrents[0];
  const hash = PRESETS['single-episode'].torrents[0].infoHash;
  const answer = await client.rpc('torrent-get', {
    ids: [hash],
    fields: ['id', 'name', 'hashString', 'status', 'files', 'fileStats'],
  });
  const fake = answer.arguments.torrents[0];
  assert.equal(typeof fake.id, typeof recorded.id);
  assert.equal(typeof fake.name, typeof recorded.name);
  assert.equal(typeof fake.hashString, 'string');
  assert.equal(typeof fake.status, 'number');
  assert.equal(typeof fake.files[0].name, typeof recorded.files[0].name);
  assert.equal(typeof fake.files[0].length, typeof recorded.files[0].length);
  assert.equal(typeof fake.files[0].bytesCompleted, typeof recorded.files[0].bytesCompleted);
  assert.equal(typeof fake.fileStats[0].wanted, typeof recorded.fileStats[0].wanted);
  assert.equal(typeof fake.fileStats[0].priority, typeof recorded.fileStats[0].priority);
  assert.equal(
    typeof fake.fileStats[0].bytesCompleted,
    typeof recorded.fileStats[0].bytesCompleted,
  );
});

test('startFakeTransmission spawns a CLI server and stops cleanly', async (t) => {
  const started = await startFakeTransmission({ scenario: 'single-episode' });
  t.after(() => started.stop());
  assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const state = await started.client.state();
  assert.equal(state.torrents.length, 1);
  await started.stop();
  await assert.rejects(
    fetch(`${started.url}/__control/state`, { signal: AbortSignal.timeout(500) }),
  );
});
