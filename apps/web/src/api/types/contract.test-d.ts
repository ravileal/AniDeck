import { describe, expectTypeOf, it } from 'vitest';
import type { EpisodeDTO, SeriesDTO } from '../types';

/**
 * The wire the api always answers, asserted on the web's mirror.
 *
 * `SeriesDTO` and `EpisodeDTO` below are the browser's copy of `apps/api/src/series/*.dto.ts`.
 * Four series fields and one episode field were missing from the mirror, so the tv layer re-read
 * them through `as unknown` casts — and a cast hides a rename or a wrong nullability for good.
 * The contract is pinned here: the field must be declared, and it must carry exactly the api's
 * value, `null` included (`genres`/`studios` are `[]`, never `null`).
 *
 * The declarations are **required**, because `toSeriesDto`/`toEpisodeDto` always write them: the
 * mirror used to mark them `?` so a fixture could omit them, which is how a field the api had
 * stopped sending stayed invisible. A fixture that needs an absent field is now a fixture that
 * disagrees with the api, and the compiler says so.
 */

/** The covering queue row; `download` itself is nullable on the episode row. */
type Download = NonNullable<EpisodeDTO['download']>;

describe('SeriesDTO', () => {
  it('declares the banner the series row always carries', () => {
    expectTypeOf<SeriesDTO>().toHaveProperty('bannerImage');
    expectTypeOf<SeriesDTO['bannerImage']>().toEqualTypeOf<string | null>();
  });

  it('declares the genres list, empty — never null — for a row without them', () => {
    expectTypeOf<SeriesDTO>().toHaveProperty('genres');
    expectTypeOf<SeriesDTO['genres']>().toEqualTypeOf<string[]>();
  });

  it('declares the studios list, main studio first', () => {
    expectTypeOf<SeriesDTO>().toHaveProperty('studios');
    expectTypeOf<SeriesDTO['studios']>().toEqualTypeOf<string[]>();
  });

  it('declares the AniList score 0–100, and `null` for an unrated entry', () => {
    expectTypeOf<SeriesDTO>().toHaveProperty('averageScore');
    expectTypeOf<SeriesDTO['averageScore']>().toEqualTypeOf<number | null>();
  });
});

describe('EpisodeDTO.download', () => {
  it('declares the torrent hash the covering download was added with', () => {
    expectTypeOf<EpisodeDTO>().toHaveProperty('download');
    expectTypeOf<Download>().toHaveProperty('infoHash');
    expectTypeOf<Download['infoHash']>().toEqualTypeOf<string | null>();
  });

  it('declares the phase the api derives instead of leaving the row to infer it', () => {
    expectTypeOf<Download['phase']>().not.toBeUndefined();
  });
});
