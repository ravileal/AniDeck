import { describe, expect, it } from 'vitest';
import { rankSearchResults } from './search-rank.js';
import { matchTier, titleAliases, wordOpenedBy } from './search-rank.tiers.js';
import type { AnimeMetadata } from './types.js';

/** One AniList-shaped candidate; only the title fields matter to the tier rules. */
const media = (overrides: Partial<AnimeMetadata>): AnimeMetadata => ({
  anilistId: 1,
  malId: null,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  status: 'FINISHED',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
  ...overrides,
});

describe('search rank tiers', () => {
  it('deduplicates aliases case-insensitively, keeping the first spelling', () => {
    const aliases = titleAliases({
      titleRomaji: 'Yagate Kimi ni Naru',
      titleEnglish: 'Bloom Into You',
      titleNative: null,
      synonyms: ['  yagate kimi ni naru ', ''],
    });
    expect(aliases).toEqual(['Yagate Kimi ni Naru', 'Bloom Into You']);
  });

  it('orders exact over prefix over word prefix over every token over partial', () => {
    const yagate = media({});
    expect(matchTier(yagate, ['yagate', 'kimi', 'ni', 'naru'], 'yagate kimi ni naru')).toBe(
      'exact',
    );
    expect(matchTier(media({ titleRomaji: 'Bleach' }), ['ble'], 'ble')).toBe('prefix');
    expect(
      matchTier(media({ titleRomaji: 'Naruto Shippuden' }), ['naru', 'ship'], 'naru ship'),
    ).toBe('wordPrefix');
    expect(matchTier(yagate, ['kimi', 'yagate'], 'kimi yagate')).toBe('tokens');
    expect(matchTier(yagate, ['yagate', 'zzz'], 'yagate zzz')).toBe('partial');
    expect(matchTier(yagate, ['zzz'], 'zzz')).toBeNull();
  });

  it('finds the word a typed prefix opens, refusing one-letter evidence', () => {
    expect(wordOpenedBy(['bleach', 'thousand'], 'ble')).toBe('bleach');
    expect(wordOpenedBy(['bleach'], 'b')).toBeNull();
    expect(wordOpenedBy(['bleach'], 'zz')).toBeNull();
  });

  it('ranks the exact title above a prefix and keeps AniList order on a tie', () => {
    const ranked = rankSearchResults(
      [
        media({ anilistId: 1 }),
        media({ anilistId: 2, titleRomaji: 'Yagate Kimi ni Naru Bloom Into You' }),
      ],
      [],
      'yagate kimi ni naru',
      10,
    );
    expect(ranked.map((row) => row.media.anilistId)).toEqual([1, 2]);
  });
});
