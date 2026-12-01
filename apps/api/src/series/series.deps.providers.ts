import type { FactoryProvider } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import {
  DATABASE_CONTEXT,
  EPISODE_REPOSITORY,
  QUEUE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
  SETTINGS_REPOSITORY,
} from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import type {
  EpisodeRepository,
  QueueRepository,
  ReleaseRepository,
  SeriesRepository,
  SettingsRepository,
} from '../db/ports.js';
import { DownloadAllService } from '../downloads/download-all.service.js';
import { PLAYER_FILE_VERDICTS, PLAYER_SESSION_PORT } from '../player/player.port.js';
import type { PlayerFileVerdictPort, PlayerSessionPort } from '../player/player.port.js';
import { ReleaseDescriptionsService } from '../releases/release-descriptions.service.js';
import { ReleasesService } from '../releases/releases.service.js';
import { SERIES_SERVICE_DEPS } from './series.deps.js';
import type { SeriesServiceDeps } from './series.deps.js';
import { ANILIST_CLIENT } from './series.providers.js';
import type { AniListPort } from './series.providers.js';
import { SERIES_SCORING_DEPS } from './series.scoring.deps.js';
import type { SeriesScoringDeps } from './series.scoring.deps.js';

/**
 * The two dependency objects the series feature hands to its Nest-owned services (W8a).
 *
 * The assembly lives here, in the module's own wiring, instead of in a ten-slot constructor: every
 * collaborator keeps its own token in `inject`, the object it lands in is the one the consumer
 * takes, and a stack without a player still resolves (the two player ports are injected as
 * `optional`, and an absent one is normalised to the `null` the use cases expect — `undefined`
 * would mean "not asked", which is not the same fact as "there is no player").
 *
 * Nest calls a `useFactory` with the `inject` values spread positionally, so each factory receives
 * its slots as a tuple: the type writes the order down once, next to the array that produces it,
 * and the returned object is the only place a slot is given a name.
 */
type SeriesServiceSlots = [
  SeriesRepository,
  EpisodeRepository,
  ReleaseRepository,
  QueueRepository,
  AniListPort,
  EventPublisherPort,
  AppConfig,
  DownloadAllService,
  PlayerFileVerdictPort | null,
  PlayerSessionPort | null,
];

export const seriesServiceDepsProvider: FactoryProvider<SeriesServiceDeps> = {
  provide: SERIES_SERVICE_DEPS,
  useFactory: (...slots: SeriesServiceSlots): SeriesServiceDeps => {
    const [
      seriesRepo,
      episodeRepo,
      releaseRepo,
      queueRepo,
      aniList,
      publisher,
      config,
      downloadAll,
      playerVerdicts,
      playerSessions,
    ] = slots;
    return {
      seriesRepo,
      episodeRepo,
      releaseRepo,
      queueRepo,
      aniList,
      publisher,
      config,
      downloadAll,
      playerVerdicts: playerVerdicts ?? null,
      playerSessions: playerSessions ?? null,
    };
  },
  inject: [
    SERIES_REPOSITORY,
    EPISODE_REPOSITORY,
    RELEASE_REPOSITORY,
    QUEUE_REPOSITORY,
    ANILIST_CLIENT,
    EVENT_PUBLISHER,
    APP_CONFIG,
    DownloadAllService,
    { token: PLAYER_FILE_VERDICTS, optional: true },
    { token: PLAYER_SESSION_PORT, optional: true },
  ],
};

type SeriesScoringSlots = [
  SeriesRepository,
  ReleaseRepository,
  SettingsRepository,
  EpisodeRepository,
  DatabaseContext,
  ReleasesService,
  ReleaseDescriptionsService,
];

export const seriesScoringDepsProvider: FactoryProvider<SeriesScoringDeps> = {
  provide: SERIES_SCORING_DEPS,
  useFactory: (...slots: SeriesScoringSlots): SeriesScoringDeps => {
    const [seriesRepo, releaseRepo, settings, episodeRepo, database, releaseSearch, descriptions] =
      slots;
    return {
      seriesRepo,
      releaseRepo,
      settings,
      episodeRepo,
      database,
      releaseSearch,
      descriptions,
    };
  },
  inject: [
    SERIES_REPOSITORY,
    RELEASE_REPOSITORY,
    SETTINGS_REPOSITORY,
    EPISODE_REPOSITORY,
    DATABASE_CONTEXT,
    ReleasesService,
    ReleaseDescriptionsService,
  ],
};
