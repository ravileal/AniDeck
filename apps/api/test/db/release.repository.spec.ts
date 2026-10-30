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
      }),
    ]);

    expect(saved).toBeDefined();
    expect(saved?.parsed).toEqual({ quality: '1080p', season: 1, episodes: [1] });
    expect(saved?.reasons).toEqual(['pt-br', 'bd']);
    expect(saved?.verdict).toBe('accepted');
    expect(saved?.score).toBe(87.5);
    expect(saved?.infoHash).toBe('abc123');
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
  });

  it('returns an empty array for an empty insert', async () => {
    expect(await temp.context.releases.insertMany([])).toEqual([]);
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
