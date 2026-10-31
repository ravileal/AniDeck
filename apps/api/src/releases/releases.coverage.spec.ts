import { describe, expect, it } from 'vitest';
import type { Episode, ParsedReleaseData, Release, ReleaseVerdict } from '../db/types.js';
import { summariseCoverage } from './releases.coverage.js';

/**
 * Pure unit tests for `summariseCoverage` (task T9.9).
 *
 * The endpoint is a thin shell around this function, so attribution, ordering and the two
 * top-level counters are asserted here without HTTP. The route-level tests live in
 * `releases.spec.ts` and only cover parsing, 404 and the "never search" guarantee.
 */

const SERIES_ID = 3;

const episodeRow = (overrides: Partial<Episode> = {}): Episode => ({
  id: 100,
  seriesId: SERIES_ID,
  season: 1,
  number: 1,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  file: null,
  ...overrides,
});

const parsedShape = (overrides: Partial<ParsedReleaseData> = {}): ParsedReleaseData =>
  ({
    resolution: null,
    source: null,
    codec: null,
    audio: [],
    group: null,
    season: 1,
    episodes: [1],
    isSeasonPack: false,
    isBatch: false,
    version: 1,
    subs: 'unknown',
    confidence: 0.9,
    ...overrides,
  }) as ParsedReleaseData;

let nextId = 1;

const releaseRow = (overrides: Partial<Release> = {}): Release => ({
  id: nextId++,
  seriesId: SERIES_ID,
  indexer: 'nyaa',
  title: 'release',
  guid: `guid:${nextId}`,
  infoHash: null,
  size: 1_000_000_000,
  seeders: 5,
  category: null,
  parsed: parsedShape(),
  score: 40,
  verdict: 'unsure',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

const verdict = (value: ReleaseVerdict, score: number, episodes: number[]): Partial<Release> => ({
  verdict: value,
  score,
  parsed: parsedShape({ episodes }),
});

describe('summariseCoverage — attribution', () => {
  it('attributes a release to the episode it names and ignores packs and unnumbered rows', () => {
    const episodes = [episodeRow({ number: 1 }), episodeRow({ id: 101, number: 2 })];
    const releases = [
      releaseRow(verdict('accepted', 68, [1])),
      releaseRow(verdict('unsure', 55, [1])),
      releaseRow(verdict('rejected', 20, [1])),
      // Season pack: counted once in `packs`, never attributed.
      releaseRow({
        verdict: 'accepted',
        score: 90,
        parsed: parsedShape({ episodes: [1], isSeasonPack: true }),
      }),
      // Batch: same, through the other flag.
      releaseRow({
        verdict: 'accepted',
        score: 91,
        parsed: parsedShape({ episodes: [1, 2], isBatch: true }),
      }),
      // Unnumbered: movies and dumps are never attributed.
      releaseRow({ verdict: 'accepted', score: 92, parsed: parsedShape({ episodes: [] }) }),
    ];

    const summary = summariseCoverage(episodes, releases, 1);

    expect(summary.episodes).toEqual([
      { episode: 1, releaseCount: 3, acceptedCount: 1, bestScore: 68, hasFile: false },
      { episode: 2, releaseCount: 0, acceptedCount: 0, bestScore: null, hasFile: false },
    ]);
    expect(summary.packs).toBe(2);
    expect(summary.unnumbered).toBe(1);
    expect(summary.seriesId).toBe(SERIES_ID);
    expect(summary.season).toBe(1);
  });

  it('uses the maximum score across every verdict, accepted or not', () => {
    const episodes = [episodeRow({ number: 1 })];
    const releases = [
      releaseRow(verdict('rejected', 12, [1])),
      releaseRow(verdict('unsure', 77, [1])),
      releaseRow(verdict('accepted', 68, [1])),
    ];

    const summary = summariseCoverage(episodes, releases, 1);

    expect(summary.episodes[0]).toMatchObject({
      releaseCount: 3,
      acceptedCount: 1,
      bestScore: 77,
    });
  });

  it('counts a multi-episode release under every episode it names', () => {
    const episodes = [episodeRow({ number: 1 }), episodeRow({ id: 101, number: 2 })];
    const releases = [releaseRow(verdict('accepted', 50, [1, 2]))];

    const summary = summariseCoverage(episodes, releases, 1);

    expect(summary.episodes.map((episode) => episode.releaseCount)).toEqual([1, 1]);
    expect(summary.episodes.map((episode) => episode.acceptedCount)).toEqual([1, 1]);
  });

  it('rejects a malformed parsed column instead of throwing', () => {
    const episodes = [episodeRow({ number: 1 })];
    const releases = [
      releaseRow({ parsed: null as unknown as ParsedReleaseData, verdict: 'accepted' }),
      releaseRow({ parsed: { episodes: 'one' } as unknown as ParsedReleaseData }),
      releaseRow({
        parsed: { episodes: [1, 'two', null] } as unknown as ParsedReleaseData,
        verdict: 'accepted',
      }),
    ];

    const summary = summariseCoverage(episodes, releases, 1);

    // The two rows without a usable episode list are unnumbered; the third counts for E1.
    expect(summary.episodes[0]).toMatchObject({ releaseCount: 1, acceptedCount: 1 });
    expect(summary.unnumbered).toBe(2);
  });
});

describe('summariseCoverage — ordering and hasFile', () => {
  it('lists episodes ascending by number regardless of repository order', () => {
    const episodes = [episodeRow({ number: 3 }), episodeRow({ id: 101, number: 1 })];
    const releases = [releaseRow(verdict('accepted', 10, [1]))];

    const summary = summariseCoverage(episodes, releases, 1);

    expect(summary.episodes.map((episode) => episode.episode)).toEqual([1, 3]);
  });

  it('passes hasFile through from the episode row', () => {
    const episodes = [episodeRow({ number: 1, hasFile: true })];

    const summary = summariseCoverage(episodes, [], 1);

    expect(summary.episodes).toEqual([
      { episode: 1, releaseCount: 0, acceptedCount: 0, bestScore: null, hasFile: true },
    ]);
  });

  it('returns an empty episode list for a season with no rows', () => {
    const episodes = [episodeRow({ season: 1, number: 1 })];

    const summary = summariseCoverage(episodes, [], 2);

    expect(summary).toEqual({
      seriesId: SERIES_ID,
      season: 2,
      episodes: [],
      packs: 0,
      unnumbered: 0,
    });
  });
});

describe('summariseCoverage — all seasons', () => {
  it('lists every season ascending and reports no packs or unnumbered rows', () => {
    const episodes = [
      episodeRow({ season: 2, number: 1 }),
      episodeRow({ id: 101, season: 1, number: 1 }),
    ];
    const releases = [
      releaseRow(verdict('accepted', 40, [1])),
      releaseRow({ parsed: parsedShape({ episodes: [1], isSeasonPack: true }) }),
      releaseRow({ parsed: parsedShape({ episodes: [] }) }),
    ];

    const summary = summariseCoverage(episodes, releases);

    expect(summary.season).toBeNull();
    expect(summary.packs).toBe(0);
    expect(summary.unnumbered).toBe(0);
    // Season 1 first, then season 2; the S01 row owns the release, the S02 row stays empty.
    expect(summary.episodes.map((episode) => episode.releaseCount)).toEqual([1, 0]);
  });
});
