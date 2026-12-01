import { describe, expectTypeOf, it } from 'vitest';
import type { EpisodeDTO, SeriesDTO } from '../types';

/**
 * The wire the api always answers, asserted on the web's mirror.
 *
 * `SeriesDTO` and `EpisodeDTO` below are the browser's copy of `apps/api/src/series/*.dto.ts`.
 * Four series fields and one episode field were missing from the mirror, so the tv layer re-read
 * them through `as unknown` casts — and a cast hides a rename or a wrong nullability for good.
 * The contract is pinned here instead: the field must be declared, and it must carry exactly the
 * api's value, `null` included (`genres`/`studios` are `[]`, never `null`).
 *
 * The declarations are optional because the web's fixtures predate the api fields — the same
 * convention `description?` already follows in `series.ts`, and what keeps an older fixture
 * type-checking. The assertion is therefore on the declared type as a whole: it must be the api's
 * type plus `undefined`, so declaring `string` where the api sends `string | null` still fails.
 */

/** The covering queue row; `download` itself is nullable and optional on the episode row. */
type Download = NonNullable<EpisodeDTO['download']>;

describe('SeriesDTO', () => {
  it('declares the banner the series row always carries', () => {
    expectTypeOf<SeriesDTO>().toHaveProperty('bannerImage');
    expectTypeOf<SeriesDTO['bannerImage']>().toEqualTypeOf<string | null | undefined>();
  });

  it('declares the genres list, empty — never null — for a row without them', () => {
    expectTypeOf<SeriesDTO>().toHaveProperty('genres');
    expectTypeOf<SeriesDTO['genres']>().toEqualTypeOf<string[] | undefined>();
  });

  it('declares the studios list, main studio first', () => {
    expectTypeOf<SeriesDTO>().toHaveProperty('studios');
    expectTypeOf<SeriesDTO['studios']>().toEqualTypeOf<string[] | undefined>();
  });

  it('declares the AniList score 0–100, and `null` for an unrated entry', () => {
    expectTypeOf<SeriesDTO>().toHaveProperty('averageScore');
    expectTypeOf<SeriesDTO['averageScore']>().toEqualTypeOf<number | null | undefined>();
  });
});

describe('EpisodeDTO.download', () => {
  it('declares the torrent hash the covering download was added with', () => {
    expectTypeOf<EpisodeDTO>().toHaveProperty('download');
    expectTypeOf<Download>().toHaveProperty('infoHash');
    expectTypeOf<Download['infoHash']>().toEqualTypeOf<string | null | undefined>();
  });
});
