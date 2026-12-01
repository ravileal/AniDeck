/**
 * The rows one import is about (T6.2).
 *
 * A queue item names an episode's *series* and, when it was grabbed from the feed, the *release*
 * it came from. Both were read inline by `ImporterService`; they are a read concern of their own:
 * the series is required (an item pointing at a series nobody tracks cannot be imported) and the
 * release is optional (a magnet-only grab has none). Keeping the two lookups together is what keeps
 * the "series is missing" rule in one place instead of at every caller.
 */

import { Inject, Injectable } from '@nestjs/common';
import { RELEASE_REPOSITORY, SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { ReleaseRepository, SeriesRepository } from '../db/ports.js';
import type { QueueItem, Release, Series } from '../db/types.js';
import { IMPORT_ERRORS, ImportFailure } from './importer.errors.js';

/** The series a queue item belongs to, and the release it was grabbed from (if any). */
export interface ImportSubject {
  readonly series: Series;
  readonly release: Release | null;
}

@Injectable()
export class ImportSource {
  constructor(
    @Inject(SERIES_REPOSITORY) private readonly series: SeriesRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releases: ReleaseRepository,
  ) {}

  /** Resolves the item's rows; a series nobody tracks is a permanent import failure. */
  async load(item: QueueItem): Promise<ImportSubject> {
    const series = await this.series.findById(item.seriesId);
    if (series === null) throw new ImportFailure(IMPORT_ERRORS.seriesNotFound);

    const release = item.releaseId === null ? null : await this.releases.findById(item.releaseId);
    return { series, release };
  }
}
