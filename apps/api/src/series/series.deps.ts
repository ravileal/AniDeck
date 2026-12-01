import type { Logger } from '@nestjs/common';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import type { AppConfig } from '../config/config.js';
import type {
  EpisodeRepository,
  QueueRepository,
  ReleaseRepository,
  SeriesRepository,
} from '../db/ports.js';
import type { DownloadAllService } from '../downloads/download-all.service.js';
import type { PlayerFileVerdictPort, PlayerSessionPort } from '../player/player.port.js';
import type { AniListPort } from './series.providers.js';

/** What the series use cases read from outside (T2.2), assembled as `SERIES_SERVICE_DEPS`. */
export interface SeriesServiceDeps {
  readonly seriesRepo: SeriesRepository;
  readonly episodeRepo: EpisodeRepository;
  readonly releaseRepo: ReleaseRepository;
  readonly queueRepo: QueueRepository;
  readonly aniList: AniListPort;
  readonly publisher: EventPublisherPort;
  readonly config: AppConfig;
  readonly downloadAll: DownloadAllService;
  /** T47: absent means "nothing was ever judged", never a failure. */
  readonly playerVerdicts: PlayerFileVerdictPort | null;
  /** T52: absent means the stack has no player, so the delete has nothing to stop. */
  readonly playerSessions: PlayerSessionPort | null;
}

/** What the use cases read: the collaborators above plus the facade's own logger. */
export type SeriesDeps = SeriesServiceDeps & { readonly logger: Logger };

/** Token of the object the module assembles for `SeriesService`. */
export const SERIES_SERVICE_DEPS = Symbol('SeriesServiceDeps');
