import type { IndexerId, RawRelease } from '@ravileal/anime-tracker-indexers';

/**
 * The release search port (task T9.1): the input the service builds, the per-indexer outcome and
 * the interface the provider implements.
 *
 * The types live apart from the provider so the request builder and the provider can both depend
 * on them without importing each other.
 */

export interface ReleaseSearchInput {
  /** Aliases in search order (`titleRomaji`, `titleEnglish`, synonyms). */
  readonly aliases: readonly string[];
  /** Nyaa category ids from the effective profile; an empty list keeps each adapter's default. */
  readonly categories?: readonly string[];
  readonly season?: number;
  readonly episode?: number;
}

/**
 * What one indexer answered. `error` distinguishes "the feed answered with nothing" (`null` plus an
 * empty list) from "the network died" — the service turns an all-error batch into a 502.
 */
export interface ReleaseSearchOutcome {
  readonly indexer: IndexerId;
  readonly releases: readonly RawRelease[];
  readonly error: Error | null;
}

export interface ReleaseSearchPort {
  search(input: ReleaseSearchInput): Promise<ReleaseSearchOutcome[]>;
}
