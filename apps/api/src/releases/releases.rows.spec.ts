import { describe, expect, it } from 'vitest';
import type {
  ParsedRelease,
  RawRelease,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type { Series } from '../db/types.js';
import type { SecondLevelRow } from '../scoring/second-level.js';
import { buildReleaseRows } from './releases.rows.js';

/**
 * The persistence rule of one refresh: which priced feed rows become `releases` rows and what
 * travels with them. Pure — no port, no clock — so the rules T9.1/T18.2/T19.1 pin are asserted
 * directly instead of through a mocked search.
 */

const SERIES_ID = 3;
const FETCHED_AT = '2026-10-30T03:00:00.000Z';

const series = (overrides: Partial<Series> = {}): Series => ({
  id: SERIES_ID,
  anilistId: 104103,
  malId: null,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  rootFolder: '/library/Yagate Kimi ni Naru',
  monitored: true,
  autoDownload: true,
  coverImage: null,
  seasonIndex: 1,
  scoreProfile: null,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  createdAt: FETCHED_AT,
  ...overrides,
});

const parsed = (overrides: Partial<ParsedRelease> = {}): ParsedRelease =>
  ({
    resolution: '1080p',
    source: null,
    codec: null,
    audio: [],
    group: 'SubsPlease',
    season: 1,
    episodes: [1],
    isSeasonPack: false,
    isBatch: false,
    version: 1,
    subs: 'ptbr',
    confidence: 0.9,
    ...overrides,
  }) as unknown as ParsedRelease;

const raw = (overrides: Partial<RawRelease> = {}): RawRelease => ({
  indexer: 'nyaa',
  title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
  guid: 'https://nyaa.si/view/1',
  link: 'https://nyaa.si/view/1',
  torrentUrl: null,
  infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  size: 1_000,
  seeders: 10,
  leechers: 1,
  category: 'Anime',
  trusted: false,
  publishedAt: null,
  raw: {},
  ...overrides,
});

const pricedRow = (
  entry: { raw: RawRelease; parsed: ParsedRelease },
  scored: Partial<{
    score: number;
    verdict: string;
    rejectedReason: string | null;
    reasons: string[];
  }>,
): SecondLevelRow<unknown> =>
  ({
    key: entry.raw.guid,
    id: 0,
    fetchedAt: '',
    candidate: entry.raw,
    raw: entry.raw,
    parsed: entry.parsed,
    scored: { score: 0, verdict: 'accepted', rejectedReason: null, reasons: [], ...scored },
    evidenced: true,
  }) as unknown as SecondLevelRow<unknown>;

const build = (
  parsedRows: { raw: RawRelease; parsed: ParsedRelease }[],
  priced: SecondLevelRow<unknown>[] = [],
  coverageFiles = new Map<string, readonly string[]>(),
  episode: number | undefined = 1,
) =>
  buildReleaseRows({
    series: series(),
    parsedRows,
    priced: new Map(priced.map((row) => [row.raw.guid, row])),
    coverageFiles,
    profile: {} as SeriesScoreProfile,
    context: {},
    episode,
  });

describe('buildReleaseRows — identity is a gate, preference is a verdict', () => {
  it('does not store a row whose title names no alias', () => {
    const entry = { raw: raw(), parsed: parsed() };

    expect(build([entry], [pricedRow(entry, { rejectedReason: 'title_mismatch' })])).toEqual([]);
  });

  it('stores a preference rejection with its verdict and reasons', () => {
    const entry = { raw: raw(), parsed: parsed({ subs: 'eng' }) };
    const rows = build(
      [entry],
      [
        pricedRow(entry, {
          score: 12,
          verdict: 'rejected',
          rejectedReason: 'no_ptbr',
          reasons: ['subs:eng'],
        }),
      ],
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]?.verdict).toBe('rejected');
    expect(rows[0]?.rejectedReason).toBe('no_ptbr');
    expect(rows[0]?.reasons).toEqual(['subs:eng']);
    expect(rows[0]?.score).toBe(12);
  });
});

describe('buildReleaseRows — episode coverage', () => {
  it('skips a numbered row that covers another episode', () => {
    const entry = { raw: raw(), parsed: parsed({ episodes: [5] }) };

    expect(build([entry], [], new Map(), 1)).toEqual([]);
  });

  it('keeps an unnumbered pack for the requested episode', () => {
    const entry = { raw: raw(), parsed: parsed({ episodes: [], isSeasonPack: true }) };

    expect(build([entry], [pricedRow(entry, { score: 30 })], new Map(), 1)).toHaveLength(1);
  });
});

describe('buildReleaseRows — coverage never moves the price', () => {
  it('merges the pack file list into `parsed` while keeping the walk’s score', () => {
    const entry = {
      raw: raw({ guid: 'guid:pack' }),
      parsed: parsed({ episodes: [], isSeasonPack: true }),
    };
    const priced = pricedRow(entry, { score: 41, reasons: ['subs:ptbr'] });
    const rows = build(
      [entry],
      [priced],
      new Map([[entry.raw.guid, ['Yagate Kimi ni Naru - 01.mkv', 'Yagate Kimi ni Naru - 02.mkv']]]),
      1,
    );

    expect(rows[0]?.score).toBe(41);
    expect(rows[0]?.reasons).toEqual(['subs:ptbr']);
    // The file list lands as episode coverage on `parsed`, never as a price.
    expect((rows[0]?.parsed as { episodes?: number[] }).episodes).toEqual([1, 2]);
    expect(rows[0]?.score).not.toBe(0);
  });
});

describe('buildReleaseRows — verbatim feed facts', () => {
  it('persists the ISO publication date and an unknown seeder count as null', () => {
    const publishedAt = new Date('2026-10-01T12:00:00.000Z');
    const entry = { raw: raw({ publishedAt, seeders: null }), parsed: parsed() };

    const [row] = build([entry], [pricedRow(entry, { score: 20 })]);

    expect(row?.publishedAt).toBe(publishedAt.toISOString());
    expect(row?.seeders).toBeNull();
    expect(row?.parsed).toMatchObject({ trusted: false });
  });
});
