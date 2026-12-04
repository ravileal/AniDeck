import type { FactoryProvider } from '@nestjs/common';
import {
  DATABASE_CONTEXT,
  EPISODE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
  SETTINGS_REPOSITORY,
} from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import type {
  EpisodeRepository,
  ReleaseRepository,
  SeriesRepository,
  SettingsRepository,
} from '../db/ports.js';
import { ReleaseDescriptionsService } from '../releases/release-descriptions.service.js';
import { ReleasesService } from '../releases/releases.service.js';
import { SERIES_SCORING_DEPS } from './series.scoring.deps.js';
import type { SeriesScoringDeps } from './series.scoring.deps.js';

/** The scoring dependency object (W8a, split from the service's own by T96). */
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
