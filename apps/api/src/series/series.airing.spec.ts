import { describe, expect, it } from 'vitest';
import type { AnimeMetadata } from '../metadata/index.js';
import { mapAnimeMetadata } from '../metadata/index.js';
import { canSchedule, deriveAiring, isAired } from './series.airing.js';

/**
 * T10.1 — the one derivation of "is this series airing, and when is the next episode".
 *
 * Pure: every rule is asserted against a hand-built `AnimeMetadata` with a fixed `now`, so the
 * tests never depend on the machine clock, on AniList or on the database. The persistence and DTO
 * sides (the three columns round-trip and appear in `SeriesDTO`) live in the repository and route
 * specs.
 */

const NOW = new Date('2026-10-31T12:00:00.000Z');

const media = (overrides: Partial<AnimeMetadata> = {}): AnimeMetadata => ({
  anilistId: 1,
  malId: null,
  titleRomaji: 'Entry 1',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  status: 'RELEASING',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
  ...overrides,
});

describe('deriveAiring — the status', () => {
  it('copies anilist status verbatim, without normalising it', () => {
    expect(deriveAiring(media({ status: 'RELEASING' }), NOW).airingStatus).toBe('RELEASING');
    expect(deriveAiring(media({ status: 'Hiatus' }), NOW).airingStatus).toBe('Hiatus');
  });

  it('answers null when AniList reports no status at all', () => {
    expect(deriveAiring(media({ status: null }), NOW)).toEqual({
      airingStatus: null,
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
  });
});

describe('deriveAiring — the next episode', () => {
  it('picks the smallest future episode number, not the earliest date', () => {
    const airing = deriveAiring(
      media({
        airDates: {
          6: '2026-11-21T12:00:00.000Z',
          4: '2026-11-28T12:00:00.000Z',
        },
      }),
      NOW,
    );

    expect(airing).toEqual({
      airingStatus: 'RELEASING',
      nextEpisodeNumber: 4,
      nextEpisodeAt: '2026-11-28T12:00:00.000Z',
    });
  });

  it('is not fooled by a hole in the schedule', () => {
    // Episode 4 is still future while 5 is past: 4 is the next one, never 5.
    const airing = deriveAiring(
      media({
        airDates: {
          4: '2026-11-07T12:00:00.000Z',
          5: '2026-10-24T12:00:00.000Z',
          6: '2026-11-14T12:00:00.000Z',
        },
      }),
      NOW,
    );

    expect(airing.nextEpisodeNumber).toBe(4);
    expect(airing.nextEpisodeAt).toBe('2026-11-07T12:00:00.000Z');
  });

  it('answers both null when every known date is in the past', () => {
    const airing = deriveAiring(
      media({
        airDates: {
          1: '2026-10-03T12:00:00.000Z',
          2: '2026-10-10T12:00:00.000Z',
          3: '2026-10-17T12:00:00.000Z',
        },
      }),
      NOW,
    );

    expect(airing.nextEpisodeNumber).toBeNull();
    expect(airing.nextEpisodeAt).toBeNull();
    expect(airing.airingStatus).toBe('RELEASING');
  });

  it('answers both null when the payload carries no schedule at all', () => {
    expect(deriveAiring(media({ airDates: {} }), NOW)).toEqual({
      airingStatus: 'RELEASING',
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
  });

  it('answers both null for FINISHED even when the schedule still holds future dates', () => {
    const airing = deriveAiring(
      media({
        status: 'FINISHED',
        airDates: { 12: '2026-12-19T12:00:00.000Z' },
      }),
      NOW,
    );

    expect(airing).toEqual({
      airingStatus: 'FINISHED',
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
  });

  it('answers both null for the statuses that cannot have a future episode', () => {
    const future = { 1: '2026-12-01T12:00:00.000Z' };
    for (const status of ['CANCELLED', 'HIATUS', 'Unknown']) {
      expect(deriveAiring(media({ status, airDates: future }), NOW)).toMatchObject({
        nextEpisodeNumber: null,
        nextEpisodeAt: null,
      });
    }
  });

  it('does not treat a date exactly equal to now as the next episode', () => {
    const airing = deriveAiring(
      media({ airDates: { 3: '2026-10-31T12:00:00.000Z', 4: '2026-11-07T12:00:00.000Z' } }),
      NOW,
    );

    expect(airing.nextEpisodeNumber).toBe(4);
  });

  it('compares dates as instants, not as strings', () => {
    // Same instant, different spelling: the offset form is not lexically after the Z one.
    const airing = deriveAiring(
      media({
        airDates: {
          2: '2026-10-31T13:00:00+01:00',
          3: '2026-10-31T20:00:00.000Z',
        },
      }),
      NOW,
    );

    expect(airing.nextEpisodeNumber).toBe(3);
    expect(airing.nextEpisodeAt).toBe('2026-10-31T20:00:00.000Z');
  });

  it('ignores an unparsable date instead of promoting it', () => {
    const airing = deriveAiring(
      media({ airDates: { 2: 'not a date', 3: '2026-11-07T12:00:00.000Z' } }),
      NOW,
    );

    expect(airing.nextEpisodeNumber).toBe(3);
  });
});

describe('deriveAiring — the premiere of an announced series', () => {
  /**
   * The node is shaped exactly as AniList sends it — `airingAt` in Unix seconds, nullable leaves —
   * and goes through the real `mapAnimeMetadata`, so this spec pins the derivation on the production
   * input instead of a hand-built DTO. AniList schedules episode 1 while the status is still
   * `NOT_YET_RELEASED`; that entry is the premiere the card counts down to.
   */
  const announced = (
    nodes: Array<{ episode: number | null; airingAt: number | null }>,
  ): AnimeMetadata =>
    mapAnimeMetadata({
      id: 170942,
      idMal: null,
      title: { romaji: 'Announced Show', english: null, native: null },
      format: 'TV',
      seasonYear: 2027,
      episodes: null,
      status: 'NOT_YET_RELEASED',
      coverImage: { large: null },
      airingSchedule: { nodes },
    });

  /** AniList ships `airingAt` in seconds; the spec states the same instant as an ISO-8601 string. */
  const seconds = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

  it('names episode 1 and its airing instant as the premiere', () => {
    const airing = deriveAiring(
      announced([{ episode: 1, airingAt: seconds('2027-01-09T15:00:00.000Z') }]),
      NOW,
    );

    expect(airing).toEqual({
      airingStatus: 'NOT_YET_RELEASED',
      nextEpisodeNumber: 1,
      nextEpisodeAt: '2027-01-09T15:00:00.000Z',
    });
  });

  it('takes the first episode that has not aired when the payload is stale', () => {
    // An AniList row that still says NOT_YET_RELEASED after its scheduled premiere already passed.
    const airing = deriveAiring(
      announced([
        { episode: 1, airingAt: seconds('2026-10-03T15:00:00.000Z') },
        { episode: 2, airingAt: seconds('2026-11-14T15:00:00.000Z') },
      ]),
      NOW,
    );

    expect(airing.nextEpisodeNumber).toBe(2);
    expect(airing.nextEpisodeAt).toBe('2026-11-14T15:00:00.000Z');
  });

  it('answers null while AniList has not dated the premiere', () => {
    // No schedule at all, and the nodes AniList sends for an undated entry (null timestamp) — the
    // mapper drops them, so there is nothing to count down to and the card keeps only its tag.
    expect(deriveAiring(announced([]), NOW)).toEqual({
      airingStatus: 'NOT_YET_RELEASED',
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
    expect(
      deriveAiring(
        announced([
          { episode: 1, airingAt: null },
          { episode: null, airingAt: 0 },
        ]),
        NOW,
      ),
    ).toEqual({
      airingStatus: 'NOT_YET_RELEASED',
      nextEpisodeNumber: null,
      nextEpisodeAt: null,
    });
  });
});

describe('isAired — by date', () => {
  it('is aired when the known date is in the past', () => {
    expect(isAired(1, '2026-10-24T12:00:00.000Z', { nextEpisodeNumber: null }, NOW)).toBe(true);
  });

  it('is aired when the known date is exactly now', () => {
    expect(isAired(1, '2026-10-31T12:00:00.000Z', { nextEpisodeNumber: null }, NOW)).toBe(true);
  });

  it('falls back to the anchor when the known date is still in the future', () => {
    // The date rule can only answer "aired"; it never forces "not aired", so the anchor decides.
    expect(isAired(1, '2026-11-07T12:00:00.000Z', { nextEpisodeNumber: 5 }, NOW)).toBe(true);
    expect(isAired(5, '2026-11-07T12:00:00.000Z', { nextEpisodeNumber: 5 }, NOW)).toBe(false);
  });

  it('treats an unparsable date as unknown, never as aired', () => {
    // Unknown date + no anchor: nothing is aired.
    expect(isAired(1, 'soon', { nextEpisodeNumber: null }, NOW)).toBe(false);
    // Unknown date + anchor: the anchor alone decides, the bad date neither helps nor hurts.
    expect(isAired(4, 'soon', { nextEpisodeNumber: 5 }, NOW)).toBe(true);
    expect(isAired(5, 'soon', { nextEpisodeNumber: 5 }, NOW)).toBe(false);
  });
});

describe('isAired — by the next-episode anchor', () => {
  it('is aired when the number sits before the next episode', () => {
    expect(isAired(4, null, { nextEpisodeNumber: 5 }, NOW)).toBe(true);
  });

  it('is not aired when the number is the next episode or later', () => {
    expect(isAired(5, null, { nextEpisodeNumber: 5 }, NOW)).toBe(false);
    expect(isAired(6, null, { nextEpisodeNumber: 5 }, NOW)).toBe(false);
  });
});

describe('isAired — nothing known', () => {
  it('is not aired with neither a date nor a next-episode anchor', () => {
    expect(isAired(3, null, { nextEpisodeNumber: null }, NOW)).toBe(false);
    expect(isAired(3, '', { nextEpisodeNumber: null }, NOW)).toBe(false);
  });
});

describe('isAired — a closed series (T27)', () => {
  it('is aired for a finished series even with no date and no anchor', () => {
    // AniList dates the premiere of a finished season and leaves the rest empty: the undated rows
    // are still out, and the badge must not promise them.
    expect(isAired(9, null, { nextEpisodeNumber: null, airingStatus: 'FINISHED' }, NOW)).toBe(true);
    expect(isAired(9, '', { nextEpisodeNumber: null, airingStatus: 'FINISHED' }, NOW)).toBe(true);
  });

  it('is aired for a cancelled series, even on a date still in the future', () => {
    expect(
      isAired(
        3,
        '2099-01-01T00:00:00.000Z',
        { nextEpisodeNumber: null, airingStatus: 'CANCELLED' },
        NOW,
      ),
    ).toBe(true);
  });

  it('keeps reading dates and the anchor while the series is releasing or unknown', () => {
    expect(isAired(3, null, { nextEpisodeNumber: null, airingStatus: 'RELEASING' }, NOW)).toBe(
      false,
    );
    expect(isAired(3, null, { nextEpisodeNumber: null, airingStatus: null }, NOW)).toBe(false);
    expect(isAired(3, null, { nextEpisodeNumber: null, airingStatus: 'HIATUS' }, NOW)).toBe(false);
    expect(isAired(3, null, { nextEpisodeNumber: 5, airingStatus: 'RELEASING' }, NOW)).toBe(true);
  });
});

describe('canSchedule — the status table', () => {
  it.each([
    { status: 'RELEASING', expected: true },
    { status: 'NOT_YET_RELEASED', expected: true },
    { status: 'FINISHED', expected: false },
    { status: 'CANCELLED', expected: false },
    { status: 'HIATUS', expected: false },
    { status: 'Unknown', expected: false },
    { status: null, expected: false },
  ])('$status can schedule a future episode: $expected', (row) => {
    expect(canSchedule(row.status)).toBe(row.expected);
  });
});
