import {
  DEFAULT_SCORE_PROFILE,
  mergeScoreProfile,
  parseRelease,
} from '@ravileal/anime-tracker-indexers';
import type {
  ParsedRelease,
  ReleaseDescription,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import { describe, expect, it } from 'vitest';
import type { Release, ReleasePriceUpdate } from '../db/types.js';
import type { PageReader } from './scoring.preview.js';
import { buildPreview } from './scoring.preview.js';
import { priceStoredSeries, repriceStoredSeries, storedPrices } from './stored-evaluation.js';

/**
 * T18.6: one evaluation of a stored row.
 *
 * `storedPrices` is the live tuple of every stored row and `repriceStoredSeries` is the pass that
 * writes the difference back. The specs below pin the two things that make the pass trustworthy: the
 * tuple is one `ScoredRelease` (never assembled from stored fields), and a second pass over its own
 * output is a no-op. The last one pins parity with `buildPreview`, because the preview is what the
 * user sees before the write happens.
 */

const PROFILE: SeriesScoreProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
  aliases: ['Yagate Kimi ni Naru'],
});
const FETCHED_AT = '2026-11-01T00:00:00.000Z';

const parsedOf = (title: string): ParsedRelease => parseRelease(title, PROFILE.values, null);

const release = (id: number, title: string, overrides: Partial<Release> = {}): Release => ({
  id,
  seriesId: 10,
  indexer: 'nyaa',
  title,
  guid: `https://nyaa.si/view/${id}`,
  infoHash: null,
  size: 1_400_000_000,
  seeders: 10,
  category: null,
  parsed: parsedOf(title) as unknown as Release['parsed'],
  score: 0,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: FETCHED_AT,
  ...overrides,
});

const page = (url: string, text: string, files: readonly string[] = []): ReleaseDescription => ({
  url,
  text,
  files,
});

/**
 * A `ReleaseDescriptionsService` stand-in that records the exact arguments of every call, so the
 * spec can prove the pass only ever asks cache-only. It answers from the same URL → page table a
 * warm `release_descriptions` row would.
 */
const fakeReader = (pages: Readonly<Record<string, ReleaseDescription>> = {}) => {
  const calls: {
    readonly candidates: readonly { url: string; indexer: string }[];
    readonly maxFetches: number | undefined;
  }[] = [];
  const service: PageReader = {
    async describe(candidates, options) {
      calls.push({ candidates, maxFetches: options?.maxFetches });
      const descriptions = new Map<string, ReleaseDescription>();
      for (const candidate of candidates) {
        const found = pages[candidate.url];
        if (found !== undefined) descriptions.set(candidate.url, found);
      }
      return {
        descriptions,
        stats: { fetched: 0, cached: descriptions.size, failed: 0, skipped: 0, elapsedMs: 0 },
      };
    },
  };
  return { calls, service };
};

const recorder = () => {
  const writes: ReleasePriceUpdate[][] = [];
  const write = async (updates: readonly ReleasePriceUpdate[]): Promise<number> => {
    writes.push([...updates]);
    return updates.length;
  };
  return { writes, write };
};

/** Apply a pass' updates the way `ReleaseRepository.updatePrice` does, for the idempotency spec. */
const applyUpdates = (
  rows: readonly Release[],
  updates: readonly ReleasePriceUpdate[],
): Release[] => {
  const byId = new Map(updates.map((update) => [update.id, update]));
  return rows.map((row) => {
    const update = byId.get(row.id);
    if (update === undefined) return row;
    return {
      ...row,
      parsed: update.parsed,
      score: update.score,
      verdict: update.verdict,
      rejectedReason: update.rejectedReason,
      reasons: [...update.reasons],
    };
  });
};

const EP1 = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';
const MULTI = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][Multi-Sub]';
const MULTI_URL = 'https://nyaa.si/view/7001';
const PTBR_URL = 'https://nyaa.si/view/7002';
const NO_PTBR = 'Subtitles: French, Spanish';
const PACK = 'Yagate.Kimi.ni.Naru.S01.1080p.BluRay.x265-GRP';

describe('repriceStoredSeries — one coherent live tuple (T18.6)', () => {
  it('rewrites a tuple the running rule cannot produce, field by field from one score', async () => {
    // Every stored field is a different generation's: a score no rule gives, a verdict, a reason
    // code and a reasons list. None of them may survive into the update.
    const stale = release(1, EP1, {
      score: 99,
      verdict: 'rejected',
      rejectedReason: 'stale_generation',
      reasons: ['stale:reason'],
      parsed: { episodes: [1], subs: 'multi' } as unknown as Release['parsed'],
    });
    const reader = fakeReader();
    const { writes, write } = recorder();

    const result = await repriceStoredSeries({
      releases: [stale],
      profile: PROFILE,
      context: { season: 1, episode: 1 },
      reader: reader.service,
      write,
    });

    const [update] = writes[0] ?? [];
    expect(result).toMatchObject({ written: 1, considered: 1 });
    expect(update).toBeDefined();
    expect(update?.score).not.toBe(99);
    expect(update?.verdict).toBe('accepted');
    expect(update?.rejectedReason).toBeNull();
    expect(update?.reasons).toContain('subs:ptbr');
    expect(update?.reasons).not.toContain('stale:reason');
    // The live parse re-derives the class from the title; the stored `multi` is not copied.
    expect((update?.parsed as { subs?: string }).subs).toBe('ptbr');
  });

  it('is idempotent: a second pass over its own output writes no rows', async () => {
    const stale = release(1, EP1, {
      score: 99,
      verdict: 'unsure',
      rejectedReason: null,
      reasons: [],
    });
    const reader = fakeReader();
    const first = recorder();

    await repriceStoredSeries({
      releases: [stale],
      profile: PROFILE,
      context: { season: 1, episode: 1 },
      reader: reader.service,
      write: first.write,
    });
    expect(first.writes).toHaveLength(1);

    const repriced = applyUpdates([stale], first.writes[0] ?? []);
    const second = recorder();
    const result = await repriceStoredSeries({
      releases: repriced,
      profile: PROFILE,
      context: { season: 1, episode: 1 },
      reader: reader.service,
      write: second.write,
    });

    expect(result.written).toBe(0);
    expect(second.writes).toEqual([]);
  });

  it('keeps trusted and the stored coverage episodes when no page is available', async () => {
    const pack = release(2, PACK, {
      score: 10,
      parsed: {
        ...parsedOf(PACK),
        episodes: [1, 2, 3],
        trusted: true,
      } as unknown as Release['parsed'],
    });
    const reader = fakeReader();
    const { writes, write } = recorder();

    await repriceStoredSeries({
      releases: [pack],
      profile: PROFILE,
      context: { season: 1, episode: 1 },
      reader: reader.service,
      write,
    });

    const [update] = writes[0] ?? [];
    const parsed = update?.parsed as { episodes?: number[]; trusted?: boolean };
    expect(parsed.episodes).toEqual([1, 2, 3]);
    expect(parsed.trusted).toBe(true);
    expect(update?.reasons).toContain('trusted');
  });

  it('asks the reader cache-only and never for a page it is not allowed to read', async () => {
    const unknown = release(3, '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p]', { score: 0 });
    const reader = fakeReader();
    const { write } = recorder();

    await repriceStoredSeries({
      releases: [unknown],
      profile: PROFILE,
      context: { season: 1, episode: 1 },
      reader: reader.service,
      write,
    });

    expect(reader.calls.length).toBeGreaterThan(0);
    for (const call of reader.calls) expect(call.maxFetches).toBe(0);
  });
});

describe('storedPrices — parity with the preview (T18.6)', () => {
  it('agrees with buildPreview on id, score, verdict and reasons, with zero divergences', () => {
    const rows = [
      { ...release(1, MULTI, { seeders: 10 }), guid: MULTI_URL, score: 0 },
      // Seeded: the parity question is about pricing, and a dead row is deliberately absent from the
      // preview (T23.1) — its exclusion has its own test in the selection spec.
      { ...release(2, EP1, { seeders: 1 }), guid: PTBR_URL, score: 0 },
    ];
    const pages = new Map([[MULTI_URL, page(MULTI_URL, NO_PTBR)]]);
    const context = { season: 1, episode: 1 };

    const prices = storedPrices({ releases: rows, profile: PROFILE, context, pages });
    const preview = buildPreview(rows, PROFILE, context, pages);
    const previewIds = new Set(preview.rows.map((row) => row.id));

    let divergences = 0;
    for (const row of preview.rows) {
      const price = prices.get(row.id);
      if (price === undefined) {
        divergences += 1;
        continue;
      }
      if (
        price.scored.score !== row.score ||
        price.scored.verdict !== 'accepted' ||
        price.scored.reasons.join('\u0000') !== row.reasons.join('\u0000')
      ) {
        divergences += 1;
      }
    }
    // Every approved price is on screen: the fixture is smaller than the 20-row cap.
    for (const [id, price] of prices) {
      if (price.scored.verdict === 'accepted' && !previewIds.has(id)) divergences += 1;
    }

    expect(preview.rows.length).toBeGreaterThan(0);
    expect(divergences).toBe(0);
    // And the page really priced the multi row, so parity is not a coincidence of no evidence.
    expect(prices.get(1)?.scored.reasons).toContain('page_no_ptbr:multi_half');
  });
});

/**
 * T18.7: one walk, two callers. `priceStoredSeries` is the walk with the write removed; the coverage
 * endpoint needs exactly the map `repriceStoredSeries` would write, because it serves that map
 * instead of writing it. If the two could price differently, coverage and the feed would disagree
 * again.
 */
describe('priceStoredSeries — the walk without the write (T18.7)', () => {
  it('returns the map repriceStoredSeries writes, and writes nothing', async () => {
    const stale = [
      release(1, MULTI, { guid: MULTI_URL, score: 99, verdict: 'unsure', reasons: [] }),
      release(2, EP1, { guid: PTBR_URL, score: 99, verdict: 'rejected', reasons: [] }),
    ];
    const pages = { [MULTI_URL]: page(MULTI_URL, NO_PTBR) };
    const context = { season: 1, episode: 1 };

    const repriced = recorder();
    const written = await repriceStoredSeries({
      releases: stale,
      profile: PROFILE,
      context,
      reader: fakeReader(pages).service,
      write: repriced.write,
    });

    const { writes } = repriced;
    expect(written.written).toBe(stale.length);
    expect(writes).toHaveLength(1);

    const priced = await priceStoredSeries({
      releases: stale,
      profile: PROFILE,
      context,
      reader: fakeReader(pages).service,
    });

    // Every row the pass wrote is in the map, with the same tuple field by field — and the map also
    // holds no row the pass would leave alone (the fixture is stale in every row).
    expect([...priced.prices.keys()].sort()).toEqual(stale.map((row) => row.id).sort());
    for (const update of writes[0] ?? []) {
      const price = priced.prices.get(update.id);
      expect(price).toBeDefined();
      expect(price?.scored.score).toBe(update.score);
      expect(price?.scored.verdict).toBe(update.verdict);
      expect(price?.scored.rejectedReason).toBe(update.rejectedReason);
      expect(price?.scored.reasons).toEqual(update.reasons);
      expect(price?.parsed).toEqual(update.parsed);
    }

    // And the walk itself answers the same shape as the pass, from the same cache-only reads.
    expect(priced.stoppedBy).toBe(written.stoppedBy);
    expect(priced.pageReads).toBe(written.pageReads);
    expect([...priced.walked]).toEqual([...written.walked]);
  });

  it('prices the rows it is given without touching the rows themselves', async () => {
    const stored = release(1, EP1, { score: 99, verdict: 'unsure', reasons: ['stale:reason'] });
    const before = { ...stored, reasons: [...stored.reasons], parsed: { ...stored.parsed } };

    await priceStoredSeries({
      releases: [stored],
      profile: PROFILE,
      context: { season: 1, episode: 1 },
      reader: fakeReader().service,
    });

    expect(stored).toEqual(before);
  });
});
