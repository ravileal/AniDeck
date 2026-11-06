import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDatabase } from './helpers.js';
import type { TempDatabase } from './helpers.js';
import type { NewRelease, Series } from '../../src/db/index.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const release = (
  overrides: Partial<NewRelease> & { guid: string; seriesId: number },
): NewRelease => ({
  indexer: 'nyaa',
  title: 'Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
  size: 1234567890,
  seeders: 10,
  ...overrides,
});

describe('KnexReleaseRepository', () => {
  let temp: TempDatabase;
  let series: Series;

  beforeEach(async () => {
    temp = await createTempDatabase();
    series = await temp.context.series.create({
      anilistId: 104103,
      titleRomaji: 'Yagate Kimi ni Naru',
      format: 'TV',
      rootFolder: './data/animes/Yagate Kimi ni Naru',
    });
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  it('round-trips JSON columns as domain values', async () => {
    const [saved] = await temp.context.releases.insertMany([
      release({
        guid: 'g1',
        seriesId: series.id,
        infoHash: 'abc123',
        category: '1_3',
        parsed: { quality: '1080p', season: 1, episodes: [1] },
        score: 87.5,
        verdict: 'accepted',
        reasons: ['pt-br', 'bd'],
        publishedAt: '2026-10-29T20:18:52.000Z',
      }),
    ]);

    expect(saved).toBeDefined();
    expect(saved?.parsed).toEqual({ quality: '1080p', season: 1, episodes: [1] });
    expect(saved?.reasons).toEqual(['pt-br', 'bd']);
    expect(saved?.verdict).toBe('accepted');
    expect(saved?.score).toBe(87.5);
    expect(saved?.infoHash).toBe('abc123');
    expect(saved?.publishedAt).toBe('2026-10-29T20:18:52.000Z');
    expect(saved?.rejectedReason).toBeNull();
    expect(saved?.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(await temp.context.releases.findById(saved?.id ?? 0)).toEqual(saved);
  });

  it('applies defaults and survives empty JSON/text columns', async () => {
    const [saved] = await temp.context.releases.insertMany([
      release({ guid: 'g2', seriesId: series.id }),
    ]);

    expect(saved?.verdict).toBe('unsure');
    expect(saved?.parsed).toEqual({});
    expect(saved?.reasons).toEqual([]);
    expect(saved?.seeders).toBe(10);
    expect(saved?.score).toBe(0);
    expect(saved?.infoHash).toBeNull();
    expect(saved?.publishedAt).toBeNull();
  });

  it('returns an empty array for an empty insert', async () => {
    expect(await temp.context.releases.insertMany([])).toEqual([]);
    expect(await temp.context.releases.upsertMany([])).toEqual([]);
  });

  it('upserts the same (series_id, guid) in place and keeps the id (T9.7)', async () => {
    const [first] = await temp.context.releases.upsertMany([
      release({
        guid: 'stable',
        seriesId: series.id,
        title: 'Yagate Kimi ni Naru - 01 [720p]',
        score: 10,
        seeders: 1,
        publishedAt: '2026-09-01T00:00:00.000Z',
        fetchedAt: '2026-10-01T00:00:00.000Z',
      }),
    ]);

    const [second] = await temp.context.releases.upsertMany([
      release({
        guid: 'stable',
        seriesId: series.id,
        title: 'Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
        score: 42.5,
        seeders: 99,
        publishedAt: '2026-10-29T20:18:52.000Z',
        fetchedAt: '2026-10-30T00:00:00.000Z',
      }),
    ]);

    expect(second?.id).toBe(first?.id);
    expect(await temp.context.releases.count()).toBe(1);
    expect(second).toMatchObject({
      id: first?.id,
      title: 'Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      score: 42.5,
      seeders: 99,
      publishedAt: '2026-10-29T20:18:52.000Z',
      fetchedAt: '2026-10-30T00:00:00.000Z',
    });
    expect(await temp.context.releases.listBySeries(series.id)).toEqual([second]);
  });

  it('inserts a different guid, and the same guid for another series, as new rows', async () => {
    const other = await temp.context.series.create({
      anilistId: 104104,
      titleRomaji: 'Bloom Into You',
      format: 'TV',
      rootFolder: './data/animes/Bloom Into You',
    });

    const first = await temp.context.releases.upsertMany([
      release({ guid: 'g1', seriesId: series.id }),
    ]);
    const second = await temp.context.releases.upsertMany([
      release({ guid: 'g1', seriesId: other.id }),
      release({ guid: 'g2', seriesId: series.id }),
    ]);

    expect(second.map((item) => item.id)).not.toContain(first[0]?.id);
    expect(second.map((item) => item.guid)).toEqual(['g1', 'g2']);
    expect(second.map((item) => item.seriesId)).toEqual([other.id, series.id]);
    expect(await temp.context.releases.count()).toBe(3);
  });

  it('returns the upserted rows in input order', async () => {
    const saved = await temp.context.releases.upsertMany([
      release({ guid: 'z', seriesId: series.id }),
      release({ guid: 'a', seriesId: series.id }),
      release({ guid: 'm', seriesId: series.id }),
    ]);

    expect(saved.map((item) => item.guid)).toEqual(['z', 'a', 'm']);
    const ids = saved.map((item) => item.id);
    expect(ids).toEqual([...ids].sort((left, right) => left - right));
  });

  it('sorts accepted → unsure → rejected, then score desc, then seeders desc', async () => {
    await temp.context.releases.insertMany([
      release({ guid: 'r1', seriesId: series.id, verdict: 'rejected', score: 99, seeders: 500 }),
      release({ guid: 'u1', seriesId: series.id, verdict: 'unsure', score: 50, seeders: 5 }),
      release({ guid: 'a1', seriesId: series.id, verdict: 'accepted', score: 10, seeders: 1 }),
      release({ guid: 'a2', seriesId: series.id, verdict: 'accepted', score: 10, seeders: 9 }),
      release({ guid: 'a3', seriesId: series.id, verdict: 'accepted', score: 30, seeders: 2 }),
    ]);

    const listed = await temp.context.releases.listBySeries(series.id);
    expect(listed.map((item) => item.guid)).toEqual(['a3', 'a2', 'a1', 'u1', 'r1']);
  });

  it('deletes only releases older than the TTL (7 days by default)', async () => {
    const now = new Date('2026-10-30T12:00:00.000Z');
    await temp.context.releases.insertMany([
      release({
        guid: 'old',
        seriesId: series.id,
        fetchedAt: new Date(now.getTime() - 8 * DAY_MS).toISOString(),
      }),
      release({
        guid: 'fresh',
        seriesId: series.id,
        fetchedAt: new Date(now.getTime() - 6 * DAY_MS).toISOString(),
      }),
    ]);

    expect(await temp.context.releases.deleteExpired(7, now)).toBe(1);
    expect((await temp.context.releases.listBySeries(series.id)).map((item) => item.guid)).toEqual([
      'fresh',
    ]);
  });

  it('uses a one-week window when no arguments are given', async () => {
    await temp.context.releases.insertMany([
      release({
        guid: 'stale',
        seriesId: series.id,
        fetchedAt: new Date(Date.now() - 8 * DAY_MS).toISOString(),
      }),
      release({
        guid: 'current',
        seriesId: series.id,
        fetchedAt: new Date(Date.now() - 1 * DAY_MS).toISOString(),
      }),
    ]);

    expect(await temp.context.releases.deleteExpired()).toBe(1);
    expect(await temp.context.releases.count()).toBe(1);
  });

  it('deletes releases per series and reports zero when none match', async () => {
    await temp.context.releases.insertMany([
      release({ guid: 'g1', seriesId: series.id }),
      release({ guid: 'g2', seriesId: series.id }),
    ]);

    expect(await temp.context.releases.deleteBySeries(series.id)).toBe(2);
    expect(await temp.context.releases.deleteBySeries(series.id)).toBe(0);
    expect(await temp.context.releases.listBySeries(series.id)).toEqual([]);
  });

  it('returns null for an unknown id', async () => {
    expect(await temp.context.releases.findById(999)).toBeNull();
  });
});

/**
 * T26.1 — the repository's comparator leads with the subtitle tier too.
 *
 * The options list reads `listBySeries`, and the grab ranks with `series.selection.compareReleases`;
 * if only one of them knew about the language, the row the screen shows first would not be the row
 * the download takes. These tests keep the verdict group first (a rejected row stays last whatever it
 * says) and pin the tier inside the accepted group.
 */
describe('KnexReleaseRepository — the language tier leads the score (T26.1)', () => {
  let temp: TempDatabase;
  let series: Series;

  beforeEach(async () => {
    temp = await createTempDatabase();
    series = await temp.context.series.create({
      anilistId: 104105,
      titleRomaji: 'Yagate Kimi ni Naru',
      format: 'TV',
      rootFolder: './data/animes/Yagate Kimi ni Naru',
    });
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  const withSubs = (
    guid: string,
    subs: string,
    score: number,
    verdict: 'accepted' | 'unsure' | 'rejected' = 'accepted',
  ): NewRelease => release({ guid, seriesId: series.id, parsed: { subs }, score, verdict });

  it('orders accepted rows by ptbr → multi → eng → unknown, whatever their points', async () => {
    await temp.context.releases.insertMany([
      withSubs('unknown', 'unknown', 99),
      withSubs('eng', 'eng', 80),
      withSubs('multi', 'multi', 40),
      withSubs('ptbr', 'ptbr', 10),
    ]);

    const listed = await temp.context.releases.listBySeries(series.id);

    expect(listed.map((item) => item.guid)).toEqual(['ptbr', 'multi', 'eng', 'unknown']);
    // The points are untouched: the tier reorders, it never re-prices.
    expect(listed.map((item) => item.score)).toEqual([10, 40, 80, 99]);
  });

  it('keeps the verdict group first: a rejected ptbr row still sorts last', async () => {
    await temp.context.releases.insertMany([
      withSubs('rejected-ptbr', 'ptbr', 99, 'rejected'),
      withSubs('unsure-multi', 'multi', 50, 'unsure'),
      withSubs('accepted-unknown', 'unknown', 5),
    ]);

    const listed = await temp.context.releases.listBySeries(series.id);

    expect(listed.map((item) => item.guid)).toEqual([
      'accepted-unknown',
      'unsure-multi',
      'rejected-ptbr',
    ]);
  });

  it('breaks a same-tier tie on the score, then on the seeders', async () => {
    await temp.context.releases.insertMany([
      withSubs('low', 'multi', 10),
      withSubs('high', 'multi', 90),
      release({
        guid: 'tie-many',
        seriesId: series.id,
        parsed: { subs: 'multi' },
        score: 90,
        seeders: 30,
        verdict: 'accepted',
      }),
    ]);

    const listed = await temp.context.releases.listBySeries(series.id);

    expect(listed.map((item) => item.guid)).toEqual(['tie-many', 'high', 'low']);
  });

  it('treats a malformed parsed.subs as the last tier instead of throwing', async () => {
    await temp.context.releases.insertMany([
      release({
        guid: 'garbage',
        seriesId: series.id,
        parsed: { subs: 7 },
        score: 99,
        verdict: 'accepted',
      }),
      withSubs('eng', 'eng', 1),
    ]);

    const listed = await temp.context.releases.listBySeries(series.id);

    expect(listed.map((item) => item.guid)).toEqual(['eng', 'garbage']);
  });
});
