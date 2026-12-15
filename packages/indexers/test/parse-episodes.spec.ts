import { describe, expect, it } from 'vitest';

import { detectEpisodes, expandRange, scrubForEpisodes } from '../src/parse/episodes.js';

/**
 * Unit coverage for the episode cascade: each pattern is its own function, so one case per pattern
 * proves the order without going through the whole release parser.
 */

describe('detectEpisodes — pattern cascade', () => {
  it.each([
    ['[G] Show - 01 [1080p]', [1], null],
    ['[G] Show S02E05 [WEB-DL]', [5], null],
    ['[G] Show S02E01-E03', [1, 2, 3], null],
    ['[G] Show - 01-13 [BD]', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], null],
    ['[G] Show Episode 5', [5], null],
    ['[G] Show EP05-06', [5, 6], null],
    ['[G] Show E07', [7], null],
    ['[G] Show - 07v2', [7], 2],
    ['[G] Show 2024 - 09', [9], null],
    ['[G] Movie Title', [], null],
    // SC-D1 (coverage report): the number after a film marker names the film, not TV episode 1.
    [
      "[Judas] Cowboy Bebop - Movie 01 (Knockin' on Heaven's Door) [BD 1080p][HEVC x265 10bit][Multi-Audio][Multi-Subs]",
      [],
      null,
    ],
    [
      '[Feibanyama] Demon Slayer Kimetsu no Yaiba Infinity Castle [BILIBILI WebRip 2160p HEVC AAC Multi-Audio Multi-Subs] (Kimetsu no Yaiba: Mugenjou-hen Movie 1 - Akaza Sairai)',
      [],
      null,
    ],
    // SC-D2 (coverage report): the number after `Part` names the cour segment, not episode 1.
    [
      '[BlurayDesuYo] Shingeki no Kyojin (The Final Season) - Part 1 (BD 1920x1080 x264 10bit FLAC)',
      [],
      null,
    ],
    // A trailing film word with no number of its own must not eat the TV range before it.
    ['[G] Show - 01 ~ 26 + Movie [BD 1080p]', Array.from({ length: 26 }, (_, i) => i + 1), null],
  ])('%s → %j', (title, episodes, version) => {
    expect(detectEpisodes(title)).toEqual({ episodes, version });
  });
});

describe('expandRange', () => {
  it('keeps a single episode for a missing, reversed or absurd bound', () => {
    expect(expandRange(3, undefined)).toEqual([3]);
    expect(expandRange(3, 2)).toEqual([3]);
    expect(expandRange(1, 2000)).toEqual([1]);
    expect(expandRange(1, 3)).toEqual([1, 2, 3]);
  });
});

describe('scrubForEpisodes', () => {
  it('removes years, resolutions, channel notation and codecs before extraction', () => {
    const scrubbed = scrubForEpisodes('Show 2024 1080p AAC 2.0 10-bit x265');
    expect(scrubbed).not.toMatch(/\d/);
  });

  it('keeps a real episode number', () => {
    expect(scrubForEpisodes('Show - 05 [1080p]')).toContain('05');
  });
});
