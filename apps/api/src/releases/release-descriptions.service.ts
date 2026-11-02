import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DESCRIPTION_INDEXERS,
  fetchReleaseDescription,
  supportsDescription,
} from '@ravileal/anime-tracker-indexers';
import type { IndexerId, ReleaseDescription } from '@ravileal/anime-tracker-indexers';
import { DESCRIPTION_REPOSITORY } from '../db/nest.providers.js';
import type { DescriptionCacheRepository } from '../db/ports.js';

/**
 * Description enrichment (task T14.1): the only code in the api that reads a release page.
 *
 * The scorer is pure and synchronous; reading a page is neither, so it happens **before** scoring,
 * and only for the releases the title pass could not settle (`needsDescription` in the package). The
 * batch is therefore one request per undecided release — never one per row — capped, cached and
 * concurrent:
 *
 * - a cached page is answered without network and its LRU clock is touched;
 * - a fetch failure is **neutral**: the release keeps the title-only parse instead of being punished
 *   for the site being down (a failure must never look like "no subtitles");
 * - the per-call cap bounds worst-case latency; whatever is left is reported as `skipped` and comes
 *   back on the next refresh.
 */

/** Injection token for the page reader, so tests never touch the network. */
export const RELEASE_DESCRIPTION_FETCHER = 'ANIME_TRACKER_RELEASE_DESCRIPTION_FETCHER';

/** Reads one release page (or answers `null` when the site cannot be read). */
export type ReleaseDescriptionFetcher = (url: string) => Promise<ReleaseDescription | null>;

/** Production reader: 10 s per page, no retry (one stale page is not worth two requests). */
export const defaultDescriptionFetcher: ReleaseDescriptionFetcher = (url) =>
  fetchReleaseDescription(url, { timeoutMs: 10_000, retries: 0 });

/** Pages per refresh. Measured: 7 of 18 rows were undecided, so 20 covers a full search twice over. */
export const DESCRIPTION_FETCH_LIMIT = 20;
/** Parallel page reads: polite to the site and still faster than a sequential loop. */
export const DESCRIPTION_FETCH_CONCURRENCY = 3;
/** LRU cap for `release_descriptions`; a page is ~1–4 kB. */
export const DESCRIPTION_CACHE_MAX_ROWS = 20_000;

/** One release the caller wants described. */
export interface DescriptionCandidate {
  /** The page URL — the release's `guid` on the feed. */
  readonly url: string;
  readonly indexer: IndexerId;
}

export interface DescriptionStats {
  /** Pages read from the network in this call. */
  fetched: number;
  /** Pages answered by the cache. */
  cached: number;
  /** Pages that failed (HTTP/timeout); the scorer treats them as neutral. */
  failed: number;
  /** Undecided releases the cap left for the next refresh. */
  skipped: number;
  /** Wall time of the whole batch. */
  elapsedMs: number;
}

export interface DescriptionBatch {
  /** URL → page, only for the pages that were actually read. */
  readonly descriptions: ReadonlyMap<string, ReleaseDescription>;
  readonly stats: DescriptionStats;
}

export interface DescriptionBatchOptions {
  /** Overrides `DESCRIPTION_FETCH_LIMIT` (the preview uses a smaller budget). */
  readonly maxFetches?: number;
}

/** `true` when this release's page can be read at all (supported site, implemented indexer). */
export const canReadDescription = (candidate: DescriptionCandidate): boolean =>
  supportsDescription(candidate.url) && DESCRIPTION_INDEXERS.includes(candidate.indexer);

const emptyBatch = (elapsedMs: number): DescriptionBatch => ({
  descriptions: new Map(),
  stats: { fetched: 0, cached: 0, failed: 0, skipped: 0, elapsedMs },
});

@Injectable()
export class ReleaseDescriptionsService {
  private readonly logger = new Logger(ReleaseDescriptionsService.name);

  constructor(
    @Inject(DESCRIPTION_REPOSITORY) private readonly cache: DescriptionCacheRepository,
    @Inject(RELEASE_DESCRIPTION_FETCHER) private readonly fetchPage: ReleaseDescriptionFetcher,
  ) {}

  /**
   * Resolve the pages of `candidates`, cache first. Duplicate URLs (the same torrent found under two
   * aliases) are read once. Never throws: a page that cannot be read is simply absent from the map.
   */
  async describe(
    candidates: readonly DescriptionCandidate[],
    options: DescriptionBatchOptions = {},
  ): Promise<DescriptionBatch> {
    const startedAt = Date.now();
    const only = candidates.filter(canReadDescription);
    if (only.length === 0) return emptyBatch(Date.now() - startedAt);

    const unique = new Map<string, DescriptionCandidate>();
    for (const candidate of only) {
      if (!unique.has(candidate.url)) unique.set(candidate.url, candidate);
    }

    const descriptions = new Map<string, ReleaseDescription>();
    const misses: DescriptionCandidate[] = [];
    for (const candidate of unique.values()) {
      const cached = await this.cache.get(candidate.url);
      if (cached === null) {
        misses.push(candidate);
        continue;
      }
      descriptions.set(candidate.url, {
        url: cached.url,
        text: cached.text,
        files: cached.files,
      });
      await this.cache.touch(candidate.url);
    }

    const maxFetches = options.maxFetches ?? DESCRIPTION_FETCH_LIMIT;
    const budget = misses.slice(0, Math.max(0, maxFetches));
    const skipped = misses.length - budget.length;
    let fetched = 0;
    let failed = 0;

    await mapLimit(budget, DESCRIPTION_FETCH_CONCURRENCY, async (candidate) => {
      try {
        const page = await this.fetchPage(candidate.url);
        if (page === null) return;
        descriptions.set(candidate.url, page);
        fetched += 1;
        await this.cache.put({
          url: page.url,
          indexer: candidate.indexer,
          text: page.text,
          files: page.files,
        });
      } catch (error) {
        failed += 1;
        this.logger.warn(
          `description ${candidate.url} failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    });

    if (fetched > 0) await this.cache.prune(DESCRIPTION_CACHE_MAX_ROWS);

    return {
      descriptions,
      stats: {
        fetched,
        cached: unique.size - misses.length,
        failed,
        skipped,
        elapsedMs: Date.now() - startedAt,
      },
    };
  }
}

/** Run `worker` over `items` with at most `limit` in flight, preserving nothing about order. */
export async function mapLimit<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const size = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  const runners = Array.from({ length: size }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item === undefined) return;
      await worker(item);
    }
  });
  await Promise.all(runners);
}
