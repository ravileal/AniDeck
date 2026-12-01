import type { DatabaseContext } from '../db/index.js';
import type {
  EpisodeRepository,
  ReleaseRepository,
  SeriesRepository,
  SettingsRepository,
} from '../db/ports.js';
import type { ReleaseDescriptionsService } from '../releases/release-descriptions.service.js';
import type { ReleasesService } from '../releases/releases.service.js';

/**
 * What the series scoring screen needs from outside (T9.11, T11.2, T14.3): the three rows it reads
 * and writes, the settings row the global profile lives in, the episode list the preview resolves
 * its target episode against, and the two release seams it shares with the global screen — the
 * search that fills an empty profile and the page reader behind every preview.
 *
 * `SeriesModule` assembles it once as `SERIES_SCORING_DEPS`; the service names the ports it holds
 * instead of listing them positionally.
 */
export interface SeriesScoringDeps {
  readonly seriesRepo: SeriesRepository;
  readonly releaseRepo: ReleaseRepository;
  readonly settings: SettingsRepository;
  readonly episodeRepo: EpisodeRepository;
  readonly database: DatabaseContext;
  readonly releaseSearch: ReleasesService;
  readonly descriptions: ReleaseDescriptionsService;
}

/** Token of the object the module assembles for `SeriesScoringService`. */
export const SERIES_SCORING_DEPS = Symbol('SeriesScoringDeps');
