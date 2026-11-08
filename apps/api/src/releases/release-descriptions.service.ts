import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DESCRIPTION_INDEXERS,
  DESCRIPTION_PARSER_VERSION,
  descriptionIndexerFor,
  descriptionSubtitleVerdict,
  fetchReleaseDescription,
  supportsDescription,
} from '@ravileal/anime-tracker-indexers';
import type { IndexerId, ReleaseDescription } from '@ravileal/anime-tracker-indexers';
import { DESCRIPTION_REPOSITORY } from '../db/nest.providers.js';
import type { DescriptionCacheRepository } from '../db/ports.js';

/**
 * Description enrichment (T14.1, re-cached by T17.2): the only code in the api that reads a release
 * page.
 *
 * The scorer is pure and synchronous; reading a page is neither, so it happens **before** scoring.
 * The caller decides *which* pages are worth a request — that is the second-level walk in
 * `apps/api/src/scoring/second-level.ts` — and this service answers one batch of them, cache first,
 * capped and concurrent:
 *
 * - a cached page younger than {@link DESCRIPTION_CACHE_TTL_MS} is answered without network and its
 *   LRU clock is touched; an older one is read again;
 * - a fetch failure is **neutral**: the release keeps the title-only parse instead of being punished
 *   for the site being down (a failure must never look like "no subtitles");
 * - a page that was readable and stated no subtitle class may point at the page that does (T33.1):
 *   one hop, only after a real fetch and only to a host this module can read;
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
/**
 * How long a cached page is reused: one day (the user's call, superseding T14.1's "never expires").
 *
 * A day is the unit a release list already moves in — seeders, new episodes, a re-upload — so a
 * page older than that is re-read once, which also repairs a page stored by an older extractor
 * without a migration. `fetched_at` is the clock; a row whose timestamp cannot be parsed is treated
 * as expired (re-reading is always safe, reusing a page of unknown age is not).
 */
export const DESCRIPTION_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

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
  /**
   * Cap on reference pages read by the hop (T33.1), defaulting to `maxFetches`. A caller that asked
   * for no reads at all (`maxFetches: 0`, the cache-only reprice) therefore never hops.
   */
  readonly maxReferenceFetches?: number;
}

/** `true` when this release's page can be read at all (supported site, implemented indexer). */
export const canReadDescription = (candidate: DescriptionCandidate): boolean =>
  supportsDescription(candidate.url) && DESCRIPTION_INDEXERS.includes(candidate.indexer);

/**
 * `true` when a cached page is older than {@link DESCRIPTION_CACHE_TTL_MS} and must be read again.
 * A timestamp that cannot be parsed counts as expired: never reuse a page of unknown age.
 */
export const isExpired = (fetchedAt: string, now: number = Date.now()): boolean => {
  const at = Date.parse(fetchedAt);
  if (Number.isNaN(at)) return true;
  return now - at >= DESCRIPTION_CACHE_TTL_MS;
};

const emptyBatch = (elapsedMs: number): DescriptionBatch => ({
  descriptions: new Map(),
  stats: { fetched: 0, cached: 0, failed: 0, skipped: 0, elapsedMs },
});

/**
 * The first pointer of `page` this module can read, skipping the page itself and the release's own
 * URL (T33.1). `null` when the page points nowhere useful.
 */
function firstReadableReference(
  candidate: DescriptionCandidate,
  page: ReleaseDescription,
): string | null {
  for (const reference of page.references ?? []) {
    if (reference === page.url || reference === candidate.url) continue;
    if (descriptionIndexerFor(reference) === null) continue;
    return reference;
  }
  return null;
}

@Injectable()
export class ReleaseDescriptionsService {
  private readonly logger = new Logger(ReleaseDescriptionsService.name);

  constructor(
    @Inject(DESCRIPTION_REPOSITORY) private readonly cache: DescriptionCacheRepository,
    @Inject(RELEASE_DESCRIPTION_FETCHER) private readonly fetchPage: ReleaseDescriptionFetcher,
  ) {}

  /**
   * Read the referenced page once. A hop that throws or answers `null` is neutral: it is a bonus
   * read, not the release's page, so it never increments `failed` and leaves the page as it stands.
   */
  private async readReference(
    candidate: DescriptionCandidate,
    page: ReleaseDescription,
    reference: string,
  ): Promise<ReleaseDescription | null> {
    this.logger.debug(`description ${candidate.url}: following ${page.url} → ${reference}`);
    try {
      return await this.fetchPage(reference);
    } catch (error) {
      this.logger.debug(
        `description ${candidate.url}: reference ${reference} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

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
      if (
        cached === null ||
        cached.fileSizes === null ||
        cached.parserVersion !== DESCRIPTION_PARSER_VERSION ||
        isExpired(cached.fetchedAt)
      ) {
        // An expired row, one written before sizes existed (T22.2), or one written by an older
        // parser (T22.3) is a miss, not a hit: it is re-read and `put` refreshes its clock, stores
        // the sizes and stamps the current version. A row at this version with `{}` stays a hit —
        // the page really listed no sizes.
        misses.push(candidate);
        continue;
      }
      descriptions.set(candidate.url, {
        url: cached.url,
        text: cached.text,
        files: cached.files,
        fileSizes: cached.fileSizes,
      });
      await this.cache.touch(candidate.url);
    }

    const maxFetches = options.maxFetches ?? DESCRIPTION_FETCH_LIMIT;
    const maxReferenceFetches = Math.max(0, options.maxReferenceFetches ?? maxFetches);
    const budget = misses.slice(0, Math.max(0, maxFetches));
    const skipped = misses.length - budget.length;
    let fetched = 0;
    let failed = 0;
    let referenceFetches = 0;

    await mapLimit(budget, DESCRIPTION_FETCH_CONCURRENCY, async (candidate) => {
      try {
        let page = await this.fetchPage(candidate.url);
        if (page === null) return;
        fetched += 1;

        // One hop, only for a page that was really fetched and stated no subtitle class (T33.1).
        // A cached row is already the resolved evidence and never hops.
        const reference =
          descriptionSubtitleVerdict(page).subs === null && referenceFetches < maxReferenceFetches
            ? firstReadableReference(candidate, page)
            : null;
        if (reference !== null) {
          referenceFetches += 1;
          const referenced = await this.readReference(candidate, page, reference);
          if (referenced !== null) {
            // The referenced page becomes the release's page, but stays under the release's URL in
            // the map and the cache: the refresh and the cache-only reprice must not disagree.
            page = referenced;
            fetched += 1;
          }
        }

        descriptions.set(candidate.url, page);
        await this.cache.put({
          url: candidate.url,
          indexer: candidate.indexer,
          text: page.text,
          files: page.files,
          fileSizes: page.fileSizes ?? {},
          parserVersion: DESCRIPTION_PARSER_VERSION,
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
