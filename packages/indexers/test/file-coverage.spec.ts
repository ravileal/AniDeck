import { describe, expect, it } from 'vitest';
import { episodesFromFileNames, parseRelease, withFileCoverage } from '../src/index.js';

/**
 * T18.2 — a pack proves what it covers by its own file list.
 *
 * The reader is the inverse of `fileNamesEpisode` (apps/api): instead of asking "is episode N in
 * this list?", it answers "which episodes does this list name?". The tests pin the markers, the
 * bonus files and the two-episode floor; `withFileCoverage` is pinned to touch nothing else.
 */

/** A second, valid episode so a one-marker list still passes the two-episode floor. */
const WITH_SECOND = 'Show - 99.mkv';

const reads = (name: string): number[] => episodesFromFileNames([name, WITH_SECOND]);

describe('episodesFromFileNames — markers', () => {
  it('reads E01, E03, EP03, " - 03" and 第03話 as episode 3', () => {
    expect(reads('Show E03.mkv')).toEqual([3, 99]);
    expect(reads('Show EP03.mkv')).toEqual([3, 99]);
    expect(reads('Show - 03.mkv')).toEqual([3, 99]);
    expect(reads('Show 第03話.mkv')).toEqual([3, 99]);
    expect(reads('Show E01.mkv')).toEqual([1, 99]);
  });

  it('reads the .NNN. marker (exactly three digits, > 0) as the episode', () => {
    expect(reads('Dragon Ball Z.001.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv')).toEqual([1, 99]);
    expect(reads('Dragon Ball Z.005.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv')).toEqual([5, 99]);
  });

  it('refuses .NNN. near misses: 2/4 digits, zero, codec, bracketed CRC', () => {
    const pairs: ReadonlyArray<readonly [string, number]> = [
      ['Show.05.1080p.mkv', 5],
      ['Show.0005.1080p.mkv', 5],
      ['Show.1080p.x264.mkv', 5],
      ['Show.2024.1080p.mkv', 202],
      ['Show.000.1080p.mkv', 5],
      ['Show x264 [005] [ABCD1234].mkv', 5],
    ];
    for (const [name, nearMiss] of pairs) {
      const episodes = episodesFromFileNames([name, 'Show - 01.mkv', 'Show - 02.mkv']);
      expect(episodes).toEqual([1, 2]);
      expect(episodes).not.toContain(nearMiss);
    }
  });

  it('reads S01E03 and S02E03 as episode 3: the reader does not know the season', () => {
    expect(reads('[G] Show S01E03.mkv')).toEqual([3, 99]);
    // The caller owns the season; the reader must not drop a file it cannot place.
    expect(reads('[G] Show S02E03.mkv')).toEqual([3, 99]);
  });

  it('reads a real 27-file pack as 1..27', () => {
    const files = Array.from(
      { length: 27 },
      (_, index) => `[Reza] Inuyasha - ${String(index + 1).padStart(3, '0')}.mkv`,
    );

    expect(episodesFromFileNames(files)).toEqual(
      Array.from({ length: 27 }, (_, index) => index + 1),
    );
  });

  it('sorts and de-duplicates the numbers the files name', () => {
    expect(
      episodesFromFileNames(['Show - 03.mkv', 'Show - 01.mkv', 'Show - 03.mkv', 'Show - 02.mkv']),
    ).toEqual([1, 2, 3]);
  });

  it('caps a large list at 400 entries', () => {
    const files = Array.from(
      { length: 450 },
      (_, index) => `[G] Show - ${String(index + 1).padStart(3, '0')}.mkv`,
    );

    const episodes = episodesFromFileNames(files);

    expect(episodes).toHaveLength(400);
    expect(episodes[0]).toBe(1);
    expect(episodes[399]).toBe(400);
  });
});

describe('episodesFromFileNames — what proves nothing', () => {
  it('never reads a bare number: 1080p, x265, 10bit and a CRC contribute nothing', () => {
    expect(episodesFromFileNames(['1080p.mkv', 'x265.mkv', '10bit.mkv', 'ABCD1234.mkv'])).toEqual(
      [],
    );
  });

  it('skips NCOP, NCED, Creditless, PV, Trailer, Teaser, Special, OVA, OAD, ONA, Menu and Preview', () => {
    const bonus = [
      'Show - NCOP.mkv',
      'Show - NCED.mkv',
      'Show - Creditless - 02.mkv',
      'Show - PV.mkv',
      'Show - Trailer - 04.mkv',
      'Show - Teaser.mkv',
      'Show - Special - 05.mkv',
      'Show - OVA - 06.mkv',
      'Show - OAD - 07.mkv',
      'Show - ONA - 08.mkv',
      'Show - Menu - 09.mkv',
      'Show - Preview - 10.mkv',
    ];

    expect(episodesFromFileNames([...bonus, 'Show - 01.mkv', 'Show - 03.mkv'])).toEqual([1, 3]);
  });

  it('ignores subtitle, metadata and image files even when they carry a marker', () => {
    expect(
      episodesFromFileNames([
        'Show - 01.ass',
        'Show - 02.srt',
        'Show - 03.nfo',
        'Show - 04.jpg',
        'Show - 05.txt',
        'Show - 06.torrent',
      ]),
    ).toEqual([]);
  });

  it('answers [] for a one-file list: a single episode is not a pack claim', () => {
    expect(episodesFromFileNames(['Show - 03.mkv'])).toEqual([]);
    expect(episodesFromFileNames([])).toEqual([]);
  });
});

describe('withFileCoverage', () => {
  const files = ['[G] Show - 01.mkv', '[G] Show - 02.mkv', '[G] Show - 03.mkv'];

  it('leaves a numbered pack untouched', () => {
    const numberedPack = parseRelease('Show S01 (01-13) [1080p]');
    expect(numberedPack.episodes.length).toBeGreaterThan(1);

    expect(withFileCoverage(numberedPack, files)).toBe(numberedPack);
  });

  it('leaves a numbered single-episode release untouched', () => {
    const single = parseRelease('Show - 03 [1080p]');
    expect(single.episodes).toEqual([3]);
    expect(single.isSeasonPack).toBe(false);

    expect(withFileCoverage(single, files)).toBe(single);
  });

  it('leaves an unnumbered non-pack untouched', () => {
    const movie = parseRelease('Show the Movie [1080p]');
    expect(movie.episodes).toEqual([]);
    expect(movie.isSeasonPack).toBe(false);
    expect(movie.isBatch).toBe(false);

    expect(withFileCoverage(movie, files)).toBe(movie);
  });

  it('fills an unnumbered season pack and leaves every other field alone', () => {
    const pack = parseRelease('Show S01 [1080p]');
    expect(pack.episodes).toEqual([]);
    expect(pack.isSeasonPack).toBe(true);

    const covered = withFileCoverage(pack, files);

    expect(covered).not.toBe(pack);
    expect(covered.episodes).toEqual([1, 2, 3]);
    expect(covered.subs).toBe(pack.subs);
    expect(covered.attributes).toEqual(pack.attributes);
    expect(covered.season).toBe(pack.season);
    expect(covered.isSeasonPack).toBe(true);
    expect(covered.isBatch).toBe(pack.isBatch);
    expect(covered.confidence).toBe(pack.confidence);
    expect(covered.reasons).toEqual(pack.reasons);
  });

  it('fills an unnumbered batch the same way', () => {
    const batch = { ...parseRelease('Show S01 [1080p]'), isSeasonPack: false, isBatch: true };

    const covered = withFileCoverage(batch, files);

    expect(covered.episodes).toEqual([1, 2, 3]);
    expect(covered.isBatch).toBe(true);
    expect(covered.reasons).toEqual(batch.reasons);
  });

  it('inherits the .NNN. marker when filling an unnumbered pack', () => {
    const pack = parseRelease('Show S01 [1080p]');
    const covered = withFileCoverage(pack, [
      'Dragon Ball Z.001.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv',
      'Dragon Ball Z.005.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv',
      'Dragon Ball Z.011.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv',
    ]);

    expect(covered.episodes).toEqual([1, 5, 11]);
    expect(covered.subs).toBe(pack.subs);
    expect(covered.confidence).toBe(pack.confidence);
  });

  it('writes an empty list (never a guess) when the files prove fewer than two episodes', () => {
    const pack = parseRelease('Show S01 [1080p]');

    expect(withFileCoverage(pack, ['Show - 03.mkv']).episodes).toEqual([]);
  });
});
