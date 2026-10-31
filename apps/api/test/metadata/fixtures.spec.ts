/**
 * The fixtures themselves are part of the contract: they are real AniList captures (see
 * `fixtures/anilist/README.md`), so these tests pin the exact values the rest of the api will
 * depend on — Yagate Kimi ni Naru is id 101573 with 13 episodes — and exercise the shapes a single
 * happy capture cannot show (missing media, nulls, GraphQL errors).
 */
import { describe, expect, it } from 'vitest';

import {
  AniListResponseError,
  mapAnimeMetadata,
  parseMediaResponse,
  parseSearchResponse,
  readGraphQLErrors,
} from '../../src/metadata/index.js';
import { fixtureJson, readFixture } from './helpers.js';

describe('recorded AniList fixtures', () => {
  it('parses the captured Yagate Kimi ni Naru search file', () => {
    const results = parseSearchResponse(fixtureJson('search-yagate-kimi-ni-naru.json'));

    expect(results).toHaveLength(1);
    const [entry] = results;
    expect(entry?.anilistId).toBe(101573);
    expect(entry?.titleRomaji).toBe('Yagate Kimi ni Naru');
    expect(entry?.episodesTotal).toBe(13);
    expect(entry?.format).toBe('TV');
    expect(entry?.airDates).toMatchObject({
      1: '2018-10-05T15:30:00.000Z',
      13: '2018-12-28T15:30:00.000Z',
    });
  });

  it('maps the airing schedule to episode dates and drops the malformed node (T9.17)', () => {
    const entry = parseMediaResponse(fixtureJson('media-airing-schedule.json'));

    expect(entry?.airDates).toEqual({
      1: '2018-10-05T15:30:00.000Z',
      2: '2018-10-12T15:30:00.000Z',
    });
  });

  it('has the same media in the search fixture and the by-id capture', () => {
    const [fromSearch] = parseSearchResponse(fixtureJson('search-yagate-kimi-ni-naru.json'));
    const fromById = parseMediaResponse(fixtureJson('media-101573.json'));

    expect(fromById).toEqual(fromSearch);
  });

  it('keeps AniList order and ids from the Mushoku Tensei capture', () => {
    const results = parseSearchResponse(fixtureJson('search-mushoku-tensei.json'));

    expect(results.map((entry) => entry.anilistId)).toEqual([
      108465, 146065, 178789, 127720, 166873,
    ]);
    expect(results[0]?.titleRomaji).toBe('Mushoku Tensei: Isekai Ittara Honki Dasu');
  });

  it('trims blank strings and drops duplicate synonyms', () => {
    const entry = mapAnimeMetadata({
      id: 1,
      title: { romaji: '  Spaced Title  ', english: '   ', native: null },
      synonyms: ['One', ' One ', '', 'Two'],
      format: 'TV',
      episodes: 12,
      coverImage: { large: '  https://example.test/cover.jpg  ' },
    });

    expect(entry.titleRomaji).toBe('Spaced Title');
    expect(entry.titleEnglish).toBeNull();
    expect(entry.titleNative).toBeNull();
    expect(entry.synonyms).toEqual(['One', 'Two']);
    expect(entry.coverImage).toBe('https://example.test/cover.jpg');
  });

  it('maps missing fields of a sparse media node to null, keeping the title non-empty', () => {
    const entry = parseMediaResponse(fixtureJson('media-missing-fields.json'));

    expect(entry).toMatchObject({
      anilistId: 990001,
      malId: null,
      titleRomaji: 'Fixture With Missing Fields',
      titleEnglish: null,
      titleNative: null,
      format: null,
      year: null,
      episodesTotal: null,
      status: 'NOT_YET_RELEASED',
      coverImage: null,
    });
    expect(entry?.synonyms).toEqual([]);
    expect(entry?.airDates).toEqual({});
  });

  it('falls back to english, then native, then a generated title when romaji is absent', () => {
    const english = mapAnimeMetadata({ id: 2, title: { romaji: null, english: 'Only English' } });
    const native = mapAnimeMetadata({ id: 3, title: { native: 'オンリー' } });
    const none = mapAnimeMetadata({ id: 4, title: null });

    expect(english.titleRomaji).toBe('Only English');
    expect(native.titleRomaji).toBe('オンリー');
    expect(none.titleRomaji).toBe('AniList 4');
  });

  it('answers data.Media null with null (unknown id)', () => {
    expect(parseMediaResponse(fixtureJson('media-not-found.json'))).toBeNull();
  });

  it('rejects a payload without a data object', () => {
    expect(() => parseSearchResponse({})).toThrow(AniListResponseError);
    expect(() => parseMediaResponse({ data: null })).toThrow(AniListResponseError);
  });

  it('rejects a media node without a numeric id', () => {
    expect(() => parseSearchResponse({ data: { Page: { media: [{ id: 'nope' }] } } })).toThrow(
      AniListResponseError,
    );
  });

  it('reads the GraphQL errors of the recorded validation failure', () => {
    const errors = readGraphQLErrors(fixtureJson('graphql-error.json'));

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("argument 'perPage'");
  });

  it('is the same body the live probe prints, not a hand-written stub', () => {
    // Guards against someone "fixing" a test by editing the fixture: the capture is AniList's
    // own JSON (data.Page.pageInfo is present and the romaji is the requested title).
    const raw = JSON.parse(readFixture('search-yagate-kimi-ni-naru.json')) as {
      data: { Page: { pageInfo: { total: number }; media: { title: { romaji: string } }[] } };
    };

    expect(raw.data.Page.pageInfo.total).toBe(1);
    expect(raw.data.Page.media[0]?.title.romaji).toBe('Yagate Kimi ni Naru');
  });
});
