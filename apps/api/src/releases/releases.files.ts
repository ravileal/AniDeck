import type { Logger } from '@nestjs/common';
import type { IndexerId } from '@ravileal/anideck-indexers';
import type { Release } from '../db/types.js';
import { isUnlabeledBatch } from './releases.parsed.js';
import { packFileForEpisode, packFileSizeFor } from '../scoring/scoring.preview.js';
import { parsedEpisodes } from './releases.coverage.js';
import type { ReleaseDescriptionsService } from './release-descriptions.service.js';

/**
 * The pack file a release row would fetch (T20.1, sizes added by T22.2).
 *
 * This is decoration, not evidence: the page is read only so a pack row can name the file it would
 * download. It never reaches `parseRelease` — a page fetched to name a file must not move a subtitle
 * class or a verdict. A page that cannot be read leaves `null`: the list never guesses and never
 * 502s because of decoration.
 */

/**
 * Pages one decorated release read may fetch for the `file` field (T20.1). Cached pages are free,
 * so the cap only bounds the uncached ones: five is a screenful of packs, not a crawl.
 */
export const PACK_FILE_FETCH_LIMIT = 5;

/** The file a pack row would fetch, and its size in bytes when the page states one (T22.2). */
export interface PackFile {
  readonly name: string;
  readonly size: number | null;
}

/** A row whose page can name one file for the episode: a season pack or a multi-episode batch. */
export const isMultiFileRelease = (release: Release): boolean => {
  const parsed =
    typeof release.parsed === 'object' && release.parsed !== null
      ? (release.parsed as { isSeasonPack?: unknown })
      : {};
  return parsed.isSeasonPack === true || parsedEpisodes(release.parsed).length > 1;
};

/** The batch of pages one list read asks the description service for, with the budget attached. */
export class PackFileDecorator {
  constructor(
    private readonly descriptions: ReleaseDescriptionsService,
    private readonly logger: Logger,
  ) {}

  /**
   * The file each multi-episode row would fetch for `episode`, keyed by release id, read from the
   * release page exactly like the scoring preview does. Unnumbered rows, absent pages and failed
   * reads are absent from the answer; a row the page cannot name maps to `null`.
   */
  async decorate(
    releases: readonly Release[],
    episode: number | undefined,
    season: number,
  ): Promise<Map<number, PackFile | null>> {
    const files = new Map<number, PackFile | null>();
    if (episode === undefined) return files;

    const eligible = releases.filter(isMultiFileRelease);
    if (eligible.length === 0) return files;

    try {
      const batch = await this.descriptions.describe(
        eligible.map((release) => ({
          url: release.guid,
          indexer: release.indexer as IndexerId,
        })),
        { maxFetches: PACK_FILE_FETCH_LIMIT },
      );
      for (const release of eligible) {
        const page = batch.descriptions.get(release.guid);
        const name = packFileForEpisode(page, episode, season, {
          unlabeledBatch: isUnlabeledBatch(release.parsed),
        });
        files.set(release.id, name === null ? null : { name, size: packFileSizeFor(page, name) });
      }
    } catch (error) {
      // Decoration is best effort: the list still owes the screen its rows.
      this.logger.warn(
        `could not decorate release files for episode ${episode}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      for (const release of eligible) files.set(release.id, null);
    }
    return files;
  }
}
