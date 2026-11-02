import { describe, expect, it } from 'vitest';
import {
  DESCRIPTION_FETCH_CONCURRENCY,
  ReleaseDescriptionsService,
  canReadDescription,
  mapLimit,
} from './release-descriptions.service.js';
import type { DescriptionCandidate } from './release-descriptions.service.js';
import type { CachedDescription, DescriptionCacheRepository } from '../db/ports.js';

/**
 * The enrichment policy (T14.1), exercised without a network or a database: the cache is a Map and
 * the reader is a function. What matters here is *which* pages get read, what a failure does to the
 * batch, and that the cap and the concurrency are real.
 */

class FakeCache implements DescriptionCacheRepository {
  readonly rows = new Map<string, CachedDescription>();
  readonly touches: string[] = [];
  pruneCalls: number[] = [];

  async get(url: string): Promise<CachedDescription | null> {
    return this.rows.get(url) ?? null;
  }

  async put(entry: {
    url: string;
    indexer: string;
    text: string;
    files: readonly string[];
  }): Promise<void> {
    this.rows.set(entry.url, {
      url: entry.url,
      indexer: entry.indexer,
      text: entry.text,
      files: [...entry.files],
      fetchedAt: '2026-11-01T00:00:00.000Z',
    });
  }

  async touch(url: string): Promise<void> {
    this.touches.push(url);
  }

  async prune(maxRows: number): Promise<number> {
    this.pruneCalls.push(maxRows);
    return 0;
  }

  async count(): Promise<number> {
    return this.rows.size;
  }
}

const nyaa = (url: string): DescriptionCandidate => ({ url, indexer: 'nyaa' });

describe('canReadDescription', () => {
  it('accepts a Nyaa page on the Nyaa indexer', () => {
    expect(canReadDescription(nyaa('https://nyaa.si/view/1'))).toBe(true);
  });

  it('refuses an indexer whose page this module cannot read', () => {
    expect(
      canReadDescription({ url: 'https://nyaa.si/view/1', indexer: 'tokyotosho' as never }),
    ).toBe(false);
  });

  it('refuses a feed guid that is not a page URL', () => {
    expect(canReadDescription(nyaa('seed:1'))).toBe(false);
  });
});

describe('ReleaseDescriptionsService', () => {
  it('answers an empty batch without touching the reader', async () => {
    const service = new ReleaseDescriptionsService(new FakeCache(), async () => {
      throw new Error('must not read');
    });

    const batch = await service.describe([]);

    expect(batch.descriptions.size).toBe(0);
    expect(batch.stats).toMatchObject({ fetched: 0, cached: 0, failed: 0, skipped: 0 });
  });

  it('skips sites it cannot read without a request', async () => {
    const asked: string[] = [];
    const service = new ReleaseDescriptionsService(new FakeCache(), async (url) => {
      asked.push(url);
      return null;
    });

    const batch = await service.describe([
      nyaa('https://example.com/view/1'),
      { url: 'https://nyaa.si/view/2', indexer: 'tokyotosho' as never },
    ]);

    expect(asked).toEqual([]);
    expect(batch.stats).toMatchObject({ fetched: 0, cached: 0, failed: 0, skipped: 0 });
  });

  it('answers a cached page without the network and touches its LRU clock', async () => {
    const cache = new FakeCache();
    await cache.put({
      url: 'https://nyaa.si/view/1',
      indexer: 'nyaa',
      text: 'Legendas: PT-BR',
      files: ['a.ass'],
    });
    const service = new ReleaseDescriptionsService(cache, async () => {
      throw new Error('must not read');
    });

    const batch = await service.describe([nyaa('https://nyaa.si/view/1')]);

    expect(batch.descriptions.get('https://nyaa.si/view/1')).toMatchObject({
      text: 'Legendas: PT-BR',
      files: ['a.ass'],
    });
    expect(batch.stats).toMatchObject({ fetched: 0, cached: 1 });
    expect(cache.touches).toEqual(['https://nyaa.si/view/1']);
  });

  it('reads a miss once and stores it', async () => {
    const cache = new FakeCache();
    const service = new ReleaseDescriptionsService(cache, async (url) => ({
      url,
      text: 'Softsub, inglês',
      files: [],
    }));

    const batch = await service.describe([
      nyaa('https://nyaa.si/view/1'),
      nyaa('https://nyaa.si/view/1'),
    ]);

    expect(batch.stats).toMatchObject({ fetched: 1, failed: 0, skipped: 0 });
    expect(cache.rows.get('https://nyaa.si/view/1')?.text).toBe('Softsub, inglês');
    expect(cache.pruneCalls).toHaveLength(1);
  });

  it('treats a failed page as neutral: no entry, and the batch keeps going', async () => {
    const service = new ReleaseDescriptionsService(new FakeCache(), async (url) => {
      if (url.endsWith('/1')) throw new Error('HTTP 503');
      return { url, text: 'Legendas: PT-BR', files: [] };
    });

    const batch = await service.describe([
      nyaa('https://nyaa.si/view/1'),
      nyaa('https://nyaa.si/view/2'),
    ]);

    expect(batch.descriptions.has('https://nyaa.si/view/1')).toBe(false);
    expect(batch.descriptions.get('https://nyaa.si/view/2')?.text).toBe('Legendas: PT-BR');
    expect(batch.stats).toMatchObject({ fetched: 1, failed: 1 });
  });

  it('stops at the fetch budget and reports what is left', async () => {
    const asked: string[] = [];
    const service = new ReleaseDescriptionsService(new FakeCache(), async (url) => {
      asked.push(url);
      return { url, text: 'Legendas: PT-BR', files: [] };
    });

    const batch = await service.describe(
      [
        nyaa('https://nyaa.si/view/1'),
        nyaa('https://nyaa.si/view/2'),
        nyaa('https://nyaa.si/view/3'),
      ],
      { maxFetches: 1 },
    );

    expect(asked).toEqual(['https://nyaa.si/view/1']);
    expect(batch.stats).toMatchObject({ fetched: 1, skipped: 2 });
  });

  it('never runs more reads at once than the concurrency limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const service = new ReleaseDescriptionsService(new FakeCache(), async (url) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return { url, text: 'ok', files: [] };
    });

    await service.describe(
      Array.from({ length: 8 }, (_, index) => nyaa(`https://nyaa.si/view/${index + 1}`)),
    );

    expect(peak).toBe(DESCRIPTION_FETCH_CONCURRENCY);
  });
});

describe('mapLimit', () => {
  it('visits every item exactly once', async () => {
    const seen: number[] = [];
    await mapLimit([1, 2, 3, 4, 5], 2, async (item) => {
      seen.push(item);
    });
    expect(seen.sort((left, right) => left - right)).toEqual([1, 2, 3, 4, 5]);
  });
});
