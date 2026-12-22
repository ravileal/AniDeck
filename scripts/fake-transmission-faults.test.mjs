import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeTransmissionClient } from '../tests/fake-transmission/client.mjs';
import {
  PRESETS,
  buildPreset,
  makeFile,
  makeTorrent,
  normaliseScenario,
  seededInfoHash,
} from '../tests/fake-transmission/scenario.mjs';
import { createFakeTransmission } from '../tests/fake-transmission/server.mjs';

const magnetFor = (hash) => `magnet:?xt=urn:btih:${hash}`;

test('metadata-delayed hides files for three torrent-get calls and reveals on the fourth', async (t) => {
  const server = await createFakeTransmission({ scenario: 'metadata-delayed' });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);
  const hash = PRESETS['metadata-delayed'].torrents[0].infoHash;

  const beforeAdd = await client.state();
  assert.equal(beforeAdd.torrents.length, 0);

  const added = await client.rpc('torrent-add', { filename: magnetFor(hash) });
  assert.equal(added.result, 'success');
  const afterAdd = await client.state();
  assert.equal(afterAdd.torrents.length, 1);
  assert.deepEqual(afterAdd.torrents[0].files, []);
  assert.deepEqual(afterAdd.torrents[0].fileStats, []);
  assert.equal(afterAdd.torrents[0].metadataPercentComplete, 0);
  assert.equal(afterAdd.torrents[0].percentDone, 0);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const answer = await client.rpc('torrent-get', {
      ids: [hash],
      fields: ['files', 'fileStats', 'metadataPercentComplete', 'percentDone'],
    });
    assert.equal(answer.result, 'success');
    const torrent = answer.arguments.torrents[0];
    assert.deepEqual(torrent.files, [], `call ${attempt} files`);
    assert.deepEqual(torrent.fileStats, [], `call ${attempt} fileStats`);
    assert.equal(torrent.metadataPercentComplete, 0, `call ${attempt} metadata`);
    assert.equal(torrent.percentDone, 0, `call ${attempt} percent`);
  }
  const stillHidden = await client.state();
  assert.deepEqual(stillHidden.torrents[0].files, []);
  assert.equal(stillHidden.torrents[0].metadataPercentComplete, 0);

  const fourth = await client.rpc('torrent-get', {
    ids: [hash],
    fields: ['files', 'fileStats', 'metadataPercentComplete', 'percentDone'],
  });
  const revealed = fourth.arguments.torrents[0];
  assert.equal(revealed.files.length, 1);
  assert.equal(revealed.files[0].name, 'Delayed Show - S01E01.mkv');
  assert.equal(revealed.fileStats.length, 1);
  assert.equal(revealed.fileStats[0].wanted, true);
  assert.equal(revealed.metadataPercentComplete, 1);
  assert.equal(revealed.percentDone, 0);
  const afterReveal = await client.state();
  assert.equal(afterReveal.torrents[0].files.length, 1);
  assert.equal(afterReveal.torrents[0].metadataPercentComplete, 1);
});

test('metadata-timeout never invents files and keeps answering success', async (t) => {
  const server = await createFakeTransmission({ scenario: 'metadata-timeout' });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);
  const hash = PRESETS['metadata-timeout'].torrents[0].infoHash;

  await client.rpc('torrent-add', { filename: magnetFor(hash) });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const answer = await client.rpc('torrent-get', {
      ids: [hash],
      fields: ['files', 'fileStats', 'metadataPercentComplete', 'percentDone'],
    });
    assert.equal(answer.result, 'success');
    const torrent = answer.arguments.torrents[0];
    assert.deepEqual(torrent.files, []);
    assert.deepEqual(torrent.fileStats, []);
    assert.equal(torrent.metadataPercentComplete, 0);
    assert.equal(torrent.percentDone, 0);
  }
  const state = await client.state();
  assert.equal(state.torrents.length, 1);
  assert.deepEqual(state.torrents[0].files, []);
  assert.equal(state.torrents[0].metadataPercentComplete, 0);
});

test('advance applies timeline events in order and is idempotent past the last event', async (t) => {
  const scenario = normaliseScenario({
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('timeline'),
        name: 'Timeline Show',
        files: [
          makeFile('Timeline Show - S01E01.mkv', { length: 100_000_000 }),
          makeFile('Timeline Show - S01E02.mkv', { length: 50_000_000 }),
        ],
        status: 4,
        rateDownload: 0,
        timeline: [
          { atMs: 1000, patch: { percentDone: 0.25, rateDownload: 1024 } },
          { atMs: 4000, patch: { status: 6, percentDone: 1, rateDownload: 0 } },
        ],
      }),
    ],
  });
  const server = await createFakeTransmission({ scenario });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);
  const hash = seededInfoHash('timeline');

  const before = await client.state();
  assert.equal(before.clockMs, 0);
  assert.equal(before.torrents[0].status, 4);
  assert.equal(before.torrents[0].percentDone, 0);
  assert.equal(before.torrents[0].rateDownload, 0);
  assert.equal(before.torrents[0].files[0].bytesCompleted, 0);

  const during = await client.advance(1000);
  assert.equal(during.clockMs, 1000);
  const mid = during.torrents[0];
  assert.equal(mid.status, 4);
  assert.equal(mid.percentDone, 0.25);
  assert.equal(mid.rateDownload, 1024);
  assert.equal(mid.files[0].bytesCompleted, 25_000_000);
  assert.equal(mid.files[1].bytesCompleted, 12_500_000);
  assert.notEqual(mid.status, 6);
  assert.notEqual(mid.rateDownload, 0);

  const after = await client.advance(3000);
  assert.equal(after.clockMs, 4000);
  const done = after.torrents[0];
  assert.equal(done.status, 6);
  assert.equal(done.percentDone, 1);
  assert.equal(done.rateDownload, 0);
  assert.equal(done.files[0].bytesCompleted, 100_000_000);
  assert.equal(done.files[1].bytesCompleted, 50_000_000);
  assert.notEqual(done.percentDone, 0.25);

  const fetched = await client.rpc('torrent-get', {
    ids: [hash],
    fields: ['status', 'percentDone', 'rateDownload', 'files'],
  });
  const projected = fetched.arguments.torrents[0];
  assert.equal(projected.status, 6);
  assert.equal(projected.percentDone, 1);
  assert.equal(projected.files[0].bytesCompleted, 100_000_000);

  const extra = await client.advance(5000);
  assert.equal(extra.clockMs, 9000);
  assert.deepEqual(extra.torrents, after.torrents);
});

test('metadata.afterMs only reveals files after enough virtual time, never by call', async (t) => {
  const scenario = normaliseScenario({
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('metadata-after-ms'),
        name: 'After Ms Show',
        files: [makeFile('After Ms Show - S01E01.mkv', { length: 1000 })],
        metadata: { afterGets: 0, afterMs: 2000, never: false },
      }),
    ],
  });
  const server = await createFakeTransmission({ scenario });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);
  const hash = seededInfoHash('metadata-after-ms');

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const answer = await client.rpc('torrent-get', {
      ids: [hash],
      fields: ['files', 'fileStats', 'metadataPercentComplete'],
    });
    assert.equal(answer.result, 'success');
    assert.deepEqual(answer.arguments.torrents[0].files, []);
    assert.equal(answer.arguments.torrents[0].metadataPercentComplete, 0);
  }
  const early = await client.advance(1999);
  assert.deepEqual(early.torrents[0].files, []);
  assert.equal(early.torrents[0].metadataPercentComplete, 0);

  const ready = await client.advance(1);
  assert.equal(ready.clockMs, 2000);
  assert.equal(ready.torrents[0].files.length, 1);
  assert.equal(ready.torrents[0].metadataPercentComplete, 1);
  const fetched = await client.rpc('torrent-get', {
    ids: [hash],
    fields: ['files', 'fileStats', 'metadataPercentComplete'],
  });
  assert.equal(fetched.arguments.torrents[0].files.length, 1);
  assert.equal(fetched.arguments.torrents[0].metadataPercentComplete, 1);
});

test('faults inject HTTP 500, result errors, invalid JSON, disconnects and delay once per onCall', async (t) => {
  const hash = seededInfoHash('faults');
  const scenario = normaliseScenario({
    torrents: [
      makeTorrent({
        infoHash: hash,
        name: 'Faults Show',
        files: [makeFile('Faults Show - S01E01.mkv', { length: 1000 })],
      }),
    ],
    faults: [
      { kind: 'http-500', method: 'torrent-get', onCall: 1 },
      { kind: 'result-error', method: 'torrent-get', onCall: 2, result: 'boom-fault' },
      { kind: 'invalid-json', method: 'torrent-get', onCall: 3 },
      { kind: 'disconnect', method: 'torrent-get', onCall: 4 },
      { kind: 'delay', method: 'torrent-get', onCall: 5, delayMs: 120 },
    ],
  });
  const server = await createFakeTransmission({ scenario });
  t.after(() => server.close());
  const body = { method: 'torrent-get', arguments: { ids: [hash], fields: ['id'] } };
  const handshake = await server.rpcRaw(body);
  assert.equal(handshake.status, 409);
  const sid = handshake.headers['x-transmission-session-id'];
  const headers = { 'x-transmission-session-id': sid };

  const first = await server.rpcRaw(body, headers);
  assert.equal(first.status, 500);

  const second = await server.rpcRaw(body, headers);
  assert.equal(second.status, 200);
  assert.equal(second.json.result, 'boom-fault');
  assert.deepEqual(second.json.arguments, {});

  const third = await server.rpcRaw(body, headers);
  assert.equal(third.status, 200);
  assert.equal(third.json, null);
  assert.throws(() => JSON.parse(third.text));

  await assert.rejects(server.rpcRaw(body, headers));

  const startedAt = Date.now();
  const fifth = await server.rpcRaw(body, headers);
  const elapsed = Date.now() - startedAt;
  assert.equal(fifth.status, 200);
  assert.equal(fifth.json.result, 'success');
  assert.ok(elapsed >= 90, `expected delay near 120ms, measured ${elapsed}ms`);

  const sixth = await server.rpcRaw(body, headers);
  assert.equal(sixth.status, 200);
  assert.equal(sixth.json.result, 'success');
  const state = server.state();
  assert.deepEqual(
    state.calls.map((call) => call.outcome),
    [
      'fault:http-500',
      'boom-fault',
      'fault:invalid-json',
      'fault:disconnect',
      'success',
      'success',
    ],
  );

  const delayServer = await createFakeTransmission({
    scenario: normaliseScenario({
      torrents: [
        makeTorrent({
          infoHash: hash,
          name: 'Faults Show',
          files: [makeFile('Faults Show - S01E01.mkv', { length: 1000 })],
        }),
      ],
      faults: [{ kind: 'delay', method: 'torrent-get', onCall: 1, delayMs: 200 }],
    }),
  });
  t.after(() => delayServer.close());
  const delayHandshake = await delayServer.rpcRaw(body);
  const delayHeaders = {
    'x-transmission-session-id': delayHandshake.headers['x-transmission-session-id'],
  };
  await assert.rejects(
    fetch(`${delayServer.url}/transmission/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...delayHeaders },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(40),
    }),
  );
  const nextCall = await delayServer.rpcRaw(body, delayHeaders);
  assert.equal(nextCall.status, 200);
  assert.equal(nextCall.json.result, 'success');
});

test('hash-mismatch reports the divergent hashString and removes only by the real hash', async (t) => {
  const scenario = buildPreset('hash-mismatch');
  const neighborHash = seededInfoHash('mismatch-neighbor');
  scenario.torrents.push(
    makeTorrent({
      infoHash: neighborHash,
      name: 'Neighbor Show',
      files: [makeFile('Neighbor Show - S01E01.mkv', { length: 1000 })],
    }),
  );
  const server = await createFakeTransmission({ scenario });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);
  const mismatch = PRESETS['hash-mismatch'].torrents[0];
  assert.notEqual(mismatch.reportedHash, mismatch.infoHash);

  const answer = await client.rpc('torrent-get', {
    ids: [mismatch.infoHash],
    fields: ['hashString', 'name'],
  });
  assert.equal(answer.arguments.torrents.length, 1);
  assert.equal(answer.arguments.torrents[0].hashString, mismatch.reportedHash);
  const byReported = await client.rpc('torrent-get', {
    ids: [mismatch.reportedHash],
    fields: ['hashString'],
  });
  assert.deepEqual(byReported.arguments.torrents, []);

  const stateBefore = await client.state();
  const internal = stateBefore.torrents.find((torrent) => torrent.infoHash === mismatch.infoHash);
  assert.ok(internal);
  assert.equal(internal.hashString, mismatch.reportedHash);

  const removed = await client.rpc('torrent-remove', {
    ids: [mismatch.infoHash],
    'delete-local-data': false,
  });
  assert.equal(removed.result, 'success');
  const stateAfter = await client.state();
  assert.equal(stateAfter.torrents.length, 1);
  assert.equal(stateAfter.torrents[0].infoHash, neighborHash);
  assert.equal(stateAfter.torrents[0].files.length, 1);
  assert.deepEqual(stateAfter.removed, [{ infoHash: mismatch.infoHash, deleteLocalData: false }]);
});

test('remove-refused returns an error and leaves the torrent intact', async (t) => {
  const server = await createFakeTransmission({ scenario: 'remove-refused' });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);
  const hash = PRESETS['remove-refused'].torrents[0].infoHash;
  const before = await client.state();

  const refused = await client.rpc('torrent-remove', {
    ids: [hash],
    'delete-local-data': true,
  });
  assert.equal(refused.result, 'remove refused by fake');
  const after = await client.state();
  assert.deepEqual(after.torrents, before.torrents);
  assert.deepEqual(after.removed, []);
  const fetched = await client.rpc('torrent-get', { ids: [hash], fields: ['id', 'files'] });
  assert.equal(fetched.arguments.torrents.length, 1);
  assert.equal(fetched.arguments.torrents[0].files.length, 1);
});

test('control can remove a torrent externally and patch runtime fields without RPC history', async (t) => {
  const hashA = seededInfoHash('control-a');
  const hashB = seededInfoHash('control-b');
  const scenario = normaliseScenario({
    torrents: [
      makeTorrent({
        infoHash: hashA,
        name: 'Control A',
        files: [makeFile('Control A - S01E01.mkv', { length: 1000 })],
      }),
      makeTorrent({
        infoHash: hashB,
        name: 'Control B',
        files: [makeFile('Control B - S01E01.mkv', { length: 1000 })],
        peersConnected: 5,
      }),
    ],
  });
  const server = await createFakeTransmission({ scenario });
  t.after(() => server.close());
  const client = new FakeTransmissionClient(server.url);

  const removedExternally = await client.patchTorrent(hashA, { removed: true });
  assert.equal(removedExternally.torrents.length, 1);
  assert.equal(removedExternally.torrents[0].infoHash, hashB);
  assert.deepEqual(removedExternally.removed, []);
  assert.deepEqual(removedExternally.calls, []);
  const gone = await client.rpc('torrent-get', { ids: [hashA], fields: ['id'] });
  assert.deepEqual(gone.arguments.torrents, []);
  const all = await client.rpc('torrent-get', { fields: ['hashString'] });
  assert.deepEqual(
    all.arguments.torrents.map((torrent) => torrent.hashString),
    [hashB],
  );

  const patched = await client.patchTorrent(hashB, {
    status: 0,
    percentDone: 0.5,
    peersConnected: 0,
    error: 1,
    errorString: 'broken',
    rateDownload: 0,
  });
  assert.equal(patched.calls.length, 2);
  const fetched = await client.rpc('torrent-get', {
    ids: [hashB],
    fields: [
      'status',
      'percentDone',
      'peersConnected',
      'error',
      'errorString',
      'rateDownload',
      'files',
    ],
  });
  const torrent = fetched.arguments.torrents[0];
  assert.equal(torrent.status, 0);
  assert.equal(torrent.percentDone, 0.5);
  assert.equal(torrent.peersConnected, 0);
  assert.equal(torrent.error, 1);
  assert.equal(torrent.errorString, 'broken');
  assert.equal(torrent.rateDownload, 0);
  assert.equal(torrent.files[0].bytesCompleted, 500);
  assert.equal((await client.state()).calls.length, 3);
});
