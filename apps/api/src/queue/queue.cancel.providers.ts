import type { Provider } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anideck-event-hub';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import {
  EPISODE_REPOSITORY,
  QUEUE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
} from '../db/nest.providers.js';
import type {
  EpisodeRepository,
  QueueRepository,
  ReleaseRepository,
  SeriesRepository,
} from '../db/ports.js';
import type { QueueItem } from '../db/types.js';
import { PLAYER_FILE_VERDICTS, PLAYER_SESSION_PORT } from '../player/player.port.js';
import type { PlayerFileVerdictPort, PlayerSessionPort } from '../player/player.port.js';
import type { CancelRemovalDeps } from './queue.cancel.removal.js';
import { removeQueueImportedFiles } from './queue.cancel.removal.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TransmissionPort } from './transmission.port.js';

/**
 * Wiring of the cancel's library half (T65).
 *
 * A cancel is best effort: the row is already durable in `cancelled` when this runs, so a failure
 * here is one log line, never a 5xx after the state changed. The two player ports are optional —
 * a stack without a player still cancels — and an absent one is normalised to `null`, which is what
 * the use case expects (`undefined` would mean "not asked").
 */
/**
 * The cancellation's file half. Without an episode number it is the whole-item removal (T65);
 * with one it is the episode-scoped cleanup of spec 51 over the same deps.
 */
export type CancelRemoval = (item: QueueItem, episodeNumber?: number) => Promise<number>;

/** DI token of {@link CancelRemoval}; `queueProviders` hands it to the lifecycle seam. */
export const CANCEL_REMOVAL = Symbol('CANCEL_REMOVAL');

type CancelRemovalSlots = [
  SeriesRepository,
  EpisodeRepository,
  QueueRepository,
  EventPublisherPort,
  AppConfig,
  PlayerFileVerdictPort | null,
  PlayerSessionPort | null,
  TransmissionPort,
  ReleaseRepository,
];

export const cancelRemovalProvider: Provider = {
  provide: CANCEL_REMOVAL,
  useFactory: (...slots: CancelRemovalSlots): CancelRemoval => {
    const [
      seriesRepo,
      episodeRepo,
      queueRepo,
      publisher,
      config,
      playerVerdicts,
      playerSessions,
      transmission,
      releases,
    ] = slots;
    const deps: CancelRemovalDeps = {
      seriesRepo,
      episodeRepo,
      queueRepo,
      publisher,
      config,
      playerVerdicts: playerVerdicts ?? null,
      playerSessions: playerSessions ?? null,
      transmission,
      releases,
    };
    return (item, episodeNumber) => removeQueueImportedFiles(deps, item, episodeNumber);
  },
  inject: [
    SERIES_REPOSITORY,
    EPISODE_REPOSITORY,
    QUEUE_REPOSITORY,
    EVENT_PUBLISHER,
    APP_CONFIG,
    { token: PLAYER_FILE_VERDICTS, optional: true },
    { token: PLAYER_SESSION_PORT, optional: true },
    TRANSMISSION_PORT,
    RELEASE_REPOSITORY,
  ],
};
