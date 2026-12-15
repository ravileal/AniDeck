import { describe, expect, it } from 'vitest';
import { parseRelease, scoreRelease } from '@ravileal/anideck-indexers';
import type { ParsedRelease, RawRelease } from '@ravileal/anideck-indexers';
import type { ReleaseDto } from '../releases/releases.dto.js';
import {
  compareReleases,
  coversEpisode,
  episodesNamedBy,
  isDeadRelease,
  parsedProvidesEpisode,
  rankReleasesForEpisode,
  selectBestReleaseForEpisode,
} from './series.selection.js';

/**
 * T9.18 — the single selection rule shared by the automatic add and the bulk download.
 *
 * Every rule of the spec is asserted one by one: accepted only, one pool where a pack competes on
 * points with an episode-specific release (T16.0 removed the pack rule), pack only when it names
 * the episode, and the four-level tiebreak (score, seeders, fetchedAt, id).
 * No clock, no database: a release is whatever the caller persisted.
 */

const parsed = (overrides: Partial<ParsedRelease> = {}): ParsedRelease => ({
  resolution: '1080p',
  source: 'WEB',
  codec: 'h264',
  audio: ['jpn'],
  group: 'SubsPlease',
  season: 1,
  episodes: [1],
  isSeasonPack: false,
  isBatch: false,
  version: 1,
  subs: 'ptbr',
  confidence: 0.9,
  ...overrides,
});

const release = (overrides: Partial<ReleaseDto> = {}): ReleaseDto => ({
  id: 1,
  seriesId: 7,
  indexer: 'nyaa',
  title: 'Yagate Kimi ni Naru - 01 [1080p]',
  guid: 'guid-1',
  infoHash: 'hash-1',
  size: 1_000_000_000,
  seeders: 10,
  category: '1_2',
  parsed: parsed(),
  score: 80,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

const episodeRelease = (episode: number, overrides: Partial<ReleaseDto> = {}): ReleaseDto =>
  release({ ...overrides, parsed: parsed({ episodes: [episode] }) });

const packRelease = (episodes: number[], overrides: Partial<ReleaseDto> = {}): ReleaseDto =>
  release({
    ...overrides,
    parsed: parsed({ episodes, isSeasonPack: true }),
    title: 'Yagate Kimi ni Naru [1080p]',
  });

describe('coversEpisode', () => {
  it('is true for an accepted release that names the episode', () => {
    expect(coversEpisode(episodeRelease(3), 3)).toBe(true);
  });

  it('is false for an episode it does not name', () => {
    expect(coversEpisode(episodeRelease(2), 3)).toBe(false);
  });

  it('is true for a pack that names the episode', () => {
    expect(coversEpisode(packRelease([1, 2, 3]), 2)).toBe(true);
  });

  it('is false for a rejected or unsure release, even when it names the episode', () => {
    expect(coversEpisode(episodeRelease(3, { verdict: 'rejected' }), 3)).toBe(false);
    expect(coversEpisode(episodeRelease(3, { verdict: 'unsure' }), 3)).toBe(false);
  });
});

describe('selectBestReleaseForEpisode — packs', () => {
  it('selects a pack for an episode only a pack names', () => {
    const pack = packRelease([1, 2, 3]);

    expect(selectBestReleaseForEpisode([pack], 2)).toBe(pack);
  });

  it('never selects a pack that does not name the episode, even when it is the only row', () => {
    const pack = packRelease([1, 2, 3]);

    expect(selectBestReleaseForEpisode([pack], 4)).toBeNull();
  });

  it('never selects an episode-specific release of another episode', () => {
    expect(selectBestReleaseForEpisode([episodeRelease(1)], 2)).toBeNull();
  });

  it('takes the pack when it scores higher than an approved episode release (T16.0)', () => {
    const pack = packRelease([1, 2], { id: 9, score: 99 });
    const single = episodeRelease(2, { id: 4, score: 40 });

    // No pack rule: the points decide, which is how a PT-BR pack outranks an English episode.
    expect(selectBestReleaseForEpisode([pack, single], 2)).toBe(pack);
    expect(selectBestReleaseForEpisode([single, pack], 2)).toBe(pack);
  });

  it('takes the episode release when it scores higher than the pack', () => {
    const pack = packRelease([1, 2], { id: 9, score: 40 });
    const single = episodeRelease(2, { id: 4, score: 99 });

    expect(selectBestReleaseForEpisode([pack, single], 2)).toBe(single);
  });

  it('falls back to the pack when the episode-specific candidate is not approved', () => {
    const pack = packRelease([1, 2], { id: 9 });
    const rejected = episodeRelease(2, { id: 4, verdict: 'rejected', score: 99 });

    expect(selectBestReleaseForEpisode([pack, rejected], 2)).toBe(pack);
  });

  it('treats a batch like a season pack', () => {
    const batch = release({
      parsed: parsed({ episodes: [5, 6], isBatch: true }),
      title: 'Batch',
    });

    expect(selectBestReleaseForEpisode([batch], 6)).toBe(batch);
  });

  it('covers every episode of a pack that names no episode (T9.19)', () => {
    const pack = packRelease([]);

    expect(coversEpisode(pack, 9)).toBe(true);
    expect(selectBestReleaseForEpisode([pack], 9)).toBe(pack);
  });

  it('does not let a pack whose file list names 1..27 cover episode 28 (T18.2)', () => {
    const measured = packRelease(Array.from({ length: 27 }, (_, index) => index + 1));
    const unmeasured = packRelease([]);

    expect(coversEpisode(measured, 28)).toBe(false);
    expect(selectBestReleaseForEpisode([measured], 28)).toBeNull();
    // No list was measured, so the old "a pack covers its season" rule still answers.
    expect(coversEpisode(unmeasured, 28)).toBe(true);
  });

  it('lets a real unnumbered PT-BR release cover every episode of the season', () => {
    // parse → selection, on the measured title: the parser's new pack case is what makes the row
    // readable here, so this pins the boundary the defect fell through.
    const title = '[BD_SUBS] [BD][1080p][PT-BR] Yagate Kimi ni Naru';
    const measured = release({
      parsed: parseRelease(title),
      title,
      verdict: 'accepted',
      score: 65,
      seeders: 1,
    });

    expect(measured.parsed.isSeasonPack).toBe(true);
    for (let episode = 1; episode <= 13; episode += 1) {
      expect(coversEpisode(measured, episode)).toBe(true);
    }
    expect(selectBestReleaseForEpisode([measured], 7)).toBe(measured);
  });

  it('still refuses a pack that names other episodes', () => {
    expect(coversEpisode(packRelease([1, 2]), 9)).toBe(false);
    expect(selectBestReleaseForEpisode([packRelease([1, 2])], 9)).toBeNull();
  });

  it('ranks an unnumbered pack by points beside an episode release', () => {
    const pack = packRelease([], { id: 9, score: 99 });
    const single = episodeRelease(5, { id: 4, score: 40 });

    expect(selectBestReleaseForEpisode([pack, single], 5)).toBe(pack);
    expect(selectBestReleaseForEpisode([{ ...pack, score: 20 }, single], 5)).toBe(single);
  });

  it('does not let an unnumbered non-pack (a movie) cover an episode', () => {
    const movie = release({ parsed: parsed({ episodes: [], isSeasonPack: false }) });

    expect(coversEpisode(movie, 5)).toBe(false);
  });
});

describe('selectBestReleaseForEpisode — verdicts', () => {
  it('never selects a rejected release, even when it is the only row', () => {
    expect(selectBestReleaseForEpisode([episodeRelease(1, { verdict: 'rejected' })], 1)).toBeNull();
  });

  it('never selects an unsure release', () => {
    expect(selectBestReleaseForEpisode([episodeRelease(1, { verdict: 'unsure' })], 1)).toBeNull();
  });

  it('answers null for an empty list', () => {
    expect(selectBestReleaseForEpisode([], 1)).toBeNull();
  });
});

describe('selectBestReleaseForEpisode — tiebreaks', () => {
  it('ranks by score first', () => {
    const low = episodeRelease(1, { id: 1, score: 50, seeders: 999 });
    // Seeded: a zero-seeder row is dead and never selected (T23.1), so it could not test points.
    const high = episodeRelease(1, { id: 2, score: 90, seeders: 1 });

    expect(selectBestReleaseForEpisode([low, high], 1)).toBe(high);
  });

  it('ties on score by seeders desc', () => {
    const few = episodeRelease(1, { id: 1, score: 80, seeders: 3 });
    const many = episodeRelease(1, { id: 2, score: 80, seeders: 30 });

    expect(selectBestReleaseForEpisode([few, many], 1)).toBe(many);
  });

  it('ties on score and seeders by fetchedAt desc', () => {
    const older = episodeRelease(1, {
      id: 1,
      score: 80,
      seeders: 5,
      fetchedAt: '2026-10-29T03:00:00.000Z',
    });
    const newer = episodeRelease(1, {
      id: 2,
      score: 80,
      seeders: 5,
      fetchedAt: '2026-10-30T03:00:00.000Z',
    });

    expect(selectBestReleaseForEpisode([older, newer], 1)).toBe(newer);
  });

  it('ties on score, seeders and fetchedAt by id desc', () => {
    const first = episodeRelease(1, { id: 11, score: 80, seeders: 5 });
    const second = episodeRelease(1, { id: 12, score: 80, seeders: 5 });

    expect(selectBestReleaseForEpisode([first, second], 1)).toBe(second);
  });

  it('keeps the comparator total: equal rows compare as zero', () => {
    const row = episodeRelease(1);

    expect(compareReleases(row, { ...row })).toBe(0);
  });
});

describe('T13.2 — the PT-BR preference is a score signal, not a gate', () => {
  /** A row shaped exactly as the API persists it: the real scorer, the real parser. */
  const scored = (title: string, id: number): ReleaseDto => {
    const raw: RawRelease = {
      indexer: 'nyaa',
      title,
      guid: `guid-${id}`,
      link: `https://nyaa.si/download/${id}.torrent`,
      torrentUrl: null,
      infoHash: null,
      size: 0,
      seeders: 30,
      leechers: null,
      category: null,
      trusted: false,
      publishedAt: null,
      raw: {},
    };
    const parsedTitle = parseRelease(title);
    const result = scoreRelease(parsedTitle, raw);

    return release({
      id,
      title,
      seeders: 30,
      parsed: parsedTitle,
      score: result.score,
      verdict: result.verdict,
      rejectedReason: result.rejectedReason,
      reasons: result.reasons,
    });
  };

  it('grabs the English release while the PT-BR release of the same episode still wins', () => {
    const english = scored('[SubsPlease] Yagate Kimi ni Naru - 03 [1080p][English Sub]', 1);
    const ptbr = scored('[SubsPlease] Yagate Kimi ni Naru - 03 [1080p][PT-BR]', 2);

    expect(english.verdict).toBe('accepted');
    expect(english.reasons).toContain('no_ptbr_signal');
    expect(coversEpisode(english, 3)).toBe(true);
    expect(selectBestReleaseForEpisode([english], 3)).toBe(english);

    expect(ptbr.verdict).toBe('accepted');
    expect(english.score).toBeLessThan(ptbr.score);
    expect(selectBestReleaseForEpisode([english, ptbr], 3)).toBe(ptbr);
    expect([english, ptbr].sort(compareReleases)[0]).toBe(ptbr);
  });
});

describe('episodesNamedBy', () => {
  it('returns the numbers the title parsed, in the order it lists them', () => {
    expect(episodesNamedBy(packRelease([3, 1, 2]))).toEqual([3, 1, 2]);
    expect(episodesNamedBy(packRelease([]))).toEqual([]);
  });

  it('answers an empty list for a garbage column instead of throwing', () => {
    const broken = release({ parsed: null as unknown as ParsedRelease });
    expect(episodesNamedBy(broken)).toEqual([]);
  });
});

/**
 * T18.6: the pool predicate is asked of a parse the refresh just made, before any `Release` row
 * exists. Same body as `providesEpisode`, so the feed, the refresh, the preview and the pick can
 * never answer the same question two ways.
 */
describe('parsedProvidesEpisode — one pool predicate (T18.6)', () => {
  it('answers the pool question for the stored/just-parsed JSON, defensively', () => {
    // An unnumbered pack/batch covers the whole season.
    expect(parsedProvidesEpisode(parsed({ episodes: [], isSeasonPack: true }), 1)).toBe(true);
    expect(parsedProvidesEpisode(parsed({ episodes: [], isBatch: true }), 1)).toBe(true);
    // An unnumbered release that is not a pack (a movie) covers nothing.
    expect(parsedProvidesEpisode(parsed({ episodes: [], isSeasonPack: false }), 1)).toBe(false);
    // A pack that names other episodes does not cover the requested one.
    expect(parsedProvidesEpisode(parsed({ episodes: [300, 301], isBatch: true }), 1)).toBe(false);
    // A numbered release covers exactly the episodes it names.
    expect(parsedProvidesEpisode(parsed({ episodes: [1] }), 1)).toBe(true);
    // Empty or invalid JSON never throws and never covers an episode.
    expect(parsedProvidesEpisode(null, 1)).toBe(false);
    expect(parsedProvidesEpisode({ episodes: 'garbage' }, 1)).toBe(false);
    expect(parsedProvidesEpisode(undefined, 1)).toBe(false);
  });
});

/**
 * T23.1 — a release the indexer reported with zero seeders is not an option.
 *
 * The measured defect: series 10's every episode group led with a `[Erai-raws] …` row at 0 seeders
 * and 57 points, and the next row had 48 — so the comparator alone always picked the dead torrent.
 * The fix is a pool filter, not a tiebreak, which is what the last test pins: the comparator still
 * prefers the dead row's points, and only `rankReleasesForEpisode` keeps it out.
 */
describe('T23.1 — a dead release is not an option', () => {
  it('is dead only at a measured zero: null is unknown, not dead', () => {
    expect(isDeadRelease({ seeders: 0 })).toBe(true);
    expect(isDeadRelease({ seeders: null })).toBe(false);
    expect(isDeadRelease({ seeders: 1 })).toBe(false);
  });

  it('filters a dead row out of the ranking', () => {
    const dead = episodeRelease(1, { id: 1, seeders: 0 });
    const seeded = episodeRelease(1, { id: 2, seeders: 5 });

    expect(rankReleasesForEpisode([dead, seeded], 1).map((row) => row.id)).toEqual([2]);
    expect(selectBestReleaseForEpisode([dead], 1)).toBeNull();
  });

  it('still ranks a row whose indexer reported no count at all', () => {
    const unknown = episodeRelease(1, { id: 1, seeders: null });

    expect(rankReleasesForEpisode([unknown], 1)).toEqual([unknown]);
    expect(selectBestReleaseForEpisode([unknown], 1)).toBe(unknown);
  });

  it('never gives the top spot to a dead row that out-scores a seeded one', () => {
    const dead = episodeRelease(1, { id: 1, score: 99, seeders: 0 });
    const seeded = episodeRelease(1, { id: 2, score: 40, seeders: 1 });

    // The comparator still prefers 99 points — the pool filter is what saves the decision, so this
    // is not a tiebreak that a future comparator change could silently undo.
    expect([dead, seeded].sort(compareReleases)[0]).toBe(dead);
    expect(selectBestReleaseForEpisode([dead, seeded], 1)).toBe(seeded);
  });
});

/**
 * T34.1 — the points lead the ranking, not the subtitle class.
 *
 * The scorer already prices the language (`ptbr` +30, `multi` +26, `eng` +6), so reading the class
 * again above the score let a low-scoring PT-BR title outrank a better release. The measured case:
 * a 52-point PT-BR row with one seeder led a 78-point multi batch with 46. These tests pin the order
 * rather than a number: the price of every row stays exactly what the scorer said.
 */
describe('T34.1 — the score leads the ranking', () => {
  const withSubs = (subs: unknown, overrides: Partial<ReleaseDto> = {}): ReleaseDto =>
    release({ parsed: parsed({ subs: subs as ParsedRelease['subs'] }), ...overrides });

  it('ranks a higher-scoring multi above a lower-scoring ptbr', () => {
    // The measured Inuyasha rows: 52 points and one seeder against 78 points and 46 seeders.
    const ptbr = withSubs('ptbr', { id: 1, score: 52, seeders: 1 });
    const multi = withSubs('multi', { id: 2, score: 78, seeders: 46 });

    expect(selectBestReleaseForEpisode([ptbr, multi], 1)).toBe(multi);
    expect(rankReleasesForEpisode([ptbr, multi], 1).map((row) => row.id)).toEqual([2, 1]);
  });

  it('ranks a higher-scoring English release above a lower-scoring multi one', () => {
    const multi = withSubs('multi', { id: 1, score: 40, seeders: 50 });
    const eng = withSubs('eng', { id: 2, score: 99, seeders: 1 });

    expect(rankReleasesForEpisode([multi, eng], 1).map((row) => row.id)).toEqual([2, 1]);
  });

  it('ties on the score by seeders, never by the subtitle class', () => {
    const ptbr = withSubs('ptbr', { id: 1, score: 40, seeders: 1 });
    const multi = withSubs('multi', { id: 2, score: 40, seeders: 30 });

    expect([ptbr, multi].sort(compareReleases)[0]).toBe(multi);
  });

  it('does not throw on a malformed parsed.subs, and the score still decides', () => {
    // A number where the parse expects a class: the column is opaque JSON, so this must not throw.
    const broken = release({ id: 1, score: 99, parsed: { subs: 7 } as unknown as ParsedRelease });
    const eng = withSubs('eng', { id: 2, score: 5 });

    expect([broken, eng].sort(compareReleases)[0]).toBe(broken);
  });
});

/**
 * PA-E1 — peer health in the initial pick (run anime-tracker-peer-selection, Frente A).
 *
 * Measured on the real scorer (default profile): the PT-BR BD_SUBS Yagate pack at 1 seeder prices
 * 68 against the MTBB pack at 64 seeders pricing 40 — a 28-point gap that is the `ptbr` subs
 * weight (+46) minus the seeder tiers (+4 against +22). With a series profile the operator
 * measured 81 against 54 (gap 27). Either way a one-seeder pack led a sixty-seeder pack on points
 * alone, and the comparator respected it: seeders only broke ties (T34.1).
 *
 * The rule pinned here: a known count of at least 10 seeders — the scorer's own middle band — earns
 * an ordering bonus of 32 over the raw score, so health can overturn a language-driven gap of up
 * to 32 points but never a larger one. A known 1–9 and an unknown (`null`) count earn nothing; a
 * measured zero stays out of the pool (T23.1). The stored score is untouched — this is ordering,
 * not pricing — and with no healthy candidate covering the episode the fragile leader still wins.
 */
describe('PA-E1 — peer health leads the initial pick, within a bounded gap', () => {
  const healthRow = (
    id: number,
    score: number,
    seeders: number | null,
    overrides: Partial<ReleaseDto> = {},
  ): ReleaseDto =>
    packRelease([], {
      id,
      score,
      seeders,
      title: `Yagate Kimi ni Naru pack ${id}`,
      ...overrides,
    });

  it('picks the 64-seeder pack over the one-seeder PT-BR pack for episode 3 (the Yagate case)', () => {
    const bdSubs = healthRow(1, 81, 1, {
      title: '[BD_SUBS] [BD][1080p][PT-BR] Yagate Kimi ni Naru',
    });
    const mtbb = {
      ...healthRow(2, 54, 64, { title: '[MTBB] Bloom Into You (BD 1080p) | Yagate Kimi ni Naru' }),
      parsed: parsed({ episodes: [], isSeasonPack: true, subs: 'unknown' }),
    };

    // Both packs cover episode 3 — the healthy one is present — yet the order must not lead with
    // the row whose single seeder can vanish: positive (MTBB first) and negative (BD_SUBS not first).
    expect(coversEpisode(bdSubs, 3)).toBe(true);
    expect(coversEpisode(mtbb, 3)).toBe(true);
    expect(selectBestReleaseForEpisode([bdSubs, mtbb], 3)).toBe(mtbb);
    expect(rankReleasesForEpisode([bdSubs, mtbb], 3).map((row) => row.id)).toEqual([2, 1]);
  });

  it('still leads with the fragile row when its score gap exceeds the health bonus', () => {
    const fragile = healthRow(1, 99, 1);
    const healthy = healthRow(2, 40, 50);

    // 59 points is more than any health bonus: the points still decide (T34.1 boundary).
    expect(selectBestReleaseForEpisode([fragile, healthy], 3)).toBe(fragile);
    expect(rankReleasesForEpisode([healthy, fragile], 3).map((row) => row.id)).toEqual([1, 2]);
  });

  it('ties at exactly the bonus gap fall to the seeder count, and one point past it does not', () => {
    const healthy = healthRow(2, 54, 64);

    // 86 against 54+32: the effective scores tie, so the measured count decides for the healthy row.
    const tied = healthRow(1, 86, 1);
    expect(rankReleasesForEpisode([tied, healthy], 3).map((row) => row.id)).toEqual([2, 1]);

    // 87 against 54+32: one point of score past the bonus, and the fragile row leads again.
    const past = healthRow(1, 87, 1);
    expect(rankReleasesForEpisode([past, healthy], 3).map((row) => row.id)).toEqual([1, 2]);
  });

  it('treats the band edge exactly: 9 seeders is fragile, 10 is healthy', () => {
    const nine = healthRow(1, 80, 9);
    const ten = healthRow(2, 54, 10);

    expect(selectBestReleaseForEpisode([nine, ten], 3)).toBe(ten);
    expect(selectBestReleaseForEpisode([ten, nine], 3)).toBe(ten);
  });

  it('gives an unknown seeder count no bonus, without discarding the row', () => {
    const unknown = healthRow(1, 81, null);
    const healthy = healthRow(2, 54, 64);

    // Unknown is not measured health: the known-healthy pack overtakes it within the bonus.
    expect(selectBestReleaseForEpisode([unknown, healthy], 3)).toBe(healthy);
    // And on its own the unknown row is still an option, never filtered as dead (T23.1).
    expect(selectBestReleaseForEpisode([unknown], 3)).toBe(unknown);
  });

  it('keeps the fragile leader when no healthy candidate covers the episode', () => {
    const leader = healthRow(1, 81, 1);
    const alsoFragile = healthRow(2, 54, 9);
    const notCovering = {
      ...healthRow(3, 99, 64),
      parsed: parsed({ episodes: [1, 2], isSeasonPack: true }),
    };

    // ANTES/DURANTE/DEPOIS of the pool: the 64-seeder row names other episodes, so for episode 3
    // the pool is two fragile packs and the higher score still leads — health never empties a pick.
    expect(coversEpisode(notCovering, 3)).toBe(false);
    expect(selectBestReleaseForEpisode([leader, alsoFragile, notCovering], 3)).toBe(leader);
    expect(selectBestReleaseForEpisode([leader], 3)).toBe(leader);
  });
});
