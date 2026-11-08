import { describe, expect, it } from 'vitest';
import { DESCRIPTION_PARSER_VERSION } from '@ravileal/anime-tracker-indexers';
import {
  DESCRIPTION_CACHE_TTL_MS,
  DESCRIPTION_FETCH_CONCURRENCY,
  ReleaseDescriptionsService,
  canReadDescription,
  isExpired,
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
    fileSizes: Readonly<Record<string, number>>;
    parserVersion: number;
  }): Promise<void> {
    // The stored clock is the read instant: the service's 1-day TTL counts from it (T17.2).
    this.rows.set(entry.url, {
      url: entry.url,
      indexer: entry.indexer,
      text: entry.text,
      files: [...entry.files],
      fileSizes: { ...entry.fileSizes },
      parserVersion: entry.parserVersion,
      fetchedAt: new Date().toISOString(),
    });
  }

  /** Plant a row as if it had been read at `fetchedAt`, which is how the TTL specs age it. */
  seed(row: CachedDescription): void {
    this.rows.set(row.url, row);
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

  it('accepts a TokyoTosho page on the TokyoTosho indexer', () => {
    expect(
      canReadDescription({
        url: 'https://www.tokyotosho.info/details.php?id=1',
        indexer: 'tokyotosho',
      }),
    ).toBe(true);
  });

  it('refuses an indexer whose page this module cannot read', () => {
    expect(
      canReadDescription({
        url: 'https://www.tokyotosho.info/details.php?id=1',
        indexer: 'anidex',
      }),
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
      { url: 'https://nyaa.si/view/2', indexer: 'anidex' },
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
      fileSizes: { 'a.ass': 12_288 },
      parserVersion: DESCRIPTION_PARSER_VERSION,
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

describe('the file sizes a page states (T22.2)', () => {
  const url = 'https://nyaa.si/view/1';

  const cachedRow = (
    fileSizes: Readonly<Record<string, number>> | null,
    parserVersion: number = DESCRIPTION_PARSER_VERSION,
  ): CachedDescription => ({
    url,
    indexer: 'nyaa',
    text: 'Legendas: PT-BR',
    files: ['[Group] Show - 01.mkv'],
    fileSizes,
    parserVersion,
    fetchedAt: new Date().toISOString(),
  });

  it('re-reads a cached page that carries no file sizes', async () => {
    const cache = new FakeCache();
    cache.seed(cachedRow(null));
    const asked: string[] = [];
    const service = new ReleaseDescriptionsService(cache, async (pageUrl) => {
      asked.push(pageUrl);
      return {
        url: pageUrl,
        text: 'Legendas: PT-BR',
        files: ['[Group] Show - 01.mkv'],
        fileSizes: { '[Group] Show - 01.mkv': 322_122_547 },
      };
    });

    const batch = await service.describe([nyaa(url)]);

    expect(asked).toEqual([url]);
    expect(batch.stats).toMatchObject({ fetched: 1, cached: 0 });
    expect(cache.rows.get(url)?.fileSizes).toEqual({ '[Group] Show - 01.mkv': 322_122_547 });

    // A page that genuinely listed no sizes (`{}`) is a hit: it must not be re-read forever.
    cache.seed(cachedRow({}));
    const second = await service.describe([nyaa(url)]);

    expect(asked).toEqual([url]);
    expect(second.stats).toMatchObject({ fetched: 0, cached: 1 });
    expect(second.descriptions.get(url)?.fileSizes).toEqual({});
  });

  it('re-reads a page cached before the sizes were parsed', async () => {
    const cache = new FakeCache();
    cache.seed(cachedRow({}, 0));
    const asked: string[] = [];
    const service = new ReleaseDescriptionsService(cache, async (pageUrl) => {
      asked.push(pageUrl);
      return {
        url: pageUrl,
        text: 'Legendas: PT-BR',
        files: ['[Group] Show - 01.mkv'],
        fileSizes: { '[Group] Show - 01.mkv': 1_073_741_824 },
      };
    });

    const batch = await service.describe([nyaa(url)]);

    // The row was a version-0 `{}` (T22.2), which is a cache hit but not a trustworthy answer.
    expect(asked).toEqual([url]);
    expect(batch.stats).toMatchObject({ fetched: 1, cached: 0 });
    expect(cache.rows.get(url)?.fileSizes).toEqual({ '[Group] Show - 01.mkv': 1_073_741_824 });
    expect(cache.rows.get(url)?.parserVersion).toBe(DESCRIPTION_PARSER_VERSION);
  });

  it('keeps a current page that lists no sizes as a hit', async () => {
    const cache = new FakeCache();
    cache.seed(cachedRow({}));
    const asked: string[] = [];
    const service = new ReleaseDescriptionsService(cache, async (pageUrl) => {
      asked.push(pageUrl);
      return { url: pageUrl, text: 'Legendas: PT-BR', files: [] };
    });

    const batch = await service.describe([nyaa(url)]);

    expect(asked).toEqual([]);
    expect(batch.stats).toMatchObject({ fetched: 0, cached: 1 });
    expect(batch.descriptions.get(url)?.fileSizes).toEqual({});
  });

  it('stores the file sizes it read', async () => {
    const cache = new FakeCache();
    const service = new ReleaseDescriptionsService(cache, async (pageUrl) => ({
      url: pageUrl,
      text: 'Softsub',
      files: ['[Group] Show - 01.mkv', '[Group] Show - 01.ass'],
      fileSizes: {
        '[Group] Show - 01.mkv': 1_073_741_824,
        '[Group] Show - 01.ass': 12_288,
      },
    }));

    await service.describe([nyaa(url)]);

    const stored = await cache.get(url);
    expect(stored?.fileSizes).toEqual({
      '[Group] Show - 01.mkv': 1_073_741_824,
      '[Group] Show - 01.ass': 12_288,
    });
  });
});

describe('the 1-day page cache (T17.2)', () => {
  const url = 'https://nyaa.si/view/1';

  const serviceWith = (cache: FakeCache, asked: string[] = []) =>
    new ReleaseDescriptionsService(cache, async (pageUrl) => {
      asked.push(pageUrl);
      return { url: pageUrl, text: 'Legendas: PT-BR', files: [] };
    });

  const agedRow = (ageMs: number): CachedDescription => ({
    url,
    indexer: 'nyaa',
    text: 'Legendas: PT-BR',
    files: [],
    fileSizes: {},
    parserVersion: DESCRIPTION_PARSER_VERSION,
    fetchedAt: new Date(Date.now() - ageMs).toISOString(),
  });

  it('reuses a page younger than a day without a request', async () => {
    const cache = new FakeCache();
    cache.seed(agedRow(DESCRIPTION_CACHE_TTL_MS - 60_000));
    const asked: string[] = [];

    const batch = await serviceWith(cache, asked).describe([nyaa(url)]);

    expect(asked).toEqual([]);
    expect(batch.stats).toMatchObject({ fetched: 0, cached: 1 });
    expect(batch.descriptions.get(url)?.text).toBe('Legendas: PT-BR');
  });

  it('re-reads a page older than a day and reports it as a fetch, not a hit', async () => {
    const cache = new FakeCache();
    cache.seed(agedRow(DESCRIPTION_CACHE_TTL_MS + 60_000));
    const asked: string[] = [];

    const batch = await serviceWith(cache, asked).describe([nyaa(url)]);

    expect(asked).toEqual([url]);
    expect(batch.stats).toMatchObject({ fetched: 1, cached: 0 });
    // The rewrite moves the clock, so the next call reuses it instead of re-reading forever.
    expect(isExpired(cache.rows.get(url)?.fetchedAt ?? '')).toBe(false);
  });

  it('treats an unreadable timestamp as expired', async () => {
    const cache = new FakeCache();
    cache.seed({ ...agedRow(0), fetchedAt: 'yesterday-ish' });
    const asked: string[] = [];

    await serviceWith(cache, asked).describe([nyaa(url)]);

    expect(asked).toEqual([url]);
  });

  it('expires at exactly a day, and not a millisecond before', () => {
    const now = Date.parse('2026-11-02T12:00:00.000Z');
    const at = (ms: number): string => new Date(now - ms).toISOString();

    expect(isExpired(at(DESCRIPTION_CACHE_TTL_MS - 1), now)).toBe(false);
    expect(isExpired(at(DESCRIPTION_CACHE_TTL_MS), now)).toBe(true);
  });
});

describe('a page that states nothing hands one read to the page it references (T33.1)', () => {
  const releaseUrl = 'https://www.tokyotosho.info/details.php?id=2119381';
  const referencedUrl = 'https://nyaa.si/view/2168765';

  const candidate = (): DescriptionCandidate => ({ url: releaseUrl, indexer: 'tokyotosho' });

  const silentPage = {
    url: releaseUrl,
    text: 'Erai release missed by TT',
    files: [],
    references: [referencedUrl],
  };

  const referencedPage = {
    url: referencedUrl,
    text: 'Subtitles Info:\n**Portuguese** (DSNP_Portuguese(Brazil)), ASS',
    files: ['[Erai-raws] Show - 01.mkv'],
    fileSizes: { '[Erai-raws] Show - 01.mkv': 1_073_741_824 },
  };

  it('returns the referenced page under the release URL and stores it there', async () => {
    const cache = new FakeCache();
    const asked: string[] = [];
    const service = new ReleaseDescriptionsService(cache, async (url) => {
      asked.push(url);
      if (url === releaseUrl) return silentPage;
      return referencedPage;
    });

    const batch = await service.describe([candidate()]);

    expect(asked).toEqual([releaseUrl, referencedUrl]);
    expect(batch.descriptions.get(releaseUrl)).toMatchObject({
      url: referencedUrl,
      text: referencedPage.text,
      files: referencedPage.files,
    });
    // `fetched` counts both reads: a hop is a page read.
    expect(batch.stats).toMatchObject({ fetched: 2, failed: 0, cached: 0 });

    // One row, keyed by the release URL; the referenced URL is provenance, not a key.
    expect(cache.rows.size).toBe(1);
    expect(cache.rows.get(releaseUrl)?.text).toBe(referencedPage.text);
    expect(cache.rows.get(releaseUrl)?.files).toEqual(referencedPage.files);
    expect(cache.rows.has(referencedUrl)).toBe(false);
  });

  it('does not hop when the release page states a subtitle class', async () => {
    const asked: string[] = [];
    const service = new ReleaseDescriptionsService(new FakeCache(), async (url) => {
      asked.push(url);
      return { url: releaseUrl, text: 'Legendas: PT-BR', files: [], references: [referencedUrl] };
    });

    const batch = await service.describe([candidate()]);

    expect(asked).toEqual([releaseUrl]);
    expect(batch.stats).toMatchObject({ fetched: 1 });
  });

  it('does not hop to a host this module cannot read', async () => {
    const asked: string[] = [];
    const service = new ReleaseDescriptionsService(new FakeCache(), async (url) => {
      asked.push(url);
      return {
        url: releaseUrl,
        text: 'Erai release missed by TT',
        files: [],
        references: ['https://onalrie.app/torrent/1'],
      };
    });

    const batch = await service.describe([candidate()]);

    expect(asked).toEqual([releaseUrl]);
    expect(batch.descriptions.get(releaseUrl)?.text).toBe('Erai release missed by TT');
  });

  it('keeps the release page when the referenced page throws, and counts no failure', async () => {
    const cache = new FakeCache();
    const service = new ReleaseDescriptionsService(cache, async (url) => {
      if (url === releaseUrl) return silentPage;
      throw new Error('HTTP 503');
    });

    const batch = await service.describe([candidate()]);

    expect(batch.descriptions.get(releaseUrl)?.url).toBe(releaseUrl);
    expect(cache.rows.get(releaseUrl)?.text).toBe(silentPage.text);
    // A thrown hop is not a failure of the release's page.
    expect(batch.stats).toMatchObject({ fetched: 1, failed: 0 });
  });

  it('keeps the release page when the referenced page answers null', async () => {
    const cache = new FakeCache();
    const asked: string[] = [];
    const service = new ReleaseDescriptionsService(cache, async (url) => {
      asked.push(url);
      if (url === releaseUrl) return silentPage;
      return null;
    });

    const batch = await service.describe([candidate()]);

    expect(asked).toEqual([releaseUrl, referencedUrl]);
    expect(batch.descriptions.get(releaseUrl)?.url).toBe(releaseUrl);
    expect(cache.rows.get(releaseUrl)?.text).toBe(silentPage.text);
    expect(batch.stats).toMatchObject({ fetched: 1, failed: 0 });
  });

  it('never hops when maxReferenceFetches leaves no budget', async () => {
    const asked: string[] = [];
    const service = new ReleaseDescriptionsService(new FakeCache(), async (url) => {
      asked.push(url);
      if (url === releaseUrl) return silentPage;
      return referencedPage;
    });

    const batch = await service.describe([candidate()], { maxReferenceFetches: 0 });

    expect(asked).toEqual([releaseUrl]);
    expect(batch.descriptions.get(releaseUrl)?.text).toBe(silentPage.text);
  });

  it('never hops on the cache-only reprice path', async () => {
    const asked: string[] = [];
    const service = new ReleaseDescriptionsService(new FakeCache(), async (url) => {
      asked.push(url);
      if (url === releaseUrl) return silentPage;
      return referencedPage;
    });

    const batch = await service.describe([candidate()], { maxFetches: 0 });

    expect(asked).toEqual([]);
    expect(batch.stats).toMatchObject({ fetched: 0, skipped: 1 });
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
