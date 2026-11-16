import { describe, expect, it } from 'vitest';
import type { AnimeMetadata, AnimeRelation } from '../metadata/index.js';
import type { AniListPort } from './series.providers.js';
import { resolveSeasonIndex } from './series.season.js';

/**
 * T9.15 — season identity from AniList's prequel chain.
 *
 * The walk is pure apart from the port, so every rule (0/1/3 hops, first PREQUEL wins, cycle bound,
 * `null`/thrown failure mid-walk, never below 1) is asserted here with a fake port and no network.
 * The service and route behaviour (the stored index scopes episodes, search and coverage) lives in
 * `series.season.index.spec.ts` / the series route specs.
 */

const relation = (
  anilistId: number,
  relationType = 'PREQUEL',
  format: string | null = 'TV',
): AnimeRelation => ({
  relationType,
  anilistId,
  malId: null,
  titleRomaji: `Entry ${anilistId}`,
  titleEnglish: null,
  format,
  year: null,
  status: null,
  coverImage: null,
});

const entry = (
  anilistId: number,
  relations: AnimeRelation[] = [],
  format: string | null = 'TV',
): AnimeMetadata => ({
  anilistId,
  malId: null,
  titleRomaji: `Entry ${anilistId}`,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format,
  year: null,
  episodesTotal: 12,
  status: 'FINISHED',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations,
});

type Answer = AnimeMetadata | Error | null;

class FakeAniList implements AniListPort {
  readonly byIdCalls: number[] = [];

  constructor(private readonly entries: Map<number, Answer>) {}

  async getById(id: number): Promise<AnimeMetadata | null> {
    this.byIdCalls.push(id);
    const answer = this.entries.get(id) ?? null;
    if (answer instanceof Error) throw answer;
    return answer;
  }

  async search(): Promise<AnimeMetadata[]> {
    return [];
  }

  async season(): Promise<AnimeMetadata[]> {
    return [];
  }
}

const fake = (entries: AnimeMetadata[]): FakeAniList =>
  new FakeAniList(new Map(entries.map((item) => [item.anilistId, item])));

describe('resolveSeasonIndex — prequel hops', () => {
  it('answers 1 for an entry with no relations at all', async () => {
    const aniList = fake([entry(1)]);

    expect(await resolveSeasonIndex(aniList, 1)).toBe(1);
    expect(aniList.byIdCalls).toEqual([1]);
  });

  it('ignores relations that are not PREQUEL', async () => {
    const aniList = fake([
      entry(1, [relation(2, 'SEQUEL'), relation(3, 'SIDE_STORY'), relation(4, 'ALTERNATIVE')]),
    ]);

    expect(await resolveSeasonIndex(aniList, 1)).toBe(1);
  });

  it('answers 2 for the direct sequel of a season-1 entry', async () => {
    const aniList = fake([entry(20958, [relation(16498)]), entry(16498)]);

    expect(await resolveSeasonIndex(aniList, 20958)).toBe(2);
    expect(aniList.byIdCalls).toEqual([20958, 16498]);
  });

  it('answers 4 after three prequel hops', async () => {
    const aniList = fake([
      entry(4, [relation(3)]),
      entry(3, [relation(2)]),
      entry(2, [relation(1)]),
      entry(1),
    ]);

    expect(await resolveSeasonIndex(aniList, 4)).toBe(4);
    expect(aniList.byIdCalls).toEqual([4, 3, 2, 1]);
  });

  it('follows the first PREQUEL season when AniList returns several', async () => {
    const aniList = fake([entry(10, [relation(8), relation(9)]), entry(9), entry(8)]);

    expect(await resolveSeasonIndex(aniList, 10)).toBe(2);
    expect(aniList.byIdCalls).toEqual([10, 8]);
  });

  it('does not count an OVA filed as the PREQUEL (Shingeki no Kyojin season 1)', async () => {
    const aniList = fake([
      entry(16498, [relation(20811, 'PREQUEL', 'OVA')]),
      entry(20811, [], 'OVA'),
    ]);

    expect(await resolveSeasonIndex(aniList, 16498)).toBe(1);
  });

  it('follows a TV prequel even when that season has an OVA prequel', async () => {
    const aniList = fake([
      entry(20958, [relation(16498)]),
      entry(16498, [relation(20811, 'PREQUEL', 'OVA')]),
      entry(20811, [], 'OVA'),
    ]);

    expect(await resolveSeasonIndex(aniList, 20958)).toBe(2);
    expect(aniList.byIdCalls).toEqual([20958, 16498]);
  });

  it('keeps a movie at season 1 even with a TV prequel', async () => {
    const aniList = fake([entry(20691, [relation(16498)], 'MOVIE'), entry(16498)]);

    expect(await resolveSeasonIndex(aniList, 20691)).toBe(1);
    expect(aniList.byIdCalls).toEqual([20691]);
  });
});

describe('resolveSeasonIndex — failure modes', () => {
  it('stops at maxHops on a cycle instead of walking forever', async () => {
    const aniList = fake([entry(1, [relation(2)]), entry(2, [relation(1)])]);

    expect(await resolveSeasonIndex(aniList, 1, 3)).toBe(4);
    expect(aniList.byIdCalls).toEqual([1, 2, 1]);
  });

  it('stops at a null entry and keeps the hops reached so far', async () => {
    const aniList = fake([entry(2, [relation(1)])]);

    expect(await resolveSeasonIndex(aniList, 2)).toBe(2);
    expect(aniList.byIdCalls).toEqual([2, 1]);
  });

  it('answers 1 when the first lookup is null', async () => {
    expect(await resolveSeasonIndex(fake([]), 404)).toBe(1);
  });

  it('answers 1 when the first lookup throws', async () => {
    const aniList = new FakeAniList(
      new Map<number, Answer>([[1, new Error('AniList unavailable')]]),
    );

    expect(await resolveSeasonIndex(aniList, 1)).toBe(1);
  });

  it('keeps the count when a later lookup throws', async () => {
    const aniList = new FakeAniList(
      new Map<number, Answer>([
        [2, entry(2, [relation(1)])],
        [1, new Error('AniList unavailable')],
      ]),
    );

    expect(await resolveSeasonIndex(aniList, 2)).toBe(2);
  });

  it('never answers less than 1, even with a useless hop limit', async () => {
    const aniList = fake([entry(1, [relation(2)]), entry(2)]);

    expect(await resolveSeasonIndex(aniList, 1, 0)).toBe(1);
    expect(await resolveSeasonIndex(aniList, 1, -3)).toBe(1);
    expect(aniList.byIdCalls).toEqual([]);
  });

  it('walks exactly maxHops entries when the chain is longer', async () => {
    const chain = Array.from({ length: 12 }, (_unused, index) =>
      index < 11 ? entry(12 - index, [relation(11 - index)]) : entry(1),
    );
    const aniList = fake(chain);

    expect(await resolveSeasonIndex(aniList, 12, 2)).toBe(3);
    expect(aniList.byIdCalls).toHaveLength(2);
  });
});
