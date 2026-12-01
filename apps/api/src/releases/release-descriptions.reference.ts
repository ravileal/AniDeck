import type { Logger } from '@nestjs/common';
import { descriptionIndexerFor } from '@ravileal/anime-tracker-indexers';
import type { ReleaseDescription } from '@ravileal/anime-tracker-indexers';
import type {
  DescriptionCandidate,
  ReleaseDescriptionFetcher,
} from './release-descriptions.types.js';

/**
 * The one reference hop of a description read (T33.1).
 *
 * A page that was readable and stated no subtitle class may point at the page that does. The hop is
 * a bonus read: it happens only after a real fetch, only to a host this module can read, and a hop
 * that throws or answers `null` is neutral — it never increments `failed` and leaves the release's
 * page as it stands.
 */

/**
 * The first pointer of `page` this module can read, skipping the page itself and the release's own
 * URL (T33.1). `null` when the page points nowhere useful.
 */
export function firstReadableReference(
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

/** Read the referenced page once; a throw or a `null` answer is no evidence, never a failure. */
export async function readReference(
  candidate: DescriptionCandidate,
  page: ReleaseDescription,
  reference: string,
  fetcher: ReleaseDescriptionFetcher,
  logger: Logger,
): Promise<ReleaseDescription | null> {
  logger.debug(`description ${candidate.url}: following ${page.url} → ${reference}`);
  try {
    return await fetcher(reference);
  } catch (error) {
    logger.debug(
      `description ${candidate.url}: reference ${reference} failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
}
