import type { Logger } from '@nestjs/common';
import { NotFoundException } from '@nestjs/common';
import type { ReleasesService } from '../releases/releases.service.js';
import { selectBestReleaseForEpisode } from '../series/series.selection.js';

/**
 * Release selection for "assistir enquanto baixa" (T37 F5).
 *
 * The stored rows come first: the indexer search behind `refresh:true` measured ~20 s on this
 * stack, which alone would break the sub-second submission. Only a series whose stored rows do not
 * cover the episode pays one refresh — the same refresh the desktop uses, so the TV cannot drift to
 * a second download rule.
 */

/** The release DTO the selection returns; named so the file reads without importing the class. */
export type ReleaseDtoOfWatch = Awaited<ReturnType<ReleasesService['list']>>[number];

export interface SelectedRelease {
  readonly release: ReleaseDtoOfWatch;
  /** `true` when the answer came from stored rows, `false` when it cost an indexer refresh. */
  readonly stored: boolean;
}

export class WatchReleaseSelector {
  constructor(
    private readonly releases: ReleasesService,
    private readonly logger: Logger,
  ) {}

  /**
   * The release to grab: the stored rows first, one indexer refresh when they cover nothing.
   *
   * `stored` is reported so the log line and the tests can tell the two paths apart — the fast path
   * is the one the submission promises, and a 20 s refresh is exactly what it must not do on an
   * episode the series screen already knows about.
   */
  async select(seriesId: number, season: number, number: number): Promise<SelectedRelease> {
    const stored = await this.releases.list(seriesId, { season, episode: number, refresh: false });
    const fromStored = best(stored, number);
    if (fromStored !== null) return { release: fromStored, stored: true };

    this.logger.log(
      `watch: no stored release covers series ${seriesId} S${season}E${number}; searching the indexers once`,
    );
    const refreshed = await this.releases.list(seriesId, {
      season,
      episode: number,
      refresh: true,
    });
    const fromSearch = best(refreshed, number);
    if (fromSearch === null) throw new NotFoundException({ error: 'no_release' });
    return { release: fromSearch, stored: false };
  }
}

/** The best served row for the episode, as the full DTO the grab needs (id, hash, guid, title). */
const best = (
  candidates: readonly ReleaseDtoOfWatch[],
  number: number,
): ReleaseDtoOfWatch | null => {
  const chosen = selectBestReleaseForEpisode(candidates, number);
  // The rule ranks by `SelectableRelease`'s four fields; the row that carries the infohash, the
  // title and the feed handle is the DTO of the same id in the list it was chosen from.
  return chosen === null ? null : (candidates.find((row) => row.id === chosen.id) ?? null);
};
