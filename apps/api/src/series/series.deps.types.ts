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
import type { TransmissionPort } from '../queue/transmission.port.js';
import type { AniListPort } from './series.providers.js';

/**
 * The dependency surface of the series feature (T2.2, extended by T96).
 *
 * It lives here, beside the two providers that assemble it, because a feature module can only
 * inject tokens its importers export: the download client is part of the surface now (the delete
 * drops the torrent it orphaned), and the modules wiring it are split one provider per file so the
 * quality ratchet measures each of them honestly.
 */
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
  /**
   * T96: the download client, so deleting a series can drop the torrent that fed its files instead
   * of waiting for the executor's delivery. Absent means "no client configured": the delete still
   * removes the files and reports the torrent as not removed.
   */
  readonly transmission: TransmissionPort | null;
}

/** What the use cases read: the collaborators above plus the facade's own logger. */
export type SeriesDeps = SeriesServiceDeps & { readonly logger: Logger };

/** Token of the object the module assembles for `SeriesService`. */
export const SERIES_SERVICE_DEPS = Symbol('SeriesServiceDeps');
