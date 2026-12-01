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

/**
 * Everything the series use cases need from the outside world (T2.2).
 *
 * `SeriesService` owns the Nest injection and builds this once; the use-case modules (create, read,
 * update flow, download, removal) take it as their single argument, so none of them grows a
 * ten-parameter constructor of its own and every dependency stays explicit at the call site.
 */
export interface SeriesDeps {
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
  readonly logger: Logger;
}
