import { describe, expect, it } from 'vitest';
import type { AnimeMetadata } from './types.js';
import {
  ANILIST_QUERY_TOKEN_WINDOW,
  deriveAniListQuery,
  localSeriesToMetadata,
  matchTier,
  rankSearchResults,
  scoreCandidate,
  titleAliases,
  tokenizeQuery,
} from './search-rank.js';

/**
 * T42 — the pure half of the search: the tokens the route works with, the phrase AniList can
 * answer, and the ordering the user sees (exact > title prefix > word prefix > every token > some
 * tokens).
 *
 * The two measured queries of the spec are the fixtures: both return `[]` from AniList today and
 * both must put the right show at the top after derivation + scoring. The T48-style type-ahead
 * (`ble`, `shi`, `naru`) is the other half: a typed prefix must name the show it opens.
 */

const media = (overrides: Partial<AnimeMetadata> = {}): AnimeMetadata => ({
  anilistId: 101_573,
  malId: 37_786,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: ['YagaKimi'],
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

/** *Bleach* — the show a user reaches by typing `ble`. */
const bleach = media({
  anilistId: 269,
  malId: 269,
  titleRomaji: 'Bleach',
  titleEnglish: 'Bleach',
  titleNative: 'ブリーチ',
  synonyms: [],
});

/** *Shingeki no Kyojin* — `shi` in a type-ahead. */
const shingeki = media({
  anilistId: 16498,
  malId: 16498,
  titleRomaji: 'Shingeki no Kyojin',
  titleEnglish: 'Attack on Titan',
  titleNative: '進撃の巨人',
  synonyms: ['AoT', 'SnK'],
});

/** *Naruto* — the title that must win `naru`. */
const naruto = media({
  anilistId: 20,
  malId: 20,
  titleRomaji: 'Naruto',
  titleEnglish: 'Naruto',
  titleNative: 'NARUTO',
  synonyms: [],
});

/** *Ane Naru Mono* — the entry AniList answers for `naru`, with the word buried mid-title. */
const aneNaruMono = media({
  anilistId: 109979,
  malId: 100000,
  titleRomaji: 'Ane Naru Mono',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
});

/** *One Piece* — the multi-word query `one pie`. */
const onePiece = media({
  anilistId: 21,
  malId: 21,
  titleRomaji: 'One Piece',
  titleEnglish: 'One Piece',
  titleNative: 'ワンピース',
  synonyms: [],
});

describe('tokenizeQuery', () => {
  it('lowercases, folds punctuation and de-duplicates the words of the query', () => {
    expect(tokenizeQuery('  Yagate   Kimi-ni Naru!! ')).toEqual(['yagate', 'kimi', 'ni', 'naru']);
    expect(tokenizeQuery('Bloom Bloom into you')).toEqual(['bloom', 'into', 'you']);
    expect(tokenizeQuery('犬夜叉')).toEqual(['犬夜叉']);
  });

  it('answers no tokens for a blank or punctuation-only query', () => {
    expect(tokenizeQuery('')).toEqual([]);
    expect(tokenizeQuery('   ')).toEqual([]);
    expect(tokenizeQuery('!!! ??? ...')).toEqual([]);
  });
});

describe('deriveAniListQuery', () => {
  it('turns the two measured failing queries into a phrase AniList can answer', () => {
    expect(deriveAniListQuery('yagate kimi ni naru bloom into you')).toBe('yagate kimi ni');
    expect(deriveAniListQuery('Shingeki no Kyojin Attack on Titan')).toBe('shingeki no kyojin');
  });

  it('sends a query that already fits the window unchanged (normalised)', () => {
    expect(deriveAniListQuery('yagate')).toBe('yagate');
    expect(deriveAniListQuery('Bloom Into You')).toBe('bloom into you');
    // Four tokens exceed the window, and the three-word prefix is still a prefix of the title, so
    // AniList answers the same entry without the rest of the name.
    expect(deriveAniListQuery('Yagate Kimi ni Naru')).toBe('yagate kimi ni');
    expect(ANILIST_QUERY_TOKEN_WINDOW).toBe(3);
  });

  it('answers an empty phrase for a blank query', () => {
    expect(deriveAniListQuery('   ')).toBe('');
  });
});

describe('titleAliases', () => {
  it('lists romaji, english, native and the synonyms, blanks and duplicates dropped', () => {
    expect(
      titleAliases({
        titleRomaji: 'Yagate Kimi ni Naru',
        titleEnglish: 'Bloom Into You',
        titleNative: 'やがて君になる',
        synonyms: ['YagaKimi', 'Bloom Into You', '  '],
      }),
    ).toEqual(['Yagate Kimi ni Naru', 'Bloom Into You', 'やがて君になる', 'YagaKimi']);
  });
});

describe('matchTier', () => {
  const yagate = media();

  it('prices an exact title as exact', () => {
    expect(matchTier(yagate, tokenizeQuery('bloom into you'), 'bloom into you')).toBe('exact');
  });

  it('prices a title the query starts with, and a query that starts with the title, as prefix', () => {
    expect(matchTier(yagate, tokenizeQuery('yagate'), 'yagate')).toBe('prefix');
    expect(
      matchTier(
        yagate,
        tokenizeQuery('yagate kimi ni naru bloom into you'),
        'yagate kimi ni naru bloom into you',
      ),
    ).toBe('prefix');
  });

  it('prices a typed prefix of the title as prefix (ble → Bleach, naru → Naruto)', () => {
    expect(matchTier(bleach, tokenizeQuery('ble'), 'ble')).toBe('prefix');
    expect(matchTier(naruto, tokenizeQuery('naru'), 'naru')).toBe('prefix');
    expect(matchTier(onePiece, tokenizeQuery('one pie'), 'one pie')).toBe('prefix');
    expect(matchTier(shingeki, tokenizeQuery('shi'), 'shi')).toBe('prefix');
  });

  it('prices a query whose every word opens a word, but not the title, as wordPrefix', () => {
    expect(matchTier(shingeki, tokenizeQuery('shi kyo'), 'shi kyo')).toBe('wordPrefix');
    expect(matchTier(onePiece, tokenizeQuery('pie'), 'pie')).toBe('wordPrefix');
  });

  it('prices every token somewhere in the titles as tokens, and a subset as partial', () => {
    expect(matchTier(yagate, tokenizeQuery('naru yagate'), 'naru yagate')).toBe('tokens');
    expect(matchTier(yagate, tokenizeQuery('yagate somethingelse'), 'yagate somethingelse')).toBe(
      'partial',
    );
  });

  it('prices a whole word that the query did not type at the front as tokens, not as a prefix', () => {
    // The measured defect: `naru` is a word of *Ane Naru Mono*, but the user is typing *Naruto*.
    expect(matchTier(aneNaruMono, tokenizeQuery('naru'), 'naru')).toBe('tokens');
  });

  it('answers null when not one query token names the entry', () => {
    expect(matchTier(yagate, tokenizeQuery('naruto'), 'naruto')).toBeNull();
  });

  it('does not take a single character as evidence of a title', () => {
    expect(matchTier(naruto, tokenizeQuery('n'), 'n')).toBeNull();
  });
});

describe('scoreCandidate', () => {
  it('keeps the documented tier order in the integer part of matchScore', () => {
    const exact = scoreCandidate(
      media({ titleRomaji: 'Yagate Kimi ni Naru Bloom Into You' }),
      'yagate kimi ni naru bloom into you',
    );
    const prefix = scoreCandidate(media(), 'yagate kimi ni naru bloom into you');
    const wordPrefix = scoreCandidate(shingeki, 'shi kyo');
    const tokens = scoreCandidate(media(), 'naru yagate');
    const partial = scoreCandidate(media(), 'yagate naruto');
    const none = scoreCandidate(media(), 'naruto');

    expect(exact?.tier).toBe('exact');
    expect(prefix?.tier).toBe('prefix');
    expect(wordPrefix?.tier).toBe('wordPrefix');
    expect(tokens?.tier).toBe('tokens');
    expect(partial?.tier).toBe('partial');
    expect(none).toBeNull();

    expect(Math.floor(exact!.matchScore)).toBe(4);
    expect(Math.floor(prefix!.matchScore)).toBe(3);
    expect(Math.floor(wordPrefix!.matchScore)).toBe(2);
    expect(Math.floor(tokens!.matchScore)).toBe(1);
    expect(Math.floor(partial!.matchScore)).toBe(0);
    expect(exact!.matchScore).toBeGreaterThan(prefix!.matchScore);
    expect(prefix!.matchScore).toBeGreaterThan(wordPrefix!.matchScore);
    expect(wordPrefix!.matchScore).toBeGreaterThan(tokens!.matchScore);
    expect(tokens!.matchScore).toBeGreaterThan(partial!.matchScore);
    expect(exact!.matchScore).toBeLessThan(5);
  });

  it('never throws on a query shaped like a broken regex', () => {
    expect(() => scoreCandidate(media(), '/[/')).not.toThrow();
  });

  it('scores the measured multi-name query above the unrelated entries', () => {
    const ranked = rankSearchResults(
      [
        media({
          anilistId: 1,
          titleRomaji: 'Bloom Into You Anthology',
          titleEnglish: null,
          titleNative: null,
          synonyms: [],
        }),
        media(),
        media({
          anilistId: 3,
          titleRomaji: 'Naruto',
          titleEnglish: null,
          titleNative: null,
          synonyms: [],
        }),
      ],
      [],
      'yagate kimi ni naru bloom into you',
      10,
    );

    expect(ranked.map((entry) => entry.media.anilistId)).toEqual([101_573, 1]);
    expect(ranked[0]?.tier).toBe('prefix');
  });
});

describe('rankSearchResults', () => {
  it('merges remote and local answers, keeps one row per AniList id and respects the limit', () => {
    const localTwin = media({ synonyms: ['YagaKimi', 'Bloom Into You'] });
    const ranked = rankSearchResults(
      [media(), media({ anilistId: 2, titleRomaji: 'Bloom Into You' })],
      [localTwin, media({ anilistId: 3, titleRomaji: 'Naruto' })],
      'bloom into you',
      2,
    );

    expect(ranked).toHaveLength(2);
    expect(new Set(ranked.map((entry) => entry.media.anilistId)).size).toBe(2);
    expect(ranked.some((entry) => entry.media.anilistId === 3)).toBe(false);
  });

  it('lets the higher-scoring duplicate keep the slot', () => {
    const remoteEntry = media({
      titleRomaji: 'Bloom Into You Anthology',
      titleEnglish: null,
      titleNative: null,
      synonyms: [],
    });
    const localEntry = media({
      titleRomaji: 'Bloom Into You',
      titleEnglish: null,
      titleNative: null,
      synonyms: [],
      bannerImage: 'local',
    });
    const ranked = rankSearchResults([remoteEntry], [localEntry], 'bloom into you', 10);

    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.media.bannerImage).toBe('local');
    expect(ranked[0]?.tier).toBe('exact');
  });

  it('keeps AniList order as the tiebreak between equally scored entries', () => {
    const first = media({ anilistId: 10, titleRomaji: 'Bloom Into You' });
    const second = media({ anilistId: 11, titleRomaji: 'Bloom Into You' });
    const ranked = rankSearchResults([first, second], [], 'bloom into you', 10);
    expect(ranked.map((entry) => entry.media.anilistId)).toEqual([10, 11]);
  });

  it('answers the four measured type-ahead queries by word prefix', () => {
    const pool = [media(), bleach, shingeki, naruto, aneNaruMono, onePiece];
    const titles = (query: string): string[] =>
      rankSearchResults(pool, [], query, 10).map((entry) => entry.media.titleRomaji);

    expect(titles('ble')).toEqual(['Bleach']);
    expect(titles('shi')).toEqual(['Shingeki no Kyojin']);
    expect(titles('one pie')).toEqual(['One Piece']);
    expect(titles('yagate')).toEqual(['Yagate Kimi ni Naru']);

    // AniList answers `naru` with *Ane Naru Mono*; the typed prefix must still name *Naruto* first.
    const naru = titles('naru');
    expect(naru[0]).toBe('Naruto');
    expect(naru).toContain('Ane Naru Mono');
  });

  it('ranks an exact title above a longer title that only opens with the query', () => {
    const sequel = media({ anilistId: 116674, titleRomaji: 'Bleach: Thousand-Year Blood War' });
    const ranked = rankSearchResults([sequel, bleach], [], 'bleach', 10);
    expect(ranked.map((entry) => entry.media.titleRomaji)).toEqual([
      'Bleach',
      'Bleach: Thousand-Year Blood War',
    ]);
  });
});

describe('localSeriesToMetadata', () => {
  it('maps a stored series onto the metadata DTO without inventing airing data', () => {
    const mapped = localSeriesToMetadata({
      anilistId: 9,
      malId: null,
      titleRomaji: 'Tokyo Revengers',
      titleEnglish: 'Tokyo Revengers',
      synonyms: ['Tokyo Revengers (Sequel)'],
      format: 'TV',
      year: 2021,
      episodesTotal: 24,
      airingStatus: 'FINISHED',
      coverImage: 'https://cdn.example/9.jpg',
      bannerImage: null,
      genres: ['Action'],
      studios: ['Liden Films'],
      averageScore: 72,
      description: 'Um garoto volta no tempo.',
    });

    expect(mapped).toMatchObject({
      anilistId: 9,
      titleRomaji: 'Tokyo Revengers',
      synonyms: ['Tokyo Revengers (Sequel)'],
      status: 'FINISHED',
      year: 2021,
      episodesTotal: 24,
      genres: ['Action'],
      studios: ['Liden Films'],
      averageScore: 72,
    });
    expect(mapped.airDates).toEqual({});
    expect(mapped.relations).toEqual([]);
  });
});
