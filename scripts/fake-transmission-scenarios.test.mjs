import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  PRESETS,
  buildPreset,
  episodeFileName,
  normaliseScenario,
  seededInfoHash,
} from '../tests/fake-transmission/scenario.mjs';

const episodeMatches = (name, season, episode) => {
  const pattern = new RegExp(`S0*${season}E0*${episode}(?!\\d)`, 'i');
  return pattern.test(name);
};

test('seededInfoHash is stable, lowercase hex and seed-sensitive', () => {
  const first = seededInfoHash('single-episode');
  assert.match(first, /^[0-9a-f]{40}$/);
  assert.equal(seededInfoHash('single-episode'), first);
  assert.notEqual(seededInfoHash('season-pack-12'), first);
});

test('episodeFileName renders SxxExx, numbered, variant and folder forms', () => {
  assert.equal(episodeFileName({ series: 'Show', season: 1, episode: 8 }), 'Show - S01E08.mkv');
  assert.equal(
    episodeFileName({ series: 'Show', season: 1, episode: 8, style: 'number' }),
    'Show - 08.mkv',
  );
  assert.equal(
    episodeFileName({ series: 'Show', season: 1, episode: 8, variant: 'v2' }),
    'Show - S01E08v2.mkv',
  );
  assert.equal(
    episodeFileName({
      series: 'Show',
      season: 1,
      episode: 8,
      folder: 'Show/Season 01',
    }),
    'Show/Season 01/Show - S01E08.mkv',
  );
});

test('episodeFileName dot-number renders <series>.<NNN><variant>.<ext>', () => {
  assert.equal(
    episodeFileName({ series: 'Show', episode: 8, style: 'dot-number' }),
    'Show.008.mkv',
  );
  assert.equal(
    episodeFileName({
      series: 'Dragon Ball Z',
      episode: 4,
      style: 'dot-number',
      variant: '.LEVELS.1080p.x264-iKaos [v4] [CRC]',
      folder: 'Pack',
    }),
    'Pack/Dragon Ball Z.004.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv',
  );
});

test('every preset normalises, has a unique name and buildPreset returns a mutable copy', () => {
  const names = Object.keys(PRESETS);
  assert.ok(names.length >= 20);
  assert.equal(new Set(names).size, names.length);

  for (const name of names) {
    const scenario = normaliseScenario(PRESETS[name]);
    assert.equal(scenario.name, name);
    assert.ok(Array.isArray(scenario.torrents));
  }

  const copy = buildPreset('single-episode');
  assert.equal(copy.name, 'single-episode');
  copy.name = 'mutated';
  copy.torrents[0].name = 'changed';
  assert.equal(PRESETS['single-episode'].name, 'single-episode');
  assert.notEqual(PRESETS['single-episode'].torrents[0].name, 'changed');
});

test('normalised files and fileStats are parallel and metrics are coherent', () => {
  for (const [name, preset] of Object.entries(PRESETS)) {
    const scenario = normaliseScenario(preset);
    for (const torrent of scenario.torrents) {
      assert.equal(
        torrent.files.length,
        torrent.fileStats.length,
        `${name}: files/fileStats length`,
      );
      let totalSize = 0;
      let sizeWhenDone = 0;
      let leftUntilDone = 0;
      torrent.files.forEach((file, index) => {
        const stat = torrent.fileStats[index];
        assert.equal(typeof stat.wanted, 'boolean', `${name}: wanted boolean`);
        assert.ok(Number.isInteger(file.length) && file.length >= 0);
        assert.ok(file.bytesCompleted >= 0 && file.bytesCompleted <= file.length);
        assert.equal(stat.bytesCompleted, file.bytesCompleted);
        totalSize += file.length;
        if (stat.wanted) {
          sizeWhenDone += file.length;
          leftUntilDone += file.length - file.bytesCompleted;
        }
      });
      assert.equal(torrent.totalSize, totalSize, `${name}: totalSize`);
      assert.equal(torrent.sizeWhenDone, sizeWhenDone, `${name}: sizeWhenDone`);
      assert.equal(torrent.leftUntilDone, leftUntilDone, `${name}: leftUntilDone`);
      const expected = sizeWhenDone === 0 ? 0 : (sizeWhenDone - leftUntilDone) / sizeWhenDone;
      assert.ok(
        Math.abs(torrent.percentDone - expected) < 1e-9,
        `${name}: percentDone ${torrent.percentDone} vs ${expected}`,
      );
    }
  }
});

test('DBZ pack has 291 files, no E08 and two E18; duplicate-same-episode has two E03', () => {
  const dbz = buildPreset('pack-missing-e08-duplicate-e18');
  const files = dbz.torrents[0].files.map((file) => file.name);
  assert.equal(files.length, 291);
  assert.equal(files.filter((name) => episodeMatches(name, 1, 8)).length, 0);
  assert.equal(files.filter((name) => episodeMatches(name, 1, 18)).length, 2);
  const uniqueEpisodes = new Set(
    files
      .map((name) => /S01E(\d{2,3})/i.exec(name)?.[1])
      .filter(Boolean)
      .map((value) => Number(value)),
  );
  assert.equal(uniqueEpisodes.size, 290);

  const duplicate = buildPreset('duplicate-same-episode');
  const duplicateFiles = duplicate.torrents[0].files.map((file) => file.name);
  assert.equal(duplicateFiles.filter((name) => episodeMatches(name, 1, 3)).length, 2);
});

test('own-season-pack-vs-batch has an absent 39-file pack and a present 291-file batch', () => {
  const { torrents } = buildPreset('own-season-pack-vs-batch');
  assert.equal(torrents.length, 2);

  const pack = torrents.find(
    (torrent) => torrent.infoHash === seededInfoHash('own-season-pack-vs-batch-pack'),
  );
  const batch = torrents.find(
    (torrent) => torrent.infoHash === seededInfoHash('own-season-pack-vs-batch-batch'),
  );
  assert.ok(pack);
  assert.ok(batch);
  assert.equal(pack.files.length, 39);
  assert.match(
    pack.files[0].name,
    /Dragon Ball Z\.001\.LEVELS\.1080p\.x264-iKaos \[v4\] \[CRC\]\.mkv$/,
  );
  assert.match(
    pack.files[3].name,
    /Dragon Ball Z\.004\.LEVELS\.1080p\.x264-iKaos \[v4\] \[CRC\]\.mkv$/,
  );
  assert.equal(pack.present, false);
  assert.equal(pack.peersConnected, 22);
  assert.equal(batch.files.length, 291);
  assert.match(batch.files[0].name, /S01E01\.mkv$/);
  assert.match(batch.files[290].name, /S01E291\.mkv$/);
  assert.equal(batch.present, true);
  assert.equal(batch.peersConnected, 11);
});

test('normaliseScenario rejects invalid scenarios with readable errors', () => {
  const baseTorrent = {
    infoHash: seededInfoHash('invalid'),
    name: 'Invalid Show',
    files: [{ name: 'Show - S01E01.mkv', length: 100, bytesCompleted: 0, wanted: true }],
  };
  const rejects = (scenario, pattern) => {
    assert.throws(() => normaliseScenario(scenario), pattern);
  };
  rejects({ torrents: [{ ...baseTorrent, infoHash: 'not-a-hash' }] }, /infoHash/i);
  rejects({ torrents: [{ ...baseTorrent, files: [{ name: 'x.mkv', length: -1 }] }] }, /length/i);
  rejects({ torrents: [{ ...baseTorrent, percentDone: 2 }] }, /percentDone/i);
  rejects({ torrents: [{ ...baseTorrent, metadata: { afterGets: -1 } }] }, /afterGets/i);
  rejects({ torrents: [baseTorrent], faults: [{ kind: 'not-a-fault' }] }, /fault/i);
  rejects(
    {
      torrents: [
        {
          ...baseTorrent,
          timeline: [
            { atMs: 200, patch: { status: 4 } },
            { atMs: 100, patch: { status: 6 } },
          ],
        },
      ],
    },
    /timeline/i,
  );
});
