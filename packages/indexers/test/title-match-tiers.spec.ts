import { describe, expect, it } from 'vitest';

import { titleMatchScore } from '../src/title-match.js';

/**
 * The comparison tiers, pinned one by one through the public entry.
 *
 * Each case states which tier it exercises, so a refactor of the internals (`src/title-match/`) has
 * to keep the price of a shape, not just "some match". A title the tier cannot read is a 0 with no
 * alias, which is what makes the identity gate (`namesSeries`) refuse the row.
 */

const score = (title: string, aliases: readonly string[]): number =>
  titleMatchScore(title, aliases).score;

describe('exact tier', () => {
  it('prices the whole normalised title at 1.0', () => {
    expect(
      titleMatchScore('[Group] Sousou no Frieren (1080p) [ABCD].mkv', ['Sousou no Frieren']),
    ).toEqual({ matchedAlias: 'Sousou no Frieren', score: 1 });
  });

  it('is exact only once the tags are gone, so a bracketed extra word is dropped first', () => {
    // `[Batch]` is a bracketed block: the normalised title is the alias itself.
    expect(
      score('[SubsPlease] Sousou no Frieren (01-28) (1080p) [Batch]', ['Sousou no Frieren']),
    ).toBe(1);
  });
});

describe('romanised tier', () => {
  it('prices the romaji alias at the head of a release named in romaji 0.9', () => {
    expect(
      titleMatchScore('Shingeki.no.Kyojin.S01E01.1080p', ['Attack on Titan', 'Shingeki no Kyojin']),
    ).toEqual({ matchedAlias: 'Shingeki no Kyojin', score: 0.9 });
  });

  it('prices an alias whose tokens appear in order, mid-title, 0.75', () => {
    expect(score('Shingeki no Kyojin Final Season', ['Shingeki Kyojin'])).toBe(0.75);
  });

  it('prices the romaji name after the native one 0.75, and only after a native prefix', () => {
    expect(titleMatchScore('犬夜叉 Inuyasha 2000 WEB-DL', ['Inuyasha'])).toEqual({
      matchedAlias: 'Inuyasha',
      score: 0.75,
    });
    // A Latin word in front is another show, not this one's native prefix.
    expect(score('Yashahime Princess Half-Demon Inuyasha', ['Inuyasha'])).toBe(0);
  });
});

describe('season suffix tier', () => {
  it('reads S02E10 as a qualifier of the alias, not as another show', () => {
    expect(score('Sousou no Frieren S02E10 1080p', ['Sousou no Frieren'])).toBe(0.9);
  });

  it('reads an ordinal season phrase the same way', () => {
    expect(score('Sousou no Frieren 2nd Season', ['Sousou no Frieren'])).toBe(0.9);
  });

  it('refuses an alias that carries the other season, because the release does not spell it', () => {
    // The one-token exception does not apply: `Season 2` never appears in a `S01E01` release.
    expect(
      titleMatchScore('Sousou no Frieren S01E01 1080p', ['Sousou no Frieren Season 2']),
    ).toEqual({
      matchedAlias: null,
      score: 0,
    });
  });
});

describe('batch tier', () => {
  it('accepts an unbracketed episode range and a batch label as qualifiers', () => {
    expect(score('Sousou no Frieren 01-28 Batch', ['Sousou no Frieren'])).toBe(0.9);
  });

  it('accepts the batch label next to the resolution and the codec', () => {
    expect(score('Sousou no Frieren S01 COMPLETE 1080p x265', ['Sousou no Frieren'])).toBe(0.9);
  });
});

describe('a wrong season is the scorer', () => {
  it('is not an identity question: the title still names the series', () => {
    // `seasonMismatch` in `score/context.ts` prices the season; this tier only says "same series".
    expect(titleMatchScore('Sousou no Frieren S03E01 1080p', ['Sousou no Frieren'])).toEqual({
      matchedAlias: 'Sousou no Frieren',
      score: 0.9,
    });
  });
});

describe('OVA marker', () => {
  it('accepts the marker after the alias, bare or with an episode number', () => {
    expect(score('Yagate Kimi ni Naru OVA', ['Yagate Kimi ni Naru'])).toBe(0.9);
    expect(score('[Group] Yagate Kimi ni Naru OVA - 01 [BD 1080p]', ['Yagate Kimi ni Naru'])).toBe(
      0.9,
    );
  });

  it('refuses an OVA-named alias against the TV release, which never spells it', () => {
    expect(
      titleMatchScore('Yagate Kimi ni Naru S01E01 1080p', ['Yagate Kimi ni Naru OVA']),
    ).toEqual({
      matchedAlias: null,
      score: 0,
    });
  });
});
