import type { ReleaseDescription } from '@ravileal/anime-tracker-indexers';
import type { IndexerId } from '@ravileal/anime-tracker-indexers';

/** The shapes shared by the description service and its reference hop (T14.1, T33.1). */

/** One release the caller wants described. */
export interface DescriptionCandidate {
  /** The page URL — the release's `guid` on the feed. */
  readonly url: string;
  readonly indexer: IndexerId;
}

/** Reads one release page (or answers `null` when the site cannot be read). */
export type ReleaseDescriptionFetcher = (url: string) => Promise<ReleaseDescription | null>;
