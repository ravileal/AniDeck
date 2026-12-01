import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseSubtitleInfo, parseTorrents } from './player.client.js';

/**
 * The two player payloads, pinned (T1.3).
 *
 * `contracts/player/torrents.v1.json` and `contracts/player/subtitle-info.v1.json` are a capture of
 * what the player really answers — `GET /api/torrents` and `GET /api/torrents/{hash}/{index}/subtitle-info`
 * against the running sandbox player, contract 1 — and not a body written by this side. The player
 * vendors the same two files and asserts its own handlers reproduce them (`test/test_contract.py`),
 * so a field renamed on either side turns one of the two suites red.
 *
 * What the parsers are allowed to do is narrow: keep the fields they name, drop the rest. These
 * specs therefore assert the values that land in the port shape, including the one the old parser
 * invented — `files[].index`, which is the `{index}` every player route takes and is NOT the
 * position in the array once the player stops emitting a contiguous list.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

/** Walks up from this file (src under vitest, dist when built) to the repo-root `contracts/`. */
const contract = (name: string): unknown => {
  let dir = here;
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.join(dir, 'contracts', 'player', name);
    try {
      return JSON.parse(readFileSync(candidate, 'utf8')) as unknown;
    } catch {
      dir = path.dirname(dir);
    }
  }
  throw new Error(`contract fixture ${name} not found above ${here}`);
};

const torrents = parseTorrents(contract('torrents.v1.json'));
const subtitles = parseSubtitleInfo(contract('subtitle-info.v1.json'));

describe('parseTorrents — contracts/player/torrents.v1.json', () => {
  it('keeps every torrent the player names, in the order it sent them', () => {
    expect(torrents.map((torrent) => torrent.hash)).toEqual([
      'e980dbf1a2f46bdf7bb7b3ac138d13418d6e0948',
      '2f330b49f156b2e4f1633aa9ad63aad5477b2c3e',
      'b76d55167cbcb0eda51783734d9234134bcf0932',
    ]);
    expect(torrents.map((torrent) => torrent.name)).toEqual([
      'Tokyo.Revengers.S04E01.Break.Up.REPACK.1080p.HULU.WEB-DL.DUAL.AAC2.0.H.264.MSubs-ToonsHub.mkv',
      'Sakura-sou no Pet na Kanojo',
      'b76d55167cbcb0eda51783734d9234134bcf0932',
    ]);
  });

  it('carries percentDone through unchanged, 1 and 0 included', () => {
    expect(torrents.map((torrent) => torrent.percentDone)).toEqual([1, 0, 0]);
  });

  it('lands every file field, with the index the player emitted', () => {
    expect(torrents[0]?.files).toEqual([
      {
        index: 0,
        name: 'Tokyo.Revengers.S04E01.Break.Up.REPACK.1080p.HULU.WEB-DL.DUAL.AAC2.0.H.264.MSubs-ToonsHub.mkv',
        length: 847558320,
        bytesCompleted: 847558320,
      },
    ]);
    expect(torrents[1]?.files.map((file) => file.index)).toEqual([0, 1, 2]);
    expect(torrents[1]?.files[1]).toEqual({
      index: 1,
      name: 'Sakura-sou no Pet na Kanojo/Extras/[DB]Sakura-sou no Pet na Kanojo_-_NCED02_(10bit_BD1080p_x265).mkv',
      length: 46228874,
      bytesCompleted: 0,
    });
  });

  it('keeps a torrent whose metadata has not landed as an empty file list', () => {
    expect(torrents[2]?.files).toEqual([]);
  });

  it('uses files[].index when the payload carries one, whatever the position says', () => {
    // The player keys every route by the emit index; a payload whose list is not the identity
    // permutation must not silently address the wrong file.
    const out = parseTorrents({
      torrents: [
        {
          hash: 'AA',
          name: 'Show',
          percentDone: 0.5,
          files: [
            { index: 7, name: 'b.mkv', length: 20, bytesCompleted: 10 },
            { index: 3, name: 'a.mkv', length: 10, bytesCompleted: 5 },
          ],
        },
      ],
    });

    expect(out[0]?.hash).toBe('aa');
    expect(out[0]?.files.map((file) => file.index)).toEqual([7, 3]);
  });

  it('falls back to the position only when the payload has no index', () => {
    const out = parseTorrents({
      torrents: [
        {
          hash: 'bb',
          files: [
            { name: 'a.mkv', length: 10, bytesCompleted: 10 },
            { name: 'b.mkv', length: 20, bytesCompleted: 0 },
          ],
        },
      ],
    });

    expect(out[0]?.files.map((file) => file.index)).toEqual([0, 1]);
    // Absent fields stay the "nothing known" value, never NaN/undefined.
    expect(out[0]?.files[1]).toEqual({ index: 1, name: 'b.mkv', length: 20, bytesCompleted: 0 });
    expect(out[0]?.percentDone).toBe(0);
    expect(out[0]?.name).toBe('');
  });
});

describe('parseSubtitleInfo — contracts/player/subtitle-info.v1.json', () => {
  it('lands every track field, index included', () => {
    expect(subtitles.tracks).toEqual([
      { index: 3, lang: 'eng', title: '', text: true, default: true },
      { index: 4, lang: 'eng', title: 'Forced', text: true, default: false },
      { index: 5, lang: 'eng', title: 'SDH', text: true, default: false },
      { index: 6, lang: 'spa', title: 'Latin America', text: true, default: false },
      { index: 7, lang: 'spa', title: 'Spain', text: true, default: false },
    ]);
  });

  it('lands the file-level verdict the playback route reads', () => {
    expect(subtitles.ptbr).toBe(false);
    expect(subtitles.source).toBe('embedded');
    expect(subtitles.translate).toBe(true);
    expect(subtitles.defaultOrdinal).toBe(0);
    expect(subtitles.defaultIndex).toBe(3);
    expect(subtitles.defaultLang).toBe('eng');
  });
});
